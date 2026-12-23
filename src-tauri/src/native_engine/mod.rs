//! Isolated Native Media Engine backend foundation for VJexa (Windows).
//!
//! Preserves the existing WebView2/HTML5/Canvas2D engine as the active default
//! while exposing a clean Rust abstraction, GPU vendor tuning, bounded frame
//! queues, dedicated decoder worker management, and Direct3D 11 shader/renderer
//! seams behind the `VJEXA_MEDIA_ENGINE` environment variable.

pub mod compositor;
pub mod d3d11_renderer;
pub mod decoder;
pub mod queue;
pub mod runtime;

use compositor::{CompositorSurface, GpuTexturePool};
use d3d11_renderer::{is_native_d3d11_active, FramePacingConfig};
use decoder::{
    probe_ffmpeg_hwaccels, DecoderCommand, DecoderStatus, DecoderWorker, FfmpegHwProbe,
};
use runtime::{discover_runtime_tools, RuntimeToolPaths};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Mutex;

/// Environment variable selecting the internal backend preference.
pub const MEDIA_ENGINE_ENV: &str = "VJEXA_MEDIA_ENGINE";

/// Selectable media execution backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EngineBackend {
    /// Default working engine using WebView2 HTML5 video and Canvas2D.
    Webview2Html5,
    /// Native Rust FFmpeg + Direct3D 11 backend (inactive until C libs are linked).
    NativeFfmpegD3d11,
}

/// GPU adapter class used to balance queue depth and memory footprint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum GpuClass {
    IntegratedIntel,
    IntegratedAmd,
    DedicatedNvidia,
    DedicatedAmd,
    Software,
    Unknown,
}

impl GpuClass {
    /// Classifies an adapter description string for safe memory/queue tuning.
    pub fn from_adapter_name(name: &str) -> Self {
        let lower = name.to_ascii_lowercase();
        if lower.contains("nvidia") || lower.contains("geforce") || lower.contains("rtx") {
            Self::DedicatedNvidia
        } else if lower.contains("intel")
            || lower.contains("uhd")
            || lower.contains("iris")
            || lower.contains("hd graphics")
        {
            Self::IntegratedIntel
        } else if lower.contains("radeon rx") || lower.contains("radeon pro") {
            Self::DedicatedAmd
        } else if lower.contains("radeon") || lower.contains("amd") || lower.contains("vega") {
            Self::IntegratedAmd
        } else if lower.contains("microsoft basic") || lower.contains("swiftshader") {
            Self::Software
        } else {
            Self::Unknown
        }
    }

    pub fn is_integrated(self) -> bool {
        matches!(self, Self::IntegratedIntel | Self::IntegratedAmd)
    }
}

/// Tuned resource budget shared by decoder queues and frame pacing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeEngineConfig {
    pub preferred_backend: EngineBackend,
    pub gpu_class: GpuClass,
    pub prefer_hw_decode: bool,
    pub max_queued_frames: usize,
    pub max_queue_bytes: usize,
    pub pacing: FramePacingConfig,
}

impl NativeEngineConfig {
    /// Produces conservative, stutter-resistant limits balanced for a given GPU class.
    pub fn for_gpu(gpu_class: GpuClass, refresh_hz: u32) -> Self {
        if gpu_class.is_integrated() || matches!(gpu_class, GpuClass::Software) {
            Self {
                preferred_backend: EngineBackend::Webview2Html5,
                gpu_class,
                prefer_hw_decode: !matches!(gpu_class, GpuClass::Software),
                max_queued_frames: 4,
                max_queue_bytes: 32 * 1024 * 1024,
                pacing: FramePacingConfig::balanced_for_integrated_gpu(refresh_hz),
            }
        } else {
            Self {
                preferred_backend: EngineBackend::Webview2Html5,
                gpu_class,
                prefer_hw_decode: true,
                max_queued_frames: 6,
                max_queue_bytes: 96 * 1024 * 1024,
                pacing: FramePacingConfig::low_latency_dedicated_gpu(refresh_hz),
            }
        }
    }
}

impl Default for NativeEngineConfig {
    fn default() -> Self {
        Self::for_gpu(GpuClass::Unknown, 60)
    }
}

/// Parses `VJEXA_MEDIA_ENGINE` safely, defaulting to `Webview2Html5`.
pub fn parse_backend_flag(raw: Option<&str>) -> EngineBackend {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("native") | Some("native-ffmpeg-d3d11") | Some("d3d11") => {
            EngineBackend::NativeFfmpegD3d11
        }
        _ => EngineBackend::Webview2Html5,
    }
}

/// Backend status returned over Tauri IPC without claiming unverified GPU accel.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeEngineStatus {
    pub requested_backend: EngineBackend,
    pub active_backend: EngineBackend,
    pub native_ffmpeg_linked: bool,
    pub native_d3d11_active: bool,
    pub hardware_decode_verified: bool,
    pub fallback_reason: Option<String>,
    pub ffmpeg_probe: FfmpegHwProbe,
    pub config: NativeEngineConfig,
}

struct ManagerInner {
    config: NativeEngineConfig,
    ffmpeg_probe: FfmpegHwProbe,
    decoder: Option<DecoderWorker>,
    texture_pool: GpuTexturePool,
    output_surface: CompositorSurface,
}

/// Tauri-managed owner of the isolated native media engine state.
pub struct NativeEngineManager {
    inner: Mutex<ManagerInner>,
}

impl NativeEngineManager {
    pub fn from_env() -> Self {
        let env_val = std::env::var(MEDIA_ENGINE_ENV).ok();
        let mut config = NativeEngineConfig::default();
        config.preferred_backend = parse_backend_flag(env_val.as_deref());
        let max_vram = if config.gpu_class.is_integrated() {
            128 * 1024 * 1024
        } else {
            512 * 1024 * 1024
        };
        Self {
            inner: Mutex::new(ManagerInner {
                config,
                ffmpeg_probe: FfmpegHwProbe::default(),
                decoder: None,
                texture_pool: GpuTexturePool::new(max_vram),
                output_surface: CompositorSurface::new("output", 1920, 1080, 1.0, false),
            }),
        }
    }

    pub fn runtime_tools(&self) -> RuntimeToolPaths {
        discover_runtime_tools()
    }

    /// Keeps surface dimensions and GPU texture pool metadata aligned with EngineSnapshot
    /// without interrupting active playback or introducing a duplicate controller.
    pub fn sync_snapshot_state(&self, snap: &crate::playback::EngineSnapshot) {
        if let Ok(mut guard) = self.inner.lock() {
            let dpi = guard.output_surface.dpi_scale;
            guard
                .output_surface
                .update_geometry(snap.output_width, snap.output_height, dpi);
            guard.output_surface.cover_mode = snap.fit_mode == "cover";
            let active_ids: HashSet<String> = snap
                .layers
                .iter()
                .filter(|l| l.enabled)
                .map(|l| l.id.clone())
                .collect();
            guard.texture_pool.retain_layers(&active_ids);
        }
    }

    pub fn set_preferred_backend(
        &self,
        backend: EngineBackend,
    ) -> Result<NativeEngineStatus, String> {
        {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "Native engine lock poisoned".to_string())?;
            guard.config.preferred_backend = backend;
            if backend == EngineBackend::Webview2Html5 {
                if let Some(mut worker) = guard.decoder.take() {
                    worker.shutdown();
                }
            }
        }
        self.status(false)
    }

    pub fn set_ffmpeg_probe(&self, probe: FfmpegHwProbe) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        guard.ffmpeg_probe = probe;
        Ok(())
    }

    pub fn status(&self, refresh_probe: bool) -> Result<NativeEngineStatus, String> {
        if refresh_probe {
            let probe = probe_ffmpeg_hwaccels();
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "Native engine lock poisoned".to_string())?;
            guard.ffmpeg_probe = probe;
        }
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        let native_linked = false;
        let d3d11_active = is_native_d3d11_active();
        let (active_backend, fallback_reason) =
            if guard.config.preferred_backend == EngineBackend::NativeFfmpegD3d11
                && (!native_linked || !d3d11_active)
            {
                (
                    EngineBackend::Webview2Html5,
                    Some(
                        "Native FFmpeg/D3D11 backend is not linked; using WebView2 HTML5 fallback."
                            .to_string(),
                    ),
                )
            } else {
                (EngineBackend::Webview2Html5, None)
            };

        Ok(NativeEngineStatus {
            requested_backend: guard.config.preferred_backend,
            active_backend,
            native_ffmpeg_linked: native_linked,
            native_d3d11_active: d3d11_active,
            hardware_decode_verified: false,
            fallback_reason,
            ffmpeg_probe: guard.ffmpeg_probe.clone(),
            config: guard.config,
        })
    }

    /// Initializes the background decoder worker lazily when requested by native IPC.
    pub fn ensure_decoder_worker(&self) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if guard.decoder.is_none() {
            let max_frames = guard.config.max_queued_frames;
            let max_bytes = guard.config.max_queue_bytes;
            guard.decoder = Some(DecoderWorker::spawn(max_frames, max_bytes, 16));
        }
        Ok(())
    }

    /// Sends a control command (Open, Play, Pause, Seek, SetLoop, SetSpeed, Stop, Shutdown)
    /// to the dedicated native decoder worker without blocking the UI thread.
    pub fn control_playback(&self, cmd: DecoderCommand) -> Result<DecoderStatus, String> {
        if matches!(cmd, DecoderCommand::Open { .. }) {
            self.ensure_decoder_worker()?;
        }
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        let Some(worker) = guard.decoder.as_ref() else {
            return Ok(DecoderStatus::default());
        };
        worker.send(cmd).map_err(|e| e.to_string())?;
        Ok(worker.status())
    }

    /// Opens a media file on the dedicated FFmpeg decoder thread.
    pub fn open_media(
        &self,
        path: String,
        prefer_hw: Option<bool>,
        autoplay: bool,
        loop_enabled: bool,
    ) -> Result<DecoderStatus, String> {
        self.ensure_decoder_worker()?;
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        let hw = prefer_hw.unwrap_or(guard.config.prefer_hw_decode);
        let worker = guard
            .decoder
            .as_ref()
            .ok_or_else(|| "Decoder worker failed to initialize".to_string())?;
        worker
            .send(DecoderCommand::Open {
                path,
                prefer_hw: hw,
                autoplay,
                loop_enabled,
            })
            .map_err(|e| e.to_string())?;
        Ok(worker.status())
    }

    /// Returns the latest decoder worker state and bounded queue metrics.
    pub fn decoder_status(&self) -> Result<DecoderStatus, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        Ok(guard
            .decoder
            .as_ref()
            .map(DecoderWorker::status)
            .unwrap_or_default())
    }

    /// Stops any active native decode process cleanly and frees queued frames.
    pub fn stop_media(&self) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if let Some(mut worker) = guard.decoder.take() {
            worker.shutdown();
        }
        guard.texture_pool.clear();
        Ok(())
    }
}

impl Drop for NativeEngineManager {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut worker) = guard.decoder.take() {
                worker.shutdown();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gpu_vendor_classification_balances_integrated_and_dedicated() {
        assert_eq!(
            GpuClass::from_adapter_name("Intel(R) Iris(R) Xe Graphics"),
            GpuClass::IntegratedIntel
        );
        assert_eq!(
            GpuClass::from_adapter_name("AMD Radeon(TM) Graphics"),
            GpuClass::IntegratedAmd
        );
        assert_eq!(
            GpuClass::from_adapter_name("NVIDIA GeForce RTX 4060 Laptop GPU"),
            GpuClass::DedicatedNvidia
        );
        assert_eq!(
            GpuClass::from_adapter_name("AMD Radeon RX 7800 XT"),
            GpuClass::DedicatedAmd
        );

        let igpu = NativeEngineConfig::for_gpu(GpuClass::IntegratedIntel, 60);
        let dgpu = NativeEngineConfig::for_gpu(GpuClass::DedicatedNvidia, 144);
        assert!(igpu.max_queue_bytes < dgpu.max_queue_bytes);
        assert!(igpu.max_queued_frames <= dgpu.max_queued_frames);
    }

    #[test]
    fn backend_flag_defaults_safely_to_webview2() {
        assert_eq!(parse_backend_flag(None), EngineBackend::Webview2Html5);
        assert_eq!(parse_backend_flag(Some("unknown")), EngineBackend::Webview2Html5);
        assert_eq!(parse_backend_flag(Some("native")), EngineBackend::NativeFfmpegD3d11);
        assert_eq!(parse_backend_flag(Some("D3D11")), EngineBackend::NativeFfmpegD3d11);
    }

    #[test]
    fn manager_keeps_working_fallback_when_native_is_requested() {
        let mgr = NativeEngineManager::from_env();
        let st = mgr
            .set_preferred_backend(EngineBackend::NativeFfmpegD3d11)
            .expect("status failed");
        assert_eq!(st.requested_backend, EngineBackend::NativeFfmpegD3d11);
        assert_eq!(st.active_backend, EngineBackend::Webview2Html5);
        assert!(!st.hardware_decode_verified);
        assert!(st.fallback_reason.is_some());

        let reset = mgr
            .set_preferred_backend(EngineBackend::Webview2Html5)
            .expect("reset failed");
        assert_eq!(reset.active_backend, EngineBackend::Webview2Html5);
        assert!(reset.fallback_reason.is_none());
    }

    #[test]
    fn manager_handles_repeated_media_open_and_stop_cleanup() {
        let mgr = NativeEngineManager::from_env();
        let _ = mgr
            .open_media("/nonexistent/first.mp4".into(), Some(true), false, false)
            .expect("first open command should enqueue");
        let _ = mgr
            .open_media("/nonexistent/second.mp4".into(), Some(false), false, true)
            .expect("second open command should enqueue");
        mgr.stop_media().expect("stop_media should shut down cleanly");
        assert_eq!(
            mgr.decoder_status().expect("status").state,
            decoder::DecoderState::Idle
        );
    }
}

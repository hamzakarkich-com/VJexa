//! Isolated Native Media Engine backend foundation for VJexa (Windows).
//!
//! Preserves the existing WebView2/HTML5/Canvas2D engine as the active default
//! while exposing a clean Rust abstraction, GPU vendor tuning, bounded frame
//! queues, dedicated decoder worker management, and Direct3D 11 shader/renderer
//! seams behind the `VJEXA_MEDIA_ENGINE` environment variable.

pub mod audio_engine;
pub mod audio_pipeline;
pub mod bench_harness;
pub mod compositor;
pub mod d3d11_backend;
pub mod d3d11_renderer;
pub mod d3d11va_decoder;
pub mod decoder;
pub mod fft;
pub mod hap_decoder;
pub mod image_loader;
pub mod layer_pool;
pub mod native_audio_backend;
pub mod output_mapping;
pub mod queue;
pub mod runtime;
pub mod text_overlay_dwrite;
pub mod video_io;
pub mod visualizer_native;

use compositor::{CompositorSurface, GpuTexturePool};
use d3d11_backend::{
    CloseRequestedCallback, NativeD3d11Presenter, NativeRendererStatus,
    NativeVisualizerLayerState, PresenterCommand,
};
use d3d11_renderer::FramePacingConfig;
use decoder::{
    probe_ffmpeg_hwaccels_with_dir, DecoderCommand, DecoderStatus, DecoderWorker, FfmpegHwProbe,
};
use layer_pool::{MultiLayerPoolStatus, SourceDecoderPool};
use runtime::{discover_runtime_tools_with_dir, RuntimeToolPaths};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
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

/// User-selectable decode & render compute policy for the native engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum ComputeMode {
    /// Prefer hardware D3D11VA + DXGI GPU, automatically falling back to software/WARP.
    #[default]
    Auto,
    /// Strongly prefer hardware GPU decode & rendering (with honest error/fallback if unavailable).
    Gpu,
    /// Force CPU software FFmpeg decode & WARP software D3D11 rendering to eliminate GPU spikes.
    Cpu,
}

impl ComputeMode {
    pub fn prefer_hw_decode(self, gpu_class: GpuClass) -> bool {
        match self {
            Self::Cpu => false,
            Self::Gpu => true,
            Self::Auto => !matches!(gpu_class, GpuClass::Software),
        }
    }

    pub fn prefer_warp(self) -> bool {
        matches!(self, Self::Cpu)
    }
}

/// Tuned resource budget shared by decoder queues and frame pacing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeEngineConfig {
    pub preferred_backend: EngineBackend,
    pub compute_mode: ComputeMode,
    pub gpu_class: GpuClass,
    pub prefer_hw_decode: bool,
    pub max_queued_frames: usize,
    pub max_queue_bytes: usize,
    pub pacing: FramePacingConfig,
}

/// Returns the platform default backend: native D3D11 on Windows, WebView2 elsewhere.
pub const fn default_preferred_backend() -> EngineBackend {
    if cfg!(windows) {
        EngineBackend::NativeFfmpegD3d11
    } else {
        EngineBackend::Webview2Html5
    }
}

impl NativeEngineConfig {
    /// Produces conservative, stutter-resistant limits balanced for a given GPU class.
    pub fn for_gpu(gpu_class: GpuClass, refresh_hz: u32) -> Self {
        let preferred_backend = default_preferred_backend();
        if gpu_class.is_integrated() || matches!(gpu_class, GpuClass::Software) {
            Self {
                preferred_backend,
                compute_mode: ComputeMode::Auto,
                gpu_class,
                prefer_hw_decode: ComputeMode::Auto.prefer_hw_decode(gpu_class),
                max_queued_frames: 4,
                max_queue_bytes: 32 * 1024 * 1024,
                pacing: FramePacingConfig::balanced_for_integrated_gpu(refresh_hz),
            }
        } else {
            Self {
                preferred_backend,
                compute_mode: ComputeMode::Auto,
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

/// Parses `VJEXA_MEDIA_ENGINE` safely, defaulting to `NativeFfmpegD3d11` on Windows
/// and `Webview2Html5` elsewhere. Honors explicit `webview2` / `html5` opt-out.
pub fn parse_backend_flag(raw: Option<&str>) -> EngineBackend {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("native") | Some("native-ffmpeg-d3d11") | Some("d3d11") => {
            EngineBackend::NativeFfmpegD3d11
        }
        Some("webview2") | Some("webview2-html5") | Some("html5") | Some("browser") => {
            EngineBackend::Webview2Html5
        }
        _ => default_preferred_backend(),
    }
}

/// Honest runtime renderer backend classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum RendererBackend {
    NativeD3d11,
    #[default]
    Webview2,
}

/// Honest runtime video decoder backend classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum DecoderBackend {
    D3d11vaMfZeroCopy,
    FfmpegPipe,
    HapNative,
    #[default]
    Html5,
}

/// Computes an honest split renderer/decoder status snapshot without claiming
/// unverified hardware decode acceleration or C `libavcodec` linkage.
pub fn compute_backend_status(
    preferred_backend: EngineBackend,
    d3d11_status: &NativeRendererStatus,
    single_decoder_backend: Option<decoder::DecoderBackendKind>,
    single_decoder_active: bool,
    pool_active_decoders: usize,
) -> (
    EngineBackend,
    RendererBackend,
    DecoderBackend,
    bool,
    Option<String>,
) {
    let d3d11_active = d3d11_status.device_created && d3d11_status.swapchain_active;
    let renderer_backend = if d3d11_active {
        RendererBackend::NativeD3d11
    } else {
        RendererBackend::Webview2
    };
    let hw_verified = d3d11_status.hw_decode_verified;
    let decoder_backend = if d3d11_status.hw_active_sources > 0 && hw_verified {
        DecoderBackend::D3d11vaMfZeroCopy
    } else if single_decoder_backend == Some(decoder::DecoderBackendKind::NativeHapGpu)
        && single_decoder_active
    {
        DecoderBackend::HapNative
    } else if single_decoder_active || pool_active_decoders > 0 {
        DecoderBackend::FfmpegPipe
    } else {
        DecoderBackend::Html5
    };

    let (active_backend, fallback_reason) =
        if preferred_backend == EngineBackend::NativeFfmpegD3d11 {
            if d3d11_active {
                let reason = match decoder_backend {
                    DecoderBackend::D3d11vaMfZeroCopy => None,
                    DecoderBackend::HapNative => None,
                    DecoderBackend::FfmpegPipe => Some(
                        "Native D3D11 swapchain is active, decoding via FFmpeg subprocess pipe (C libav not linked)."
                            .to_string(),
                    ),
                    DecoderBackend::Html5 => Some(
                        "Native D3D11 swapchain is active; no native video decoder currently active."
                            .to_string(),
                    ),
                };
                (EngineBackend::NativeFfmpegD3d11, reason)
            } else {
                (
                    EngineBackend::Webview2Html5,
                    Some(
                        "Native D3D11 output window is not open; using WebView2 HTML5 fallback."
                            .to_string(),
                    ),
                )
            }
        } else {
            (EngineBackend::Webview2Html5, None)
        };

    (
        active_backend,
        renderer_backend,
        decoder_backend,
        hw_verified,
        fallback_reason,
    )
}

/// Backend status returned over Tauri IPC without claiming unverified GPU accel.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeEngineStatus {
    pub requested_backend: EngineBackend,
    pub active_backend: EngineBackend,
    #[serde(default)]
    pub renderer_backend: RendererBackend,
    #[serde(default)]
    pub decoder_backend: DecoderBackend,
    #[serde(default)]
    pub native_d3d11_compiled: bool,
    pub native_ffmpeg_linked: bool,
    pub native_d3d11_active: bool,
    pub hardware_decode_verified: bool,
    #[serde(default)]
    pub vram_used_bytes: usize,
    pub fallback_reason: Option<String>,
    pub ffmpeg_probe: FfmpegHwProbe,
    pub config: NativeEngineConfig,
}

struct ManagerInner {
    config: NativeEngineConfig,
    app_managed_dir: Option<PathBuf>,
    ffmpeg_probe: FfmpegHwProbe,
    decoder: Option<DecoderWorker>,
    layer_pool: SourceDecoderPool,
    presenter: Option<NativeD3d11Presenter>,
    on_output_closed: Option<CloseRequestedCallback>,
    texture_pool: GpuTexturePool,
    output_surface: CompositorSurface,
    external_io: video_io::ExternalVideoIoConfig,
    native_audio: native_audio_backend::NativeAudioController,
    native_audio_viz: audio_pipeline::NativeAudioVisualizerPipeline,
    d3d11va_pool: d3d11va_decoder::D3d11vaDecoderPool,
    native_text_specs: std::collections::HashMap<String, audio_pipeline::NativeTextOverlaySpec>,
    last_playing: bool,
    last_loop_enabled: bool,
    last_loop_mode: d3d11va_decoder::LoopMode,
    last_device_lost_recoveries: u32,
    last_speed: f64,
    last_master_volume: f32,
    last_master_mute: bool,
    last_blackout: Option<bool>,
    last_flash: Option<bool>,
    last_fit_cover: Option<bool>,
    last_output_mapping: output_mapping::OutputMappingConfig,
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
                app_managed_dir: None,
                ffmpeg_probe: FfmpegHwProbe::default(),
                decoder: None,
                layer_pool: SourceDecoderPool::for_gpu(config.gpu_class),
                presenter: None,
                on_output_closed: None,
                texture_pool: GpuTexturePool::new(max_vram),
                output_surface: CompositorSurface::new("output", 1920, 1080, 1.0, false),
                external_io: video_io::ExternalVideoIoConfig::default(),
                native_audio: native_audio_backend::NativeAudioController::new(),
                native_audio_viz: audio_pipeline::NativeAudioVisualizerPipeline::new(48_000, 1024),
                d3d11va_pool: d3d11va_decoder::D3d11vaDecoderPool::for_gpu(config.gpu_class),
                native_text_specs: std::collections::HashMap::new(),
                last_playing: false,
                last_loop_enabled: false,
                last_loop_mode: d3d11va_decoder::LoopMode::Forward,
                last_device_lost_recoveries: 0,
                last_speed: 1.0,
                last_master_volume: 100.0,
                last_master_mute: false,
                last_blackout: None,
                last_flash: None,
                last_fit_cover: None,
                last_output_mapping: output_mapping::OutputMappingConfig::default(),
            }),
        }
    }

    /// Registers a callback invoked when the native D3D11 output window is closed
    /// via `Esc`, `Alt+F4`, `WM_CLOSE`, or external window destruction.
    pub fn set_on_output_closed(&self, callback: CloseRequestedCallback) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.on_output_closed = Some(callback);
        }
    }

    pub fn set_app_managed_dir(&self, dir: PathBuf) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.app_managed_dir = Some(dir);
        }
    }

    pub fn app_managed_dir(&self) -> Option<PathBuf> {
        self.inner
            .lock()
            .ok()
            .and_then(|g| g.app_managed_dir.clone())
    }

    pub fn runtime_tools(&self) -> RuntimeToolPaths {
        let dir = self.app_managed_dir();
        discover_runtime_tools_with_dir(dir.as_deref())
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
            let cover = snap.fit_mode == "cover";
            let has_presenter = if let Some(presenter) = guard.presenter.as_ref() {
                if guard.last_blackout != Some(snap.blackout) {
                    let _ = presenter.send(PresenterCommand::SetBlackout(snap.blackout));
                }
                if guard.last_fit_cover != Some(cover) {
                    let _ = presenter.send(PresenterCommand::SetFitCover(cover));
                }
                true
            } else {
                false
            };
            if has_presenter {
                guard.last_blackout = Some(snap.blackout);
                guard.last_fit_cover = Some(cover);
            }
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
                guard.layer_pool.shutdown_all();
                if let Some(presenter) = guard.presenter.as_ref() {
                    let _ = presenter.send(PresenterCommand::SetLayerBindings(Vec::new()));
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
            let dir = self.app_managed_dir();
            let probe = probe_ffmpeg_hwaccels_with_dir(dir.as_deref());
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "Native engine lock poisoned".to_string())?;
            guard.ffmpeg_probe = probe;
        }
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        Self::sync_runtime_gpu_class(&mut guard);
        let native_linked = false;
        let native_d3d11_compiled = d3d11_backend::is_d3d11_backend_compiled();
        let d3d11_status = guard
            .presenter
            .as_ref()
            .map(NativeD3d11Presenter::status)
            .unwrap_or_default();
        let d3d11_active = d3d11_status.device_created && d3d11_status.swapchain_active;
        let (single_decoder_backend, single_decoder_active) = guard
            .decoder
            .as_ref()
            .map(|w| {
                let ds = w.status();
                let active = matches!(
                    ds.state,
                    decoder::DecoderState::Opening
                        | decoder::DecoderState::Playing
                        | decoder::DecoderState::Paused
                );
                (Some(ds.backend), active)
            })
            .unwrap_or((None, false));
        let pool_active_decoders = guard.layer_pool.active_decoder_count();
        let (
            active_backend,
            renderer_backend,
            decoder_backend,
            hardware_decode_verified,
            fallback_reason,
        ) = compute_backend_status(
            guard.config.preferred_backend,
            &d3d11_status,
            single_decoder_backend,
            single_decoder_active,
            pool_active_decoders,
        );

        Ok(NativeEngineStatus {
            requested_backend: guard.config.preferred_backend,
            active_backend,
            renderer_backend,
            decoder_backend,
            native_d3d11_compiled,
            native_ffmpeg_linked: native_linked,
            native_d3d11_active: d3d11_active,
            hardware_decode_verified,
            vram_used_bytes: d3d11_status.vram_used_bytes,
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
            let managed_dir = guard.app_managed_dir.clone();
            guard.decoder = Some(DecoderWorker::spawn_with_app_dir(
                max_frames,
                max_bytes,
                16,
                managed_dir,
            ));
        }
        if let (Some(worker), Some(presenter)) = (guard.decoder.as_ref(), guard.presenter.as_ref()) {
            let _ = presenter.send(PresenterCommand::SetFrameSource(Some(worker.frame_queue())));
        }
        Ok(())
    }

    /// Opens or repositions the native Direct3D 11 borderless output window (HWND).
    pub fn open_native_output(
        &self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        always_on_top: bool,
    ) -> Result<NativeRendererStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if guard.presenter.is_none() {
            let cb = guard.on_output_closed.clone();
            guard.presenter = Some(NativeD3d11Presenter::spawn_with_close_callback(cb));
        }
        let frame_src = guard.decoder.as_ref().map(DecoderWorker::frame_queue);
        let compute_mode = guard.config.compute_mode;
        let last_blackout = guard.last_blackout;
        let last_flash = guard.last_flash;
        let last_fit_cover = guard.last_fit_cover;
        let last_output_mapping = guard.last_output_mapping.clone();
        let last_loop_mode = guard.last_loop_mode;
        let external_io_cfg = guard.external_io.clone();
        let presenter = guard
            .presenter
            .as_ref()
            .ok_or_else(|| "D3D11 presenter failed to initialize".to_string())?;
        presenter.send(PresenterCommand::SetComputeMode(compute_mode))?;
        presenter.send(PresenterCommand::SetFrameSource(frame_src))?;
        let _ = presenter.send(PresenterCommand::SetLoopMode(last_loop_mode));
        if let Some(blackout) = last_blackout {
            let _ = presenter.send(PresenterCommand::SetBlackout(blackout));
        }
        if let Some(flash) = last_flash {
            let _ = presenter.send(PresenterCommand::SetFlash(flash));
        }
        if let Some(cover) = last_fit_cover {
            let _ = presenter.send(PresenterCommand::SetFitCover(cover));
        }
        let _ = presenter.send(PresenterCommand::SetOutputMapping(last_output_mapping));
        let _ = presenter.send(PresenterCommand::SetExternalVideoIo(external_io_cfg));
        presenter.send(PresenterCommand::OpenOutput {
            x,
            y,
            width,
            height,
            always_on_top,
        })?;
        Ok(presenter.status())
    }

    /// Updates `Auto / GPU / CPU` mode dynamically, notifying D3D11 and restarting any
    /// active FFmpeg decoder cleanly at the current position without zombie processes.
    pub fn set_compute_mode(&self, mode: ComputeMode) -> Result<NativeEngineConfig, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        guard.config.compute_mode = mode;
        guard.config.prefer_hw_decode = mode.prefer_hw_decode(guard.config.gpu_class);
        let hw = guard.config.prefer_hw_decode;

        let gpu_class = guard.config.gpu_class;
        if matches!(mode, ComputeMode::Cpu) {
            guard.d3d11va_pool.reconfigure_for_gpu(GpuClass::Software);
        } else {
            guard.d3d11va_pool.reconfigure_for_gpu(gpu_class);
        }

        if let Some(presenter) = guard.presenter.as_ref() {
            let _ = presenter.send(PresenterCommand::SetComputeMode(mode));
        }

        if let Some(worker) = guard.decoder.as_ref() {
            let ds = worker.status();
            if let Some(active_path) = ds.path {
                let is_playing = guard.last_playing;
                let loop_enabled = guard.last_loop_enabled;
                let _ = worker.send(DecoderCommand::Open {
                    path: active_path,
                    prefer_hw: hw,
                    autoplay: is_playing,
                    loop_enabled,
                    start_ms: ds.position_ms,
                });
            }
        }
        guard.layer_pool.reconfigure_hw_decode(hw);

        Ok(guard.config)
    }

    /// Closes the native Direct3D 11 output window and releases swapchain resources.
    pub fn close_native_output(&self) -> Result<NativeRendererStatus, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if let Some(presenter) = guard.presenter.as_ref() {
            presenter.send(PresenterCommand::CloseOutput)?;
            return Ok(presenter.status());
        }
        Ok(NativeRendererStatus {
            d3d11_compiled: d3d11_backend::is_d3d11_backend_compiled(),
            ..NativeRendererStatus::default()
        })
    }

    pub fn native_renderer_status(&self) -> Result<NativeRendererStatus, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        let mut st = if let Some(presenter) = guard.presenter.as_ref() {
            presenter.status()
        } else {
            NativeRendererStatus {
                d3d11_compiled: d3d11_backend::is_d3d11_backend_compiled(),
                ..NativeRendererStatus::default()
            }
        };
        if let Some(decoder) = guard.decoder.as_ref() {
            let ds = decoder.status();
            st.decoder_fps = ds.decoder_fps;
            if st.last_frame_format.is_none() {
                st.last_frame_format = ds.active_pixel_format;
            }
        }
        Ok(st)
    }

    pub fn sync_native_target_clock(
        &self,
        position_ms: u64,
        playing: bool,
        speed: f64,
    ) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        let safe_speed = d3d11va_decoder::clamp_playback_speed(speed);
        guard.last_playing = playing;
        guard.last_speed = safe_speed;
        if let Some(presenter) = guard.presenter.as_ref() {
            presenter.send(PresenterCommand::SetTargetClock {
                position_ms,
                playing,
                speed: safe_speed,
            })?;
        }
        Ok(())
    }

    /// Updates the active playback `LoopMode` (`Once`, `Forward`, `Reverse`, `Bounce`)
    /// and forwards it to the D3D11 presenter.
    pub fn set_native_loop_mode(&self, mode: d3d11va_decoder::LoopMode) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        guard.last_loop_mode = mode;
        guard.last_loop_enabled = !matches!(mode, d3d11va_decoder::LoopMode::Once);
        if let Some(presenter) = guard.presenter.as_ref() {
            presenter.send(PresenterCommand::SetLoopMode(mode))?;
        }
        Ok(())
    }

    fn apply_detected_gpu_class(guard: &mut ManagerInner, detected: GpuClass) {
        if detected == guard.config.gpu_class {
            return;
        }
        guard.config.gpu_class = detected;
        guard.config.prefer_hw_decode = guard.config.compute_mode.prefer_hw_decode(detected);
        guard.layer_pool.reconfigure_for_gpu(detected);
        let pool_gpu = if matches!(guard.config.compute_mode, ComputeMode::Cpu) {
            GpuClass::Software
        } else {
            detected
        };
        guard.d3d11va_pool.reconfigure_for_gpu(pool_gpu);
        let max_vram = match detected {
            GpuClass::DedicatedNvidia | GpuClass::DedicatedAmd => 1024 * 1024 * 1024,
            GpuClass::IntegratedIntel | GpuClass::IntegratedAmd => 384 * 1024 * 1024,
            GpuClass::Software => 192 * 1024 * 1024,
            GpuClass::Unknown => 512 * 1024 * 1024,
        };
        guard.texture_pool.set_max_vram_bytes(max_vram);
    }

    fn sync_runtime_gpu_class(guard: &mut ManagerInner) {
        let detected = guard
            .presenter
            .as_ref()
            .and_then(|p| p.status().gpu_class);
        if let Some(gpu_class) = detected {
            Self::apply_detected_gpu_class(guard, gpu_class);
        }
    }

    fn reconcile_d3d11va_device_loss(guard: &mut ManagerInner) {
        Self::sync_runtime_gpu_class(guard);
        if let Some(presenter) = guard.presenter.as_ref() {
            let rs = presenter.status();
            if rs.device_lost_recoveries > guard.last_device_lost_recoveries {
                guard.last_device_lost_recoveries = rs.device_lost_recoveries;
                guard.d3d11va_pool.record_device_lost();
                guard.layer_pool.clear_hw_failed();
            }
        }
    }

    pub fn set_native_blackout(&self, blackout: bool) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if guard.last_blackout == Some(blackout) {
            return Ok(());
        }
        guard.last_blackout = Some(blackout);
        if let Some(presenter) = guard.presenter.as_ref() {
            presenter.send(PresenterCommand::SetBlackout(blackout))?;
        }
        Ok(())
    }

    pub fn set_native_flash(&self, flash: bool) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if guard.last_flash == Some(flash) {
            return Ok(());
        }
        guard.last_flash = Some(flash);
        if let Some(presenter) = guard.presenter.as_ref() {
            presenter.send(PresenterCommand::SetFlash(flash))?;
        }
        Ok(())
    }

    pub fn set_native_fit_cover(&self, cover: bool) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if guard.last_fit_cover == Some(cover) {
            return Ok(());
        }
        guard.last_fit_cover = Some(cover);
        if let Some(presenter) = guard.presenter.as_ref() {
            presenter.send(PresenterCommand::SetFitCover(cover))?;
        }
        Ok(())
    }

    pub fn set_native_output_mapping(
        &self,
        mapping: output_mapping::OutputMappingConfig,
    ) -> Result<(), String> {
        let safe = mapping.sanitized();
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if guard.last_output_mapping == safe {
            return Ok(());
        }
        guard.last_output_mapping = safe.clone();
        if let Some(presenter) = guard.presenter.as_ref() {
            presenter.send(PresenterCommand::SetOutputMapping(safe))?;
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_native_effects(
        &self,
        opacity: f32,
        brightness: f32,
        contrast: f32,
        saturation: f32,
        invert: bool,
        mirror_x: bool,
        blend_mode: &str,
        hue_shift_rad: Option<f32>,
        vignette: Option<f32>,
        rgb_split: Option<f32>,
        offset_x: Option<f32>,
        offset_y: Option<f32>,
        scale_x: Option<f32>,
        scale_y: Option<f32>,
        rotation_rad: Option<f32>,
    ) -> Result<(), String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if let Some(presenter) = guard.presenter.as_ref() {
            let clamp_finite = |v: f32, min: f32, max: f32, fallback: f32| {
                if v.is_finite() {
                    v.clamp(min, max)
                } else {
                    fallback
                }
            };
            presenter.send(PresenterCommand::SetEffects {
                opacity: clamp_finite(opacity, 0.0, 1.0, 1.0),
                brightness: clamp_finite(brightness, 0.0, 4.0, 1.0),
                contrast: clamp_finite(contrast, 0.0, 4.0, 1.0),
                saturation: clamp_finite(saturation, 0.0, 4.0, 1.0),
                invert,
                hue_shift_rad: clamp_finite(
                    hue_shift_rad.unwrap_or(0.0),
                    -std::f32::consts::TAU,
                    std::f32::consts::TAU,
                    0.0,
                ),
                vignette: clamp_finite(vignette.unwrap_or(0.0), 0.0, 1.0, 0.0),
                rgb_split: clamp_finite(rgb_split.unwrap_or(0.0), 0.0, 0.05, 0.0),
                offset_x: clamp_finite(offset_x.unwrap_or(0.0), -4.0, 4.0, 0.0),
                offset_y: clamp_finite(offset_y.unwrap_or(0.0), -4.0, 4.0, 0.0),
                scale_x: clamp_finite(scale_x.unwrap_or(1.0), 0.1, 4.0, 1.0),
                scale_y: clamp_finite(scale_y.unwrap_or(1.0), 0.1, 4.0, 1.0),
                rotation_rad: clamp_finite(
                    rotation_rad.unwrap_or(0.0),
                    -std::f32::consts::TAU * 4.0,
                    std::f32::consts::TAU * 4.0,
                    0.0,
                ),
            })?;
            presenter.send(PresenterCommand::SetMirror(mirror_x))?;
            presenter.send(PresenterCommand::SetBlendMode(
                blend_mode.trim().to_ascii_lowercase(),
            ))?;
        }
        Ok(())
    }

    /// Re-initializes the probe cache and returns updated tool paths using `dir`.
    pub fn refresh_after_runtime_install(&self, dir: &Path) -> RuntimeToolPaths {
        let probe = probe_ffmpeg_hwaccels_with_dir(Some(dir));
        if let Ok(mut guard) = self.inner.lock() {
            guard.app_managed_dir = Some(dir.to_path_buf());
            guard.ffmpeg_probe = probe;
        }
        discover_runtime_tools_with_dir(Some(dir))
    }

    /// Sends a control command (Open, Play, Pause, Seek, SetLoop, SetSpeed, Stop, Shutdown)
    /// to the dedicated native decoder worker without blocking the UI thread.
    pub fn control_playback(&self, cmd: DecoderCommand) -> Result<DecoderStatus, String> {
        if matches!(cmd, DecoderCommand::Open { .. }) {
            self.ensure_decoder_worker()?;
        }
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        let presenter_cmd = match &cmd {
            DecoderCommand::Open {
                autoplay,
                loop_enabled,
                start_ms,
                ..
            } => {
                guard.last_playing = *autoplay;
                guard.last_loop_enabled = *loop_enabled;
                Some(PresenterCommand::ResetClock {
                    position_ms: *start_ms,
                    playing: *autoplay,
                    speed: guard.last_speed,
                })
            }
            DecoderCommand::SetLoop { enabled } => {
                guard.last_loop_enabled = *enabled;
                let mode = if *enabled {
                    d3d11va_decoder::LoopMode::Forward
                } else {
                    d3d11va_decoder::LoopMode::Once
                };
                guard.last_loop_mode = mode;
                Some(PresenterCommand::SetLoopMode(mode))
            }
            DecoderCommand::Play => {
                guard.last_playing = true;
                Some(PresenterCommand::SetPlaybackState {
                    playing: true,
                    speed: guard.last_speed,
                })
            }
            DecoderCommand::Pause => {
                guard.last_playing = false;
                Some(PresenterCommand::SetPlaybackState {
                    playing: false,
                    speed: guard.last_speed,
                })
            }
            DecoderCommand::SetSpeed { speed } => {
                guard.last_speed = d3d11va_decoder::clamp_playback_speed(*speed);
                Some(PresenterCommand::SetPlaybackState {
                    playing: guard.last_playing,
                    speed: guard.last_speed,
                })
            }
            DecoderCommand::Seek { position_ms } => Some(PresenterCommand::ResetClock {
                position_ms: *position_ms,
                playing: guard.last_playing,
                speed: guard.last_speed,
            }),
            DecoderCommand::Stop => {
                guard.last_playing = false;
                Some(PresenterCommand::ResetClock {
                    position_ms: 0,
                    playing: false,
                    speed: guard.last_speed,
                })
            }
            _ => None,
        };
        if let (Some(p_cmd), Some(presenter)) = (presenter_cmd, guard.presenter.as_ref()) {
            let _ = presenter.send(p_cmd);
        }
        let Some(worker) = guard.decoder.as_ref() else {
            return Ok(DecoderStatus::default());
        };
        worker.send(cmd).map_err(|e| e.to_string())?;
        Ok(worker.status())
    }

    /// Opens a media file on the dedicated FFmpeg decoder thread starting at `start_ms`.
    pub fn open_media(
        &self,
        path: String,
        prefer_hw: Option<bool>,
        autoplay: bool,
        loop_enabled: bool,
        start_ms: u64,
    ) -> Result<DecoderStatus, String> {
        self.ensure_decoder_worker()?;
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        guard.last_playing = autoplay;
        guard.last_loop_enabled = loop_enabled;
        let hw = prefer_hw.unwrap_or(guard.config.prefer_hw_decode);
        let speed = guard.last_speed;
        if let Some(presenter) = guard.presenter.as_ref() {
            let _ = presenter.send(PresenterCommand::ResetClock {
                position_ms: start_ms,
                playing: autoplay,
                speed,
            });
        }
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
                start_ms,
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
        guard.layer_pool.shutdown_all();
        guard.d3d11va_pool.release_all();
        guard.texture_pool.clear();
        guard.native_text_specs.clear();
        if let Some(presenter) = guard.presenter.as_ref() {
            let _ = presenter.send(PresenterCommand::SetLayerBindings(Vec::new()));
            let _ = presenter.send(PresenterCommand::SetVisualizerLayers(Vec::new()));
            let _ = presenter.send(PresenterCommand::SetTextLayers(Vec::new()));
        }
        Ok(())
    }

    /// Reconciles the deduplicated multi-layer decoder pool with an `EngineSnapshot`.
    /// Duplicate video layers sharing the same file reuse a single `DecoderWorker`.
    /// When the native D3D11 presenter is active and `NativeFfmpegD3d11` is selected,
    /// pushes the returned `Vec<NativeLayerBinding>` to the D3D11 render thread.
    pub fn sync_multi_layer_snapshot(
        &self,
        snap: &crate::playback::EngineSnapshot,
    ) -> Result<MultiLayerPoolStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        Self::reconcile_d3d11va_device_loss(&mut guard);
        let max_frames = guard.config.max_queued_frames;
        let max_bytes = guard.config.max_queue_bytes;
        let managed_dir = guard.app_managed_dir.clone();
        let prefer_hw = guard.config.prefer_hw_decode;
        let presenter_status = guard.presenter.as_ref().map(NativeD3d11Presenter::status);
        // Bug B fix: skip duplicate FFmpeg worker spawns only when d3d11va-mf is compiled
        // and actively eligible on a hardware GPU with NV12 SRV support.
        let hw_mf_eligible = cfg!(all(windows, feature = "d3d11va-mf"))
            && guard.config.preferred_backend == EngineBackend::NativeFfmpegD3d11
            && prefer_hw
            && presenter_status
                .as_ref()
                .map(|rs| rs.is_hardware_adapter && rs.nv12_srv_supported && rs.swapchain_active)
                .unwrap_or(false);
        guard.layer_pool.set_hw_mf_enabled(hw_mf_eligible);
        if let Some(rs) = presenter_status.as_ref() {
            for failed_path in &rs.hw_failed_paths {
                guard.layer_pool.mark_hw_failed(failed_path);
            }
        }
        let visualizer_shader_ready = guard.config.preferred_backend
            == EngineBackend::NativeFfmpegD3d11
            && presenter_status
                .as_ref()
                .map(|rs| rs.visualizer_shader_ready)
                .unwrap_or(false);
        let native_text_ready = guard.config.preferred_backend
            == EngineBackend::NativeFfmpegD3d11
            && presenter_status
                .as_ref()
                .map(|rs| rs.text_rasterizer_ready)
                .unwrap_or(false);
        let text_specs = guard.native_text_specs.clone();
        let (bindings, status) = guard.layer_pool.sync_snapshot_with_capabilities(
            snap,
            max_frames,
            max_bytes,
            managed_dir.as_ref(),
            prefer_hw,
            visualizer_shader_ready,
            native_text_ready,
            Some(&text_specs),
        );
        let cover = snap.fit_mode == "cover";
        let has_presenter = if let Some(presenter) = guard.presenter.as_ref() {
            if guard.last_blackout != Some(snap.blackout) {
                let _ = presenter.send(PresenterCommand::SetBlackout(snap.blackout));
            }
            if guard.last_fit_cover != Some(cover) {
                let _ = presenter.send(PresenterCommand::SetFitCover(cover));
            }
            if guard.config.preferred_backend == EngineBackend::NativeFfmpegD3d11 {
                let _ = presenter.send(PresenterCommand::SetLayerBindings(bindings));
            }
            true
        } else {
            false
        };
        if has_presenter {
            guard.last_blackout = Some(snap.blackout);
            guard.last_fit_cover = Some(cover);
        }
        Ok(status)
    }

    /// Pushes compact ~25–30 Hz visualizer frame updates directly to the D3D11 presenter
    /// thread without locking or reconciling the FFmpeg decoder pool.
    pub fn sync_native_visualizers(
        &self,
        layers: Vec<NativeVisualizerLayerState>,
    ) -> Result<bool, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if guard.config.preferred_backend != EngineBackend::NativeFfmpegD3d11 {
            return Ok(false);
        }
        let Some(presenter) = guard.presenter.as_ref() else {
            return Ok(false);
        };
        if !presenter.status().visualizer_shader_ready {
            return Ok(false);
        }
        presenter.send(PresenterCommand::SetVisualizerLayers(layers))?;
        Ok(true)
    }

    /// Updates declarative text overlay specs and pushes eligible layers to the
    /// DirectWrite/Direct2D LRU GPU cache on the D3D11 presenter thread.
    /// Returns `Ok(false)` when DirectWrite is disabled or unavailable so the
    /// caller keeps WebView2 overlay fallback active.
    pub fn sync_native_text_layers(
        &self,
        layers: Vec<text_overlay_dwrite::NativeTextOverlayLayer>,
    ) -> Result<bool, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        guard.native_text_specs = layers
            .iter()
            .map(|l| (l.layer_id.clone(), l.spec.clone()))
            .collect();
        if guard.config.preferred_backend != EngineBackend::NativeFfmpegD3d11 {
            return Ok(false);
        }
        let Some(presenter) = guard.presenter.as_ref() else {
            return Ok(false);
        };
        if !presenter.status().text_rasterizer_ready {
            return Ok(false);
        }
        presenter.send(PresenterCommand::SetTextLayers(layers))?;
        Ok(true)
    }

    /// Returns the latest status snapshot for the multi-layer native decoder pool.
    pub fn multi_layer_status(&self) -> Result<MultiLayerPoolStatus, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        Ok(guard.layer_pool.status())
    }

    /// Shuts down all pooled multi-layer decoders without disturbing the presenter
    /// or independently managed visualizer/text overlay layers.
    pub fn stop_multi_layer_pool(&self) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        guard.layer_pool.shutdown_all();
        guard.d3d11va_pool.release_all();
        if let Some(presenter) = guard.presenter.as_ref() {
            let _ = presenter.send(PresenterCommand::SetLayerBindings(Vec::new()));
        }
        Ok(())
    }

    /// Returns honest status of optional Spout2 / NDI external video I/O senders.
    pub fn external_video_io_status(&self) -> Result<video_io::ExternalVideoIoStatus, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        let runtime = guard
            .presenter
            .as_ref()
            .map(|p| {
                let s = p.status();
                video_io::ExternalVideoIoRuntimeState {
                    spout_active: s.spout_active,
                    spout_error: s.spout_error,
                    ndi_active: s.ndi_active,
                    ndi_error: s.ndi_error,
                }
            })
            .unwrap_or_default();
        Ok(video_io::query_external_io_status_with_runtime(
            &guard.external_io,
            &runtime,
        ))
    }

    /// Updates sanitized Spout2 / NDI sender preferences and returns honest status.
    pub fn set_external_video_io_config(
        &self,
        cfg: video_io::ExternalVideoIoConfig,
    ) -> Result<video_io::ExternalVideoIoStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        guard.external_io = video_io::ExternalVideoIoConfig {
            spout_sender_enabled: cfg.spout_sender_enabled,
            spout_sender_name: video_io::sanitize_sender_name(
                &cfg.spout_sender_name,
                "VJexa Output",
            ),
            ndi_sender_enabled: cfg.ndi_sender_enabled,
            ndi_sender_name: video_io::sanitize_sender_name(&cfg.ndi_sender_name, "VJexa Output"),
        };
        let runtime = if let Some(presenter) = guard.presenter.as_ref() {
            let _ = presenter.send(PresenterCommand::SetExternalVideoIo(guard.external_io.clone()));
            let s = presenter.status();
            video_io::ExternalVideoIoRuntimeState {
                spout_active: s.spout_active,
                spout_error: s.spout_error,
                ndi_active: s.ndi_active,
                ndi_error: s.ndi_error,
            }
        } else {
            video_io::ExternalVideoIoRuntimeState::default()
        };
        Ok(video_io::query_external_io_status_with_runtime(
            &guard.external_io,
            &runtime,
        ))
    }

    /// Returns honest status of the optional native WASAPI audio engine.
    pub fn native_audio_status(&self) -> Result<native_audio_backend::NativeAudioStatus, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        Ok(guard.native_audio.status())
    }

    /// Opens an audio track on the optional native WASAPI engine (honest Err when feature disabled).
    pub fn native_audio_open(
        &self,
        path: &str,
        autoplay: bool,
        loop_enabled: bool,
        start_ms: u64,
    ) -> Result<native_audio_backend::NativeAudioStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        guard
            .native_audio
            .open_track(path, autoplay, loop_enabled, start_ms)
    }

    /// Applies transport or mix updates to the native audio controller.
    #[allow(clippy::too_many_arguments)]
    pub fn native_audio_control(
        &self,
        playing: Option<bool>,
        loop_enabled: Option<bool>,
        seek_ms: Option<u64>,
        layer_volume: Option<f32>,
        layer_mute: Option<bool>,
        master_volume: Option<f32>,
        master_mute: Option<bool>,
        blackout: Option<bool>,
    ) -> Result<native_audio_backend::NativeAudioStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        if let Some(p) = playing {
            if p {
                guard.native_audio.play();
            } else {
                guard.native_audio.pause();
            }
        }
        if let Some(l) = loop_enabled {
            guard.native_audio.set_loop(l);
        }
        if let Some(ms) = seek_ms {
            guard.native_audio.seek(ms);
        }
        if let Some(mv) = master_volume {
            if mv.is_finite() {
                guard.last_master_volume = mv.clamp(0.0, 100.0);
            }
        }
        if let Some(mm) = master_mute {
            guard.last_master_mute = mm;
        }
        let cur = guard.native_audio.status();
        guard.native_audio.set_mix_state(
            layer_volume.unwrap_or(cur.volume),
            layer_mute.unwrap_or(cur.mute),
            guard.last_master_volume,
            guard.last_master_mute,
            blackout.unwrap_or(cur.blackout),
        );
        Ok(guard.native_audio.status())
    }

    /// Stops any active native audio playback cleanly and returns honest status.
    pub fn native_audio_stop(&self) -> Result<native_audio_backend::NativeAudioStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        guard.native_audio.stop();
        Ok(guard.native_audio.status())
    }

    /// Samples the latest compact FFT visualizer frame from the active native audio
    /// controller's lock-free analysis ring buffer (zero-alloc in steady state).
    pub fn native_audio_visualizer_frame(
        &self,
    ) -> Result<visualizer_native::VisualizerSyncFrame, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        let ManagerInner {
            native_audio,
            native_audio_viz,
            ..
        } = &mut *guard;
        Ok(native_audio.sample_visualizer_frame(native_audio_viz))
    }

    /// Returns honest pool budget and compilation status for zero-copy D3D11VA hardware decode.
    pub fn d3d11va_pool_status(&self) -> Result<d3d11va_decoder::D3d11vaPoolStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Native engine lock poisoned".to_string())?;
        Self::reconcile_d3d11va_device_loss(&mut guard);
        Ok(guard.d3d11va_pool.status())
    }

    /// Returns honest readiness status for native DirectWrite text rasterization.
    pub fn text_rasterizer_status(&self) -> text_overlay_dwrite::TextRasterizerStatus {
        let mut status = text_overlay_dwrite::TextRasterizerStatus::default();
        if status.compiled_with_directwrite {
            if let Ok(guard) = self.inner.lock() {
                if let Some(presenter) = guard.presenter.as_ref() {
                    let rs = presenter.status();
                    if rs.device_created {
                        status.available = rs.text_rasterizer_ready;
                        if !rs.text_rasterizer_ready {
                            status.reason = rs.text_error.or_else(|| {
                                Some("DirectWrite text rasterizer failed to initialize on D3D11 device; falling back to WebView2 overlay.".to_string())
                            });
                        }
                    }
                }
            }
        }
        status
    }

    /// Returns whether the optional HAP codec feature flag is compiled into this build.
    pub const fn hap_codec_compiled() -> bool {
        cfg!(feature = "hap")
    }
}

impl Drop for NativeEngineManager {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.native_audio.stop();
            guard.d3d11va_pool.release_all();
            if let Some(mut presenter) = guard.presenter.take() {
                presenter.shutdown();
            }
            if let Some(mut worker) = guard.decoder.take() {
                worker.shutdown();
            }
            guard.layer_pool.shutdown_all();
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
    fn backend_flag_defaults_to_native_on_windows_and_honors_overrides() {
        assert_eq!(parse_backend_flag(None), default_preferred_backend());
        assert_eq!(parse_backend_flag(Some("unknown")), default_preferred_backend());
        assert_eq!(parse_backend_flag(Some("native")), EngineBackend::NativeFfmpegD3d11);
        assert_eq!(parse_backend_flag(Some("D3D11")), EngineBackend::NativeFfmpegD3d11);
        assert_eq!(parse_backend_flag(Some("webview2")), EngineBackend::Webview2Html5);
        assert_eq!(parse_backend_flag(Some("HTML5")), EngineBackend::Webview2Html5);
        #[cfg(windows)]
        assert_eq!(default_preferred_backend(), EngineBackend::NativeFfmpegD3d11);
        #[cfg(not(windows))]
        assert_eq!(default_preferred_backend(), EngineBackend::Webview2Html5);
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
            .open_media("/nonexistent/first.mp4".into(), Some(true), false, false, 0)
            .expect("first open command should enqueue");
        let _ = mgr
            .open_media("/nonexistent/second.mp4".into(), Some(false), false, true, 5000)
            .expect("second open command should enqueue");
        mgr.stop_media().expect("stop_media should shut down cleanly");
        assert_eq!(
            mgr.decoder_status().expect("status").state,
            decoder::DecoderState::Idle
        );
    }

    #[test]
    fn compute_mode_maps_hw_decode_and_warp_correctly() {
        assert!(ComputeMode::Auto.prefer_hw_decode(GpuClass::DedicatedNvidia));
        assert!(ComputeMode::Auto.prefer_hw_decode(GpuClass::IntegratedIntel));
        assert!(!ComputeMode::Auto.prefer_hw_decode(GpuClass::Software));
        assert!(!ComputeMode::Auto.prefer_warp());

        assert!(ComputeMode::Gpu.prefer_hw_decode(GpuClass::Software));
        assert!(!ComputeMode::Gpu.prefer_warp());

        assert!(!ComputeMode::Cpu.prefer_hw_decode(GpuClass::DedicatedNvidia));
        assert!(!ComputeMode::Cpu.prefer_hw_decode(GpuClass::IntegratedIntel));
        assert!(ComputeMode::Cpu.prefer_warp());
    }

    #[test]
    fn manager_syncs_and_cleans_up_multi_layer_decoder_pool() {
        let mgr = NativeEngineManager::from_env();
        let snap = crate::playback::EngineSnapshot {
            layers: vec![
                crate::playback::NativeLayerState {
                    id: "l1".into(),
                    name: "Layer 1".into(),
                    media_type: "video".into(),
                    path: "/nonexistent/shared.mp4".into(),
                    z_index: 1,
                    enabled: true,
                    playing: true,
                    opacity: 100.0,
                    fade_factor: 1.0,
                    blend_mode: "normal".into(),
                    volume: 100.0,
                    mute: false,
                    loop_enabled: true,
                    ..crate::playback::NativeLayerState::default()
                },
                crate::playback::NativeLayerState {
                    id: "l2".into(),
                    name: "Layer 2".into(),
                    media_type: "video".into(),
                    path: "/nonexistent/shared.mp4".into(),
                    z_index: 2,
                    enabled: true,
                    playing: true,
                    opacity: 80.0,
                    fade_factor: 1.0,
                    blend_mode: "screen".into(),
                    volume: 100.0,
                    mute: false,
                    loop_enabled: true,
                    ..crate::playback::NativeLayerState::default()
                },
            ],
            blackout: false,
            master_opacity: 100.0,
            master_volume: 100.0,
            master_mute: false,
            output_width: 1920,
            output_height: 1080,
            fit_mode: "contain".into(),
        };

        let st = mgr
            .sync_multi_layer_snapshot(&snap)
            .expect("multi-layer sync failed");
        assert_eq!(st.active_decoders, 1);
        assert_eq!(st.active_video_layers, 2);
        assert_eq!(st.deduplicated_layers, 1);

        mgr.stop_multi_layer_pool()
            .expect("stop_multi_layer_pool failed");
        assert_eq!(
            mgr.multi_layer_status()
                .expect("multi_layer_status failed")
                .active_decoders,
            0
        );
    }

    #[test]
    fn compute_backend_status_reports_honest_split_and_propagates_gpu_class() {
        let mut rs = NativeRendererStatus {
            d3d11_compiled: true,
            device_created: true,
            swapchain_active: true,
            hw_decode_verified: false,
            hw_active_sources: 0,
            ..NativeRendererStatus::default()
        };

        // Active D3D11 + FFmpeg pipe -> NativeD3d11 renderer, FfmpegPipe decoder, hw_verified = false.
        let (active, renderer, decoder, hw_v, reason) = compute_backend_status(
            EngineBackend::NativeFfmpegD3d11,
            &rs,
            None,
            false,
            2,
        );
        assert_eq!(active, EngineBackend::NativeFfmpegD3d11);
        assert_eq!(renderer, RendererBackend::NativeD3d11);
        assert_eq!(decoder, DecoderBackend::FfmpegPipe);
        assert!(!hw_v);
        assert!(reason.is_some());

        // Verified d3d11va-mf session -> D3d11vaMfZeroCopy decoder, hw_verified = true, no fallback reason.
        rs.hw_decode_verified = true;
        rs.hw_active_sources = 1;
        let (active2, renderer2, decoder2, hw_v2, reason2) = compute_backend_status(
            EngineBackend::NativeFfmpegD3d11,
            &rs,
            None,
            false,
            0,
        );
        assert_eq!(active2, EngineBackend::NativeFfmpegD3d11);
        assert_eq!(renderer2, RendererBackend::NativeD3d11);
        assert_eq!(decoder2, DecoderBackend::D3d11vaMfZeroCopy);
        assert!(hw_v2);
        assert!(reason2.is_none());

        // GPU class propagation updates config, layer_pool, d3d11va_pool, and texture_pool budgets.
        let mgr = NativeEngineManager::from_env();
        {
            let mut guard = mgr.inner.lock().expect("lock");
            NativeEngineManager::apply_detected_gpu_class(&mut guard, GpuClass::DedicatedNvidia);
            assert_eq!(guard.config.gpu_class, GpuClass::DedicatedNvidia);
            assert_eq!(guard.layer_pool.max_decoders(), 8);
            assert_eq!(guard.texture_pool.max_vram_bytes(), 1024 * 1024 * 1024);

            NativeEngineManager::apply_detected_gpu_class(&mut guard, GpuClass::Software);
            assert_eq!(guard.config.gpu_class, GpuClass::Software);
            assert!(!guard.config.prefer_hw_decode);
            assert_eq!(guard.layer_pool.max_decoders(), 2);
            assert_eq!(guard.texture_pool.max_vram_bytes(), 192 * 1024 * 1024);
        }
    }
}

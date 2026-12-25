//! Zero-copy D3D11VA hardware video decode seam (Windows Media Foundation).
//!
//! Enforces per-`GpuClass` VRAM and concurrent hardware decoder budgets,
//! frame-accurate loop/reverse/bounce position math, BPM-quantized clip
//! trigger alignment, and clean fallback to the existing `ffmpeg.exe` pipe
//! when hardware decode is unavailable, hits budget limits, or loses device.
//!
//! The live Windows Media Foundation backend compiles behind
//! `--features d3d11va-mf` so default CI builds stay green until validated
//! on Windows CI + GPU hardware.

use super::GpuClass;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// GPU surface format emitted by a D3D11VA hardware decoder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum D3d11vaSurfaceFormat {
    Nv12,
    P010,
    Bgra8,
}

/// Playback loop behavior for frame-accurate timeline stepping.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoopMode {
    Once,
    #[default]
    Forward,
    Reverse,
    Bounce,
}

/// Conservative per-`GpuClass` hardware decoder and VRAM pool budget.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HwDecodeBudget {
    pub max_concurrent_sessions: usize,
    pub max_4k_sessions: usize,
    pub max_surface_vram_mb: u64,
    pub allow_p010: bool,
}

impl HwDecodeBudget {
    pub fn for_gpu(gpu_class: GpuClass) -> Self {
        match gpu_class {
            GpuClass::DedicatedNvidia | GpuClass::DedicatedAmd => Self {
                max_concurrent_sessions: 8,
                max_4k_sessions: 4,
                max_surface_vram_mb: 1024,
                allow_p010: true,
            },
            GpuClass::IntegratedIntel | GpuClass::IntegratedAmd => Self {
                max_concurrent_sessions: 4,
                max_4k_sessions: 1,
                max_surface_vram_mb: 384,
                allow_p010: false,
            },
            GpuClass::Software => Self {
                max_concurrent_sessions: 0,
                max_4k_sessions: 0,
                max_surface_vram_mb: 0,
                allow_p010: false,
            },
            GpuClass::Unknown => Self {
                max_concurrent_sessions: 4,
                max_4k_sessions: 1,
                max_surface_vram_mb: 512,
                allow_p010: false,
            },
        }
    }
}

/// Reason why a layer fell back from zero-copy D3D11VA to the FFmpeg pipe.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HwFallbackReason {
    FeatureDisabled,
    NonWindowsTarget,
    SoftwareGpuSelected,
    SessionBudgetExceeded,
    FourKBudgetExceeded,
    VramBudgetExceeded,
    DeviceLost,
    DecoderInitFailed,
}

/// Runtime status snapshot for the D3D11VA decoder pool.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct D3d11vaPoolStatus {
    pub compiled: bool,
    pub budget: HwDecodeBudget,
    pub active_sessions: usize,
    pub active_4k_sessions: usize,
    pub estimated_vram_mb: u64,
}

/// Tracks active zero-copy hardware decode reservations against GPU budgets.
#[derive(Debug)]
pub struct D3d11vaDecoderPool {
    budget: HwDecodeBudget,
    active_ids: HashSet<String>,
    active_4k_ids: HashSet<String>,
    estimated_vram_bytes: u64,
}

impl D3d11vaDecoderPool {
    pub fn for_gpu(gpu_class: GpuClass) -> Self {
        Self {
            budget: HwDecodeBudget::for_gpu(gpu_class),
            active_ids: HashSet::new(),
            active_4k_ids: HashSet::new(),
            estimated_vram_bytes: 0,
        }
    }

    /// Estimates NV12/P010/BGRA surface ring VRAM for a single decode session.
    pub fn estimate_session_vram_bytes(
        width: u32,
        height: u32,
        format: D3d11vaSurfaceFormat,
        surface_count: u32,
    ) -> u64 {
        let pixels = u64::from(width.max(1)) * u64::from(height.max(1));
        let bytes_per_frame = match format {
            D3d11vaSurfaceFormat::Nv12 => pixels * 3 / 2,
            D3d11vaSurfaceFormat::P010 => pixels * 3,
            D3d11vaSurfaceFormat::Bgra8 => pixels * 4,
        };
        bytes_per_frame.saturating_mul(u64::from(surface_count.max(1)))
    }

    /// Checks whether a layer can acquire a hardware D3D11VA slot.
    /// Returns `Ok(())` when reserved, or `Err(HwFallbackReason)` instructing
    /// the caller to fall back cleanly to the FFmpeg subprocess pipe.
    pub fn try_reserve(
        &mut self,
        layer_id: &str,
        width: u32,
        height: u32,
        format: D3d11vaSurfaceFormat,
        surface_count: u32,
    ) -> Result<(), HwFallbackReason> {
        if self.active_ids.contains(layer_id) {
            return Ok(());
        }
        if !is_d3d11va_mf_compiled() {
            return Err(if cfg!(windows) {
                HwFallbackReason::FeatureDisabled
            } else {
                HwFallbackReason::NonWindowsTarget
            });
        }
        if self.budget.max_concurrent_sessions == 0 {
            return Err(HwFallbackReason::SoftwareGpuSelected);
        }
        if self.active_ids.len() >= self.budget.max_concurrent_sessions {
            return Err(HwFallbackReason::SessionBudgetExceeded);
        }
        let is_4k = u64::from(width) * u64::from(height) >= 3840 * 2160;
        if is_4k && self.active_4k_ids.len() >= self.budget.max_4k_sessions {
            return Err(HwFallbackReason::FourKBudgetExceeded);
        }
        let add_bytes = Self::estimate_session_vram_bytes(width, height, format, surface_count);
        let cap_bytes = self.budget.max_surface_vram_mb.saturating_mul(1024 * 1024);
        if self.estimated_vram_bytes.saturating_add(add_bytes) > cap_bytes {
            return Err(HwFallbackReason::VramBudgetExceeded);
        }
        self.active_ids.insert(layer_id.to_string());
        if is_4k {
            self.active_4k_ids.insert(layer_id.to_string());
        }
        self.estimated_vram_bytes = self.estimated_vram_bytes.saturating_add(add_bytes);
        Ok(())
    }

    /// Releases all reservations (e.g., on shutdown or `DXGI_ERROR_DEVICE_REMOVED`).
    pub fn release_all(&mut self) {
        self.active_ids.clear();
        self.active_4k_ids.clear();
        self.estimated_vram_bytes = 0;
    }

    pub fn status(&self) -> D3d11vaPoolStatus {
        D3d11vaPoolStatus {
            compiled: is_d3d11va_mf_compiled(),
            budget: self.budget,
            active_sessions: self.active_ids.len(),
            active_4k_sessions: self.active_4k_ids.len(),
            estimated_vram_mb: self.estimated_vram_bytes / (1024 * 1024),
        }
    }
}

/// Returns `true` only on Windows builds compiled with `--features d3d11va-mf`.
pub const fn is_d3d11va_mf_compiled() -> bool {
    cfg!(all(windows, feature = "d3d11va-mf"))
}

/// Clamps playback speed into VJexa's safe continuous range `[0.1..4.0]`.
pub fn clamp_playback_speed(speed: f64) -> f64 {
    if !speed.is_finite() {
        1.0
    } else {
        speed.abs().clamp(0.1, 4.0)
    }
}

/// Resolves the target frame index for frame-accurate scrubbing and looping.
pub fn resolve_loop_frame_index(frame_count: u64, raw_step: i64, mode: LoopMode) -> u64 {
    if frame_count <= 1 {
        return 0;
    }
    let len = frame_count as i64;
    match mode {
        LoopMode::Once => raw_step.clamp(0, len - 1) as u64,
        LoopMode::Forward => raw_step.rem_euclid(len) as u64,
        LoopMode::Reverse => {
            let fwd = raw_step.rem_euclid(len);
            (len - 1 - fwd) as u64
        }
        LoopMode::Bounce => {
            let period = (len - 1) * 2;
            let phase = raw_step.rem_euclid(period);
            if phase < len {
                phase as u64
            } else {
                (period - phase) as u64
            }
        }
    }
}

/// Computes the delay in milliseconds until the next BPM-quantized beat boundary.
/// `beat_subdivision` is beats per trigger (e.g., `1.0` = quarter note, `4.0` = bar).
pub fn compute_bpm_trigger_delay_ms(
    elapsed_ms: f64,
    bpm: f64,
    beat_subdivision: f64,
) -> f64 {
    if !elapsed_ms.is_finite() || !bpm.is_finite() || !beat_subdivision.is_finite() {
        return 0.0;
    }
    let safe_bpm = bpm.clamp(30.0, 300.0);
    let safe_sub = beat_subdivision.clamp(0.25, 16.0);
    let interval_ms = (60_000.0 / safe_bpm) * safe_sub;
    let rem = elapsed_ms.max(0.0) % interval_ms;
    if rem <= 0.5 {
        0.0
    } else {
        interval_ms - rem
    }
}

#[cfg(all(windows, feature = "d3d11va-mf"))]
pub mod mf_win {
    //! Placeholder module for Media Foundation `IMFDXGIDeviceManager` +
    //! `IMFSourceReader` activation once Windows CI validates the `d3d11va-mf`
    //! feature and `windows` MediaFoundation feature flags.

    use super::HwFallbackReason;

    pub fn try_activate_hw_reader() -> Result<(), HwFallbackReason> {
        Err(HwFallbackReason::DecoderInitFailed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gpu_budgets_scale_conservatively_across_gpu_classes() {
        let nvidia = HwDecodeBudget::for_gpu(GpuClass::DedicatedNvidia);
        let intel = HwDecodeBudget::for_gpu(GpuClass::IntegratedIntel);
        let warp = HwDecodeBudget::for_gpu(GpuClass::Software);
        assert!(nvidia.max_concurrent_sessions > intel.max_concurrent_sessions);
        assert!(nvidia.max_4k_sessions > intel.max_4k_sessions);
        assert!(nvidia.max_surface_vram_mb > intel.max_surface_vram_mb);
        assert_eq!(warp.max_concurrent_sessions, 0);
    }

    #[test]
    fn vram_estimation_matches_surface_formats() {
        let nv12 = D3d11vaDecoderPool::estimate_session_vram_bytes(
            1920,
            1080,
            D3d11vaSurfaceFormat::Nv12,
            4,
        );
        let bgra = D3d11vaDecoderPool::estimate_session_vram_bytes(
            1920,
            1080,
            D3d11vaSurfaceFormat::Bgra8,
            4,
        );
        assert!(nv12 < bgra);
        assert_eq!(nv12, 1920 * 1080 * 3 / 2 * 4);
    }

    #[test]
    fn loop_modes_and_bpm_quantization_handle_edge_cases() {
        assert_eq!(resolve_loop_frame_index(4, 0, LoopMode::Bounce), 0);
        assert_eq!(resolve_loop_frame_index(4, 3, LoopMode::Bounce), 3);
        assert_eq!(resolve_loop_frame_index(4, 4, LoopMode::Bounce), 2);
        assert_eq!(resolve_loop_frame_index(4, 5, LoopMode::Bounce), 1);
        assert_eq!(resolve_loop_frame_index(4, 6, LoopMode::Bounce), 0);

        assert_eq!(resolve_loop_frame_index(5, 0, LoopMode::Reverse), 4);
        assert_eq!(resolve_loop_frame_index(5, 1, LoopMode::Reverse), 3);
        assert_eq!(resolve_loop_frame_index(5, 9, LoopMode::Once), 4);
        assert_eq!(resolve_loop_frame_index(5, -2, LoopMode::Once), 0);
        assert_eq!(resolve_loop_frame_index(5, -1, LoopMode::Forward), 4);

        // At 120 BPM, 1 beat = 500 ms.
        assert!((compute_bpm_trigger_delay_ms(200.0, 120.0, 1.0) - 300.0).abs() < 1e-6);
        assert_eq!(compute_bpm_trigger_delay_ms(500.0, 120.0, 1.0), 0.0);
        assert_eq!(compute_bpm_trigger_delay_ms(f64::NAN, 120.0, 1.0), 0.0);
    }

    #[test]
    fn pool_reports_honest_fallback_when_feature_disabled() {
        let mut pool = D3d11vaDecoderPool::for_gpu(GpuClass::DedicatedNvidia);
        let res = pool.try_reserve("layer-1", 1920, 1080, D3d11vaSurfaceFormat::Nv12, 4);
        if !is_d3d11va_mf_compiled() {
            assert!(res.is_err());
            assert_eq!(pool.status().active_sessions, 0);
        }
        pool.release_all();
        assert_eq!(pool.status().estimated_vram_mb, 0);
    }
}

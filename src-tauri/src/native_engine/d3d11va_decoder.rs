//! Zero-copy D3D11VA hardware video decode backend (Windows Media Foundation).
//!
//! Enforces per-`GpuClass` VRAM, concurrent session, 4K, and P010 budgets,
//! frame-accurate loop/reverse/bounce position math, BPM-quantized clip
//! trigger alignment, and transparent fallback to the existing `ffmpeg.exe` pipe
//! when hardware decode is unavailable, hits budget limits, or loses device.
//!
//! The live Windows Media Foundation backend (`IMFDXGIDeviceManager` +
//! `IMFSourceReader`) compiles behind `--features d3d11va-mf` so default CI
//! builds stay green and unaffected (`available = false`) until validated on
//! Windows CI + GPU hardware.

use super::GpuClass;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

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
    UnsupportedFormat,
    DeviceLost,
    DecoderInitFailed,
}

/// Per-session metadata tracked for accurate individual/pool-wide release.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ReservedSession {
    is_4k: bool,
    vram_bytes: u64,
    format: D3d11vaSurfaceFormat,
}

/// Runtime status snapshot for the D3D11VA decoder pool.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct D3d11vaPoolStatus {
    pub compiled: bool,
    #[serde(default)]
    pub available: bool,
    pub budget: HwDecodeBudget,
    pub active_sessions: usize,
    pub active_4k_sessions: usize,
    pub estimated_vram_mb: u64,
    #[serde(default)]
    pub device_lost_resets: u32,
    #[serde(default)]
    pub last_fallback_reason: Option<HwFallbackReason>,
}

/// Tracks active zero-copy hardware decode reservations against GPU budgets.
#[derive(Debug)]
pub struct D3d11vaDecoderPool {
    budget: HwDecodeBudget,
    sessions: HashMap<String, ReservedSession>,
    active_4k_count: usize,
    estimated_vram_bytes: u64,
    device_lost_resets: u32,
    last_fallback_reason: Option<HwFallbackReason>,
}

impl D3d11vaDecoderPool {
    pub fn for_gpu(gpu_class: GpuClass) -> Self {
        Self {
            budget: HwDecodeBudget::for_gpu(gpu_class),
            sessions: HashMap::new(),
            active_4k_count: 0,
            estimated_vram_bytes: 0,
            device_lost_resets: 0,
            last_fallback_reason: if is_d3d11va_mf_compiled() {
                if matches!(gpu_class, GpuClass::Software) {
                    Some(HwFallbackReason::SoftwareGpuSelected)
                } else {
                    None
                }
            } else if cfg!(windows) {
                Some(HwFallbackReason::FeatureDisabled)
            } else {
                Some(HwFallbackReason::NonWindowsTarget)
            },
        }
    }

    pub fn budget(&self) -> HwDecodeBudget {
        self.budget
    }

    /// Chooses the highest-quality supported zero-copy surface format permitted by `budget`.
    pub fn select_surface_format(&self, prefers_10bit: bool) -> D3d11vaSurfaceFormat {
        select_preferred_surface_format(prefers_10bit, self.budget.allow_p010)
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
        self.try_reserve_inner(
            layer_id,
            width,
            height,
            format,
            surface_count,
            is_d3d11va_mf_compiled(),
        )
    }

    fn try_reserve_inner(
        &mut self,
        layer_id: &str,
        width: u32,
        height: u32,
        format: D3d11vaSurfaceFormat,
        surface_count: u32,
        feature_compiled: bool,
    ) -> Result<(), HwFallbackReason> {
        if self.sessions.contains_key(layer_id) {
            return Ok(());
        }
        if !feature_compiled {
            let reason = if cfg!(windows) {
                HwFallbackReason::FeatureDisabled
            } else {
                HwFallbackReason::NonWindowsTarget
            };
            self.last_fallback_reason = Some(reason);
            return Err(reason);
        }
        if self.budget.max_concurrent_sessions == 0 {
            self.last_fallback_reason = Some(HwFallbackReason::SoftwareGpuSelected);
            return Err(HwFallbackReason::SoftwareGpuSelected);
        }
        if format == D3d11vaSurfaceFormat::P010 && !self.budget.allow_p010 {
            self.last_fallback_reason = Some(HwFallbackReason::UnsupportedFormat);
            return Err(HwFallbackReason::UnsupportedFormat);
        }
        if self.sessions.len() >= self.budget.max_concurrent_sessions {
            self.last_fallback_reason = Some(HwFallbackReason::SessionBudgetExceeded);
            return Err(HwFallbackReason::SessionBudgetExceeded);
        }
        let is_4k = u64::from(width) * u64::from(height) >= 3840 * 2160;
        if is_4k && self.active_4k_count >= self.budget.max_4k_sessions {
            self.last_fallback_reason = Some(HwFallbackReason::FourKBudgetExceeded);
            return Err(HwFallbackReason::FourKBudgetExceeded);
        }
        let add_bytes = Self::estimate_session_vram_bytes(width, height, format, surface_count);
        let cap_bytes = self.budget.max_surface_vram_mb.saturating_mul(1024 * 1024);
        if self.estimated_vram_bytes.saturating_add(add_bytes) > cap_bytes {
            self.last_fallback_reason = Some(HwFallbackReason::VramBudgetExceeded);
            return Err(HwFallbackReason::VramBudgetExceeded);
        }
        self.sessions.insert(
            layer_id.to_string(),
            ReservedSession {
                is_4k,
                vram_bytes: add_bytes,
                format,
            },
        );
        if is_4k {
            self.active_4k_count = self.active_4k_count.saturating_add(1);
        }
        self.estimated_vram_bytes = self.estimated_vram_bytes.saturating_add(add_bytes);
        Ok(())
    }

    /// Releases a single layer's hardware reservation and reclaims its VRAM/4K slot.
    pub fn release_session(&mut self, layer_id: &str) -> bool {
        let Some(removed) = self.sessions.remove(layer_id) else {
            return false;
        };
        if removed.is_4k {
            self.active_4k_count = self.active_4k_count.saturating_sub(1);
        }
        self.estimated_vram_bytes = self.estimated_vram_bytes.saturating_sub(removed.vram_bytes);
        true
    }

    /// Returns the reserved surface format for an active session, if any.
    pub fn session_format(&self, layer_id: &str) -> Option<D3d11vaSurfaceFormat> {
        self.sessions.get(layer_id).map(|s| s.format)
    }

    /// Releases all reservations (e.g., on shutdown or `DXGI_ERROR_DEVICE_REMOVED`).
    pub fn release_all(&mut self) {
        self.sessions.clear();
        self.active_4k_count = 0;
        self.estimated_vram_bytes = 0;
    }

    /// Handles `DXGI_ERROR_DEVICE_REMOVED` / `DXGI_ERROR_DEVICE_RESET` by dropping every
    /// active reservation, recording the reset count, and flagging `HwFallbackReason::DeviceLost`.
    pub fn record_device_lost(&mut self) {
        self.release_all();
        self.device_lost_resets = self.device_lost_resets.saturating_add(1);
        self.last_fallback_reason = Some(HwFallbackReason::DeviceLost);
    }

    /// Re-initializes the pool budget if the active GPU class changed (e.g., WARP fallback).
    pub fn reconfigure_for_gpu(&mut self, gpu_class: GpuClass) {
        self.release_all();
        self.budget = HwDecodeBudget::for_gpu(gpu_class);
        if is_d3d11va_mf_compiled() && matches!(gpu_class, GpuClass::Software) {
            self.last_fallback_reason = Some(HwFallbackReason::SoftwareGpuSelected);
        }
    }

    pub fn status(&self) -> D3d11vaPoolStatus {
        let compiled = is_d3d11va_mf_compiled();
        let available = compiled && self.budget.max_concurrent_sessions > 0;
        D3d11vaPoolStatus {
            compiled,
            available,
            budget: self.budget,
            active_sessions: self.sessions.len(),
            active_4k_sessions: self.active_4k_count,
            estimated_vram_mb: self.estimated_vram_bytes / (1024 * 1024),
            device_lost_resets: self.device_lost_resets,
            last_fallback_reason: self.last_fallback_reason,
        }
    }
}

/// Returns `true` only on Windows builds compiled with `--features d3d11va-mf`.
pub const fn is_d3d11va_mf_compiled() -> bool {
    cfg!(all(windows, feature = "d3d11va-mf"))
}

/// Selects `P010` only when the source is 10-bit AND the GPU budget permits `allow_p010`.
pub const fn select_preferred_surface_format(
    source_is_10bit: bool,
    allow_p010: bool,
) -> D3d11vaSurfaceFormat {
    if source_is_10bit && allow_p010 {
        D3d11vaSurfaceFormat::P010
    } else {
        D3d11vaSurfaceFormat::Nv12
    }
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

/// Computes the next seek target in 100-nanosecond Media Foundation units after EOF.
/// Returns `None` when playback should stop (`LoopMode::Once`).
pub fn resolve_loop_restart_100ns(duration_100ns: i64, mode: LoopMode) -> Option<i64> {
    let safe_dur = duration_100ns.max(0);
    match mode {
        LoopMode::Once => None,
        LoopMode::Forward => Some(0),
        LoopMode::Reverse | LoopMode::Bounce => Some(safe_dur),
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

/// Pure, cross-platform presentation pacer for zero-copy Media Foundation hardware
/// frames (`pts_100ns` units, where `10_000_000 = 1.0s`).
///
/// Handles 24/25/30/50/60 fps clips, variable frame rates, playback speed changes,
/// loop wraparounds, and seeks without hardcoding 60 fps.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HwPtsPacer {
    fps_num: u32,
    fps_den: u32,
    anchor_pts_100ns: Option<i64>,
    anchor_wall_us: Option<u64>,
    last_pts_100ns: Option<i64>,
    last_speed: f64,
}

impl Default for HwPtsPacer {
    fn default() -> Self {
        Self::new(30, 1)
    }
}

impl HwPtsPacer {
    pub fn new(fps_num: u32, fps_den: u32) -> Self {
        let mut p = Self {
            fps_num: 30,
            fps_den: 1,
            anchor_pts_100ns: None,
            anchor_wall_us: None,
            last_pts_100ns: None,
            last_speed: 1.0,
        };
        p.set_frame_rate(fps_num, fps_den);
        p
    }

    pub fn set_frame_rate(&mut self, num: u32, den: u32) {
        if num > 0 && den > 0 {
            let fps = (num as f64) / (den as f64);
            if fps.is_finite() && (1.0..=240.0).contains(&fps) {
                self.fps_num = num;
                self.fps_den = den;
            }
        }
    }

    pub fn frame_duration_100ns(&self) -> i64 {
        let fps = (self.fps_num as f64) / (self.fps_den.max(1) as f64);
        let safe_fps = if fps.is_finite() && fps > 0.0 {
            fps.clamp(1.0, 240.0)
        } else {
            30.0
        };
        ((10_000_000.0 / safe_fps).round() as i64).max(41_667)
    }

    pub fn reset(&mut self) {
        self.anchor_pts_100ns = None;
        self.anchor_wall_us = None;
        self.last_pts_100ns = None;
    }

    /// Computes how many milliseconds to wait before presenting the next frame
    /// after displaying a frame timestamped at `pts_100ns` (at wall clock `now_wall_us`).
    /// Resets anchor cleanly on speed changes, seeks, or loop wraparounds.
    pub fn compute_next_wait_ms(&mut self, pts_100ns: i64, now_wall_us: u64, speed: f64) -> u64 {
        let safe_speed = clamp_playback_speed(speed);
        let default_dur = self.frame_duration_100ns();

        let speed_changed = (safe_speed - self.last_speed).abs() > 0.001;
        let wrapped_or_jumped = self
            .last_pts_100ns
            .map(|prev| pts_100ns < prev || (pts_100ns - prev) > 20_000_000)
            .unwrap_or(false);

        if speed_changed || wrapped_or_jumped || self.anchor_pts_100ns.is_none() {
            self.anchor_pts_100ns = Some(pts_100ns);
            self.anchor_wall_us = Some(now_wall_us);
            self.last_speed = safe_speed;
            self.last_pts_100ns = Some(pts_100ns);
            let wait_us = ((default_dur as f64) / 10.0 / safe_speed).round();
            return (wait_us / 1000.0).round().clamp(4.0, 100.0) as u64;
        }

        let anchor_pts = self.anchor_pts_100ns.unwrap_or(pts_100ns);
        let anchor_wall = self.anchor_wall_us.unwrap_or(now_wall_us);
        let step_100ns = self
            .last_pts_100ns
            .map(|prev| {
                let d = pts_100ns.saturating_sub(prev);
                if d > 0 && d <= 5_000_000 {
                    d
                } else {
                    default_dur
                }
            })
            .unwrap_or(default_dur);
        self.last_pts_100ns = Some(pts_100ns);

        let next_pts_100ns = pts_100ns.saturating_add(step_100ns);
        let media_elapsed_us = ((next_pts_100ns.saturating_sub(anchor_pts)).max(0) as f64) / 10.0;
        let target_wall_us = anchor_wall as f64 + (media_elapsed_us / safe_speed);
        let remaining_us = target_wall_us - (now_wall_us as f64);

        // If severely behind (> 250ms), re-anchor so we don't fast-forward uncontrollably.
        if remaining_us < -250_000.0 {
            self.anchor_pts_100ns = Some(pts_100ns);
            self.anchor_wall_us = Some(now_wall_us);
            return 4;
        }
        if remaining_us <= 0.0 {
            return 1;
        }
        (remaining_us / 1000.0).round().clamp(1.0, 100.0) as u64
    }
}

#[cfg(all(windows, feature = "d3d11va-mf"))]
pub mod mf_win {
    //! Live Windows Media Foundation `IMFDXGIDeviceManager` + `IMFSourceReader`
    //! zero-copy D3D11VA hardware decoder backend (`NV12` / `P010`).

    use super::{
        clamp_playback_speed, resolve_loop_restart_100ns, select_preferred_surface_format,
        D3d11vaSurfaceFormat, HwFallbackReason, LoopMode,
    };
    use std::ffi::c_void;
    use windows::core::{Interface, GUID, HRESULT, HSTRING};
    use windows::Win32::Graphics::Direct3D11::{
        ID3D11Device, ID3D11Multithread, ID3D11Texture2D,
    };
    use windows::Win32::Media::MediaFoundation::{
        IMFAttributes, IMFDXGIBuffer, IMFDXGIDeviceManager, IMFMediaType, IMFSourceReader,
        MFCreateAttributes, MFCreateDXGIDeviceManager, MFCreateMediaType,
        MFCreateSourceReaderFromURL, MFMediaType_Video, MFShutdown, MFStartup,
        MFVideoFormat_NV12, MFVideoFormat_P010, MFSTARTUP_FULL, MF_MT_FRAME_RATE,
        MF_MT_FRAME_SIZE, MF_MT_MAJOR_TYPE, MF_MT_SUBTYPE, MF_PD_DURATION,
        MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, MF_SOURCE_READERF_ENDOFSTREAM,
        MF_SOURCE_READERF_ERROR, MF_SOURCE_READER_ALL_STREAMS, MF_SOURCE_READER_D3D_MANAGER,
        MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, MF_SOURCE_READER_FIRST_VIDEO_STREAM,
        MF_SOURCE_READER_MEDIASOURCE, MF_VERSION,
    };
    use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    const DXGI_ERROR_DEVICE_REMOVED: HRESULT = HRESULT(0x887A_0005u32 as i32);
    const DXGI_ERROR_DEVICE_RESET: HRESULT = HRESULT(0x887A_0007u32 as i32);
    const RPC_E_CHANGED_MODE_HR: HRESULT = HRESULT(0x8001_0106u32 as i32);

    const VT_I8: u16 = 20;

    #[link(name = "propsys")]
    extern "system" {
        fn PropVariantToInt64(propvarin: *const c_void, pllret: *mut i64) -> HRESULT;
    }

    /// Initializes a default (`VT_EMPTY`) Win32 `PROPVARIANT` as `VT_I8` (`hVal = value`).
    /// Replaces `InitPropVariantFromInt64`, which is an inline helper in
    /// `propvarutil.h` and is not exported by `propsys.dll`.
    /// Accepting `&mut T` defers type resolution until `IMFSourceReader` and
    /// `PropVariantClear` constrain `pos_var` without raw-pointer method calls.
    unsafe fn init_propvariant_i64<T>(ppropvar: &mut T, value: i64) -> Result<(), HwFallbackReason> {
        let size = std::mem::size_of::<T>();
        if size < 16 {
            return Err(HwFallbackReason::DecoderInitFailed);
        }
        let base = std::ptr::addr_of_mut!(*ppropvar).cast::<u8>();
        base.write_bytes(0, size);
        base.cast::<u16>().write_unaligned(VT_I8);
        base.add(8).cast::<i64>().write_unaligned(value);
        Ok(())
    }

    fn map_mf_hresult(hr: HRESULT) -> HwFallbackReason {
        if hr == DXGI_ERROR_DEVICE_REMOVED || hr == DXGI_ERROR_DEVICE_RESET {
            HwFallbackReason::DeviceLost
        } else {
            HwFallbackReason::DecoderInitFailed
        }
    }

    /// RAII lifetime guard ensuring `MFShutdown` (and matching `CoUninitialize`)
    /// run strictly after COM Media Foundation interfaces are released.
    struct MfLifetimeGuard {
        co_initialized: bool,
        mf_started: bool,
    }

    impl MfLifetimeGuard {
        fn acquire() -> Result<Self, HwFallbackReason> {
            let co_hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            let co_initialized = if co_hr.is_ok() {
                true
            } else if co_hr == RPC_E_CHANGED_MODE_HR {
                // Calling thread already belongs to an STA (e.g. Tauri/WebView2); reuse it.
                false
            } else {
                return Err(HwFallbackReason::DecoderInitFailed);
            };
            let mf_res = unsafe { MFStartup(MF_VERSION, MFSTARTUP_FULL) };
            if mf_res.is_err() {
                if co_initialized {
                    unsafe { CoUninitialize() };
                }
                return Err(HwFallbackReason::DecoderInitFailed);
            }
            Ok(Self {
                co_initialized,
                mf_started: true,
            })
        }
    }

    impl Drop for MfLifetimeGuard {
        fn drop(&mut self) {
            if self.mf_started {
                let _ = unsafe { MFShutdown() };
            }
            if self.co_initialized {
                unsafe { CoUninitialize() };
            }
        }
    }

    /// Zero-copy GPU video frame emitted directly by Media Foundation / D3D11VA.
    pub struct D3d11vaFrame {
        pub texture: ID3D11Texture2D,
        pub subresource_index: u32,
        pub format: D3d11vaSurfaceFormat,
        pub width: u32,
        pub height: u32,
        pub pts_100ns: i64,
    }

    /// Active hardware-accelerated `IMFSourceReader` bound to the caller's D3D11 device.
    /// Field declaration order guarantees `reader` and `dxgi_manager` drop before `_mf_guard`.
    pub struct MfHwReader {
        reader: IMFSourceReader,
        #[allow(dead_code)]
        dxgi_manager: IMFDXGIDeviceManager,
        #[allow(dead_code)]
        reset_token: u32,
        format: D3d11vaSurfaceFormat,
        width: u32,
        height: u32,
        frame_rate_num: u32,
        frame_rate_den: u32,
        duration_100ns: i64,
        loop_mode: LoopMode,
        playback_speed: f64,
        _mf_guard: MfLifetimeGuard,
    }

    impl MfHwReader {
        pub fn format(&self) -> D3d11vaSurfaceFormat {
            self.format
        }

        pub fn dimensions(&self) -> (u32, u32) {
            (self.width, self.height)
        }

        pub fn frame_rate(&self) -> (u32, u32) {
            (self.frame_rate_num, self.frame_rate_den)
        }

        pub fn duration_100ns(&self) -> i64 {
            self.duration_100ns
        }

        pub fn loop_mode(&self) -> LoopMode {
            self.loop_mode
        }

        pub fn set_loop_mode(&mut self, mode: LoopMode) {
            self.loop_mode = mode;
        }

        pub fn playback_speed(&self) -> f64 {
            self.playback_speed
        }

        pub fn set_playback_speed(&mut self, speed: f64) {
            self.playback_speed = clamp_playback_speed(speed);
        }

        /// Flushes queued samples and seeks to `target_100ns` using a `VT_I8` `PROPVARIANT`.
        pub fn seek_100ns(&mut self, target_100ns: i64) -> Result<(), HwFallbackReason> {
            let clamped = target_100ns.max(0);
            let stream_idx = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
            unsafe {
                let _ = self.reader.Flush(stream_idx);
                let mut pos_var = Default::default();
                init_propvariant_i64(&mut pos_var, clamped)?;
                let time_fmt = GUID::zeroed();
                let seek_res = self.reader.SetCurrentPosition(&time_fmt, &pos_var);
                let _ = PropVariantClear(&mut pos_var);
                seek_res.map_err(|e| map_mf_hresult(e.code()))?;
            }
            Ok(())
        }

        /// Seeks to `target_100ns` and immediately decodes one frame so paused seeks
        /// update Screen 2 without waiting for playback to resume.
        pub fn seek_and_decode_100ns(
            &mut self,
            target_100ns: i64,
        ) -> Result<Option<D3d11vaFrame>, HwFallbackReason> {
            self.seek_100ns(target_100ns)?;
            self.read_next_frame()
        }

        /// Reads the next zero-copy `ID3D11Texture2D` frame via `IMFDXGIBuffer`.
        /// Returns `Err(HwFallbackReason::DecoderInitFailed)` if Media Foundation emits
        /// a CPU system-memory buffer so callers fall back honestly to the FFmpeg pipe.
        pub fn read_next_frame(&mut self) -> Result<Option<D3d11vaFrame>, HwFallbackReason> {
            let stream_idx = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
            let mut actual_stream = 0u32;
            let mut stream_flags = 0u32;
            let mut timestamp = 0i64;
            let mut sample_opt = None;

            unsafe {
                self.reader
                    .ReadSample(
                        stream_idx,
                        0,
                        Some(&mut actual_stream),
                        Some(&mut stream_flags),
                        Some(&mut timestamp),
                        Some(&mut sample_opt),
                    )
                    .map_err(|e| map_mf_hresult(e.code()))?;
            }

            if (stream_flags & (MF_SOURCE_READERF_ERROR.0 as u32)) != 0 {
                return Err(HwFallbackReason::DecoderInitFailed);
            }
            if (stream_flags & (MF_SOURCE_READERF_ENDOFSTREAM.0 as u32)) != 0 {
                if let Some(restart_pos) =
                    resolve_loop_restart_100ns(self.duration_100ns, self.loop_mode)
                {
                    let _ = self.seek_100ns(restart_pos);
                }
                return Ok(None);
            }
            let Some(sample) = sample_opt else {
                return Ok(None);
            };

            let buffer = unsafe { sample.GetBufferByIndex(0) }
                .map_err(|e| map_mf_hresult(e.code()))?;
            let dxgi_buf: IMFDXGIBuffer = buffer
                .cast()
                .map_err(|_| HwFallbackReason::DecoderInitFailed)?;

            let mut tex_ptr: *mut c_void = std::ptr::null_mut();
            unsafe {
                dxgi_buf
                    .GetResource(&ID3D11Texture2D::IID, &mut tex_ptr)
                    .map_err(|e| map_mf_hresult(e.code()))?;
                if tex_ptr.is_null() {
                    return Err(HwFallbackReason::DecoderInitFailed);
                }
                let texture = ID3D11Texture2D::from_raw(tex_ptr);
                let subresource_index = dxgi_buf
                    .GetSubresourceIndex()
                    .map_err(|e| map_mf_hresult(e.code()))?;
                Ok(Some(D3d11vaFrame {
                    texture,
                    subresource_index,
                    format: self.format,
                    width: self.width,
                    height: self.height,
                    pts_100ns: timestamp,
                }))
            }
        }
    }

    fn unpack_frame_size(packed: u64) -> (u32, u32) {
        ((packed >> 32) as u32, (packed & 0xFFFF_FFFF) as u32)
    }

    fn configure_output_type(
        reader: &IMFSourceReader,
        stream_idx: u32,
        subtype: GUID,
    ) -> Result<(), HwFallbackReason> {
        let out_type: IMFMediaType =
            unsafe { MFCreateMediaType() }.map_err(|e| map_mf_hresult(e.code()))?;
        unsafe {
            out_type
                .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                .map_err(|e| map_mf_hresult(e.code()))?;
            out_type
                .SetGUID(&MF_MT_SUBTYPE, &subtype)
                .map_err(|e| map_mf_hresult(e.code()))?;
            reader
                .SetCurrentMediaType(stream_idx, None, &out_type)
                .map_err(|e| map_mf_hresult(e.code()))?;
        }
        Ok(())
    }

    /// Initializes `IMFDXGIDeviceManager` bound to `device` and opens `path` on a
    /// hardware-accelerated `IMFSourceReader` configured for zero-copy `NV12`
    /// (or `P010` when `allow_p010` is `true` and the stream is 10-bit).
    pub fn try_activate_hw_reader(
        device: &ID3D11Device,
        path: &str,
        allow_p010: bool,
    ) -> Result<MfHwReader, HwFallbackReason> {
        let cleaned = crate::strip_windows_verbatim_str(path.trim());
        if cleaned.is_empty() {
            return Err(HwFallbackReason::DecoderInitFailed);
        }

        let mf_guard = MfLifetimeGuard::acquire()?;

        // Enable D3D11 multithread protection so MF decode threads and the D3D11 render
        // thread can share GPU surfaces without corrupting the immediate context.
        if let Ok(ctx) = unsafe { device.GetImmediateContext() } {
            if let Ok(mt) = ctx.cast::<ID3D11Multithread>() {
                unsafe {
                    let _ = mt.SetMultithreadProtected(true);
                }
            }
        }

        let mut reset_token = 0u32;
        let mut mgr_opt: Option<IMFDXGIDeviceManager> = None;
        unsafe { MFCreateDXGIDeviceManager(&mut reset_token, &mut mgr_opt) }
            .map_err(|e| map_mf_hresult(e.code()))?;
        let dxgi_manager = mgr_opt.ok_or(HwFallbackReason::DecoderInitFailed)?;

        unsafe { dxgi_manager.ResetDevice(device, reset_token) }
            .map_err(|e| map_mf_hresult(e.code()))?;

        let mut attrs_opt: Option<IMFAttributes> = None;
        unsafe { MFCreateAttributes(&mut attrs_opt, 4) }.map_err(|e| map_mf_hresult(e.code()))?;
        let attrs = attrs_opt.ok_or(HwFallbackReason::DecoderInitFailed)?;

        unsafe {
            attrs
                .SetUnknown(&MF_SOURCE_READER_D3D_MANAGER, &dxgi_manager)
                .map_err(|e| map_mf_hresult(e.code()))?;
            attrs
                .SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)
                .map_err(|e| map_mf_hresult(e.code()))?;
            attrs
                .SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 0)
                .map_err(|e| map_mf_hresult(e.code()))?;
        }

        let url = HSTRING::from(cleaned);
        let reader = unsafe { MFCreateSourceReaderFromURL(&url, Some(&attrs)) }
            .map_err(|e| map_mf_hresult(e.code()))?;

        let all_streams = MF_SOURCE_READER_ALL_STREAMS.0 as u32;
        let video_stream = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
        unsafe {
            reader
                .SetStreamSelection(all_streams, false)
                .map_err(|e| map_mf_hresult(e.code()))?;
            reader
                .SetStreamSelection(video_stream, true)
                .map_err(|e| map_mf_hresult(e.code()))?;
        }

        let native_type = unsafe { reader.GetNativeMediaType(video_stream, 0) }
            .map_err(|e| map_mf_hresult(e.code()))?;
        let native_subtype =
            unsafe { native_type.GetGUID(&MF_MT_SUBTYPE) }.unwrap_or(MFVideoFormat_NV12);
        let native_is_10bit = native_subtype == MFVideoFormat_P010;
        let mut width = 0u32;
        let mut height = 0u32;
        if let Ok(packed) = unsafe { native_type.GetUINT64(&MF_MT_FRAME_SIZE) } {
            let (w, h) = unpack_frame_size(packed);
            width = w;
            height = h;
        }

        let desired = select_preferred_surface_format(native_is_10bit, allow_p010);
        let format = if desired == D3d11vaSurfaceFormat::P010 {
            if configure_output_type(&reader, video_stream, MFVideoFormat_P010).is_ok() {
                D3d11vaSurfaceFormat::P010
            } else {
                configure_output_type(&reader, video_stream, MFVideoFormat_NV12)?;
                D3d11vaSurfaceFormat::Nv12
            }
        } else {
            configure_output_type(&reader, video_stream, MFVideoFormat_NV12)?;
            D3d11vaSurfaceFormat::Nv12
        };

        let mut frame_rate_num = 30u32;
        let mut frame_rate_den = 1u32;
        if let Ok(packed) = unsafe { native_type.GetUINT64(&MF_MT_FRAME_RATE) } {
            let (n, d) = unpack_frame_size(packed);
            if n > 0 && d > 0 {
                frame_rate_num = n;
                frame_rate_den = d;
            }
        }
        if let Ok(cur_type) = unsafe { reader.GetCurrentMediaType(video_stream) } {
            if let Ok(packed) = unsafe { cur_type.GetUINT64(&MF_MT_FRAME_SIZE) } {
                let (w, h) = unpack_frame_size(packed);
                if w > 0 && h > 0 {
                    width = w;
                    height = h;
                }
            }
            if let Ok(packed) = unsafe { cur_type.GetUINT64(&MF_MT_FRAME_RATE) } {
                let (n, d) = unpack_frame_size(packed);
                if n > 0 && d > 0 {
                    frame_rate_num = n;
                    frame_rate_den = d;
                }
            }
        }

        let mut duration_100ns = 0i64;
        if let Ok(mut dur_var) = unsafe {
            reader.GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE.0 as u32, &MF_PD_DURATION)
        } {
            let mut raw = 0i64;
            if unsafe { PropVariantToInt64(std::ptr::addr_of!(dur_var).cast::<c_void>(), &mut raw) }
                .is_ok()
                && raw > 0
            {
                duration_100ns = raw;
            }
            let _ = unsafe { PropVariantClear(&mut dur_var) };
        }

        Ok(MfHwReader {
            reader,
            dxgi_manager,
            reset_token,
            format,
            width,
            height,
            frame_rate_num,
            frame_rate_den,
            duration_100ns,
            loop_mode: LoopMode::Forward,
            playback_speed: 1.0,
            _mf_guard: mf_guard,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gpu_budgets_scale_conservatively_across_gpu_classes() {
        let nvidia = HwDecodeBudget::for_gpu(GpuClass::DedicatedNvidia);
        let amd = HwDecodeBudget::for_gpu(GpuClass::DedicatedAmd);
        let intel = HwDecodeBudget::for_gpu(GpuClass::IntegratedIntel);
        let amd_igpu = HwDecodeBudget::for_gpu(GpuClass::IntegratedAmd);
        let unknown = HwDecodeBudget::for_gpu(GpuClass::Unknown);
        let warp = HwDecodeBudget::for_gpu(GpuClass::Software);

        assert!(nvidia.max_concurrent_sessions > intel.max_concurrent_sessions);
        assert!(nvidia.max_4k_sessions > intel.max_4k_sessions);
        assert!(nvidia.max_surface_vram_mb > intel.max_surface_vram_mb);
        assert!(nvidia.allow_p010);
        assert!(amd.allow_p010);
        assert!(!intel.allow_p010);
        assert!(!amd_igpu.allow_p010);
        assert!(!unknown.allow_p010);
        assert!(!warp.allow_p010);
        assert_eq!(warp.max_concurrent_sessions, 0);
    }

    #[test]
    fn p010_gating_respects_gpu_class_budget() {
        assert_eq!(
            select_preferred_surface_format(true, true),
            D3d11vaSurfaceFormat::P010
        );
        assert_eq!(
            select_preferred_surface_format(true, false),
            D3d11vaSurfaceFormat::Nv12
        );
        assert_eq!(
            select_preferred_surface_format(false, true),
            D3d11vaSurfaceFormat::Nv12
        );

        let mut dedicated = D3d11vaDecoderPool::for_gpu(GpuClass::DedicatedNvidia);
        assert_eq!(
            dedicated.select_surface_format(true),
            D3d11vaSurfaceFormat::P010
        );
        assert_eq!(
            dedicated.try_reserve_inner("hdr1", 1920, 1080, D3d11vaSurfaceFormat::P010, 4, true),
            Ok(())
        );
        assert_eq!(
            dedicated.session_format("hdr1"),
            Some(D3d11vaSurfaceFormat::P010)
        );

        let mut integrated = D3d11vaDecoderPool::for_gpu(GpuClass::IntegratedIntel);
        assert_eq!(
            integrated.select_surface_format(true),
            D3d11vaSurfaceFormat::Nv12
        );
        assert_eq!(
            integrated.try_reserve_inner("hdr1", 1920, 1080, D3d11vaSurfaceFormat::P010, 4, true),
            Err(HwFallbackReason::UnsupportedFormat)
        );
        assert_eq!(integrated.status().active_sessions, 0);
    }

    #[test]
    fn budget_rejection_edge_cases_and_individual_session_release() {
        // Software GPU rejects immediately.
        let mut sw = D3d11vaDecoderPool::for_gpu(GpuClass::Software);
        assert_eq!(
            sw.try_reserve_inner("l0", 1920, 1080, D3d11vaSurfaceFormat::Nv12, 4, true),
            Err(HwFallbackReason::SoftwareGpuSelected)
        );

        // Integrated GPU: max 4 sessions, max 1 4K session, max 384 MB VRAM.
        let mut intel = D3d11vaDecoderPool::for_gpu(GpuClass::IntegratedIntel);
        assert_eq!(
            intel.try_reserve_inner("k1", 3840, 2160, D3d11vaSurfaceFormat::Nv12, 4, true),
            Ok(())
        );
        // Second 4K stream rejected by FourKBudgetExceeded.
        assert_eq!(
            intel.try_reserve_inner("k2", 3840, 2160, D3d11vaSurfaceFormat::Nv12, 4, true),
            Err(HwFallbackReason::FourKBudgetExceeded)
        );
        // Duplicate layer_id is idempotent and does not consume extra budget.
        assert_eq!(
            intel.try_reserve_inner("k1", 3840, 2160, D3d11vaSurfaceFormat::Nv12, 4, true),
            Ok(())
        );
        assert_eq!(intel.status().active_sessions, 1);
        assert_eq!(intel.status().active_4k_sessions, 1);

        // Fill remaining 3 1080p slots (4 total).
        for i in 0..3 {
            assert_eq!(
                intel.try_reserve_inner(
                    &format!("hd-{}", i),
                    1920,
                    1080,
                    D3d11vaSurfaceFormat::Nv12,
                    4,
                    true
                ),
                Ok(())
            );
        }
        assert_eq!(
            intel.try_reserve_inner("hd-overflow", 1920, 1080, D3d11vaSurfaceFormat::Nv12, 4, true),
            Err(HwFallbackReason::SessionBudgetExceeded)
        );

        // Releasing 4K slot restores both 4K and VRAM headroom.
        assert!(intel.release_session("k1"));
        assert!(!intel.release_session("k1"));
        assert_eq!(intel.status().active_4k_sessions, 0);
        assert_eq!(
            intel.try_reserve_inner("k2", 3840, 2160, D3d11vaSurfaceFormat::Nv12, 4, true),
            Ok(())
        );

        // Huge VRAM ring exceeds cap even with free session slots.
        let mut dedicated = D3d11vaDecoderPool::for_gpu(GpuClass::DedicatedNvidia);
        assert_eq!(
            dedicated.try_reserve_inner("huge", 3840, 2160, D3d11vaSurfaceFormat::Bgra8, 40, true),
            Err(HwFallbackReason::VramBudgetExceeded)
        );
        assert_eq!(dedicated.status().active_sessions, 0);
        assert_eq!(dedicated.status().estimated_vram_mb, 0);
    }

    #[test]
    fn device_lost_releases_all_sessions_and_tracks_reset_reason() {
        let mut pool = D3d11vaDecoderPool::for_gpu(GpuClass::DedicatedNvidia);
        assert_eq!(
            pool.try_reserve_inner("v1", 3840, 2160, D3d11vaSurfaceFormat::Nv12, 6, true),
            Ok(())
        );
        assert_eq!(
            pool.try_reserve_inner("v2", 1920, 1080, D3d11vaSurfaceFormat::P010, 4, true),
            Ok(())
        );
        assert_eq!(pool.status().active_sessions, 2);
        assert_eq!(pool.status().active_4k_sessions, 1);
        assert!(pool.status().estimated_vram_mb > 0);

        pool.record_device_lost();
        let st = pool.status();
        assert_eq!(st.active_sessions, 0);
        assert_eq!(st.active_4k_sessions, 0);
        assert_eq!(st.estimated_vram_mb, 0);
        assert_eq!(st.device_lost_resets, 1);
        assert_eq!(st.last_fallback_reason, Some(HwFallbackReason::DeviceLost));

        // Reconfiguring to Software after WARP fallback blocks future HW decode.
        pool.reconfigure_for_gpu(GpuClass::Software);
        assert_eq!(
            pool.try_reserve_inner("v3", 1920, 1080, D3d11vaSurfaceFormat::Nv12, 4, true),
            Err(HwFallbackReason::SoftwareGpuSelected)
        );
        assert!(!pool.status().available);
    }

    #[test]
    fn vram_estimation_matches_surface_formats() {
        let nv12 = D3d11vaDecoderPool::estimate_session_vram_bytes(
            1920,
            1080,
            D3d11vaSurfaceFormat::Nv12,
            4,
        );
        let p010 = D3d11vaDecoderPool::estimate_session_vram_bytes(
            1920,
            1080,
            D3d11vaSurfaceFormat::P010,
            4,
        );
        let bgra = D3d11vaDecoderPool::estimate_session_vram_bytes(
            1920,
            1080,
            D3d11vaSurfaceFormat::Bgra8,
            4,
        );
        assert!(nv12 < p010);
        assert!(p010 < bgra);
        assert_eq!(nv12, 1920 * 1080 * 3 / 2 * 4);
        assert_eq!(p010, 1920 * 1080 * 3 * 4);
    }

    #[test]
    fn loop_modes_speed_clamping_and_bpm_quantization_handle_edge_cases() {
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

        assert_eq!(resolve_loop_restart_100ns(50_000_000, LoopMode::Once), None);
        assert_eq!(
            resolve_loop_restart_100ns(50_000_000, LoopMode::Forward),
            Some(0)
        );
        assert_eq!(
            resolve_loop_restart_100ns(50_000_000, LoopMode::Reverse),
            Some(50_000_000)
        );
        assert_eq!(
            resolve_loop_restart_100ns(50_000_000, LoopMode::Bounce),
            Some(50_000_000)
        );

        assert!((clamp_playback_speed(f64::NAN) - 1.0).abs() < 1e-6);
        assert!((clamp_playback_speed(-2.5) - 2.5).abs() < 1e-6);
        assert!((clamp_playback_speed(0.01) - 0.1).abs() < 1e-6);
        assert!((clamp_playback_speed(9.0) - 4.0).abs() < 1e-6);

        // At 120 BPM, 1 beat = 500 ms.
        assert!((compute_bpm_trigger_delay_ms(200.0, 120.0, 1.0) - 300.0).abs() < 1e-6);
        assert_eq!(compute_bpm_trigger_delay_ms(500.0, 120.0, 1.0), 0.0);
        assert_eq!(compute_bpm_trigger_delay_ms(f64::NAN, 120.0, 1.0), 0.0);
    }

    #[test]
    fn pool_reports_honest_fallback_and_unavailable_when_feature_disabled() {
        let mut pool = D3d11vaDecoderPool::for_gpu(GpuClass::DedicatedNvidia);
        let res = pool.try_reserve("layer-1", 1920, 1080, D3d11vaSurfaceFormat::Nv12, 4);
        let st = pool.status();
        if !is_d3d11va_mf_compiled() {
            assert!(res.is_err());
            assert!(!st.compiled);
            assert!(!st.available);
            assert_eq!(st.active_sessions, 0);
        }
        pool.release_all();
        assert_eq!(pool.status().estimated_vram_mb, 0);
    }

    #[test]
    fn hw_pts_pacer_tracks_24_25_30_50_60_fps_speed_and_loop_wrap() {
        // 24 fps -> ~41.67 ms per frame
        let mut p24 = HwPtsPacer::new(24, 1);
        let w0 = p24.compute_next_wait_ms(0, 1_000_000, 1.0);
        assert!((w0 as i64 - 42).abs() <= 1, "24fps wait={w0}");
        let w1 = p24.compute_next_wait_ms(416_667, 1_041_667, 1.0);
        assert!((w1 as i64 - 42).abs() <= 2, "24fps steady={w1}");

        // 25 fps -> 40 ms; 2x speed -> 20 ms
        let mut p25 = HwPtsPacer::new(25, 1);
        assert_eq!(p25.compute_next_wait_ms(0, 0, 1.0), 40);
        assert_eq!(p25.compute_next_wait_ms(400_000, 40_000, 2.0), 20);

        // 30 fps -> ~33 ms
        let mut p30 = HwPtsPacer::new(30, 1);
        assert!((p30.compute_next_wait_ms(0, 0, 1.0) as i64 - 33).abs() <= 1);

        // 50 fps -> 20 ms; 60 fps -> ~17 ms
        let mut p50 = HwPtsPacer::new(50, 1);
        assert_eq!(p50.compute_next_wait_ms(0, 0, 1.0), 20);
        let mut p60 = HwPtsPacer::new(60, 1);
        assert!((p60.compute_next_wait_ms(0, 0, 1.0) as i64 - 17).abs() <= 1);

        // Loop wraparound (pts jumps backward) re-anchors cleanly.
        let mut ploop = HwPtsPacer::new(30, 1);
        let _ = ploop.compute_next_wait_ms(3_000_000, 5_000_000, 1.0);
        let wrapped = ploop.compute_next_wait_ms(0, 5_033_000, 1.0);
        assert!((wrapped as i64 - 33).abs() <= 1, "wrapped wait={wrapped}");
    }
}

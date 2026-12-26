//! Real Windows Direct3D 11 GPU renderer & native HWND swapchain presenter.
//!
//! Creates a dedicated borderless Win32 output `HWND` (free of any WebView2 child
//! window overlap) on a dedicated render thread, initializes a real `ID3D11Device`
//! and `IDXGISwapChain1` (`DXGI_SWAP_EFFECT_FLIP_DISCARD`), compiles HLSL shaders
//! via `D3DCompile`, uploads decoded `NV12` / `YUV420p` / `BGRA8` / `RGBA8` frames
//! into reusable dynamic GPU textures respecting `RowPitch`, and presents frames
//! with VSync and bounded `DXGI_ERROR_DEVICE_REMOVED` / `DEVICE_RESET` recovery.

use super::d3d11va_decoder::{clamp_playback_speed, LoopMode};
use super::output_mapping::OutputMappingConfig;
use super::queue::{DecodedFrameQueue, PixelFormat};
use super::text_overlay_dwrite::NativeTextOverlayLayer;
use super::visualizer_native::{VisualizerConfig, VisualizerSyncFrame};
use super::GpuClass;
use serde::{Deserialize, Serialize};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex};

/// Virtual-key code for Escape (`VK_ESCAPE`), defined as a literal so we do not
/// need the extra `Win32_UI_Input_KeyboardAndMouse` Cargo feature on Windows CI.
pub const VK_ESCAPE_KEY: usize = 0x1B;

/// `WM_SYSCOMMAND` close command identifier (`SC_CLOSE`), masked with `0xFFF0`.
pub const SC_CLOSE_CMD: usize = 0xF060;

/// Hit-test code indicating the mouse cursor is inside the window client area.
pub const HTCLIENT_CODE: u32 = 1;

/// Callback invoked outside presenter locks when Escape / Alt+F4 / WM_CLOSE
/// requests closing the native Direct3D 11 output window.
pub type CloseRequestedCallback = Arc<dyn Fn() + Send + Sync + 'static>;

/// Desired actions computed by `OutputWindowLifecycle::handle_open`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OpenWindowPlan {
    pub was_hidden: bool,
    pub needs_reposition: bool,
    pub needs_swapchain_resize: bool,
}

/// Pure, cross-platform state machine for reusing a single parked native output
/// `HWND` & swapchain across repeated Open -> Close -> Re-open cycles.
///
/// Keeping the window hidden instead of destroying/recreating it avoids DWM &
/// external GPU driver overlay re-hooks, stuck loading cursors, and freezes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OutputWindowLifecycle {
    pub hwnd_exists: bool,
    pub visible: bool,
    pub last_rect: Option<(i32, i32, u32, u32)>,
    pub always_on_top: bool,
}

impl OutputWindowLifecycle {
    pub fn handle_open(
        &mut self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        always_on_top: bool,
    ) -> OpenWindowPlan {
        let clamped_rect = (x, y, width.max(320), height.max(180));
        let prev_rect = self.last_rect;
        let was_hidden = self.hwnd_exists && !self.visible;
        let geom_changed = prev_rect != Some(clamped_rect);
        let size_changed = match prev_rect {
            Some((_, _, pw, ph)) => pw != clamped_rect.2 || ph != clamped_rect.3,
            None => true,
        };
        let topmost_changed = self.always_on_top != always_on_top;

        let is_first_open = !self.hwnd_exists;
        self.hwnd_exists = true;
        self.visible = true;
        self.last_rect = Some(clamped_rect);
        self.always_on_top = always_on_top;

        OpenWindowPlan {
            was_hidden,
            needs_reposition: is_first_open || was_hidden || geom_changed || topmost_changed,
            needs_swapchain_resize: size_changed,
        }
    }

    /// Parks/hides the output window on normal close without destroying its `HWND`.
    /// Returns `true` if the window transitioned from visible to hidden.
    pub fn handle_close(&mut self) -> bool {
        let was_visible = self.visible;
        self.visible = false;
        was_visible
    }

    /// Handles `Esc`, `Alt+F4`, or `WM_CLOSE` from the native output window.
    /// Returns `true` when the app should emit `OUTPUT_CLOSED`.
    pub fn handle_user_close_request(&mut self) -> bool {
        self.handle_close()
    }

    /// Records that the OS externally destroyed the `HWND` (e.g., `IsWindow == false`).
    pub fn handle_hwnd_invalidated(&mut self) {
        self.hwnd_exists = false;
        self.visible = false;
        self.last_rect = None;
    }

    /// Final teardown on application shutdown — the only normal path that destroys `HWND`.
    /// Returns `true` if an `HWND` must be destroyed.
    pub fn handle_shutdown(&mut self) -> bool {
        let should_destroy = self.hwnd_exists;
        self.hwnd_exists = false;
        self.visible = false;
        self.last_rect = None;
        should_destroy
    }
}

/// Evaluates whether a window message should trigger a clean native output close.
pub fn is_output_close_message(
    is_keydown_escape: bool,
    is_wm_close: bool,
    syscommand_wparam: Option<usize>,
) -> bool {
    if is_keydown_escape || is_wm_close {
        return true;
    }
    if let Some(wp) = syscommand_wparam {
        return (wp & 0xFFF0) == SC_CLOSE_CMD;
    }
    false
}

/// Returns `true` when `WM_SETCURSOR` should hide the cursor inside the client area,
/// and `false` when the standard `IDC_ARROW` cursor should be restored.
pub fn should_hide_cursor_for_hit_test(hit_test_lparam: isize) -> bool {
    (hit_test_lparam & 0xFFFF) as u32 == HTCLIENT_CODE
}

/// Pixel shader converting 3-plane YUV420p on the GPU with configurable color-space
/// matrix/range (`cbuffer ColorMatrix : register(b1)`) and premultiplied-alpha
/// Resolume-style effects (defaults are exact no-ops).
pub const YUV420P_EFFECTS_PS_HLSL: &str = r#"
Texture2D<float> tex_y : register(t0);
Texture2D<float> tex_u : register(t1);
Texture2D<float> tex_v : register(t2);
SamplerState     samp  : register(s0);

cbuffer LayerEffects : register(b0) {
    float opacity;
    float brightness;
    float contrast;
    float saturation;
    float invert_flag;
    float hue_shift_rad;
    float vignette;
    float rgb_split;
};

cbuffer ColorMatrix : register(b1) {
    float4 matrix_row0;
    float4 matrix_row1;
    float4 matrix_row2;
    float4 yuv_offset_scale; // x=y_offset, y=y_scale, z=c_offset, w=c_scale
};

float3 sample_yuv_rgb(float2 uv) {
    float y = (tex_y.Sample(samp, uv) - yuv_offset_scale.x) * yuv_offset_scale.y;
    float u = (tex_u.Sample(samp, uv) - yuv_offset_scale.z) * yuv_offset_scale.w;
    float v = (tex_v.Sample(samp, uv) - yuv_offset_scale.z) * yuv_offset_scale.w;
    float3 yuv = float3(y, u, v);
    return saturate(float3(
        dot(matrix_row0.xyz, yuv),
        dot(matrix_row1.xyz, yuv),
        dot(matrix_row2.xyz, yuv)
    ));
}

float3 apply_hue_shift(float3 color, float angle) {
    float cos_a = cos(angle);
    float sin_a = sin(angle);
    float3 k = float3(0.57735027, 0.57735027, 0.57735027);
    return color * cos_a + cross(k, color) * sin_a + k * dot(k, color) * (1.0 - cos_a);
}

float4 main(float4 pos : SV_POSITION, float2 uv : TEXCOORD0) : SV_TARGET {
    float3 rgb = sample_yuv_rgb(uv);
    if (rgb_split > 0.0001) {
        float2 d = float2(rgb_split, 0.0);
        rgb.r = sample_yuv_rgb(saturate(uv + d)).r;
        rgb.b = sample_yuv_rgb(saturate(uv - d)).b;
    }
    rgb *= brightness;
    rgb = (rgb - 0.5) * contrast + 0.5;
    float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
    rgb = lerp(float3(luma, luma, luma), rgb, saturation);
    if (abs(hue_shift_rad) > 0.0001) {
        rgb = apply_hue_shift(rgb, hue_shift_rad);
    }
    rgb = lerp(rgb, 1.0 - rgb, invert_flag);
    if (vignette > 0.0001) {
        float dist = length((uv - 0.5) * 2.0);
        float vig = 1.0 - saturate(vignette) * smoothstep(0.4, 1.414, dist);
        rgb *= vig;
    }
    float a = saturate(opacity);
    return float4(saturate(rgb) * a, a);
}
"#;

/// Pixel shader rendering BGRA8/RGBA8 frames directly on the GPU with
/// premultiplied-alpha Resolume-style effects (defaults are exact no-ops).
pub const BGRA_EFFECTS_PS_HLSL: &str = r#"
Texture2D<float4> tex_rgba : register(t0);
SamplerState      samp     : register(s0);

cbuffer LayerEffects : register(b0) {
    float opacity;
    float brightness;
    float contrast;
    float saturation;
    float invert_flag;
    float hue_shift_rad;
    float vignette;
    float rgb_split;
};

float3 apply_hue_shift(float3 color, float angle) {
    float cos_a = cos(angle);
    float sin_a = sin(angle);
    float3 k = float3(0.57735027, 0.57735027, 0.57735027);
    return color * cos_a + cross(k, color) * sin_a + k * dot(k, color) * (1.0 - cos_a);
}

float4 main(float4 pos : SV_POSITION, float2 uv : TEXCOORD0) : SV_TARGET {
    float4 s = tex_rgba.Sample(samp, uv);
    float3 rgb = s.rgb;
    if (rgb_split > 0.0001) {
        float2 d = float2(rgb_split, 0.0);
        rgb.r = tex_rgba.Sample(samp, saturate(uv + d)).r;
        rgb.b = tex_rgba.Sample(samp, saturate(uv - d)).b;
    }
    rgb *= brightness;
    rgb = (rgb - 0.5) * contrast + 0.5;
    float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
    rgb = lerp(float3(luma, luma, luma), rgb, saturation);
    if (abs(hue_shift_rad) > 0.0001) {
        rgb = apply_hue_shift(rgb, hue_shift_rad);
    }
    rgb = lerp(rgb, 1.0 - rgb, invert_flag);
    if (vignette > 0.0001) {
        float dist = length((uv - 0.5) * 2.0);
        float vig = 1.0 - saturate(vignette) * smoothstep(0.4, 1.414, dist);
        rgb *= vig;
    }
    float a = saturate(s.a * opacity);
    return float4(saturate(rgb) * a, a);
}
"#;

/// Honest runtime diagnostics reported by the native Direct3D 11 renderer.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NativeRendererStatus {
    pub d3d11_compiled: bool,
    pub device_created: bool,
    pub adapter_name: Option<String>,
    pub gpu_class: Option<GpuClass>,
    pub is_hardware_adapter: bool,
    pub nv12_srv_supported: bool,
    pub swapchain_active: bool,
    pub output_hwnd_active: bool,
    pub width: u32,
    pub height: u32,
    pub presented_frames: u64,
    pub presented_fps: f64,
    pub decoder_fps: f64,
    pub clock_drift_ms: f64,
    pub dropped_late_frames: u64,
    pub device_lost_recoveries: u32,
    pub last_frame_format: Option<PixelFormat>,
    #[serde(default)]
    pub visualizer_shader_ready: bool,
    #[serde(default)]
    pub visualizer_error: Option<String>,
    #[serde(default)]
    pub text_rasterizer_ready: bool,
    #[serde(default)]
    pub text_error: Option<String>,
    #[serde(default)]
    pub loop_mode: LoopMode,
    #[serde(default)]
    pub spout_active: bool,
    #[serde(default)]
    pub spout_error: Option<String>,
    #[serde(default)]
    pub ndi_active: bool,
    #[serde(default)]
    pub ndi_error: Option<String>,
    #[serde(default)]
    pub hw_decode_verified: bool,
    #[serde(default)]
    pub hw_active_sources: usize,
    #[serde(default)]
    pub hw_failed_paths: Vec<String>,
    #[serde(default)]
    pub vram_used_bytes: usize,
    pub last_error: Option<String>,
}

/// Compact per-layer audio visualizer state streamed to the D3D11 render thread.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NativeVisualizerLayerState {
    pub layer_id: String,
    pub z_index: i32,
    pub opacity: f32,
    pub blend_mode: String,
    pub config: VisualizerConfig,
    pub frame: VisualizerSyncFrame,
}

/// Initial capacity (in 48-byte `VisualizerQuadInstance` elements) for the dynamic GPU buffer.
pub const VISUALIZER_INITIAL_CAPACITY: usize = 256;

/// Hard upper bound on instanced visualizer quads per draw call (4096 * 48 = 192 KiB).
pub const VISUALIZER_MAX_INSTANCES: usize = 4096;

/// Visual and 2D transform parameters applied on GPU via HLSL constant buffers and blend states.
#[derive(Debug, Clone, Copy)]
pub struct LayerRenderParams {
    pub opacity: f32,
    pub brightness: f32,
    pub contrast: f32,
    pub saturation: f32,
    pub invert: bool,
    pub mirror_x: bool,
    pub cover: bool,
    /// 0 = normal, 1 = screen, 2 = add, 3 = multiply (matches `blend_mode_shader_id`).
    pub blend_mode: u32,
    /// Normalized screen-space horizontal offset in NDC units (`0.0` = centered).
    pub offset_x: f32,
    /// Normalized screen-space vertical offset in NDC units (`0.0` = centered).
    pub offset_y: f32,
    /// Horizontal scale multiplier around layer center (`1.0` = unscaled).
    pub scale_x: f32,
    /// Vertical scale multiplier around layer center (`1.0` = unscaled).
    pub scale_y: f32,
    /// Aspect-preserving counter-clockwise rotation in radians (`0.0` = upright).
    pub rotation_rad: f32,
    /// Hue rotation in radians (`0.0` = exact no-op).
    pub hue_shift_rad: f32,
    /// Radial edge darkening strength (`0.0` = disabled, `1.0` = strong vignette).
    pub vignette: f32,
    /// Horizontal chromatic aberration UV offset (`0.0` = disabled).
    pub rgb_split: f32,
}

impl Default for LayerRenderParams {
    fn default() -> Self {
        Self {
            opacity: 1.0,
            brightness: 1.0,
            contrast: 1.0,
            saturation: 1.0,
            invert: false,
            mirror_x: false,
            cover: false,
            blend_mode: 0,
            offset_x: 0.0,
            offset_y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_rad: 0.0,
            hue_shift_rad: 0.0,
            vignette: 0.0,
            rgb_split: 0.0,
        }
    }
}

/// Commands sent to the dedicated D3D11 render thread.
pub enum PresenterCommand {
    OpenOutput {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        always_on_top: bool,
    },
    ResizeOutput {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    },
    SetFrameSource(Option<Arc<DecodedFrameQueue>>),
    SetLayerBindings(Vec<crate::native_engine::layer_pool::NativeLayerBinding>),
    SetVisualizerLayers(Vec<NativeVisualizerLayerState>),
    SetTextLayers(Vec<NativeTextOverlayLayer>),
    SetLoopMode(LoopMode),
    SetPlaybackState {
        playing: bool,
        speed: f64,
    },
    ResetClock {
        position_ms: u64,
        playing: bool,
        speed: f64,
    },
    SetTargetClock {
        position_ms: u64,
        playing: bool,
        speed: f64,
    },
    SetBlackout(bool),
    SetFlash(bool),
    SetFitCover(bool),
    SetMirror(bool),
    SetBlendMode(String),
    SetEffects {
        opacity: f32,
        brightness: f32,
        contrast: f32,
        saturation: f32,
        invert: bool,
        hue_shift_rad: f32,
        vignette: f32,
        rgb_split: f32,
        offset_x: f32,
        offset_y: f32,
        scale_x: f32,
        scale_y: f32,
        rotation_rad: f32,
    },
    SetOutputMapping(OutputMappingConfig),
    SetExternalVideoIo(crate::native_engine::video_io::ExternalVideoIoConfig),
    SetComputeMode(crate::native_engine::ComputeMode),
    CloseOutput,
    Shutdown,
}

/// Returns `true` when a command carries critical control/lifecycle state that
/// must never be dropped when the presenter command queue experiences backpressure.
pub fn is_critical_presenter_command(cmd: &PresenterCommand) -> bool {
    !matches!(
        cmd,
        PresenterCommand::SetVisualizerLayers(_)
            | PresenterCommand::SetTargetClock { .. }
            | PresenterCommand::SetEffects { .. }
    )
}

/// Bounded command queue that coalesces high-frequency updates (`SetVisualizerLayers`,
/// `SetTargetClock`, `SetEffects`) and drops oldest coalescable updates before ever
/// discarding critical control commands.
pub struct CoalescingCommandQueue {
    items: std::collections::VecDeque<PresenterCommand>,
    max_len: usize,
}

impl CoalescingCommandQueue {
    pub fn new(max_len: usize) -> Self {
        Self {
            items: std::collections::VecDeque::new(),
            max_len: max_len.max(8),
        }
    }

    pub fn push(&mut self, cmd: PresenterCommand) {
        match cmd {
            PresenterCommand::SetVisualizerLayers(_) => {
                if let Some(slot) = self
                    .items
                    .iter_mut()
                    .rev()
                    .find(|c| matches!(c, PresenterCommand::SetVisualizerLayers(_)))
                {
                    *slot = cmd;
                    return;
                }
            }
            PresenterCommand::SetTargetClock { .. } => {
                if let Some(slot) = self
                    .items
                    .iter_mut()
                    .rev()
                    .find(|c| matches!(c, PresenterCommand::SetTargetClock { .. }))
                {
                    *slot = cmd;
                    return;
                }
            }
            PresenterCommand::SetEffects { .. } => {
                if let Some(slot) = self
                    .items
                    .iter_mut()
                    .rev()
                    .find(|c| matches!(c, PresenterCommand::SetEffects { .. }))
                {
                    *slot = cmd;
                    return;
                }
            }
            _ => {}
        }

        if self.items.len() >= self.max_len {
            if let Some(drop_idx) = self
                .items
                .iter()
                .position(|c| !is_critical_presenter_command(c))
            {
                self.items.remove(drop_idx);
            } else {
                self.items.pop_front();
            }
        }
        self.items.push_back(cmd);
    }

    pub fn pop_front(&mut self) -> Option<PresenterCommand> {
        self.items.pop_front()
    }

    pub fn clear(&mut self) {
        self.items.clear();
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
}

/// Maps a D3D11VA hardware surface format to its truthful runtime `PixelFormat`.
pub fn hw_format_to_pixel_format(
    fmt: crate::native_engine::d3d11va_decoder::D3d11vaSurfaceFormat,
) -> PixelFormat {
    match fmt {
        crate::native_engine::d3d11va_decoder::D3d11vaSurfaceFormat::P010 => PixelFormat::P010,
        crate::native_engine::d3d11va_decoder::D3d11vaSurfaceFormat::Nv12 => PixelFormat::Nv12,
        crate::native_engine::d3d11va_decoder::D3d11vaSurfaceFormat::Bgra8 => PixelFormat::Bgra8,
    }
}

/// Returns `true` when compiled with the real Windows D3D11 backend.
pub const fn is_d3d11_backend_compiled() -> bool {
    cfg!(windows)
}

/// Converts a `ViewportRect` in pixel coordinates into HLSL `rect_ndc` (`xy = offset, zw = size`).
/// Direct3D NDC has `x in [-1, 1]` left-to-right and `y in [1, -1]` top-to-bottom.
pub fn viewport_to_ndc_rect(
    vx: f32,
    vy: f32,
    vw: f32,
    vh: f32,
    dst_w: u32,
    dst_h: u32,
) -> [f32; 4] {
    if dst_w == 0 || dst_h == 0 || vw <= 0.0 || vh <= 0.0 {
        return [-1.0, 1.0, 2.0, -2.0];
    }
    let dw = dst_w as f32;
    let dh = dst_h as f32;
    let x0 = (vx / dw) * 2.0 - 1.0;
    let y0 = 1.0 - (vy / dh) * 2.0;
    let w = (vw / dw) * 2.0;
    let h = -(vh / dh) * 2.0;
    [x0, y0, w, h]
}

// ============================================================================
// Windows Direct3D 11 Implementation
// ============================================================================

#[cfg(windows)]
mod win_impl {
    use super::*;
    use crate::native_engine::compositor::GpuTexturePool;
    use crate::native_engine::d3d11_renderer::{
        blend_mode_shader_id, compute_fit_rect, set_native_d3d11_active, yuv_color_params,
        DeviceLossRecovery, LayerEffectsConstants, LayerTransformConstants, YuvColorParams,
        YuvColorSpace, COMPOSITE_LAYER_VS_HLSL, NV12_EFFECTS_PS_HLSL,
    };
    use crate::native_engine::layer_pool::NativeLayerBinding;
    #[cfg(feature = "d3d11va-mf")]
    use crate::native_engine::layer_pool::NativeLayerSourceKind;
    use crate::native_engine::output_mapping::{
        build_slice_mapping_constants, OutputMappingConstants, OUTPUT_MAPPING_PS_HLSL,
        OUTPUT_MAPPING_VS_HLSL,
    };
    use crate::native_engine::queue::{poll_next_frame_paced, DecodedFrame, PresentationClock};
    use crate::native_engine::visualizer_native::{
        build_visualizer_draw_batch, VisualizerQuadInstance, VISUALIZER_INSTANCED_PS_HLSL,
        VISUALIZER_INSTANCED_VS_HLSL,
    };
    use crate::native_engine::hap_decoder::{
        align_to_block_dim, hap_texture_block_layout, HapVariant, HAP_YCOCG_PS_HLSL,
    };
    #[cfg(feature = "d3d11va-mf")]
    use crate::native_engine::hap_decoder::is_hap_file_candidate;
    #[cfg(feature = "d3d11va-mf")]
    use crate::native_engine::d3d11va_decoder::{
        mf_win::{try_activate_hw_reader, D3d11vaFrame, MfHwReader},
        D3d11vaDecoderPool, D3d11vaSurfaceFormat, HwFallbackReason, HwPtsPacer,
    };
    #[cfg(feature = "native-directwrite")]
    use crate::native_engine::text_overlay_dwrite::{
        dwrite_win::DWriteTextCache, is_native_text_supported, PREMUL_TEXT_PS_HLSL,
    };
    use crate::native_engine::video_io::{
        ExternalVideoIoConfig, ExternalVideoIoRuntimeState,
    };
    #[cfg(feature = "spout")]
    use crate::native_engine::video_io::spout_win::Spout2Sender;
    #[cfg(feature = "ndi")]
    use crate::native_engine::video_io::ndi_win::NdiSender;
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};
    use windows::core::{s, w, Interface, HRESULT, PCSTR};
    use windows::Win32::Foundation::{
        ERROR_CLASS_ALREADY_EXISTS, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM,
    };
    use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
    use windows::Win32::Graphics::Direct3D::{
        ID3DBlob, D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_UNKNOWN, D3D_DRIVER_TYPE_WARP,
        D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1, D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP,
        D3D_SRV_DIMENSION_BUFFEREX, D3D_SRV_DIMENSION_TEXTURE2D,
    };
    use windows::Win32::Graphics::Direct3D11::{
        D3D11CreateDevice, ID3D11BlendState, ID3D11Buffer, ID3D11Device, ID3D11DeviceContext,
        ID3D11PixelShader, ID3D11RasterizerState, ID3D11RenderTargetView, ID3D11Resource,
        ID3D11SamplerState, ID3D11ShaderResourceView, ID3D11Texture2D, ID3D11VertexShader,
        D3D11_BIND_CONSTANT_BUFFER, D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE,
        D3D11_BLEND, D3D11_BLEND_DESC, D3D11_BLEND_DEST_COLOR, D3D11_BLEND_INV_SRC_ALPHA,
        D3D11_BLEND_INV_SRC_COLOR, D3D11_BLEND_ONE, D3D11_BLEND_OP_ADD, D3D11_BUFFEREX_SRV,
        D3D11_BUFFER_DESC, D3D11_COLOR_WRITE_ENABLE_ALL, D3D11_COMPARISON_NEVER,
        D3D11_CPU_ACCESS_WRITE, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_CREATE_DEVICE_FLAG,
        D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_CULL_NONE, D3D11_FILL_SOLID,
        D3D11_FILTER_MIN_MAG_MIP_LINEAR, D3D11_FORMAT_SUPPORT_TEXTURE2D, D3D11_MAPPED_SUBRESOURCE,
        D3D11_MAP_WRITE_DISCARD, D3D11_RASTERIZER_DESC, D3D11_RENDER_TARGET_BLEND_DESC,
        D3D11_RESOURCE_MISC_BUFFER_STRUCTURED, D3D11_SAMPLER_DESC, D3D11_SDK_VERSION,
        D3D11_SHADER_RESOURCE_VIEW_DESC, D3D11_TEX2D_SRV, D3D11_TEXTURE2D_DESC,
        D3D11_TEXTURE_ADDRESS_CLAMP, D3D11_USAGE_DEFAULT, D3D11_USAGE_DYNAMIC, D3D11_VIEWPORT,
    };
    use windows::Win32::Graphics::Dxgi::Common::{
        DXGI_ALPHA_MODE_IGNORE, DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_BC1_UNORM,
        DXGI_FORMAT_BC3_UNORM, DXGI_FORMAT_R16G16_UNORM, DXGI_FORMAT_R16_UNORM,
        DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_FORMAT_R8G8_UNORM, DXGI_FORMAT_R8_UNORM,
        DXGI_FORMAT_UNKNOWN, DXGI_SAMPLE_DESC,
    };
    #[cfg(feature = "d3d11va-mf")]
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_NV12, DXGI_FORMAT_P010};
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIAdapter, IDXGIAdapter1, IDXGIDevice, IDXGIDevice1, IDXGIFactory1,
        IDXGIFactory2, IDXGIFactory6, IDXGISwapChain1, IDXGISwapChain2,
        DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE, DXGI_MWA_NO_ALT_ENTER,
        DXGI_PRESENT, DXGI_SCALING_STRETCH, DXGI_SWAP_CHAIN_DESC1, DXGI_SWAP_CHAIN_FLAG,
        DXGI_SWAP_EFFECT_FLIP_DISCARD, DXGI_USAGE_RENDER_TARGET_OUTPUT,
    };

    const DXGI_ERROR_DEVICE_REMOVED: HRESULT = HRESULT(0x887A_0005u32 as i32);
    const DXGI_ERROR_DEVICE_RESET: HRESULT = HRESULT(0x887A_0007u32 as i32);
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetWindowLongPtrW,
        IsIconic, IsWindow, LoadCursorW, PeekMessageW, RegisterClassW, SetCursor,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, TranslateMessage, GWLP_USERDATA, HCURSOR,
        HWND_NOTOPMOST, HWND_TOPMOST, IDC_ARROW, MSG, PM_REMOVE, SWP_HIDEWINDOW, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNOACTIVATE, WM_CLOSE,
        WM_DISPLAYCHANGE, WM_DPICHANGED, WM_KEYDOWN, WM_NCDESTROY, WM_SETCURSOR, WM_SYSCOMMAND,
        WNDCLASSW, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    /// Per-window state attached via `GWLP_USERDATA` (`Arc::into_raw`) and freed on `WM_NCDESTROY`.
    /// Replaces process-global atomics so monitor layout changes and window recreation stay race-free.
    #[derive(Default)]
    struct OutputWindowState {
        close_requested: AtomicBool,
        pending_display_change: AtomicBool,
        pending_dpi_rect: Mutex<Option<(i32, i32, u32, u32)>>,
    }

    fn max_vram_bytes_for_gpu(gpu_class: GpuClass) -> usize {
        match gpu_class {
            GpuClass::DedicatedNvidia | GpuClass::DedicatedAmd => 1024 * 1024 * 1024,
            GpuClass::IntegratedIntel | GpuClass::IntegratedAmd => 384 * 1024 * 1024,
            GpuClass::Software => 192 * 1024 * 1024,
            GpuClass::Unknown => 512 * 1024 * 1024,
        }
    }

    fn select_preferred_adapter(mode: crate::native_engine::ComputeMode) -> Option<IDXGIAdapter> {
        if mode.prefer_warp() {
            return None;
        }
        let sw_flag = DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32;
        if let Ok(factory6) = unsafe { CreateDXGIFactory1::<IDXGIFactory6>() } {
            let mut idx = 0u32;
            while let Ok(adapter1) = unsafe {
                factory6.EnumAdapterByGpuPreference::<IDXGIAdapter1>(
                    idx,
                    DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE,
                )
            } {
                idx = idx.saturating_add(1);
                if let Ok(desc) = unsafe { adapter1.GetDesc1() } {
                    if (desc.Flags & sw_flag) == 0 {
                        if let Ok(adapter) = adapter1.cast::<IDXGIAdapter>() {
                            return Some(adapter);
                        }
                    }
                }
            }
        }
        if let Ok(factory1) = unsafe { CreateDXGIFactory1::<IDXGIFactory1>() } {
            let mut idx = 0u32;
            while let Ok(adapter1) = unsafe { factory1.EnumAdapters1(idx) } {
                idx = idx.saturating_add(1);
                if let Ok(desc) = unsafe { adapter1.GetDesc1() } {
                    if (desc.Flags & sw_flag) == 0 {
                        if let Ok(adapter) = adapter1.cast::<IDXGIAdapter>() {
                            return Some(adapter);
                        }
                    }
                }
            }
        }
        None
    }

    const OUTPUT_CLASS_NAME: windows::core::PCWSTR = w!("VJexaNativeD3d11Output");

    type LayerTransformCb = LayerTransformConstants;
    type LayerEffectsCb = LayerEffectsConstants;

    #[allow(dead_code)]
    struct DynamicTexture {
        tex: ID3D11Texture2D,
        srv: ID3D11ShaderResourceView,
        width: u32,
        height: u32,
        format: DXGI_FORMAT,
    }

    struct FrameTextures {
        format: PixelFormat,
        width: u32,
        height: u32,
        plane0: DynamicTexture,
        plane1: Option<DynamicTexture>,
        plane2: Option<DynamicTexture>,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct VisualizerViewportCb {
        viewport_size: [f32; 2],
        _pad: [f32; 2],
    }

    struct VisualizerGpuPass {
        vs: ID3D11VertexShader,
        ps: ID3D11PixelShader,
        cb_viewport: ID3D11Buffer,
        instance_buffer: ID3D11Buffer,
        instance_srv: ID3D11ShaderResourceView,
        capacity: usize,
    }

    impl VisualizerGpuPass {
        fn create_instance_buffer(
            device: &ID3D11Device,
            capacity: usize,
        ) -> Result<(ID3D11Buffer, ID3D11ShaderResourceView), String> {
            let safe_cap = capacity.clamp(16, VISUALIZER_MAX_INSTANCES);
            let stride = std::mem::size_of::<VisualizerQuadInstance>();
            debug_assert_eq!(stride, 48);
            let desc = D3D11_BUFFER_DESC {
                ByteWidth: (safe_cap * stride) as u32,
                Usage: D3D11_USAGE_DYNAMIC,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                MiscFlags: D3D11_RESOURCE_MISC_BUFFER_STRUCTURED.0 as u32,
                StructureByteStride: stride as u32,
            };
            let mut buf_opt: Option<ID3D11Buffer> = None;
            unsafe { device.CreateBuffer(&desc, None, Some(&mut buf_opt)) }
                .map_err(|e| format!("Visualizer CreateBuffer failed: {}", e))?;
            let buffer =
                buf_opt.ok_or_else(|| "Visualizer instance buffer was None".to_string())?;

            let srv_desc = D3D11_SHADER_RESOURCE_VIEW_DESC {
                Format: DXGI_FORMAT_UNKNOWN,
                ViewDimension: D3D_SRV_DIMENSION_BUFFEREX,
                Anonymous:
                    windows::Win32::Graphics::Direct3D11::D3D11_SHADER_RESOURCE_VIEW_DESC_0 {
                        BufferEx: D3D11_BUFFEREX_SRV {
                            FirstElement: 0,
                            NumElements: safe_cap as u32,
                            Flags: 0,
                        },
                    },
            };
            let mut srv_opt: Option<ID3D11ShaderResourceView> = None;
            unsafe { device.CreateShaderResourceView(&buffer, Some(&srv_desc), Some(&mut srv_opt)) }
                .map_err(|e| format!("Visualizer CreateShaderResourceView failed: {}", e))?;
            let srv = srv_opt.ok_or_else(|| "Visualizer SRV was None".to_string())?;
            Ok((buffer, srv))
        }

        fn new(device: &ID3D11Device) -> Result<Self, String> {
            let vs_blob = compile_hlsl(VISUALIZER_INSTANCED_VS_HLSL, s!("vs_5_0"))
                .map_err(|e| format!("Visualizer VS compile failed: {}", e))?;
            let ps_blob = compile_hlsl(VISUALIZER_INSTANCED_PS_HLSL, s!("ps_5_0"))
                .map_err(|e| format!("Visualizer PS compile failed: {}", e))?;

            let mut vs_opt: Option<ID3D11VertexShader> = None;
            unsafe { device.CreateVertexShader(blob_bytes(&vs_blob), None, Some(&mut vs_opt)) }
                .map_err(|e| format!("Visualizer CreateVertexShader failed: {}", e))?;
            let vs = vs_opt.ok_or_else(|| "Visualizer VertexShader was None".to_string())?;

            let mut ps_opt: Option<ID3D11PixelShader> = None;
            unsafe { device.CreatePixelShader(blob_bytes(&ps_blob), None, Some(&mut ps_opt)) }
                .map_err(|e| format!("Visualizer CreatePixelShader failed: {}", e))?;
            let ps = ps_opt.ok_or_else(|| "Visualizer PixelShader was None".to_string())?;

            let cb_viewport = create_constant_buffer::<VisualizerViewportCb>(device)?;
            let (instance_buffer, instance_srv) =
                Self::create_instance_buffer(device, VISUALIZER_INITIAL_CAPACITY)?;

            Ok(Self {
                vs,
                ps,
                cb_viewport,
                instance_buffer,
                instance_srv,
                capacity: VISUALIZER_INITIAL_CAPACITY,
            })
        }

        fn upload_instances(
            &mut self,
            device: &ID3D11Device,
            context: &ID3D11DeviceContext,
            instances: &[VisualizerQuadInstance],
        ) -> Result<u32, String> {
            let count = instances.len().min(VISUALIZER_MAX_INSTANCES);
            if count == 0 {
                return Ok(0);
            }
            if count > self.capacity {
                let target_cap = count
                    .next_power_of_two()
                    .clamp(VISUALIZER_INITIAL_CAPACITY, VISUALIZER_MAX_INSTANCES);
                let (buf, srv) = Self::create_instance_buffer(device, target_cap)?;
                self.instance_buffer = buf;
                self.instance_srv = srv;
                self.capacity = target_cap;
            }
            let resource: ID3D11Resource = self
                .instance_buffer
                .cast()
                .map_err(|e| format!("Cast visualizer buffer failed: {}", e))?;
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            unsafe {
                context
                    .Map(&resource, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped))
                    .map_err(|e| format!("Map visualizer buffer failed: {}", e))?;
                if mapped.pData.is_null() {
                    context.Unmap(&resource, 0);
                    return Err("Mapped visualizer buffer pointer was null".to_string());
                }
                let byte_len = count * std::mem::size_of::<VisualizerQuadInstance>();
                ptr::copy_nonoverlapping(
                    instances.as_ptr() as *const u8,
                    mapped.pData as *mut u8,
                    byte_len,
                );
                context.Unmap(&resource, 0);
            }
            Ok(count as u32)
        }
    }

    struct OutputMappingGpuPass {
        vs: ID3D11VertexShader,
        ps: ID3D11PixelShader,
        cb_mapping: ID3D11Buffer,
        scene_tex: Option<ID3D11Texture2D>,
        scene_rtv: Option<ID3D11RenderTargetView>,
        scene_srv: Option<ID3D11ShaderResourceView>,
        width: u32,
        height: u32,
    }

    impl OutputMappingGpuPass {
        fn new(device: &ID3D11Device) -> Result<Self, String> {
            let vs_blob = compile_hlsl(OUTPUT_MAPPING_VS_HLSL, s!("vs_5_0"))?;
            let ps_blob = compile_hlsl(OUTPUT_MAPPING_PS_HLSL, s!("ps_5_0"))?;
            let mut vs_opt: Option<ID3D11VertexShader> = None;
            unsafe {
                device.CreateVertexShader(blob_bytes(&vs_blob), None, Some(&mut vs_opt))
            }
            .map_err(|e| format!("OutputMapping CreateVertexShader failed: {}", e))?;
            let vs = vs_opt.ok_or_else(|| "OutputMapping VertexShader was None".to_string())?;
            let mut ps_opt: Option<ID3D11PixelShader> = None;
            unsafe {
                device.CreatePixelShader(blob_bytes(&ps_blob), None, Some(&mut ps_opt))
            }
            .map_err(|e| format!("OutputMapping CreatePixelShader failed: {}", e))?;
            let ps = ps_opt.ok_or_else(|| "OutputMapping PixelShader was None".to_string())?;
            let cb_mapping = create_constant_buffer::<OutputMappingConstants>(device)?;
            Ok(Self {
                vs,
                ps,
                cb_mapping,
                scene_tex: None,
                scene_rtv: None,
                scene_srv: None,
                width: 0,
                height: 0,
            })
        }

        fn ensure_scene_target(
            &mut self,
            device: &ID3D11Device,
            width: u32,
            height: u32,
        ) -> Result<(ID3D11RenderTargetView, ID3D11ShaderResourceView), String> {
            let w = width.max(1);
            let h = height.max(1);
            if self.width == w && self.height == h {
                if let (Some(rtv), Some(srv)) = (self.scene_rtv.clone(), self.scene_srv.clone()) {
                    return Ok((rtv, srv));
                }
            }
            self.scene_tex = None;
            self.scene_rtv = None;
            self.scene_srv = None;
            let desc = D3D11_TEXTURE2D_DESC {
                Width: w,
                Height: h,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            let mut tex_opt: Option<ID3D11Texture2D> = None;
            unsafe { device.CreateTexture2D(&desc, None, Some(&mut tex_opt)) }
                .map_err(|e| format!("OutputMapping CreateTexture2D failed: {}", e))?;
            let tex = tex_opt.ok_or_else(|| "OutputMapping Texture2D was None".to_string())?;
            let mut rtv_opt: Option<ID3D11RenderTargetView> = None;
            unsafe { device.CreateRenderTargetView(&tex, None, Some(&mut rtv_opt)) }
                .map_err(|e| format!("OutputMapping CreateRenderTargetView failed: {}", e))?;
            let rtv = rtv_opt.ok_or_else(|| "OutputMapping RTV was None".to_string())?;
            let mut srv_opt: Option<ID3D11ShaderResourceView> = None;
            unsafe { device.CreateShaderResourceView(&tex, None, Some(&mut srv_opt)) }
                .map_err(|e| format!("OutputMapping CreateShaderResourceView failed: {}", e))?;
            let srv = srv_opt.ok_or_else(|| "OutputMapping SRV was None".to_string())?;
            self.scene_tex = Some(tex);
            self.scene_rtv = Some(rtv.clone());
            self.scene_srv = Some(srv.clone());
            self.width = w;
            self.height = h;
            Ok((rtv, srv))
        }

        fn release_target(&mut self) {
            self.scene_tex = None;
            self.scene_rtv = None;
            self.scene_srv = None;
            self.width = 0;
            self.height = 0;
        }
    }

    struct D3d11Pipeline {
        device: ID3D11Device,
        context: ID3D11DeviceContext,
        factory2: IDXGIFactory2,
        swap_chain: Option<IDXGISwapChain1>,
        rtv: Option<ID3D11RenderTargetView>,
        vs: ID3D11VertexShader,
        ps_nv12: ID3D11PixelShader,
        ps_yuv420p: ID3D11PixelShader,
        ps_bgra: ID3D11PixelShader,
        ps_hap_ycocg: Option<ID3D11PixelShader>,
        sampler: ID3D11SamplerState,
        rasterizer_cull_none: ID3D11RasterizerState,
        blend_normal: ID3D11BlendState,
        blend_screen: ID3D11BlendState,
        blend_add: ID3D11BlendState,
        blend_multiply: ID3D11BlendState,
        cb_transform: ID3D11Buffer,
        cb_effects: ID3D11Buffer,
        cb_color_matrix: ID3D11Buffer,
        flash_tex: Option<FrameTextures>,
        visualizer_pass: Option<VisualizerGpuPass>,
        visualizer_init_error: Option<String>,
        mapping_pass: Option<OutputMappingGpuPass>,
        mapping_init_error: Option<String>,
        #[cfg(feature = "native-directwrite")]
        text_cache: Option<DWriteTextCache>,
        #[cfg(feature = "native-directwrite")]
        ps_premul_text: Option<ID3D11PixelShader>,
        #[cfg(feature = "native-directwrite")]
        text_init_error: Option<String>,
        #[cfg(feature = "spout")]
        spout_sender: Option<Spout2Sender>,
        #[cfg(feature = "spout")]
        spout_error: Option<String>,
        #[cfg(feature = "ndi")]
        ndi_sender: Option<NdiSender>,
        #[cfg(feature = "ndi")]
        ndi_error: Option<String>,
        #[cfg(feature = "d3d11va-mf")]
        d3d11va_pool: D3d11vaDecoderPool,
        #[cfg(feature = "d3d11va-mf")]
        hw_sources: HashMap<String, HwSourceEntry>,
        #[cfg(feature = "d3d11va-mf")]
        hw_failed_paths: HashSet<String>,
        #[cfg(feature = "d3d11va-mf")]
        hw_surface_formats: HashMap<String, D3d11vaSurfaceFormat>,
        #[cfg(feature = "d3d11va-mf")]
        hw_loop_mode: LoopMode,
        #[cfg(feature = "d3d11va-mf")]
        hw_speed: f64,
        frame_tex: Option<FrameTextures>,
        layer_textures: HashMap<String, FrameTextures>,
        layer_texture_versions: HashMap<String, u64>,
        vram_pool: GpuTexturePool,
        width: u32,
        height: u32,
        adapter_name: String,
        gpu_class: GpuClass,
        is_hardware: bool,
        nv12_srv_supported: bool,
        has_frame: bool,
    }

    #[cfg(feature = "d3d11va-mf")]
    struct HwSourceEntry {
        reader: MfHwReader,
        path: String,
        wall_origin: Instant,
        pacer: HwPtsPacer,
        next_frame_at: Instant,
        pending_seek_100ns: Option<i64>,
        last_seek_target_ms: Option<u64>,
    }

    #[cfg(feature = "d3d11va-mf")]
    enum HwPollResult {
        FrameReady(PixelFormat),
        Waiting,
        FallbackToFfmpeg,
        DeviceLost(String),
    }

    unsafe extern "system" fn output_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_KEYDOWN | WM_CLOSE | WM_SYSCOMMAND => {
                let sys_wp = if msg == WM_SYSCOMMAND {
                    Some(wparam.0)
                } else {
                    None
                };
                if is_output_close_message(
                    msg == WM_KEYDOWN && wparam.0 == VK_ESCAPE_KEY,
                    msg == WM_CLOSE,
                    sys_wp,
                ) {
                    let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const OutputWindowState;
                    if !ptr.is_null() {
                        (*ptr).close_requested.store(true, Ordering::Release);
                    }
                    return LRESULT(0);
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_DISPLAYCHANGE => {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const OutputWindowState;
                if !ptr.is_null() {
                    (*ptr).pending_display_change.store(true, Ordering::Release);
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_DPICHANGED => {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const OutputWindowState;
                let rect_ptr = lparam.0 as *const RECT;
                if !ptr.is_null() && !rect_ptr.is_null() {
                    let r = *rect_ptr;
                    let w = r.right.saturating_sub(r.left).max(320) as u32;
                    let h = r.bottom.saturating_sub(r.top).max(180) as u32;
                    if let Ok(mut pending) = (*ptr).pending_dpi_rect.lock() {
                        *pending = Some((r.left, r.top, w, h));
                    }
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_NCDESTROY => {
                let ptr = SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0) as *const OutputWindowState;
                if !ptr.is_null() {
                    drop(Arc::from_raw(ptr));
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_SETCURSOR => {
                if should_hide_cursor_for_hit_test(lparam.0) {
                    let _ = SetCursor(HCURSOR::default());
                } else if let Ok(arrow) = LoadCursorW(None, IDC_ARROW) {
                    let _ = SetCursor(arrow);
                }
                LRESULT(1)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn ensure_window_class(hinstance: HINSTANCE) -> Result<(), String> {
        let arrow = unsafe { LoadCursorW(None, IDC_ARROW).unwrap_or_default() };
        let wc = WNDCLASSW {
            lpfnWndProc: Some(output_wnd_proc),
            hInstance: hinstance,
            hCursor: arrow,
            lpszClassName: OUTPUT_CLASS_NAME,
            ..Default::default()
        };
        let atom = unsafe { RegisterClassW(&wc) };
        if atom == 0 {
            let err = unsafe { windows::Win32::Foundation::GetLastError() };
            if err != ERROR_CLASS_ALREADY_EXISTS {
                return Err(format!("RegisterClassW failed: {:?}", err));
            }
        }
        Ok(())
    }

    /// Creates the borderless native output `HWND` hidden initially (no `WS_VISIBLE`)
    /// and attaches an `Arc<OutputWindowState>` freed cleanly on `WM_NCDESTROY`.
    fn create_output_hwnd(
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        always_on_top: bool,
    ) -> Result<(HWND, Arc<OutputWindowState>), String> {
        let hmod = unsafe { GetModuleHandleW(None) }
            .map_err(|e| format!("GetModuleHandleW failed: {}", e))?;
        let hinstance = HINSTANCE(hmod.0);
        ensure_window_class(hinstance)?;

        let ex_style = if always_on_top {
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW
        } else {
            WS_EX_TOOLWINDOW
        };
        let style = WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS;

        let hwnd = unsafe {
            CreateWindowExW(
                ex_style,
                OUTPUT_CLASS_NAME,
                w!("VJexa Native Output"),
                style,
                x,
                y,
                width.max(320) as i32,
                height.max(180) as i32,
                None,
                None,
                hinstance,
                None,
            )
        }
        .map_err(|e| format!("CreateWindowExW failed: {}", e))?;

        let state = Arc::new(OutputWindowState::default());
        let raw = Arc::into_raw(Arc::clone(&state));
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, raw as isize);
        }
        Ok((hwnd, state))
    }

    fn hide_parked_output(hwnd: HWND) {
        unsafe {
            if IsWindow(hwnd).as_bool() {
                let _ = SetWindowPos(
                    hwnd,
                    HWND_NOTOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_HIDEWINDOW,
                );
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        }
    }

    fn show_output_noactivate(
        hwnd: HWND,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        always_on_top: bool,
    ) {
        unsafe {
            if IsWindow(hwnd).as_bool() {
                let insert_after = if always_on_top {
                    HWND_TOPMOST
                } else {
                    HWND_NOTOPMOST
                };
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                let _ = SetWindowPos(
                    hwnd,
                    insert_after,
                    x,
                    y,
                    width.max(320) as i32,
                    height.max(180) as i32,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
        }
    }

    fn compile_hlsl(source: &str, target: PCSTR) -> Result<ID3DBlob, String> {
        let mut blob: Option<ID3DBlob> = None;
        let mut err_blob: Option<ID3DBlob> = None;
        let hr = unsafe {
            D3DCompile(
                source.as_ptr() as *const c_void,
                source.len(),
                PCSTR::null(),
                None,
                None,
                s!("main"),
                target,
                0,
                0,
                &mut blob,
                Some(&mut err_blob),
            )
        };
        if let Err(err) = hr {
            let detail = if let Some(eb) = err_blob {
                let bytes = unsafe {
                    std::slice::from_raw_parts(
                        eb.GetBufferPointer() as *const u8,
                        eb.GetBufferSize(),
                    )
                };
                String::from_utf8_lossy(bytes).trim().to_string()
            } else {
                err.to_string()
            };
            return Err(format!("HLSL compile failed ({:?}): {}", target, detail));
        }
        blob.ok_or_else(|| "HLSL compiler returned empty bytecode blob".to_string())
    }

    fn blob_bytes(blob: &ID3DBlob) -> &[u8] {
        unsafe {
            std::slice::from_raw_parts(blob.GetBufferPointer() as *const u8, blob.GetBufferSize())
        }
    }

    fn create_dynamic_texture(
        device: &ID3D11Device,
        width: u32,
        height: u32,
        format: DXGI_FORMAT,
    ) -> Result<DynamicTexture, String> {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: width.max(1),
            Height: height.max(1),
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_DYNAMIC,
            BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
            CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
            MiscFlags: 0,
        };
        let mut tex_opt: Option<ID3D11Texture2D> = None;
        unsafe { device.CreateTexture2D(&desc, None, Some(&mut tex_opt)) }
            .map_err(|e| format!("CreateTexture2D failed: {}", e))?;
        let tex = tex_opt.ok_or_else(|| "CreateTexture2D returned None".to_string())?;

        let srv_desc = D3D11_SHADER_RESOURCE_VIEW_DESC {
            Format: format,
            ViewDimension: D3D_SRV_DIMENSION_TEXTURE2D,
            Anonymous: windows::Win32::Graphics::Direct3D11::D3D11_SHADER_RESOURCE_VIEW_DESC_0 {
                Texture2D: D3D11_TEX2D_SRV {
                    MostDetailedMip: 0,
                    MipLevels: 1,
                },
            },
        };
        let mut srv_opt: Option<ID3D11ShaderResourceView> = None;
        unsafe { device.CreateShaderResourceView(&tex, Some(&srv_desc), Some(&mut srv_opt)) }
            .map_err(|e| format!("CreateShaderResourceView failed: {}", e))?;
        let srv = srv_opt.ok_or_else(|| "CreateShaderResourceView returned None".to_string())?;

        Ok(DynamicTexture {
            tex,
            srv,
            width,
            height,
            format,
        })
    }

    fn upload_plane(
        context: &ID3D11DeviceContext,
        target: &DynamicTexture,
        src: &[u8],
        src_row_bytes: usize,
        rows: usize,
    ) -> Result<(), String> {
        if src.len() < src_row_bytes.saturating_mul(rows) {
            return Err("Decoded plane buffer shorter than expected".to_string());
        }
        let resource: ID3D11Resource = target
            .tex
            .cast()
            .map_err(|e| format!("Cast texture to resource failed: {}", e))?;
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe {
            context
                .Map(&resource, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped))
                .map_err(|e| format!("Map texture failed: {}", e))?;
            let dst_pitch = mapped.RowPitch as usize;
            let dst_base = mapped.pData as *mut u8;
            if dst_base.is_null() {
                context.Unmap(&resource, 0);
                return Err("Mapped texture pointer was null".to_string());
            }
            let copy_len = src_row_bytes.min(dst_pitch);
            for row in 0..rows {
                let s_ptr = src.as_ptr().add(row * src_row_bytes);
                let d_ptr = dst_base.add(row * dst_pitch);
                ptr::copy_nonoverlapping(s_ptr, d_ptr, copy_len);
            }
            context.Unmap(&resource, 0);
        }
        Ok(())
    }

    /// Uploads a tightly packed BC1/BC3 block-compressed plane iterating over 4×4
    /// block rows (`(height + 3) / 4`), never pixel rows, respecting D3D11 `RowPitch`.
    fn upload_compressed_plane(
        context: &ID3D11DeviceContext,
        target: &DynamicTexture,
        src: &[u8],
        src_row_pitch: usize,
        block_rows: usize,
    ) -> Result<(), String> {
        if src_row_pitch == 0 || block_rows == 0 {
            return Err("Invalid compressed block layout".to_string());
        }
        upload_plane(context, target, src, src_row_pitch, block_rows)
    }

    fn create_constant_buffer<T: Copy>(device: &ID3D11Device) -> Result<ID3D11Buffer, String> {
        let size = ((std::mem::size_of::<T>() + 15) / 16) * 16;
        let desc = D3D11_BUFFER_DESC {
            ByteWidth: size as u32,
            Usage: D3D11_USAGE_DYNAMIC,
            BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
            CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
            MiscFlags: 0,
            StructureByteStride: 0,
        };
        let mut buf_opt: Option<ID3D11Buffer> = None;
        unsafe { device.CreateBuffer(&desc, None, Some(&mut buf_opt)) }
            .map_err(|e| format!("CreateBuffer failed: {}", e))?;
        buf_opt.ok_or_else(|| "CreateBuffer returned None".to_string())
    }

    fn write_constant_buffer<T: Copy>(
        context: &ID3D11DeviceContext,
        buffer: &ID3D11Buffer,
        value: &T,
    ) -> Result<(), String> {
        let resource: ID3D11Resource = buffer
            .cast()
            .map_err(|e| format!("Cast constant buffer failed: {}", e))?;
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe {
            context
                .Map(&resource, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped))
                .map_err(|e| format!("Map constant buffer failed: {}", e))?;
            if mapped.pData.is_null() {
                context.Unmap(&resource, 0);
                return Err("Mapped constant buffer pointer was null".to_string());
            }
            ptr::copy_nonoverlapping(
                value as *const T as *const u8,
                mapped.pData as *mut u8,
                std::mem::size_of::<T>(),
            );
            context.Unmap(&resource, 0);
        }
        Ok(())
    }

    impl D3d11Pipeline {
        fn new(mode: crate::native_engine::ComputeMode) -> Result<Self, String> {
            let levels = [D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0];
            let mut device_opt: Option<ID3D11Device> = None;
            let mut context_opt: Option<ID3D11DeviceContext> = None;
            let flags_video = D3D11_CREATE_DEVICE_FLAG(
                D3D11_CREATE_DEVICE_BGRA_SUPPORT.0 | D3D11_CREATE_DEVICE_VIDEO_SUPPORT.0,
            );
            let preferred_adapter = select_preferred_adapter(mode);
            let mut hw_created = false;
            if !mode.prefer_warp() {
                let (adapter_arg, driver_type) = match preferred_adapter.as_ref() {
                    Some(adapter) => (Some(adapter), D3D_DRIVER_TYPE_UNKNOWN),
                    None => (None, D3D_DRIVER_TYPE_HARDWARE),
                };
                let hw_video_res = unsafe {
                    D3D11CreateDevice(
                        adapter_arg,
                        driver_type,
                        None,
                        flags_video,
                        Some(&levels),
                        D3D11_SDK_VERSION,
                        Some(&mut device_opt),
                        None,
                        Some(&mut context_opt),
                    )
                };
                if hw_video_res.is_ok() {
                    hw_created = true;
                } else {
                    device_opt = None;
                    context_opt = None;
                    let hw_bgra_res = unsafe {
                        D3D11CreateDevice(
                            adapter_arg,
                            driver_type,
                            None,
                            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                            Some(&levels),
                            D3D11_SDK_VERSION,
                            Some(&mut device_opt),
                            None,
                            Some(&mut context_opt),
                        )
                    };
                    if hw_bgra_res.is_ok() {
                        hw_created = true;
                    } else if adapter_arg.is_some() {
                        // Retry with default DXGI adapter selection if explicit adapter rejected creation.
                        device_opt = None;
                        context_opt = None;
                        let fallback_hw = unsafe {
                            D3D11CreateDevice(
                                None,
                                D3D_DRIVER_TYPE_HARDWARE,
                                None,
                                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                                Some(&levels),
                                D3D11_SDK_VERSION,
                                Some(&mut device_opt),
                                None,
                                Some(&mut context_opt),
                            )
                        };
                        hw_created = fallback_hw.is_ok();
                    }
                }
            }
            let is_hardware = hw_created;
            if !hw_created {
                device_opt = None;
                context_opt = None;
                unsafe {
                    D3D11CreateDevice(
                        None,
                        D3D_DRIVER_TYPE_WARP,
                        None,
                        D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                        Some(&levels),
                        D3D11_SDK_VERSION,
                        Some(&mut device_opt),
                        None,
                        Some(&mut context_opt),
                    )
                }
                .map_err(|e| format!("D3D11CreateDevice failed (HW and WARP): {}", e))?;
            }

            let device = device_opt.ok_or_else(|| "D3D11 device was None".to_string())?;
            let context = context_opt.ok_or_else(|| "D3D11 context was None".to_string())?;

            let dxgi_device: IDXGIDevice = device
                .cast()
                .map_err(|e| format!("Cast IDXGIDevice failed: {}", e))?;
            let adapter: IDXGIAdapter = unsafe { dxgi_device.GetAdapter() }
                .map_err(|e| format!("GetAdapter failed: {}", e))?;
            let desc = unsafe { adapter.GetDesc() }
                .map_err(|e| format!("GetAdapterDesc failed: {}", e))?;
            let name_len = desc
                .Description
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(desc.Description.len());
            let adapter_name = String::from_utf16_lossy(&desc.Description[..name_len]);
            let gpu_class = GpuClass::from_adapter_name(&adapter_name);

            // Tighten DXGI present queue latency (1 frame on iGPU/Software, 2 on dGPU).
            let max_latency = match gpu_class {
                GpuClass::IntegratedIntel | GpuClass::IntegratedAmd | GpuClass::Software => 1,
                GpuClass::DedicatedNvidia | GpuClass::DedicatedAmd | GpuClass::Unknown => 2,
            };
            if let Ok(dxgi_dev1) = dxgi_device.cast::<IDXGIDevice1>() {
                let _ = unsafe { dxgi_dev1.SetMaximumFrameLatency(max_latency) };
            }

            let factory2: IDXGIFactory2 = unsafe { adapter.GetParent() }
                .map_err(|e| format!("GetParent IDXGIFactory2 failed: {}", e))?;

            let r8_support = unsafe { device.CheckFormatSupport(DXGI_FORMAT_R8_UNORM) }.unwrap_or(0);
            let r8g8_support =
                unsafe { device.CheckFormatSupport(DXGI_FORMAT_R8G8_UNORM) }.unwrap_or(0);
            let tex2d_flag = D3D11_FORMAT_SUPPORT_TEXTURE2D.0 as u32;
            let nv12_srv_supported =
                (r8_support & tex2d_flag) != 0 && (r8g8_support & tex2d_flag) != 0;

            let vs_blob = compile_hlsl(COMPOSITE_LAYER_VS_HLSL, s!("vs_5_0"))?;
            let ps_nv12_blob = compile_hlsl(NV12_EFFECTS_PS_HLSL, s!("ps_5_0"))?;
            let ps_yuv_blob = compile_hlsl(YUV420P_EFFECTS_PS_HLSL, s!("ps_5_0"))?;
            let ps_bgra_blob = compile_hlsl(BGRA_EFFECTS_PS_HLSL, s!("ps_5_0"))?;

            let mut vs_opt: Option<ID3D11VertexShader> = None;
            unsafe { device.CreateVertexShader(blob_bytes(&vs_blob), None, Some(&mut vs_opt)) }
                .map_err(|e| format!("CreateVertexShader failed: {}", e))?;
            let vs = vs_opt.ok_or_else(|| "VertexShader was None".to_string())?;

            let mut ps_nv12_opt: Option<ID3D11PixelShader> = None;
            unsafe {
                device.CreatePixelShader(blob_bytes(&ps_nv12_blob), None, Some(&mut ps_nv12_opt))
            }
            .map_err(|e| format!("CreatePixelShader (NV12) failed: {}", e))?;
            let ps_nv12 = ps_nv12_opt.ok_or_else(|| "NV12 PixelShader was None".to_string())?;

            let mut ps_yuv_opt: Option<ID3D11PixelShader> = None;
            unsafe {
                device.CreatePixelShader(blob_bytes(&ps_yuv_blob), None, Some(&mut ps_yuv_opt))
            }
            .map_err(|e| format!("CreatePixelShader (YUV420p) failed: {}", e))?;
            let ps_yuv420p = ps_yuv_opt.ok_or_else(|| "YUV420p PixelShader was None".to_string())?;

            let mut ps_bgra_opt: Option<ID3D11PixelShader> = None;
            unsafe {
                device.CreatePixelShader(blob_bytes(&ps_bgra_blob), None, Some(&mut ps_bgra_opt))
            }
            .map_err(|e| format!("CreatePixelShader (BGRA) failed: {}", e))?;
            let ps_bgra = ps_bgra_opt.ok_or_else(|| "BGRA PixelShader was None".to_string())?;

            let ps_hap_ycocg = match compile_hlsl(HAP_YCOCG_PS_HLSL, s!("ps_5_0")) {
                Ok(blob) => {
                    let mut ps_opt: Option<ID3D11PixelShader> = None;
                    if unsafe {
                        device.CreatePixelShader(blob_bytes(&blob), None, Some(&mut ps_opt))
                    }
                    .is_ok()
                    {
                        ps_opt
                    } else {
                        None
                    }
                }
                Err(_) => None,
            };

            let sampler_desc = D3D11_SAMPLER_DESC {
                Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
                AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
                ComparisonFunc: D3D11_COMPARISON_NEVER,
                MaxLOD: f32::MAX,
                ..Default::default()
            };
            let mut sampler_opt: Option<ID3D11SamplerState> = None;
            unsafe { device.CreateSamplerState(&sampler_desc, Some(&mut sampler_opt)) }
                .map_err(|e| format!("CreateSamplerState failed: {}", e))?;
            let sampler = sampler_opt.ok_or_else(|| "SamplerState was None".to_string())?;

            let rs_desc = D3D11_RASTERIZER_DESC {
                FillMode: D3D11_FILL_SOLID,
                CullMode: D3D11_CULL_NONE,
                DepthClipEnable: true.into(),
                ..Default::default()
            };
            let mut rs_opt: Option<ID3D11RasterizerState> = None;
            unsafe { device.CreateRasterizerState(&rs_desc, Some(&mut rs_opt)) }
                .map_err(|e| format!("CreateRasterizerState failed: {}", e))?;
            let rasterizer_cull_none =
                rs_opt.ok_or_else(|| "RasterizerState was None".to_string())?;

            fn make_blend(
                device: &ID3D11Device,
                src: D3D11_BLEND,
                dst: D3D11_BLEND,
            ) -> Result<ID3D11BlendState, String> {
                let mut desc = D3D11_BLEND_DESC::default();
                desc.RenderTarget[0] = D3D11_RENDER_TARGET_BLEND_DESC {
                    BlendEnable: true.into(),
                    SrcBlend: src,
                    DestBlend: dst,
                    BlendOp: D3D11_BLEND_OP_ADD,
                    SrcBlendAlpha: D3D11_BLEND_ONE,
                    DestBlendAlpha: D3D11_BLEND_INV_SRC_ALPHA,
                    BlendOpAlpha: D3D11_BLEND_OP_ADD,
                    RenderTargetWriteMask: D3D11_COLOR_WRITE_ENABLE_ALL.0 as u8,
                };
                let mut out: Option<ID3D11BlendState> = None;
                unsafe { device.CreateBlendState(&desc, Some(&mut out)) }
                    .map_err(|e| format!("CreateBlendState failed: {}", e))?;
                out.ok_or_else(|| "BlendState was None".to_string())
            }

            // All pixel shaders emit premultiplied RGB: (rgb * a, a).
            // 0 = normal:   P + D * (1 - a)         = lerp(D, S, a)
            // 1 = screen:   P + D * (1 - P)         = lerp(D, 1 - (1 - D)(1 - S), a)
            // 2 = add:      P + D                   = D + S * a
            // 3 = multiply: D * P + D * (1 - a)     = lerp(D, D * S, a)
            let blend_normal =
                make_blend(&device, D3D11_BLEND_ONE, D3D11_BLEND_INV_SRC_ALPHA)?;
            let blend_screen =
                make_blend(&device, D3D11_BLEND_ONE, D3D11_BLEND_INV_SRC_COLOR)?;
            let blend_add = make_blend(&device, D3D11_BLEND_ONE, D3D11_BLEND_ONE)?;
            let blend_multiply =
                make_blend(&device, D3D11_BLEND_DEST_COLOR, D3D11_BLEND_INV_SRC_ALPHA)?;

            let cb_transform = create_constant_buffer::<LayerTransformCb>(&device)?;
            let cb_effects = create_constant_buffer::<LayerEffectsCb>(&device)?;
            let cb_color_matrix = create_constant_buffer::<YuvColorParams>(&device)?;
            let _ = write_constant_buffer(
                &context,
                &cb_color_matrix,
                &yuv_color_params(YuvColorSpace::Bt709Limited),
            );

            // Compile the instanced audio visualizer shaders gracefully: if compilation
            // fails on a driver, keep D3D11 video/image output running and leave WebView2
            // fallback flagged accurately via `visualizer_shader_ready == false`.
            let (visualizer_pass, visualizer_init_error) = match VisualizerGpuPass::new(&device) {
                Ok(pass) => (Some(pass), None),
                Err(err) => (None, Some(err)),
            };
            let (mapping_pass, mapping_init_error) = match OutputMappingGpuPass::new(&device) {
                Ok(pass) => (Some(pass), None),
                Err(err) => (None, Some(err)),
            };
            #[cfg(feature = "native-directwrite")]
            let (text_cache, ps_premul_text, text_init_error) = {
                match DWriteTextCache::new() {
                    Ok(cache) => match compile_hlsl(PREMUL_TEXT_PS_HLSL, s!("ps_5_0")) {
                        Ok(blob) => {
                            let mut ps_opt: Option<ID3D11PixelShader> = None;
                            match unsafe {
                                device.CreatePixelShader(blob_bytes(&blob), None, Some(&mut ps_opt))
                            } {
                                Ok(()) => match ps_opt {
                                    Some(ps) => (Some(cache), Some(ps), None),
                                    None => (
                                        None,
                                        None,
                                        Some("DirectWrite premultiplied PS was None".to_string()),
                                    ),
                                },
                                Err(e) => (
                                    None,
                                    None,
                                    Some(format!("DirectWrite CreatePixelShader failed: {}", e)),
                                ),
                            }
                        }
                        Err(e) => (None, None, Some(e)),
                    },
                    Err(e) => (None, None, Some(e)),
                }
            };

            let flash_tex = Self::create_frame_textures(&device, 1, 1, PixelFormat::Bgra8)
                .ok()
                .and_then(|ft| {
                    upload_plane(&context, &ft.plane0, &[255, 255, 255, 255], 4, 1)
                        .ok()
                        .map(|()| ft)
                });

            Ok(Self {
                device,
                context,
                factory2,
                swap_chain: None,
                rtv: None,
                vs,
                ps_nv12,
                ps_yuv420p,
                ps_bgra,
                ps_hap_ycocg,
                sampler,
                rasterizer_cull_none,
                blend_normal,
                blend_screen,
                blend_add,
                blend_multiply,
                cb_transform,
                cb_effects,
                cb_color_matrix,
                flash_tex,
                visualizer_pass,
                visualizer_init_error,
                mapping_pass,
                mapping_init_error,
                #[cfg(feature = "native-directwrite")]
                text_cache,
                #[cfg(feature = "native-directwrite")]
                ps_premul_text,
                #[cfg(feature = "native-directwrite")]
                text_init_error,
                #[cfg(feature = "spout")]
                spout_sender: None,
                #[cfg(feature = "spout")]
                spout_error: None,
                #[cfg(feature = "ndi")]
                ndi_sender: None,
                #[cfg(feature = "ndi")]
                ndi_error: None,
                #[cfg(feature = "d3d11va-mf")]
                d3d11va_pool: D3d11vaDecoderPool::for_gpu(gpu_class),
                #[cfg(feature = "d3d11va-mf")]
                hw_sources: HashMap::new(),
                #[cfg(feature = "d3d11va-mf")]
                hw_failed_paths: HashSet::new(),
                #[cfg(feature = "d3d11va-mf")]
                hw_surface_formats: HashMap::new(),
                #[cfg(feature = "d3d11va-mf")]
                hw_loop_mode: LoopMode::Forward,
                #[cfg(feature = "d3d11va-mf")]
                hw_speed: 1.0,
                frame_tex: None,
                layer_textures: HashMap::new(),
                layer_texture_versions: HashMap::new(),
                vram_pool: GpuTexturePool::new(max_vram_bytes_for_gpu(gpu_class)),
                width: 1920,
                height: 1080,
                adapter_name,
                gpu_class,
                is_hardware,
                nv12_srv_supported,
                has_frame: false,
            })
        }

        fn ensure_visualizer_pass(&mut self) {
            if self.visualizer_pass.is_none() && self.visualizer_init_error.is_none() {
                match VisualizerGpuPass::new(&self.device) {
                    Ok(pass) => self.visualizer_pass = Some(pass),
                    Err(err) => self.visualizer_init_error = Some(err),
                }
            }
        }

        fn release_visualizer_pass(&mut self) {
            unsafe {
                self.context.VSSetShaderResources(0, Some(&[None]));
                self.context.VSSetConstantBuffers(0, Some(&[None]));
            }
            self.visualizer_pass = None;
        }

        fn release_mapping_pass(&mut self) {
            unsafe {
                self.context.PSSetShaderResources(0, Some(&[None]));
                self.context.PSSetConstantBuffers(0, Some(&[None]));
            }
            if let Some(mp) = self.mapping_pass.as_mut() {
                mp.release_target();
            }
        }

        fn ensure_text_pass(&mut self) {
            #[cfg(feature = "native-directwrite")]
            {
                if self.text_cache.is_none() && self.text_init_error.is_none() {
                    match DWriteTextCache::new() {
                        Ok(cache) => self.text_cache = Some(cache),
                        Err(err) => self.text_init_error = Some(err),
                    }
                }
                if self.ps_premul_text.is_none() && self.text_init_error.is_none() {
                    match compile_hlsl(PREMUL_TEXT_PS_HLSL, s!("ps_5_0")) {
                        Ok(blob) => {
                            let mut ps_opt: Option<ID3D11PixelShader> = None;
                            match unsafe {
                                self.device
                                    .CreatePixelShader(blob_bytes(&blob), None, Some(&mut ps_opt))
                            } {
                                Ok(()) => self.ps_premul_text = ps_opt,
                                Err(e) => {
                                    self.text_init_error = Some(format!(
                                        "DirectWrite CreatePixelShader failed: {}",
                                        e
                                    ));
                                }
                            }
                        }
                        Err(e) => self.text_init_error = Some(e),
                    }
                }
            }
        }

        fn release_text_pass(&mut self) {
            #[cfg(feature = "native-directwrite")]
            {
                unsafe {
                    self.context.PSSetShaderResources(0, Some(&[None]));
                }
                if let Some(cache) = self.text_cache.as_mut() {
                    cache.clear_textures();
                }
                self.text_cache = None;
                self.ps_premul_text = None;
            }
        }

        fn text_rasterizer_ready(&self) -> bool {
            #[cfg(feature = "native-directwrite")]
            {
                self.text_cache.is_some() && self.ps_premul_text.is_some()
            }
            #[cfg(not(feature = "native-directwrite"))]
            {
                false
            }
        }

        fn text_error(&self) -> Option<String> {
            #[cfg(feature = "native-directwrite")]
            {
                self.text_init_error.clone()
            }
            #[cfg(not(feature = "native-directwrite"))]
            {
                Some(
                    "DirectWrite native text feature not enabled; routing text layers to WebView2 overlay."
                        .to_string(),
                )
            }
        }

        fn release_external_io(&mut self) {
            #[cfg(feature = "spout")]
            {
                self.spout_sender = None;
                self.spout_error = None;
            }
            #[cfg(feature = "ndi")]
            {
                self.ndi_sender = None;
                self.ndi_error = None;
            }
        }

        fn external_io_runtime_state(&self) -> ExternalVideoIoRuntimeState {
            #[cfg(feature = "spout")]
            let (spout_active, spout_error) = (self.spout_sender.is_some(), self.spout_error.clone());
            #[cfg(not(feature = "spout"))]
            let (spout_active, spout_error) = (false, None);

            #[cfg(feature = "ndi")]
            let (ndi_active, ndi_error) = (self.ndi_sender.is_some(), self.ndi_error.clone());
            #[cfg(not(feature = "ndi"))]
            let (ndi_active, ndi_error) = (false, None);

            ExternalVideoIoRuntimeState {
                spout_active,
                spout_error,
                ndi_active,
                ndi_error,
            }
        }

        #[allow(unused_variables)]
        fn sync_and_publish_external_io(
            &mut self,
            sc: &IDXGISwapChain1,
            cfg: &ExternalVideoIoConfig,
        ) {
            let need_backbuffer = cfg.spout_sender_enabled || cfg.ndi_sender_enabled;
            if !need_backbuffer {
                self.release_external_io();
                return;
            }

            let back_buffer: Option<ID3D11Texture2D> = unsafe { sc.GetBuffer(0).ok() };

            #[cfg(feature = "spout")]
            {
                if !cfg.spout_sender_enabled {
                    self.spout_sender = None;
                    self.spout_error = None;
                } else {
                    let needs_recreate = match self.spout_sender.as_ref() {
                        Some(sender) => {
                            !sender.matches(&cfg.spout_sender_name, self.width, self.height)
                        }
                        None => true,
                    };
                    if needs_recreate {
                        self.spout_sender = None;
                        match Spout2Sender::new(
                            &self.device,
                            &cfg.spout_sender_name,
                            self.width,
                            self.height,
                        ) {
                            Ok(sender) => {
                                self.spout_sender = Some(sender);
                                self.spout_error = None;
                            }
                            Err(err) => {
                                self.spout_error = Some(err);
                            }
                        }
                    }
                    if let (Some(sender), Some(bb)) =
                        (self.spout_sender.as_ref(), back_buffer.as_ref())
                    {
                        if let Err(err) = sender.publish_texture(&self.context, bb) {
                            self.spout_error = Some(err);
                            self.spout_sender = None;
                        }
                    }
                }
            }

            #[cfg(feature = "ndi")]
            {
                if !cfg.ndi_sender_enabled {
                    self.ndi_sender = None;
                    self.ndi_error = None;
                } else {
                    let needs_recreate = match self.ndi_sender.as_ref() {
                        Some(sender) => !sender.matches_name(&cfg.ndi_sender_name),
                        None => true,
                    };
                    if needs_recreate {
                        self.ndi_sender = None;
                        match NdiSender::new(&cfg.ndi_sender_name) {
                            Ok(sender) => {
                                self.ndi_sender = Some(sender);
                                self.ndi_error = None;
                            }
                            Err(err) => {
                                self.ndi_error = Some(err);
                            }
                        }
                    }
                    if let (Some(sender), Some(bb)) =
                        (self.ndi_sender.as_mut(), back_buffer.as_ref())
                    {
                        if let Err(err) = sender.publish_texture(
                            &self.device,
                            &self.context,
                            bb,
                            self.width,
                            self.height,
                        ) {
                            self.ndi_error = Some(err);
                            self.ndi_sender = None;
                        }
                    }
                }
            }
        }

        #[cfg(feature = "native-directwrite")]
        fn draw_text_layer(&mut self, layer: &NativeTextOverlayLayer) -> Result<(), (bool, String)> {
            if layer.spec.opacity <= 0.0001 || !is_native_text_supported(&layer.spec) {
                return Ok(());
            }
            let (Some(cache), Some(ps_premul)) =
                (self.text_cache.as_mut(), self.ps_premul_text.clone())
            else {
                return Ok(());
            };
            let srv = match cache.get_or_rasterize(&self.device, &layer.spec, self.width, self.height)
            {
                Ok((cached, _hit)) => cached.srv.clone(),
                Err(err) => {
                    // Fail honestly without permanently killing text_cache on a single transient error.
                    self.text_init_error = Some(err);
                    return Ok(());
                }
            };
            let transform = LayerTransformCb {
                rect_ndc: [-1.0, 1.0, 2.0, -2.0],
                mirror_scale_rot: [1.0, 1.0, 1.0, 0.0],
                offset_viewport: [0.0, 0.0, self.width as f32, self.height as f32],
            };
            // Opacity is already baked into Direct2D brushes so keep shader opacity at 1.0.
            let effects = LayerEffectsCb {
                opacity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                saturation: 1.0,
                invert_flag: 0.0,
                hue_shift_rad: 0.0,
                vignette: 0.0,
                rgb_split: 0.0,
            };
            write_constant_buffer(&self.context, &self.cb_transform, &transform)
                .map_err(|e| (false, e))?;
            write_constant_buffer(&self.context, &self.cb_effects, &effects)
                .map_err(|e| (false, e))?;
            let blend_id = blend_mode_shader_id(&layer.blend_mode);
            let active_blend = match blend_id {
                1 => &self.blend_screen,
                2 => &self.blend_add,
                3 => &self.blend_multiply,
                _ => &self.blend_normal,
            };
            let vp = D3D11_VIEWPORT {
                TopLeftX: 0.0,
                TopLeftY: 0.0,
                Width: self.width as f32,
                Height: self.height as f32,
                MinDepth: 0.0,
                MaxDepth: 1.0,
            };
            unsafe {
                self.context.RSSetViewports(Some(&[vp]));
                self.context.IASetInputLayout(None);
                self.context
                    .IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
                self.context.VSSetShader(&self.vs, None);
                self.context
                    .VSSetConstantBuffers(0, Some(&[Some(self.cb_transform.clone())]));
                self.context.PSSetShader(&ps_premul, None);
                self.context
                    .PSSetConstantBuffers(0, Some(&[Some(self.cb_effects.clone())]));
                self.context
                    .PSSetSamplers(0, Some(&[Some(self.sampler.clone())]));
                self.context
                    .PSSetShaderResources(0, Some(&[Some(srv), None, None]));
                self.context
                    .OMSetBlendState(Some(active_blend), None, 0xFFFF_FFFF);
                self.context.Draw(4, 0);
            }
            Ok(())
        }

        #[cfg(not(feature = "native-directwrite"))]
        fn draw_text_layer(&mut self, _layer: &NativeTextOverlayLayer) -> Result<(), (bool, String)> {
            Ok(())
        }

        fn ensure_mapping_pass_and_target(
            &mut self,
            mapping: &OutputMappingConfig,
        ) -> Option<(ID3D11RenderTargetView, ID3D11ShaderResourceView)> {
            if mapping.is_identity() {
                if let Some(mp) = self.mapping_pass.as_mut() {
                    mp.release_target();
                }
                return None;
            }
            if self.mapping_pass.is_none() && self.mapping_init_error.is_none() {
                match OutputMappingGpuPass::new(&self.device) {
                    Ok(pass) => {
                        self.mapping_pass = Some(pass);
                        self.mapping_init_error = None;
                    }
                    Err(err) => self.mapping_init_error = Some(err),
                }
            }
            let mp = self.mapping_pass.as_mut()?;
            match mp.ensure_scene_target(&self.device, self.width, self.height) {
                Ok(pair) => {
                    self.mapping_init_error = None;
                    Some(pair)
                }
                Err(err) => {
                    self.mapping_init_error = Some(err);
                    None
                }
            }
        }

        fn draw_output_mapping_warp(
            &mut self,
            back_rtv: &ID3D11RenderTargetView,
            scene_srv: &ID3D11ShaderResourceView,
            mapping: &OutputMappingConfig,
        ) -> Result<(), (bool, String)> {
            let Some(mp) = self.mapping_pass.as_ref() else {
                return Ok(());
            };
            let slices = mapping.resolve_active_slices();
            let vp = D3D11_VIEWPORT {
                TopLeftX: 0.0,
                TopLeftY: 0.0,
                Width: self.width as f32,
                Height: self.height as f32,
                MinDepth: 0.0,
                MaxDepth: 1.0,
            };
            unsafe {
                self.context
                    .OMSetRenderTargets(Some(&[Some(back_rtv.clone())]), None);
                self.context
                    .ClearRenderTargetView(back_rtv, &[0.0, 0.0, 0.0, 1.0]);
                self.context.RSSetViewports(Some(&[vp]));
                self.context.IASetInputLayout(None);
                self.context
                    .IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
                self.context.VSSetShader(&mp.vs, None);
                self.context.PSSetShader(&mp.ps, None);
                self.context
                    .PSSetConstantBuffers(0, Some(&[Some(mp.cb_mapping.clone())]));
                self.context
                    .PSSetShaderResources(0, Some(&[Some(scene_srv.clone())]));
                self.context
                    .PSSetSamplers(0, Some(&[Some(self.sampler.clone())]));
                // Use additive blending across multiple overlapping slices so gamma-curved soft edges sum cleanly.
                let blend = if slices.len() > 1 {
                    &self.blend_add
                } else {
                    &self.blend_normal
                };
                self.context.OMSetBlendState(Some(blend), None, 0xFFFF_FFFF);
            }
            for slice in &slices {
                let cb = build_slice_mapping_constants(slice, mapping.test_pattern);
                write_constant_buffer(&self.context, &mp.cb_mapping, &cb)
                    .map_err(|e| (false, e))?;
                unsafe {
                    self.context.Draw(4, 0);
                }
            }
            unsafe {
                // Clear SRV slot so next frame can bind scene texture as RTV without hazard warning.
                self.context.PSSetShaderResources(0, Some(&[None]));
            }
            Ok(())
        }

        fn draw_visualizer_layer(
            &mut self,
            viz: &NativeVisualizerLayerState,
        ) -> Result<(), (bool, String)> {
            if viz.opacity <= 0.0001 {
                return Ok(());
            }
            let Some(pass) = self.visualizer_pass.as_mut() else {
                return Ok(());
            };
            let batch =
                build_visualizer_draw_batch(self.width, self.height, &viz.config, &viz.frame);
            let mut instances = batch.all_instances();
            if instances.is_empty() {
                return Ok(());
            }
            if instances.len() > VISUALIZER_MAX_INSTANCES {
                instances.truncate(VISUALIZER_MAX_INSTANCES);
            }
            let layer_alpha = viz.opacity.clamp(0.0, 1.0);
            if (layer_alpha - 1.0).abs() > 1e-4 {
                for inst in &mut instances {
                    inst.color_rgba[3] *= layer_alpha;
                }
            }
            let count = pass
                .upload_instances(&self.device, &self.context, &instances)
                .map_err(|e| (false, e))?;
            if count == 0 {
                return Ok(());
            }
            let vp_cb = VisualizerViewportCb {
                viewport_size: [self.width as f32, self.height as f32],
                _pad: [0.0, 0.0],
            };
            write_constant_buffer(&self.context, &pass.cb_viewport, &vp_cb)
                .map_err(|e| (false, e))?;

            let blend_id = blend_mode_shader_id(&viz.blend_mode);
            let active_blend = match blend_id {
                1 => &self.blend_screen,
                2 => &self.blend_add,
                3 => &self.blend_multiply,
                _ => &self.blend_normal,
            };
            let vp = D3D11_VIEWPORT {
                TopLeftX: 0.0,
                TopLeftY: 0.0,
                Width: self.width as f32,
                Height: self.height as f32,
                MinDepth: 0.0,
                MaxDepth: 1.0,
            };
            unsafe {
                self.context.RSSetViewports(Some(&[vp]));
                self.context
                    .RSSetState(Some(&self.rasterizer_cull_none));
                self.context.IASetInputLayout(None);
                self.context
                    .IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
                self.context.VSSetShader(&pass.vs, None);
                self.context
                    .VSSetConstantBuffers(0, Some(&[Some(pass.cb_viewport.clone())]));
                self.context
                    .VSSetShaderResources(0, Some(&[Some(pass.instance_srv.clone())]));
                self.context.PSSetShader(&pass.ps, None);
                self.context
                    .OMSetBlendState(Some(active_blend), None, 0xFFFF_FFFF);
                self.context.DrawInstanced(4, count, 0, 0);
                // Clear SRV slot immediately so subsequent video/image passes stay clean.
                self.context.VSSetShaderResources(0, Some(&[None]));
            }
            Ok(())
        }

        fn attach_hwnd(&mut self, hwnd: HWND, width: u32, height: u32) -> Result<(), String> {
            self.detach_swapchain();
            let w = width.max(320);
            let h = height.max(180);
            let desc = DXGI_SWAP_CHAIN_DESC1 {
                Width: w,
                Height: h,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                Stereo: false.into(),
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                BufferCount: 2,
                Scaling: DXGI_SCALING_STRETCH,
                SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
                AlphaMode: DXGI_ALPHA_MODE_IGNORE,
                Flags: 0,
            };
            let sc = unsafe { self.factory2.CreateSwapChainForHwnd(&self.device, hwnd, &desc, None, None) }
                .map_err(|e| format!("CreateSwapChainForHwnd failed: {}", e))?;
            // Prevent DXGI from intercepting Alt+Enter to trigger exclusive fullscreen mode switches.
            let _ = unsafe { self.factory2.MakeWindowAssociation(hwnd, DXGI_MWA_NO_ALT_ENTER) };
            // Best-effort swapchain latency tightening (succeeds when waitable flag is enabled on driver).
            if let Ok(sc2) = sc.cast::<IDXGISwapChain2>() {
                let latency = match self.gpu_class {
                    GpuClass::IntegratedIntel | GpuClass::IntegratedAmd | GpuClass::Software => 1,
                    GpuClass::DedicatedNvidia | GpuClass::DedicatedAmd | GpuClass::Unknown => 2,
                };
                let _ = unsafe { sc2.SetMaximumFrameLatency(latency) };
            }
            self.swap_chain = Some(sc);
            self.width = w;
            self.height = h;
            self.rebuild_rtv()?;
            Ok(())
        }

        fn detach_swapchain(&mut self) {
            unsafe {
                self.context.OMSetRenderTargets(None, None);
                self.context.ClearState();
                self.context.Flush();
            }
            if let Some(mp) = self.mapping_pass.as_mut() {
                mp.release_target();
            }
            self.rtv = None;
            self.swap_chain = None;
        }

        fn rebuild_rtv(&mut self) -> Result<(), String> {
            let sc = self
                .swap_chain
                .as_ref()
                .ok_or_else(|| "Swapchain not initialized".to_string())?;
            let back_buffer: ID3D11Texture2D = unsafe { sc.GetBuffer(0) }
                .map_err(|e| format!("SwapChain::GetBuffer failed: {}", e))?;
            let mut rtv_opt: Option<ID3D11RenderTargetView> = None;
            unsafe { self.device.CreateRenderTargetView(&back_buffer, None, Some(&mut rtv_opt)) }
                .map_err(|e| format!("CreateRenderTargetView failed: {}", e))?;
            self.rtv = Some(
                rtv_opt.ok_or_else(|| "CreateRenderTargetView returned None".to_string())?,
            );
            Ok(())
        }

        fn resize(&mut self, width: u32, height: u32) -> Result<(), String> {
            let w = width.max(320);
            let h = height.max(180);
            if w == self.width && h == self.height && self.rtv.is_some() {
                return Ok(());
            }
            if self.swap_chain.is_some() {
                // Release shared Spout2 handles and NDI staging textures before resizing buffers.
                self.release_external_io();
            }
            if let Some(sc) = self.swap_chain.as_ref() {
                unsafe {
                    self.context.OMSetRenderTargets(None, None);
                    self.rtv = None;
                    sc.ResizeBuffers(0, w, h, DXGI_FORMAT_UNKNOWN, DXGI_SWAP_CHAIN_FLAG(0))
                        .map_err(|e| format!("ResizeBuffers failed: {}", e))?;
                }
                self.width = w;
                self.height = h;
                self.rebuild_rtv()?;
            }
            Ok(())
        }

        fn create_frame_textures(
            device: &ID3D11Device,
            width: u32,
            height: u32,
            format: PixelFormat,
        ) -> Result<FrameTextures, String> {
            let half_w = ((width + 1) / 2).max(1);
            let half_h = ((height + 1) / 2).max(1);
            match format {
                PixelFormat::Nv12 => Ok(FrameTextures {
                    format,
                    width,
                    height,
                    plane0: create_dynamic_texture(device, width, height, DXGI_FORMAT_R8_UNORM)?,
                    plane1: Some(create_dynamic_texture(
                        device,
                        half_w,
                        half_h,
                        DXGI_FORMAT_R8G8_UNORM,
                    )?),
                    plane2: None,
                }),
                PixelFormat::P010 => Ok(FrameTextures {
                    format,
                    width,
                    height,
                    plane0: create_dynamic_texture(device, width, height, DXGI_FORMAT_R16_UNORM)?,
                    plane1: Some(create_dynamic_texture(
                        device,
                        half_w,
                        half_h,
                        DXGI_FORMAT_R16G16_UNORM,
                    )?),
                    plane2: None,
                }),
                PixelFormat::Yuv420p => Ok(FrameTextures {
                    format,
                    width,
                    height,
                    plane0: create_dynamic_texture(device, width, height, DXGI_FORMAT_R8_UNORM)?,
                    plane1: Some(create_dynamic_texture(
                        device,
                        half_w,
                        half_h,
                        DXGI_FORMAT_R8_UNORM,
                    )?),
                    plane2: Some(create_dynamic_texture(
                        device,
                        half_w,
                        half_h,
                        DXGI_FORMAT_R8_UNORM,
                    )?),
                }),
                PixelFormat::Bgra8 => Ok(FrameTextures {
                    format,
                    width,
                    height,
                    plane0: create_dynamic_texture(
                        device,
                        width,
                        height,
                        DXGI_FORMAT_B8G8R8A8_UNORM,
                    )?,
                    plane1: None,
                    plane2: None,
                }),
                PixelFormat::Rgba8 => Ok(FrameTextures {
                    format,
                    width,
                    height,
                    plane0: create_dynamic_texture(
                        device,
                        width,
                        height,
                        DXGI_FORMAT_R8G8B8A8_UNORM,
                    )?,
                    plane1: None,
                    plane2: None,
                }),
                PixelFormat::HapBc1 => Ok(FrameTextures {
                    format,
                    width,
                    height,
                    plane0: create_dynamic_texture(
                        device,
                        align_to_block_dim(width),
                        align_to_block_dim(height),
                        DXGI_FORMAT_BC1_UNORM,
                    )?,
                    plane1: None,
                    plane2: None,
                }),
                PixelFormat::HapBc3 | PixelFormat::HapYcocg => Ok(FrameTextures {
                    format,
                    width,
                    height,
                    plane0: create_dynamic_texture(
                        device,
                        align_to_block_dim(width),
                        align_to_block_dim(height),
                        DXGI_FORMAT_BC3_UNORM,
                    )?,
                    plane1: None,
                    plane2: None,
                }),
            }
        }

        fn upload_frame_into(
            context: &ID3D11DeviceContext,
            ft: &FrameTextures,
            frame: &DecodedFrame,
            data: &[u8],
        ) -> Result<(), String> {
            let w = frame.width as usize;
            let h = frame.height as usize;
            match frame.format {
                PixelFormat::Nv12 => {
                    let y_len = w * h;
                    let half_h = (h + 1) / 2;
                    let uv_row = ((w + 1) / 2) * 2;
                    if data.len() < y_len + uv_row * half_h {
                        return Err("NV12 frame buffer too small".to_string());
                    }
                    upload_plane(context, &ft.plane0, &data[..y_len], w, h)?;
                    if let Some(p1) = ft.plane1.as_ref() {
                        let uv_slice = &data[y_len..y_len + uv_row * half_h];
                        upload_plane(context, p1, uv_slice, uv_row, half_h)?;
                    }
                }
                PixelFormat::P010 => {
                    let y_row = w * 2;
                    let y_len = y_row * h;
                    let half_h = (h + 1) / 2;
                    let uv_row = ((w + 1) / 2) * 4;
                    if data.len() < y_len + uv_row * half_h {
                        return Err("P010 frame buffer too small".to_string());
                    }
                    upload_plane(context, &ft.plane0, &data[..y_len], y_row, h)?;
                    if let Some(p1) = ft.plane1.as_ref() {
                        let uv_slice = &data[y_len..y_len + uv_row * half_h];
                        upload_plane(context, p1, uv_slice, uv_row, half_h)?;
                    }
                }
                PixelFormat::Yuv420p => {
                    let y_len = w * h;
                    let cw = (w + 1) / 2;
                    let ch = (h + 1) / 2;
                    let c_len = cw * ch;
                    if data.len() < y_len + c_len * 2 {
                        return Err("YUV420p frame buffer too small".to_string());
                    }
                    upload_plane(context, &ft.plane0, &data[..y_len], w, h)?;
                    if let Some(p1) = ft.plane1.as_ref() {
                        upload_plane(context, p1, &data[y_len..y_len + c_len], cw, ch)?;
                    }
                    if let Some(p2) = ft.plane2.as_ref() {
                        upload_plane(
                            context,
                            p2,
                            &data[y_len + c_len..y_len + c_len * 2],
                            cw,
                            ch,
                        )?;
                    }
                }
                PixelFormat::Bgra8 | PixelFormat::Rgba8 => {
                    upload_plane(context, &ft.plane0, data, w * 4, h)?;
                }
                PixelFormat::HapBc1 => {
                    let (row_pitch, block_rows, _) =
                        hap_texture_block_layout(frame.width, frame.height, HapVariant::HapRgb);
                    upload_compressed_plane(context, &ft.plane0, data, row_pitch, block_rows)?;
                }
                PixelFormat::HapBc3 => {
                    let (row_pitch, block_rows, _) =
                        hap_texture_block_layout(frame.width, frame.height, HapVariant::HapAlpha);
                    upload_compressed_plane(context, &ft.plane0, data, row_pitch, block_rows)?;
                }
                PixelFormat::HapYcocg => {
                    let (row_pitch, block_rows, _) =
                        hap_texture_block_layout(frame.width, frame.height, HapVariant::HapQ);
                    upload_compressed_plane(context, &ft.plane0, data, row_pitch, block_rows)?;
                }
            }
            Ok(())
        }

        fn ensure_frame_textures(
            &mut self,
            width: u32,
            height: u32,
            format: PixelFormat,
        ) -> Result<(), String> {
            let needs_recreate = match self.frame_tex.as_ref() {
                Some(ft) => ft.width != width || ft.height != height || ft.format != format,
                None => true,
            };
            if needs_recreate {
                self.frame_tex = Some(Self::create_frame_textures(
                    &self.device,
                    width,
                    height,
                    format,
                )?);
            }
            Ok(())
        }

        fn upload_frame(&mut self, frame: &DecodedFrame) -> Result<(), String> {
            let Some(data) = frame.data.as_ref() else {
                return Ok(());
            };
            if frame.width == 0 || frame.height == 0 {
                return Ok(());
            }
            self.ensure_frame_textures(frame.width, frame.height, frame.format)?;
            let Some(ft) = self.frame_tex.as_ref() else {
                return Ok(());
            };
            Self::upload_frame_into(&self.context, ft, frame, data)?;
            self.has_frame = true;
            Ok(())
        }

        fn upload_frame_for_source(
            &mut self,
            source_key: &str,
            frame: &DecodedFrame,
        ) -> Result<(), String> {
            let Some(data) = frame.data.as_ref() else {
                return Ok(());
            };
            if frame.width == 0 || frame.height == 0 {
                return Ok(());
            }
            let needs_recreate = match self.layer_textures.get(source_key) {
                Some(ft) => {
                    ft.width != frame.width
                        || ft.height != frame.height
                        || ft.format != frame.format
                }
                None => true,
            };
            if needs_recreate {
                let created = Self::create_frame_textures(
                    &self.device,
                    frame.width,
                    frame.height,
                    frame.format,
                )?;
                self.layer_textures.insert(source_key.to_string(), created);
            }
            let Some(ft) = self.layer_textures.get(source_key) else {
                return Ok(());
            };
            Self::upload_frame_into(&self.context, ft, frame, data)?;
            Ok(())
        }

        /// Uploads a static image frame once per `(source_key, generation)` and
        /// automatically re-uploads if `layer_textures` was cleared on close or device recovery.
        /// Returns `Ok(true)` when a GPU texture upload occurred.
        fn upload_static_frame_for_source(
            &mut self,
            source_key: &str,
            frame: &DecodedFrame,
            generation: u64,
        ) -> Result<bool, String> {
            if self.layer_textures.contains_key(source_key)
                && self.layer_texture_versions.get(source_key).copied() == Some(generation)
            {
                return Ok(false);
            }
            self.upload_frame_for_source(source_key, frame)?;
            if self.layer_textures.contains_key(source_key) {
                self.layer_texture_versions
                    .insert(source_key.to_string(), generation);
                Ok(true)
            } else {
                Ok(false)
            }
        }

        fn retain_source_textures(&mut self, active_keys: &HashSet<String>) {
            self.layer_textures.retain(|k, _| active_keys.contains(k));
            self.layer_texture_versions
                .retain(|k, _| active_keys.contains(k));
            #[cfg(feature = "d3d11va-mf")]
            {
                let dropped: Vec<String> = self
                    .hw_sources
                    .keys()
                    .filter(|k| !active_keys.contains(*k))
                    .cloned()
                    .collect();
                for key in dropped {
                    self.hw_sources.remove(&key);
                    self.hw_surface_formats.remove(&key);
                    self.d3d11va_pool.release_session(&key);
                }
            }
            self.sync_vram_accounting();
        }

        fn sync_vram_accounting(&mut self) {
            self.vram_pool.clear();
            if let Some(ft) = self.frame_tex.as_ref() {
                let bytes = GpuTexturePool::estimate_pixel_bytes(ft.width, ft.height, ft.format);
                self.vram_pool
                    .set_external_bytes("__single_frame__", ft.width, ft.height, ft.format, bytes);
            }
            for (key, ft) in &self.layer_textures {
                let bytes = GpuTexturePool::estimate_pixel_bytes(ft.width, ft.height, ft.format);
                self.vram_pool.set_external_bytes(
                    &format!("layer:{}", key),
                    ft.width,
                    ft.height,
                    ft.format,
                    bytes,
                );
            }
            if let Some(mp) = self.mapping_pass.as_ref() {
                if mp.width > 0 && mp.height > 0 {
                    let bytes = GpuTexturePool::estimate_pixel_bytes(
                        mp.width,
                        mp.height,
                        PixelFormat::Bgra8,
                    );
                    self.vram_pool.set_external_bytes(
                        "__mapping_scene_rt__",
                        mp.width,
                        mp.height,
                        PixelFormat::Bgra8,
                        bytes,
                    );
                }
            }
        }

        fn vram_used_bytes(&self) -> usize {
            self.vram_pool.total_bytes()
        }

        #[cfg(feature = "d3d11va-mf")]
        fn hw_active_sources(&self) -> usize {
            self.hw_sources.len()
        }

        #[cfg(not(feature = "d3d11va-mf"))]
        fn hw_active_sources(&self) -> usize {
            0
        }

        #[cfg(feature = "d3d11va-mf")]
        fn hw_failed_paths_snapshot(&self) -> Vec<String> {
            let mut v: Vec<String> = self.hw_failed_paths.iter().cloned().collect();
            v.sort();
            v
        }

        #[cfg(not(feature = "d3d11va-mf"))]
        fn hw_failed_paths_snapshot(&self) -> Vec<String> {
            Vec::new()
        }

        fn clear_layer_textures(&mut self) {
            self.layer_textures.clear();
            self.layer_texture_versions.clear();
            #[cfg(feature = "d3d11va-mf")]
            self.release_all_hw_sources();
            self.sync_vram_accounting();
        }

        #[cfg(feature = "d3d11va-mf")]
        fn release_all_hw_sources(&mut self) {
            self.hw_sources.clear();
            self.hw_surface_formats.clear();
            self.d3d11va_pool.release_all();
        }

        #[cfg(feature = "d3d11va-mf")]
        fn record_hw_device_lost(&mut self) {
            self.hw_sources.clear();
            self.hw_surface_formats.clear();
            // Clear transient failures so clips re-attempt d3d11va-mf after driver reset.
            self.hw_failed_paths.clear();
            self.d3d11va_pool.record_device_lost();
        }

        #[cfg(feature = "d3d11va-mf")]
        fn set_hw_loop_mode(&mut self, mode: LoopMode) {
            self.hw_loop_mode = mode;
            for entry in self.hw_sources.values_mut() {
                entry.reader.set_loop_mode(mode);
            }
        }

        #[cfg(feature = "d3d11va-mf")]
        fn set_hw_playback_speed(&mut self, speed: f64) {
            let safe = clamp_playback_speed(speed);
            self.hw_speed = safe;
            for entry in self.hw_sources.values_mut() {
                entry.reader.set_playback_speed(safe);
                entry.pacer.reset();
            }
        }

        #[cfg(feature = "d3d11va-mf")]
        fn queue_hw_seek_100ns(&mut self, position_ms: u64, force: bool) {
            let target_100ns = (position_ms as i64).saturating_mul(10_000).max(0);
            let now = Instant::now();
            for entry in self.hw_sources.values_mut() {
                let changed = entry
                    .last_seek_target_ms
                    .map(|prev| prev.abs_diff(position_ms) > 16)
                    .unwrap_or(true);
                if force || changed {
                    entry.pending_seek_100ns = Some(target_100ns);
                    entry.last_seek_target_ms = Some(position_ms);
                    entry.pacer.reset();
                    entry.next_frame_at = now;
                }
            }
        }

        /// Creates a single-slice GPU-only `NV12` or `P010` texture with Y + UV SRVs so
        /// decoder array surfaces (`ArraySize > 1`) stay strictly in VRAM via
        /// `CopySubresourceRegion` with zero CPU readback.
        #[cfg(feature = "d3d11va-mf")]
        fn create_gpu_hw_frame_textures(
            device: &ID3D11Device,
            width: u32,
            height: u32,
            hw_format: D3d11vaSurfaceFormat,
        ) -> Result<FrameTextures, String> {
            let (tex_fmt, y_fmt, uv_fmt) = match hw_format {
                D3d11vaSurfaceFormat::P010 => (
                    DXGI_FORMAT_P010,
                    DXGI_FORMAT_R16_UNORM,
                    DXGI_FORMAT_R16G16_UNORM,
                ),
                D3d11vaSurfaceFormat::Nv12 => (
                    DXGI_FORMAT_NV12,
                    DXGI_FORMAT_R8_UNORM,
                    DXGI_FORMAT_R8G8_UNORM,
                ),
                D3d11vaSurfaceFormat::Bgra8 => {
                    return Err("BGRA8 D3D11VA surface uses FFmpeg/BGRA fallback path".to_string());
                }
            };
            let w = width.max(2) & !1;
            let h = height.max(2) & !1;
            let desc = D3D11_TEXTURE2D_DESC {
                Width: w,
                Height: h,
                MipLevels: 1,
                ArraySize: 1,
                Format: tex_fmt,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            let mut tex_opt: Option<ID3D11Texture2D> = None;
            unsafe { device.CreateTexture2D(&desc, None, Some(&mut tex_opt)) }
                .map_err(|e| format!("D3D11VA CreateTexture2D failed: {}", e))?;
            let tex = tex_opt.ok_or_else(|| "D3D11VA CreateTexture2D returned None".to_string())?;

            let make_srv = |fmt: DXGI_FORMAT| -> Result<ID3D11ShaderResourceView, String> {
                let srv_desc = D3D11_SHADER_RESOURCE_VIEW_DESC {
                    Format: fmt,
                    ViewDimension: D3D_SRV_DIMENSION_TEXTURE2D,
                    Anonymous:
                        windows::Win32::Graphics::Direct3D11::D3D11_SHADER_RESOURCE_VIEW_DESC_0 {
                            Texture2D: D3D11_TEX2D_SRV {
                                MostDetailedMip: 0,
                                MipLevels: 1,
                            },
                        },
                };
                let mut srv_opt: Option<ID3D11ShaderResourceView> = None;
                unsafe { device.CreateShaderResourceView(&tex, Some(&srv_desc), Some(&mut srv_opt)) }
                    .map_err(|e| format!("D3D11VA CreateShaderResourceView failed: {}", e))?;
                srv_opt.ok_or_else(|| "D3D11VA SRV returned None".to_string())
            };

            let y_srv = make_srv(y_fmt)?;
            let uv_srv = make_srv(uv_fmt)?;
            let half_w = (w / 2).max(1);
            let half_h = (h / 2).max(1);
            Ok(FrameTextures {
                format: hw_format_to_pixel_format(hw_format),
                width: w,
                height: h,
                plane0: DynamicTexture {
                    tex: tex.clone(),
                    srv: y_srv,
                    width: w,
                    height: h,
                    format: y_fmt,
                },
                plane1: Some(DynamicTexture {
                    tex,
                    srv: uv_srv,
                    width: half_w,
                    height: half_h,
                    format: uv_fmt,
                }),
                plane2: None,
            })
        }

        #[cfg(feature = "d3d11va-mf")]
        fn poll_hw_frame_for_source(
            &mut self,
            source_key: &str,
            path: &str,
            playing: bool,
            loop_enabled: bool,
        ) -> HwPollResult {
            // Skip WARP software mode, HAP codec files, and paths that already fell back.
            if !self.is_hardware
                || !self.nv12_srv_supported
                || path.trim().is_empty()
                || is_hap_file_candidate(path)
                || self.hw_failed_paths.contains(path)
            {
                return HwPollResult::FallbackToFfmpeg;
            }

            // Replace reader cleanly if the disk path changed for this source key.
            if let Some(existing) = self.hw_sources.get(source_key) {
                if existing.path != path {
                    self.hw_sources.remove(source_key);
                    self.hw_surface_formats.remove(source_key);
                    self.d3d11va_pool.release_session(source_key);
                }
            }

            if !self.hw_sources.contains_key(source_key) {
                let allow_p010 = self.d3d11va_pool.status().budget.allow_p010;
                // Reserve conservatively for 1080p NV12 first; re-check actual dimensions below.
                if self
                    .d3d11va_pool
                    .try_reserve(source_key, 1920, 1080, D3d11vaSurfaceFormat::Nv12, 4)
                    .is_err()
                {
                    self.hw_failed_paths.insert(path.to_string());
                    return HwPollResult::FallbackToFfmpeg;
                }
                match try_activate_hw_reader(&self.device, path, allow_p010) {
                    Ok(mut reader) => {
                        let (rw, rh) = reader.dimensions();
                        let fmt = reader.format();
                        self.d3d11va_pool.release_session(source_key);
                        if self
                            .d3d11va_pool
                            .try_reserve(source_key, rw.max(320), rh.max(180), fmt, 4)
                            .is_err()
                        {
                            self.hw_failed_paths.insert(path.to_string());
                            return HwPollResult::FallbackToFfmpeg;
                        }
                        reader.set_loop_mode(if loop_enabled {
                            self.hw_loop_mode
                        } else {
                            LoopMode::Once
                        });
                        reader.set_playback_speed(self.hw_speed);
                        let (fps_num, fps_den) = reader.frame_rate();
                        let now = Instant::now();
                        self.hw_sources.insert(
                            source_key.to_string(),
                            HwSourceEntry {
                                reader,
                                path: path.to_string(),
                                wall_origin: now,
                                pacer: HwPtsPacer::new(fps_num, fps_den),
                                next_frame_at: now,
                                pending_seek_100ns: None,
                                last_seek_target_ms: None,
                            },
                        );
                    }
                    Err(HwFallbackReason::DeviceLost) => {
                        self.record_hw_device_lost();
                        return HwPollResult::DeviceLost(
                            "D3D11VA device lost during Media Foundation init".to_string(),
                        );
                    }
                    Err(_) => {
                        self.d3d11va_pool.release_session(source_key);
                        self.hw_failed_paths.insert(path.to_string());
                        return HwPollResult::FallbackToFfmpeg;
                    }
                }
            }

            let now = Instant::now();
            let desired_loop = if loop_enabled {
                self.hw_loop_mode
            } else {
                LoopMode::Once
            };
            let hw_opt: Result<Option<D3d11vaFrame>, HwFallbackReason> = {
                let Some(entry) = self.hw_sources.get_mut(source_key) else {
                    return HwPollResult::FallbackToFfmpeg;
                };
                entry.reader.set_loop_mode(desired_loop);
                entry.reader.set_playback_speed(self.hw_speed);

                if let Some(target_100ns) = entry.pending_seek_100ns.take() {
                    entry.pacer.reset();
                    if !playing {
                        // When paused, seek AND decode the exact target frame immediately for scrubbing.
                        entry.reader.seek_and_decode_100ns(target_100ns)
                    } else {
                        let _ = entry.reader.seek_100ns(target_100ns);
                        entry.reader.read_next_frame()
                    }
                } else if !playing {
                    return HwPollResult::Waiting;
                } else if now < entry.next_frame_at {
                    return HwPollResult::Waiting;
                } else {
                    entry.reader.read_next_frame()
                }
            };

            match hw_opt {
                Ok(Some(hw)) => {
                    let px_fmt = hw_format_to_pixel_format(hw.format);
                    let needs_recreate = match (
                        self.layer_textures.get(source_key),
                        self.hw_surface_formats.get(source_key).copied(),
                    ) {
                        (Some(ft), Some(cur_fmt)) => {
                            ft.width != hw.width || ft.height != hw.height || cur_fmt != hw.format
                        }
                        _ => true,
                    };
                    if needs_recreate {
                        match Self::create_gpu_hw_frame_textures(
                            &self.device,
                            hw.width,
                            hw.height,
                            hw.format,
                        ) {
                            Ok(ft) => {
                                self.layer_textures.insert(source_key.to_string(), ft);
                                self.hw_surface_formats.insert(source_key.to_string(), hw.format);
                                self.sync_vram_accounting();
                            }
                            Err(_) => {
                                self.hw_sources.remove(source_key);
                                self.hw_surface_formats.remove(source_key);
                                self.d3d11va_pool.release_session(source_key);
                                self.hw_failed_paths.insert(path.to_string());
                                return HwPollResult::FallbackToFfmpeg;
                            }
                        }
                    }
                    if let Some(ft) = self.layer_textures.get(source_key) {
                        unsafe {
                            self.context.CopySubresourceRegion(
                                &ft.plane0.tex,
                                0,
                                0,
                                0,
                                0,
                                &hw.texture,
                                hw.subresource_index,
                                None,
                            );
                        }
                        if let Some(entry) = self.hw_sources.get_mut(source_key) {
                            if playing {
                                let now_wall_us =
                                    now.saturating_duration_since(entry.wall_origin).as_micros()
                                        as u64;
                                let wait_ms = entry.pacer.compute_next_wait_ms(
                                    hw.pts_100ns,
                                    now_wall_us,
                                    self.hw_speed,
                                );
                                entry.next_frame_at = now + Duration::from_millis(wait_ms);
                            }
                        }
                        self.has_frame = true;
                        HwPollResult::FrameReady(px_fmt)
                    } else {
                        HwPollResult::FallbackToFfmpeg
                    }
                }
                Ok(None) => HwPollResult::Waiting,
                Err(HwFallbackReason::DeviceLost) => {
                    self.record_hw_device_lost();
                    HwPollResult::DeviceLost(
                        "D3D11VA device lost while reading hardware video frame".to_string(),
                    )
                }
                Err(_) => {
                    self.hw_sources.remove(source_key);
                    self.hw_surface_formats.remove(source_key);
                    self.d3d11va_pool.release_session(source_key);
                    self.hw_failed_paths.insert(path.to_string());
                    HwPollResult::FallbackToFfmpeg
                }
            }
        }

        fn draw_textured_quad(
            &self,
            ft: &FrameTextures,
            params: LayerRenderParams,
        ) -> Result<(), (bool, String)> {
            let fit = compute_fit_rect(ft.width, ft.height, self.width, self.height, params.cover);
            let safe_finite = |v: f32, lo: f32, hi: f32, fallback: f32| {
                if v.is_finite() {
                    v.clamp(lo, hi)
                } else {
                    fallback
                }
            };
            let transform = LayerTransformCb {
                rect_ndc: viewport_to_ndc_rect(
                    fit.x,
                    fit.y,
                    fit.width,
                    fit.height,
                    self.width,
                    self.height,
                ),
                mirror_scale_rot: [
                    if params.mirror_x { -1.0 } else { 1.0 },
                    safe_finite(params.scale_x, 0.05, 8.0, 1.0),
                    safe_finite(params.scale_y, 0.05, 8.0, 1.0),
                    safe_finite(params.rotation_rad, -std::f32::consts::TAU * 4.0, std::f32::consts::TAU * 4.0, 0.0),
                ],
                offset_viewport: [
                    safe_finite(params.offset_x, -4.0, 4.0, 0.0),
                    safe_finite(params.offset_y, -4.0, 4.0, 0.0),
                    self.width as f32,
                    self.height as f32,
                ],
            };
            let effects = LayerEffectsCb {
                opacity: safe_finite(params.opacity, 0.0, 1.0, 1.0),
                brightness: safe_finite(params.brightness, 0.0, 4.0, 1.0),
                contrast: safe_finite(params.contrast, 0.0, 4.0, 1.0),
                saturation: safe_finite(params.saturation, 0.0, 4.0, 1.0),
                invert_flag: if params.invert { 1.0 } else { 0.0 },
                hue_shift_rad: safe_finite(params.hue_shift_rad, -std::f32::consts::TAU, std::f32::consts::TAU, 0.0),
                vignette: safe_finite(params.vignette, 0.0, 1.0, 0.0),
                rgb_split: safe_finite(params.rgb_split, 0.0, 0.05, 0.0),
            };
            write_constant_buffer(&self.context, &self.cb_transform, &transform)
                .map_err(|e| (false, e))?;
            write_constant_buffer(&self.context, &self.cb_effects, &effects)
                .map_err(|e| (false, e))?;

            let vp = D3D11_VIEWPORT {
                TopLeftX: 0.0,
                TopLeftY: 0.0,
                Width: self.width as f32,
                Height: self.height as f32,
                MinDepth: 0.0,
                MaxDepth: 1.0,
            };

            unsafe {
                self.context.RSSetViewports(Some(&[vp]));
                self.context
                    .RSSetState(Some(&self.rasterizer_cull_none));
                self.context.IASetInputLayout(None);
                self.context
                    .IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
                self.context.VSSetShader(&self.vs, None);
                self.context
                    .VSSetConstantBuffers(0, Some(&[Some(self.cb_transform.clone())]));
                self.context
                    .PSSetConstantBuffers(0, Some(&[Some(self.cb_effects.clone()), Some(self.cb_color_matrix.clone())]));
                self.context
                    .PSSetSamplers(0, Some(&[Some(self.sampler.clone())]));
                let active_blend = match params.blend_mode {
                    1 => &self.blend_screen,
                    2 => &self.blend_add,
                    3 => &self.blend_multiply,
                    _ => &self.blend_normal,
                };
                self.context
                    .OMSetBlendState(Some(active_blend), None, 0xFFFF_FFFF);

                match ft.format {
                    PixelFormat::Nv12 | PixelFormat::P010 => {
                        self.context.PSSetShader(&self.ps_nv12, None);
                        let srvs = [
                            Some(ft.plane0.srv.clone()),
                            ft.plane1.as_ref().map(|p| p.srv.clone()),
                            None,
                        ];
                        self.context.PSSetShaderResources(0, Some(&srvs));
                    }
                    PixelFormat::Yuv420p => {
                        self.context.PSSetShader(&self.ps_yuv420p, None);
                        let srvs = [
                            Some(ft.plane0.srv.clone()),
                            ft.plane1.as_ref().map(|p| p.srv.clone()),
                            ft.plane2.as_ref().map(|p| p.srv.clone()),
                        ];
                        self.context.PSSetShaderResources(0, Some(&srvs));
                    }
                    PixelFormat::Bgra8
                    | PixelFormat::Rgba8
                    | PixelFormat::HapBc1
                    | PixelFormat::HapBc3 => {
                        self.context.PSSetShader(&self.ps_bgra, None);
                        let srvs = [Some(ft.plane0.srv.clone()), None, None];
                        self.context.PSSetShaderResources(0, Some(&srvs));
                    }
                    PixelFormat::HapYcocg => {
                        let Some(ps) = self.ps_hap_ycocg.as_ref() else {
                            return Err((
                                false,
                                "HAP YCoCg pixel shader is unavailable on this GPU driver".to_string(),
                            ));
                        };
                        self.context.PSSetShader(ps, None);
                        let srvs = [Some(ft.plane0.srv.clone()), None, None];
                        self.context.PSSetShaderResources(0, Some(&srvs));
                    }
                }

                self.context.Draw(4, 0);
            }
            Ok(())
        }

        fn draw_flash_overlay(&self) -> Result<(), (bool, String)> {
            let Some(ft) = self.flash_tex.as_ref() else {
                return Ok(());
            };
            // Matches PlaybackEngine.ts:2704-2709 and webglCompositor.ts:116-119 (white @ 0.92 alpha).
            let flash_params = LayerRenderParams {
                opacity: 0.92,
                cover: true,
                ..LayerRenderParams::default()
            };
            self.draw_textured_quad(ft, flash_params)
        }

        fn render_and_present(
            &mut self,
            blackout: bool,
            flash_active: bool,
            params: LayerRenderParams,
            visualizers: &[NativeVisualizerLayerState],
            text_layers: &[NativeTextOverlayLayer],
            mapping: &OutputMappingConfig,
            external_io: &ExternalVideoIoConfig,
            sync_interval: u32,
        ) -> Result<(), (bool, String)> {
            let Some(rtv) = self.rtv.clone() else {
                return Ok(());
            };
            let Some(sc) = self.swap_chain.clone() else {
                return Ok(());
            };

            let offscreen = if blackout {
                None
            } else {
                self.ensure_mapping_pass_and_target(mapping)
            };
            let active_rtv = offscreen
                .as_ref()
                .map(|(scene_rtv, _)| scene_rtv.clone())
                .unwrap_or_else(|| rtv.clone());

            unsafe {
                self.context
                    .OMSetRenderTargets(Some(&[Some(active_rtv.clone())]), None);
                self.context
                    .ClearRenderTargetView(&active_rtv, &[0.0, 0.0, 0.0, 1.0]);
            }

            if !blackout {
                if self.has_frame && params.opacity > 0.0001 {
                    if let Some(ft) = self.frame_tex.as_ref() {
                        self.draw_textured_quad(ft, params)?;
                    }
                }
                let mut vi = 0usize;
                let mut ti = 0usize;
                while vi < visualizers.len() || ti < text_layers.len() {
                    let take_viz = match (visualizers.get(vi), text_layers.get(ti)) {
                        (Some(_), None) => true,
                        (None, Some(_)) => false,
                        (Some(v), Some(t)) => {
                            (v.z_index, v.layer_id.as_str()) <= (t.z_index, t.layer_id.as_str())
                        }
                        (None, None) => break,
                    };
                    if take_viz {
                        let viz = &visualizers[vi];
                        vi += 1;
                        self.draw_visualizer_layer(viz)?;
                    } else {
                        let txt = &text_layers[ti];
                        ti += 1;
                        self.draw_text_layer(txt)?;
                    }
                }
                if flash_active {
                    self.draw_flash_overlay()?;
                }
                if let Some((_, scene_srv)) = offscreen.as_ref() {
                    self.draw_output_mapping_warp(&rtv, scene_srv, mapping)?;
                }
            }

            self.sync_and_publish_external_io(&sc, external_io);

            let hr = unsafe { sc.Present(sync_interval, DXGI_PRESENT(0)) };
            if hr.is_err() {
                let device_lost = hr == DXGI_ERROR_DEVICE_REMOVED || hr == DXGI_ERROR_DEVICE_RESET;
                return Err((device_lost, format!("SwapChain::Present failed: {:?}", hr)));
            }
            Ok(())
        }

        fn render_layers_and_present(
            &mut self,
            blackout: bool,
            flash_active: bool,
            bindings: &[NativeLayerBinding],
            visualizers: &[NativeVisualizerLayerState],
            text_layers: &[NativeTextOverlayLayer],
            mapping: &OutputMappingConfig,
            external_io: &ExternalVideoIoConfig,
            sync_interval: u32,
        ) -> Result<(), (bool, String)> {
            let Some(rtv) = self.rtv.clone() else {
                return Ok(());
            };
            let Some(sc) = self.swap_chain.clone() else {
                return Ok(());
            };

            let offscreen = if blackout {
                None
            } else {
                self.ensure_mapping_pass_and_target(mapping)
            };
            let active_rtv = offscreen
                .as_ref()
                .map(|(scene_rtv, _)| scene_rtv.clone())
                .unwrap_or_else(|| rtv.clone());

            unsafe {
                self.context
                    .OMSetRenderTargets(Some(&[Some(active_rtv.clone())]), None);
                self.context
                    .ClearRenderTargetView(&active_rtv, &[0.0, 0.0, 0.0, 1.0]);
            }

            if !blackout {
                // Three-cursor merge keeps video, image, visualizer, and text layers in exact z-order.
                let mut bi = 0usize;
                let mut vi = 0usize;
                let mut ti = 0usize;
                while bi < bindings.len() || vi < visualizers.len() || ti < text_layers.len() {
                    let b_key = bindings.get(bi).map(|b| (b.z_index, b.layer_id.as_str()));
                    let v_key = visualizers.get(vi).map(|v| (v.z_index, v.layer_id.as_str()));
                    let t_key = text_layers.get(ti).map(|t| (t.z_index, t.layer_id.as_str()));
                    let next = [
                        (0u8, b_key),
                        (1u8, v_key),
                        (2u8, t_key),
                    ]
                    .into_iter()
                    .filter_map(|(kind, k)| k.map(|key| (key, kind)))
                    .min_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
                    match next.map(|(_, kind)| kind) {
                        Some(0) => {
                            let binding = &bindings[bi];
                            bi += 1;
                            if binding.params.opacity <= 0.0001 {
                                continue;
                            }
                            if let Some(ft) = self.layer_textures.get(&binding.source_key) {
                                self.draw_textured_quad(ft, binding.params)?;
                            }
                        }
                        Some(1) => {
                            let viz = &visualizers[vi];
                            vi += 1;
                            self.draw_visualizer_layer(viz)?;
                        }
                        Some(2) => {
                            let txt = &text_layers[ti];
                            ti += 1;
                            self.draw_text_layer(txt)?;
                        }
                        _ => break,
                    }
                }
                if flash_active {
                    self.draw_flash_overlay()?;
                }
                if let Some((_, scene_srv)) = offscreen.as_ref() {
                    self.draw_output_mapping_warp(&rtv, scene_srv, mapping)?;
                }
            }

            self.sync_and_publish_external_io(&sc, external_io);

            let hr = unsafe { sc.Present(sync_interval, DXGI_PRESENT(0)) };
            if hr.is_err() {
                let device_lost = hr == DXGI_ERROR_DEVICE_REMOVED || hr == DXGI_ERROR_DEVICE_RESET;
                return Err((device_lost, format!("SwapChain::Present failed: {:?}", hr)));
            }
            Ok(())
        }
    }

    fn pump_window_messages() {
        let mut msg = MSG::default();
        unsafe {
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).into() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }

    pub struct NativeD3d11Presenter {
        tx: SyncSender<PresenterCommand>,
        status: Arc<Mutex<NativeRendererStatus>>,
        join: Option<JoinHandle<()>>,
    }

    impl NativeD3d11Presenter {
        pub fn spawn() -> Self {
            Self::spawn_with_close_callback(None)
        }

        pub fn spawn_with_close_callback(
            on_close_requested: Option<CloseRequestedCallback>,
        ) -> Self {
            let (tx, rx) = mpsc::sync_channel::<PresenterCommand>(128);
            let status = Arc::new(Mutex::new(NativeRendererStatus {
                d3d11_compiled: true,
                ..NativeRendererStatus::default()
            }));
            let status_worker = Arc::clone(&status);
            let join = thread::Builder::new()
                .name("vjexa-d3d11-presenter".to_string())
                .spawn(move || Self::render_loop(rx, status_worker, on_close_requested))
                .ok();
            Self { tx, status, join }
        }

        fn park_output_closed(
            hwnd: Option<HWND>,
            pipeline: &mut Option<D3d11Pipeline>,
            lifecycle: &mut OutputWindowLifecycle,
            status: &Arc<Mutex<NativeRendererStatus>>,
            dirty: &mut bool,
            fps_window_presents: &mut u64,
            fps_window_start: &mut Instant,
        ) {
            if let Some(h) = hwnd {
                hide_parked_output(h);
            }
            if let Some(p) = pipeline.as_mut() {
                p.has_frame = false;
                p.clear_layer_textures();
                p.release_external_io();
                p.release_visualizer_pass();
                p.release_mapping_pass();
                p.release_text_pass();
            }
            lifecycle.handle_close();
            *dirty = false;
            *fps_window_presents = 0;
            *fps_window_start = Instant::now();
            set_native_d3d11_active(false);
            if let Ok(mut s) = status.lock() {
                s.swapchain_active = false;
                s.output_hwnd_active = false;
                s.presented_fps = 0.0;
                s.visualizer_shader_ready = false;
                s.text_rasterizer_ready = false;
                s.spout_active = false;
                s.spout_error = None;
                s.ndi_active = false;
                s.ndi_error = None;
                s.hw_active_sources = 0;
                s.vram_used_bytes = pipeline.as_ref().map(D3d11Pipeline::vram_used_bytes).unwrap_or(0);
                s.last_error = None;
            }
        }

        fn rebuild_layer_clocks(
            bindings: &[NativeLayerBinding],
            clocks: &mut HashMap<String, PresentationClock>,
        ) {
            let mut state_by_key: HashMap<String, (bool, f64)> = HashMap::new();
            for b in bindings {
                // Static image layers have no frame_queue and must not keep the render loop awake.
                if b.frame_queue.is_none() {
                    continue;
                }
                let spd = clamp_playback_speed(b.speed);
                let entry = state_by_key
                    .entry(b.source_key.clone())
                    .or_insert((false, spd));
                entry.0 = entry.0 || b.playing;
                entry.1 = spd;
            }
            clocks.retain(|k, _| state_by_key.contains_key(k));
            for (key, (any_playing, speed)) in state_by_key {
                let clk = clocks.entry(key).or_default();
                clk.set_playing(any_playing);
                clk.set_speed(speed);
            }
        }

        fn render_loop(
            rx: mpsc::Receiver<PresenterCommand>,
            status: Arc<Mutex<NativeRendererStatus>>,
            on_close_requested: Option<CloseRequestedCallback>,
        ) {
            let mut pipeline: Option<D3d11Pipeline> = None;
            let mut hwnd: Option<HWND> = None;
            let mut window_state: Option<Arc<OutputWindowState>> = None;
            let mut lifecycle = OutputWindowLifecycle::default();
            let mut frame_source: Option<Arc<DecodedFrameQueue>> = None;
            let mut layer_bindings: Vec<NativeLayerBinding> = Vec::new();
            let mut visualizer_layers: Vec<NativeVisualizerLayerState> = Vec::new();
            let mut text_layers: Vec<NativeTextOverlayLayer> = Vec::new();
            let mut layer_clocks: HashMap<String, PresentationClock> = HashMap::new();
            let mut use_multi_layer = false;
            let mut blackout = false;
            let mut flash_active = false;
            let mut params = LayerRenderParams::default();
            let mut output_mapping = OutputMappingConfig::default();
            let mut external_io_cfg = ExternalVideoIoConfig::default();
            let mut recovery = DeviceLossRecovery::new(3);
            let mut dirty = false;
            let mut always_on_top_state = true;
            let mut clock = PresentationClock::default();
            let mut compute_mode = crate::native_engine::ComputeMode::Auto;
            let mut last_clock_tick = Instant::now();
            let mut fps_window_start = Instant::now();
            let mut fps_window_presents = 0u64;
            let mut deferred_cmds = CoalescingCommandQueue::new(128);

            loop {
                while let Some(cmd) = deferred_cmds.pop_front().or_else(|| rx.try_recv().ok()) {
                    match cmd {
                        PresenterCommand::OpenOutput {
                            x,
                            y,
                            width,
                            height,
                            always_on_top,
                        } => {
                            // Discard any stale Esc/WM_CLOSE signal from before this open.
                            if let Some(ws) = window_state.as_ref() {
                                ws.close_requested.store(false, Ordering::Release);
                                ws.pending_display_change.store(false, Ordering::Release);
                                if let Ok(mut pending) = ws.pending_dpi_rect.lock() {
                                    *pending = None;
                                }
                            }
                            always_on_top_state = always_on_top;
                            if pipeline.is_none() {
                                match D3d11Pipeline::new(compute_mode) {
                                    Ok(p) => {
                                        if let Ok(mut s) = status.lock() {
                                            s.device_created = true;
                                            s.adapter_name = Some(p.adapter_name.clone());
                                            s.gpu_class = Some(p.gpu_class);
                                            s.is_hardware_adapter = p.is_hardware;
                                            s.nv12_srv_supported = p.nv12_srv_supported;
                                            s.visualizer_shader_ready = p.visualizer_pass.is_some();
                                            s.visualizer_error = p.visualizer_init_error.clone();
                                            s.text_rasterizer_ready = p.text_rasterizer_ready();
                                            s.text_error = p.text_error();
                                            s.last_error = None;
                                        }
                                        pipeline = Some(p);
                                    }
                                    Err(err) => {
                                        if let Ok(mut s) = status.lock() {
                                            s.device_created = false;
                                            s.swapchain_active = false;
                                            s.output_hwnd_active = false;
                                            s.last_error = Some(err);
                                        }
                                        continue;
                                    }
                                }
                            }

                            // Verify a parked HWND is still valid before reusing it.
                            if let Some(existing) = hwnd {
                                if !unsafe { IsWindow(existing).as_bool() } {
                                    if let Some(p) = pipeline.as_mut() {
                                        p.detach_swapchain();
                                        p.clear_layer_textures();
                                        p.release_visualizer_pass();
                                        p.release_mapping_pass();
                                        p.release_text_pass();
                                    }
                                    layer_clocks.clear();
                                    hwnd = None;
                                    lifecycle.handle_hwnd_invalidated();
                                }
                            }

                            let plan = lifecycle.handle_open(x, y, width, height, always_on_top);
                            let safe_w = width.max(320);
                            let safe_h = height.max(180);

                            if let Some(existing) = hwnd {
                                let mut ready = false;
                                if let Some(p) = pipeline.as_mut() {
                                    let res = if p.swap_chain.is_none() {
                                        p.attach_hwnd(existing, safe_w, safe_h)
                                    } else if plan.needs_swapchain_resize {
                                        p.resize(safe_w, safe_h)
                                    } else {
                                        Ok(())
                                    };
                                    match res {
                                        Ok(()) => {
                                            p.ensure_visualizer_pass();
                                            p.ensure_text_pass();
                                            let viz_ready = p.visualizer_pass.is_some();
                                            let viz_err = p.visualizer_init_error.clone();
                                            let txt_ready = p.text_rasterizer_ready();
                                            let txt_err = p.text_error();
                                            if plan.was_hidden {
                                                // Clear any previous session's frame before revealing.
                                                p.has_frame = false;
                                                let _ = p.render_and_present(
                                                    true,
                                                    false,
                                                    params,
                                                    &[],
                                                    &[],
                                                    &output_mapping,
                                                    &external_io_cfg,
                                                    0,
                                                );
                                            }
                                            if plan.needs_reposition || plan.was_hidden {
                                                show_output_noactivate(
                                                    existing,
                                                    x,
                                                    y,
                                                    safe_w,
                                                    safe_h,
                                                    always_on_top,
                                                );
                                            }
                                            ready = p.swap_chain.is_some();
                                            set_native_d3d11_active(ready);
                                            if let Ok(mut s) = status.lock() {
                                                s.swapchain_active = ready;
                                                s.output_hwnd_active = ready;
                                                s.width = p.width;
                                                s.height = p.height;
                                                s.presented_fps = 0.0;
                                                s.visualizer_shader_ready = viz_ready;
                                                s.visualizer_error = viz_err;
                                                s.text_rasterizer_ready = txt_ready;
                                                s.text_error = txt_err;
                                                s.vram_used_bytes = p.vram_used_bytes();
                                                s.last_error = None;
                                            }
                                        }
                                        Err(err) => {
                                            lifecycle.handle_close();
                                            set_native_d3d11_active(false);
                                            if let Ok(mut s) = status.lock() {
                                                s.swapchain_active = false;
                                                s.output_hwnd_active = false;
                                                s.last_error = Some(err);
                                            }
                                        }
                                    }
                                }
                                dirty = ready;
                            } else {
                                match create_output_hwnd(x, y, safe_w, safe_h, always_on_top) {
                                    Ok((h, ws)) => {
                                        hwnd = Some(h);
                                        window_state = Some(ws);
                                        if let Some(p) = pipeline.as_mut() {
                                            match p.attach_hwnd(h, safe_w, safe_h) {
                                                Ok(()) => {
                                                    p.ensure_visualizer_pass();
                                                    p.ensure_text_pass();
                                                    let viz_ready = p.visualizer_pass.is_some();
                                                    let viz_err = p.visualizer_init_error.clone();
                                                    let txt_ready = p.text_rasterizer_ready();
                                                    let txt_err = p.text_error();
                                                    p.has_frame = false;
                                                    let _ = p.render_and_present(
                                                        true,
                                                        false,
                                                        params,
                                                        &[],
                                                        &[],
                                                        &output_mapping,
                                                        &external_io_cfg,
                                                        0,
                                                    );
                                                    show_output_noactivate(
                                                        h,
                                                        x,
                                                        y,
                                                        safe_w,
                                                        safe_h,
                                                        always_on_top,
                                                    );
                                                    set_native_d3d11_active(true);
                                                    if let Ok(mut s) = status.lock() {
                                                        s.swapchain_active = true;
                                                        s.output_hwnd_active = true;
                                                        s.width = p.width;
                                                        s.height = p.height;
                                                        s.presented_fps = 0.0;
                                                        s.visualizer_shader_ready = viz_ready;
                                                        s.visualizer_error = viz_err;
                                                        s.text_rasterizer_ready = txt_ready;
                                                        s.text_error = txt_err;
                                                        s.vram_used_bytes = p.vram_used_bytes();
                                                        s.last_error = None;
                                                    }
                                                    dirty = true;
                                                }
                                                Err(err) => {
                                                    lifecycle.handle_close();
                                                    if let Ok(mut s) = status.lock() {
                                                        s.swapchain_active = false;
                                                        s.output_hwnd_active = false;
                                                        s.last_error = Some(err);
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    Err(err) => {
                                        lifecycle.handle_hwnd_invalidated();
                                        if let Ok(mut s) = status.lock() {
                                            s.output_hwnd_active = false;
                                            s.swapchain_active = false;
                                            s.last_error = Some(err);
                                        }
                                    }
                                }
                            }
                            if use_multi_layer && !layer_bindings.is_empty() && lifecycle.visible {
                                Self::rebuild_layer_clocks(&layer_bindings, &mut layer_clocks);
                            }
                            fps_window_start = Instant::now();
                            fps_window_presents = 0;
                        }
                        PresenterCommand::ResizeOutput {
                            x,
                            y,
                            width,
                            height,
                        } => {
                            let safe_w = width.max(320);
                            let safe_h = height.max(180);
                            lifecycle.last_rect = Some((x, y, safe_w, safe_h));
                            if lifecycle.visible {
                                if let Some(h) = hwnd {
                                    show_output_noactivate(
                                        h,
                                        x,
                                        y,
                                        safe_w,
                                        safe_h,
                                        always_on_top_state,
                                    );
                                }
                            }
                            if let Some(p) = pipeline.as_mut() {
                                match p.resize(safe_w, safe_h) {
                                    Ok(()) => {
                                        if let Ok(mut s) = status.lock() {
                                            s.width = p.width;
                                            s.height = p.height;
                                        }
                                    }
                                    Err(err) => {
                                        if let Ok(mut s) = status.lock() {
                                            s.last_error = Some(err);
                                        }
                                    }
                                }
                            }
                            if lifecycle.visible {
                                dirty = true;
                            }
                        }
                        PresenterCommand::SetFrameSource(src) => {
                            let switch_single = src.is_some();
                            frame_source = src;
                            if switch_single {
                                use_multi_layer = false;
                                layer_bindings.clear();
                                layer_clocks.clear();
                                if let Some(p) = pipeline.as_mut() {
                                    p.clear_layer_textures();
                                }
                            }
                        }
                        PresenterCommand::SetLayerBindings(mut bindings) => {
                            bindings.sort_by(|a, b| {
                                a.z_index
                                    .cmp(&b.z_index)
                                    .then_with(|| a.layer_id.cmp(&b.layer_id))
                            });
                            let active_keys: HashSet<String> = bindings
                                .iter()
                                .map(|b| b.source_key.clone())
                                .collect();
                            Self::rebuild_layer_clocks(&bindings, &mut layer_clocks);
                            if let Some(p) = pipeline.as_mut() {
                                p.retain_source_textures(&active_keys);
                                for b in &bindings {
                                    if let Some(static_frame) = b.static_frame.as_ref() {
                                        match p.upload_static_frame_for_source(
                                            &b.source_key,
                                            static_frame,
                                            b.static_frame_generation,
                                        ) {
                                            Ok(true) => {
                                                if let Ok(mut s) = status.lock() {
                                                    s.last_frame_format = Some(static_frame.format);
                                                }
                                            }
                                            Ok(false) => {}
                                            Err(err) => {
                                                if let Ok(mut s) = status.lock() {
                                                    s.last_error = Some(err);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            use_multi_layer = true;
                            layer_bindings = bindings;
                            dirty = true;
                        }
                        PresenterCommand::SetVisualizerLayers(mut layers) => {
                            layers.sort_by(|a, b| {
                                a.z_index
                                    .cmp(&b.z_index)
                                    .then_with(|| a.layer_id.cmp(&b.layer_id))
                            });
                            visualizer_layers = layers;
                            if lifecycle.visible {
                                dirty = true;
                            }
                        }
                        PresenterCommand::SetTextLayers(mut layers) => {
                            layers.sort_by(|a, b| {
                                a.z_index
                                    .cmp(&b.z_index)
                                    .then_with(|| a.layer_id.cmp(&b.layer_id))
                            });
                            text_layers = layers;
                            if lifecycle.visible {
                                dirty = true;
                            }
                        }
                        PresenterCommand::SetLoopMode(mode) => {
                            #[cfg(feature = "d3d11va-mf")]
                            if let Some(p) = pipeline.as_mut() {
                                p.set_hw_loop_mode(mode);
                            }
                            if let Ok(mut s) = status.lock() {
                                s.loop_mode = mode;
                            }
                            if lifecycle.visible {
                                dirty = true;
                            }
                        }
                        PresenterCommand::SetPlaybackState { playing, speed } => {
                            let safe_speed = clamp_playback_speed(speed);
                            #[cfg(feature = "d3d11va-mf")]
                            if let Some(p) = pipeline.as_mut() {
                                p.set_hw_playback_speed(safe_speed);
                            }
                            clock.set_playing(playing);
                            clock.set_speed(safe_speed);
                            last_clock_tick = Instant::now();
                            if !playing {
                                if let Ok(mut s) = status.lock() {
                                    s.presented_fps = 0.0;
                                }
                            }
                        }
                        PresenterCommand::ResetClock {
                            position_ms,
                            playing,
                            speed,
                        } => {
                            let safe_speed = clamp_playback_speed(speed);
                            clock.reset_for_seek(position_ms);
                            clock.set_playing(playing);
                            clock.set_speed(safe_speed);
                            #[cfg(feature = "d3d11va-mf")]
                            if let Some(p) = pipeline.as_mut() {
                                p.queue_hw_seek_100ns(position_ms, true);
                            }
                            last_clock_tick = Instant::now();
                            fps_window_start = Instant::now();
                            fps_window_presents = 0;
                            if let Ok(mut s) = status.lock() {
                                s.clock_drift_ms = 0.0;
                                s.presented_fps = 0.0;
                            }
                            dirty = true;
                        }
                        PresenterCommand::SetTargetClock {
                            position_ms,
                            playing,
                            speed,
                        } => {
                            let safe_speed = clamp_playback_speed(speed);
                            clock.sync_external_clock(position_ms, playing, safe_speed);
                            let drift = clock.last_drift_ms();
                            #[cfg(feature = "d3d11va-mf")]
                            if let Some(p) = pipeline.as_mut() {
                                if !playing || drift.abs() > 400.0 {
                                    p.queue_hw_seek_100ns(position_ms, false);
                                }
                            }
                            if let Ok(mut s) = status.lock() {
                                s.clock_drift_ms = drift;
                                if !playing {
                                    s.presented_fps = 0.0;
                                }
                            }
                        }
                        PresenterCommand::SetBlackout(val) => {
                            blackout = val;
                            dirty = true;
                        }
                        PresenterCommand::SetFlash(val) => {
                            flash_active = val;
                            dirty = true;
                        }
                        PresenterCommand::SetFitCover(cover) => {
                            params.cover = cover;
                            dirty = true;
                        }
                        PresenterCommand::SetMirror(mirror) => {
                            params.mirror_x = mirror;
                            dirty = true;
                        }
                        PresenterCommand::SetBlendMode(mode) => {
                            params.blend_mode =
                                crate::native_engine::d3d11_renderer::blend_mode_shader_id(&mode);
                            dirty = true;
                        }
                        PresenterCommand::SetEffects {
                            opacity,
                            brightness,
                            contrast,
                            saturation,
                            invert,
                            hue_shift_rad,
                            vignette,
                            rgb_split,
                            offset_x,
                            offset_y,
                            scale_x,
                            scale_y,
                            rotation_rad,
                        } => {
                            params.opacity = opacity;
                            params.brightness = brightness;
                            params.contrast = contrast;
                            params.saturation = saturation;
                            params.invert = invert;
                            params.hue_shift_rad = hue_shift_rad;
                            params.vignette = vignette;
                            params.rgb_split = rgb_split;
                            params.offset_x = offset_x;
                            params.offset_y = offset_y;
                            params.scale_x = scale_x;
                            params.scale_y = scale_y;
                            params.rotation_rad = rotation_rad;
                            dirty = true;
                        }
                        PresenterCommand::SetOutputMapping(cfg) => {
                            output_mapping = cfg.sanitized();
                            dirty = true;
                        }
                        PresenterCommand::SetExternalVideoIo(cfg) => {
                            external_io_cfg = cfg;
                            if !external_io_cfg.spout_sender_enabled
                                && !external_io_cfg.ndi_sender_enabled
                            {
                                if let Some(p) = pipeline.as_mut() {
                                    p.release_external_io();
                                }
                                if let Ok(mut s) = status.lock() {
                                    s.spout_active = false;
                                    s.spout_error = None;
                                    s.ndi_active = false;
                                    s.ndi_error = None;
                                }
                            } else {
                                dirty = true;
                            }
                        }
                        PresenterCommand::SetComputeMode(new_mode) => {
                            if new_mode != compute_mode {
                                let prev_mode = compute_mode;
                                if let Some(mut old_p) = pipeline.take() {
                                    let prev_w = old_p.width.max(320);
                                    let prev_h = old_p.height.max(180);
                                    old_p.clear_layer_textures();
                                    old_p.release_external_io();
                                    old_p.release_visualizer_pass();
                                    old_p.release_mapping_pass();
                                    old_p.release_text_pass();
                                    old_p.detach_swapchain();
                                    drop(old_p);
                                    match D3d11Pipeline::new(new_mode) {
                                        Ok(mut new_p) => {
                                            compute_mode = new_mode;
                                            if let Some(h) = hwnd {
                                                match new_p.attach_hwnd(h, prev_w, prev_h) {
                                                    Ok(()) => {
                                                        let active = lifecycle.visible;
                                                        set_native_d3d11_active(active);
                                                        if let Ok(mut s) = status.lock() {
                                                            s.device_created = true;
                                                            s.swapchain_active = active;
                                                            s.output_hwnd_active = active;
                                                            s.adapter_name =
                                                                Some(new_p.adapter_name.clone());
                                                            s.gpu_class = Some(new_p.gpu_class);
                                                            s.is_hardware_adapter =
                                                                new_p.is_hardware;
                                                            s.nv12_srv_supported =
                                                                new_p.nv12_srv_supported;
                                                            s.visualizer_shader_ready =
                                                                new_p.visualizer_pass.is_some();
                                                            s.visualizer_error =
                                                                new_p.visualizer_init_error.clone();
                                                            s.text_rasterizer_ready =
                                                                new_p.text_rasterizer_ready();
                                                            s.text_error = new_p.text_error();
                                                            s.spout_active = false;
                                                            s.spout_error = None;
                                                            s.ndi_active = false;
                                                            s.ndi_error = None;
                                                            s.vram_used_bytes = new_p.vram_used_bytes();
                                                            s.last_error = None;
                                                        }
                                                        if active {
                                                            dirty = true;
                                                        }
                                                    }
                                                    Err(err) => {
                                                        set_native_d3d11_active(false);
                                                        if let Ok(mut s) = status.lock() {
                                                            s.device_created = true;
                                                            s.adapter_name =
                                                                Some(new_p.adapter_name.clone());
                                                            s.gpu_class = Some(new_p.gpu_class);
                                                            s.is_hardware_adapter =
                                                                new_p.is_hardware;
                                                            s.nv12_srv_supported =
                                                                new_p.nv12_srv_supported;
                                                            s.swapchain_active = false;
                                                            s.output_hwnd_active = false;
                                                            s.visualizer_shader_ready = false;
                                                            s.visualizer_error =
                                                                new_p.visualizer_init_error.clone();
                                                            s.text_rasterizer_ready = false;
                                                            s.text_error = new_p.text_error();
                                                            s.spout_active = false;
                                                            s.spout_error = None;
                                                            s.ndi_active = false;
                                                            s.ndi_error = None;
                                                            s.presented_fps = 0.0;
                                                            s.last_error = Some(err);
                                                        }
                                                    }
                                                }
                                            } else if let Ok(mut s) = status.lock() {
                                                set_native_d3d11_active(false);
                                                s.device_created = true;
                                                s.swapchain_active = false;
                                                s.output_hwnd_active = false;
                                                s.adapter_name = Some(new_p.adapter_name.clone());
                                                s.gpu_class = Some(new_p.gpu_class);
                                                s.is_hardware_adapter = new_p.is_hardware;
                                                s.nv12_srv_supported = new_p.nv12_srv_supported;
                                                s.visualizer_shader_ready =
                                                    new_p.visualizer_pass.is_some();
                                                s.visualizer_error =
                                                    new_p.visualizer_init_error.clone();
                                                s.text_rasterizer_ready =
                                                    new_p.text_rasterizer_ready();
                                                s.text_error = new_p.text_error();
                                                s.spout_active = false;
                                                s.spout_error = None;
                                                s.ndi_active = false;
                                                s.ndi_error = None;
                                                s.last_error = None;
                                            }
                                            pipeline = Some(new_p);
                                        }
                                        Err(err) => {
                                            compute_mode = prev_mode;
                                            set_native_d3d11_active(false);
                                            if let Ok(mut s) = status.lock() {
                                                s.device_created = false;
                                                s.swapchain_active = false;
                                                s.output_hwnd_active = false;
                                                s.visualizer_shader_ready = false;
                                                s.text_rasterizer_ready = false;
                                                s.spout_active = false;
                                                s.spout_error = None;
                                                s.ndi_active = false;
                                                s.ndi_error = None;
                                                s.presented_fps = 0.0;
                                                s.last_error = Some(err);
                                            }
                                        }
                                    }
                                } else {
                                    compute_mode = new_mode;
                                }
                            }
                        }
                        PresenterCommand::CloseOutput => {
                            // Park/hide the HWND & swapchain instead of destroying them so
                            // re-opening does not re-trigger GPU overlay/DWM hooks or lag.
                            if let Some(ws) = window_state.as_ref() {
                                ws.close_requested.store(false, Ordering::Release);
                            }
                            visualizer_layers.clear();
                            text_layers.clear();
                            layer_clocks.clear();
                            flash_active = false;
                            Self::park_output_closed(
                                hwnd,
                                &mut pipeline,
                                &mut lifecycle,
                                &status,
                                &mut dirty,
                                &mut fps_window_presents,
                                &mut fps_window_start,
                            );
                        }
                        PresenterCommand::Shutdown => {
                            if let Some(ws) = window_state.as_ref() {
                                ws.close_requested.store(false, Ordering::Release);
                            }
                            layer_bindings.clear();
                            visualizer_layers.clear();
                            text_layers.clear();
                            layer_clocks.clear();
                            if let Some(p) = pipeline.as_mut() {
                                p.clear_layer_textures();
                                p.release_external_io();
                                p.release_visualizer_pass();
                                p.release_mapping_pass();
                                p.release_text_pass();
                                p.detach_swapchain();
                            }
                            drop(pipeline);
                            if lifecycle.handle_shutdown() {
                                if let Some(h) = hwnd.take() {
                                    unsafe {
                                        let _ = DestroyWindow(h);
                                    }
                                }
                            }
                            drop(window_state);
                            set_native_d3d11_active(false);
                            if let Ok(mut s) = status.lock() {
                                s.spout_active = false;
                                s.spout_error = None;
                                s.ndi_active = false;
                                s.ndi_error = None;
                                s.swapchain_active = false;
                                s.output_hwnd_active = false;
                                s.device_created = false;
                                s.visualizer_shader_ready = false;
                                s.text_rasterizer_ready = false;
                                s.hw_active_sources = 0;
                                s.vram_used_bytes = 0;
                                s.presented_fps = 0.0;
                            }
                            return;
                        }
                    }
                }

                // Always pump Win32 messages (even when parked/hidden) so Windows never
                // marks the output HWND as "Not Responding".
                if let Some(h) = hwnd {
                    pump_window_messages();
                    if !unsafe { IsWindow(h).as_bool() } {
                        if let Some(p) = pipeline.as_mut() {
                            p.clear_layer_textures();
                            p.release_external_io();
                            p.release_visualizer_pass();
                            p.release_mapping_pass();
                            p.release_text_pass();
                            p.detach_swapchain();
                        }
                        visualizer_layers.clear();
                        text_layers.clear();
                        layer_clocks.clear();
                        flash_active = false;
                        hwnd = None;
                        window_state = None;
                        let was_visible = lifecycle.visible;
                        lifecycle.handle_hwnd_invalidated();
                        dirty = false;
                        set_native_d3d11_active(false);
                        if let Ok(mut s) = status.lock() {
                            s.spout_active = false;
                            s.spout_error = None;
                            s.ndi_active = false;
                            s.ndi_error = None;
                            s.swapchain_active = false;
                            s.output_hwnd_active = false;
                            s.hw_active_sources = 0;
                            s.presented_fps = 0.0;
                            s.last_error = None;
                        }
                        if was_visible {
                            if let Some(cb) = on_close_requested.as_ref() {
                                cb();
                            }
                        }
                    }
                }

                // Handle mixed-DPI moves (`WM_DPICHANGED`) and display topology updates (`WM_DISPLAYCHANGE`).
                if let Some(ws) = window_state.as_ref() {
                    let dpi_rect = ws.pending_dpi_rect.lock().ok().and_then(|mut g| g.take());
                    let display_changed = ws.pending_display_change.swap(false, Ordering::AcqRel);
                    if let Some((nx, ny, nw, nh)) = dpi_rect {
                        lifecycle.last_rect = Some((nx, ny, nw, nh));
                        if lifecycle.visible {
                            if let Some(h) = hwnd {
                                show_output_noactivate(h, nx, ny, nw, nh, always_on_top_state);
                            }
                        }
                        if let Some(p) = pipeline.as_mut() {
                            if p.resize(nw, nh).is_ok() {
                                if let Ok(mut s) = status.lock() {
                                    s.width = p.width;
                                    s.height = p.height;
                                }
                            }
                        }
                        if lifecycle.visible {
                            dirty = true;
                        }
                    } else if display_changed && lifecycle.visible {
                        if let (Some((lx, ly, lw, lh)), Some(p)) =
                            (lifecycle.last_rect, pipeline.as_mut())
                        {
                            if let Some(h) = hwnd {
                                show_output_noactivate(h, lx, ly, lw, lh, always_on_top_state);
                            }
                            if p.resize(lw, lh).is_ok() {
                                if let Ok(mut s) = status.lock() {
                                    s.width = p.width;
                                    s.height = p.height;
                                }
                            }
                            dirty = true;
                        }
                    }
                }

                let close_requested = window_state
                    .as_ref()
                    .map(|ws| ws.close_requested.swap(false, Ordering::AcqRel))
                    .unwrap_or(false);
                if close_requested {
                    if lifecycle.handle_user_close_request() {
                        visualizer_layers.clear();
                        text_layers.clear();
                        layer_clocks.clear();
                        flash_active = false;
                        Self::park_output_closed(
                            hwnd,
                            &mut pipeline,
                            &mut lifecycle,
                            &status,
                            &mut dirty,
                            &mut fps_window_presents,
                            &mut fps_window_start,
                        );
                        if let Some(cb) = on_close_requested.as_ref() {
                            cb();
                        }
                    }
                }

                // While parked/hidden, consume zero CPU/GPU on frame decoding/uploading.
                if !lifecycle.visible {
                    last_clock_tick = Instant::now();
                    thread::sleep(Duration::from_millis(32));
                    continue;
                }

                // Advance true wall-clock presentation timer (paused / unanchored is a no-op).
                let now = Instant::now();
                let elapsed_us = now.duration_since(last_clock_tick).as_secs_f64() * 1_000_000.0;
                last_clock_tick = now;
                clock.advance_wall_us(elapsed_us);

                // PTS-paced frame selection: peeks metadata without popping future frames,
                // holds current GPU texture until due, drops only genuinely late frames,
                // and recycles frame buffers back into the bounded queue pool.
                let mut sleep_ms = 16u64;
                if use_multi_layer {
                    for clk in layer_clocks.values_mut() {
                        clk.advance_wall_us(elapsed_us);
                    }
                    let mut polled_keys: HashSet<String> = HashSet::new();
                    let mut min_sleep_ms = 16u64;
                    let mut total_dropped_late = 0u64;
                    for binding in &layer_bindings {
                        // Never poll/upload the same shared source twice for duplicate layers.
                        if !polled_keys.insert(binding.source_key.clone()) {
                            continue;
                        }
                        if let Some(static_frame) = binding.static_frame.as_ref() {
                            if let Some(p) = pipeline.as_mut() {
                                match p.upload_static_frame_for_source(
                                    &binding.source_key,
                                    static_frame,
                                    binding.static_frame_generation,
                                ) {
                                    Ok(true) => {
                                        dirty = true;
                                        if let Ok(mut s) = status.lock() {
                                            s.last_frame_format = Some(static_frame.format);
                                        }
                                    }
                                    Ok(false) => {}
                                    Err(err) => {
                                        if let Ok(mut s) = status.lock() {
                                            s.last_error = Some(err);
                                        }
                                    }
                                }
                            }
                            continue;
                        }
                        #[cfg(feature = "d3d11va-mf")]
                        {
                            // Bug B fix: poll d3d11va-mf BEFORE checking `binding.frame_queue`
                            // so zero-copy MF layers run without spawning duplicate FFmpeg workers.
                            if binding.source_kind == NativeLayerSourceKind::Video {
                                if let Some(p) = pipeline.as_mut() {
                                    match p.poll_hw_frame_for_source(
                                        &binding.source_key,
                                        &binding.path,
                                        binding.playing,
                                        binding.loop_enabled,
                                    ) {
                                        HwPollResult::FrameReady(px_fmt) => {
                                            dirty = true;
                                            min_sleep_ms = min_sleep_ms.min(4);
                                            if let Ok(mut s) = status.lock() {
                                                // Bug C fix: record truthful format (Nv12 vs P010).
                                                s.last_frame_format = Some(px_fmt);
                                                s.hw_decode_verified = true;
                                                s.hw_active_sources = p.hw_active_sources();
                                                s.hw_failed_paths = p.hw_failed_paths_snapshot();
                                                s.vram_used_bytes = p.vram_used_bytes();
                                            }
                                            continue;
                                        }
                                        HwPollResult::Waiting => {
                                            min_sleep_ms = min_sleep_ms.min(4);
                                            continue;
                                        }
                                        HwPollResult::DeviceLost(err) => {
                                            if let Ok(mut s) = status.lock() {
                                                s.hw_active_sources = p.hw_active_sources();
                                                s.hw_failed_paths = p.hw_failed_paths_snapshot();
                                                s.last_error = Some(err);
                                            }
                                        }
                                        HwPollResult::FallbackToFfmpeg => {
                                            if let Ok(mut s) = status.lock() {
                                                s.hw_active_sources = p.hw_active_sources();
                                                s.hw_failed_paths = p.hw_failed_paths_snapshot();
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        let Some(frame_queue) = binding.frame_queue.as_ref() else {
                            continue;
                        };
                        let clk = layer_clocks.entry(binding.source_key.clone()).or_default();
                        let poll = poll_next_frame_paced(frame_queue, clk);
                        min_sleep_ms = min_sleep_ms.min(poll.wait_ms.clamp(1, 16));
                        total_dropped_late = total_dropped_late.saturating_add(poll.dropped_late);
                        if let Some(frame) = poll.frame_to_upload {
                            let frame_fmt = frame.format;
                            if let Some(p) = pipeline.as_mut() {
                                match p.upload_frame_for_source(&binding.source_key, &frame) {
                                    Ok(()) => {
                                        dirty = true;
                                        if let Ok(mut s) = status.lock() {
                                            s.last_frame_format = Some(frame_fmt);
                                            s.clock_drift_ms = clk.last_drift_ms();
                                        }
                                    }
                                    Err(err) => {
                                        if let Ok(mut s) = status.lock() {
                                            s.last_error = Some(err);
                                        }
                                    }
                                }
                            }
                            frame_queue.recycle_frame(frame);
                        }
                    }
                    if total_dropped_late > 0 {
                        if let Ok(mut s) = status.lock() {
                            s.dropped_late_frames =
                                s.dropped_late_frames.saturating_add(total_dropped_late);
                        }
                    }
                    sleep_ms = min_sleep_ms;
                } else if let Some(q) = frame_source.as_ref() {
                    let poll = poll_next_frame_paced(q, &mut clock);
                    sleep_ms = poll.wait_ms.clamp(1, 16);

                    if poll.dropped_late > 0 {
                        if let Ok(mut s) = status.lock() {
                            s.dropped_late_frames =
                                s.dropped_late_frames.saturating_add(poll.dropped_late);
                        }
                    }

                    if let Some(frame) = poll.frame_to_upload {
                        let frame_fmt = frame.format;
                        if let Some(p) = pipeline.as_mut() {
                            match p.upload_frame(&frame) {
                                Ok(()) => {
                                    dirty = true;
                                    if let Ok(mut s) = status.lock() {
                                        s.last_frame_format = Some(frame_fmt);
                                        s.clock_drift_ms = clock.last_drift_ms();
                                    }
                                }
                                Err(err) => {
                                    if let Ok(mut s) = status.lock() {
                                        s.last_error = Some(err);
                                    }
                                }
                            }
                        }
                        q.recycle_frame(frame);
                    }
                }

                if dirty && hwnd.is_some() {
                    if let Some(p) = pipeline.as_mut() {
                        let present_res = if use_multi_layer {
                            p.render_layers_and_present(
                                blackout,
                                flash_active,
                                &layer_bindings,
                                &visualizer_layers,
                                &text_layers,
                                &output_mapping,
                                &external_io_cfg,
                                1,
                            )
                        } else {
                            p.render_and_present(
                                blackout,
                                flash_active,
                                params,
                                &visualizer_layers,
                                &text_layers,
                                &output_mapping,
                                &external_io_cfg,
                                1,
                            )
                        };
                        let txt_ready = p.text_rasterizer_ready();
                        let txt_err = p.text_error();
                        let io_state = p.external_io_runtime_state();
                        match present_res {
                            Ok(()) => {
                                dirty = false;
                                recovery.record_healthy_frame();
                                fps_window_presents = fps_window_presents.saturating_add(1);
                                let win_elapsed = fps_window_start.elapsed().as_secs_f64();
                                let updated_fps = if win_elapsed >= 0.5 {
                                    let fps = (fps_window_presents as f64) / win_elapsed;
                                    fps_window_start = Instant::now();
                                    fps_window_presents = 0;
                                    Some(fps)
                                } else {
                                    None
                                };
                                p.sync_vram_accounting();
                                let vram_used = p.vram_used_bytes();
                                let hw_active = p.hw_active_sources();
                                let hw_failed = p.hw_failed_paths_snapshot();
                                if let Ok(mut s) = status.lock() {
                                    s.presented_frames = s.presented_frames.saturating_add(1);
                                    s.text_rasterizer_ready = txt_ready;
                                    s.text_error = txt_err;
                                    s.spout_active = io_state.spout_active;
                                    s.spout_error = io_state.spout_error;
                                    s.ndi_active = io_state.ndi_active;
                                    s.ndi_error = io_state.ndi_error;
                                    s.hw_active_sources = hw_active;
                                    s.hw_failed_paths = hw_failed;
                                    s.vram_used_bytes = vram_used;
                                    if let Some(fps) = updated_fps {
                                        s.presented_fps = fps;
                                    }
                                }
                            }
                            Err((device_lost, err)) => {
                                if device_lost && recovery.record_device_lost() {
                                    let delay = Duration::from_millis(recovery.backoff_ms());
                                    set_native_d3d11_active(false);
                                    if let Ok(mut s) = status.lock() {
                                        s.device_lost_recoveries =
                                            s.device_lost_recoveries.saturating_add(1);
                                        s.text_rasterizer_ready = false;
                                        s.spout_active = false;
                                        s.ndi_active = false;
                                        s.hw_active_sources = 0;
                                        s.hw_failed_paths.clear();
                                        s.vram_used_bytes = 0;
                                        s.last_error = Some(format!(
                                            "{} (recreating device, attempt {})",
                                            err, recovery.attempts
                                        ));
                                    }
                                    p.clear_layer_textures();
                                    #[cfg(feature = "d3d11va-mf")]
                                    p.record_hw_device_lost();
                                    p.release_external_io();
                                    p.release_visualizer_pass();
                                    p.release_mapping_pass();
                                    p.release_text_pass();
                                    p.detach_swapchain();
                                    pipeline = None;
                                    let mut cancelled_during_backoff = false;
                                    let wake = Instant::now() + delay;
                                    while Instant::now() < wake {
                                        pump_window_messages();
                                        let close_during_backoff = window_state
                                            .as_ref()
                                            .map(|ws| {
                                                ws.close_requested.swap(false, Ordering::AcqRel)
                                            })
                                            .unwrap_or(false);
                                        if close_during_backoff {
                                            let notify = lifecycle.handle_user_close_request();
                                            Self::park_output_closed(
                                                hwnd,
                                                &mut pipeline,
                                                &mut lifecycle,
                                                &status,
                                                &mut dirty,
                                                &mut fps_window_presents,
                                                &mut fps_window_start,
                                            );
                                            if let Ok(mut s) = status.lock() {
                                                s.device_created = false;
                                            }
                                            if notify {
                                                if let Some(cb) = on_close_requested.as_ref() {
                                                    cb();
                                                }
                                            }
                                            cancelled_during_backoff = true;
                                            break;
                                        }
                                        match rx.try_recv() {
                                            Ok(PresenterCommand::Shutdown) => {
                                                if let Some(ws) = window_state.as_ref() {
                                                    ws.close_requested
                                                        .store(false, Ordering::Release);
                                                }
                                                deferred_cmds.clear();
                                                layer_bindings.clear();
                                                visualizer_layers.clear();
                                                text_layers.clear();
                                                layer_clocks.clear();
                                                if lifecycle.handle_shutdown() {
                                                    if let Some(h) = hwnd.take() {
                                                        unsafe {
                                                            let _ = DestroyWindow(h);
                                                        }
                                                    }
                                                }
                                                drop(window_state);
                                                set_native_d3d11_active(false);
                                                if let Ok(mut s) = status.lock() {
                                                    s.swapchain_active = false;
                                                    s.output_hwnd_active = false;
                                                    s.device_created = false;
                                                    s.presented_fps = 0.0;
                                                }
                                                return;
                                            }
                                            Ok(PresenterCommand::CloseOutput) => {
                                                if let Some(ws) = window_state.as_ref() {
                                                    ws.close_requested
                                                        .store(false, Ordering::Release);
                                                }
                                                deferred_cmds.clear();
                                                visualizer_layers.clear();
                                                text_layers.clear();
                                                layer_clocks.clear();
                                                flash_active = false;
                                                Self::park_output_closed(
                                                    hwnd,
                                                    &mut pipeline,
                                                    &mut lifecycle,
                                                    &status,
                                                    &mut dirty,
                                                    &mut fps_window_presents,
                                                    &mut fps_window_start,
                                                );
                                                if let Ok(mut s) = status.lock() {
                                                    s.device_created = false;
                                                }
                                                cancelled_during_backoff = true;
                                                break;
                                            }
                                            Ok(other) => {
                                                deferred_cmds.push(other);
                                            }
                                            Err(_) => {}
                                        }
                                        thread::sleep(Duration::from_millis(16));
                                    }
                                    if !cancelled_during_backoff {
                                        let mut recovered = false;
                                        let mut recover_err: Option<String> = None;
                                        if let Some(h) = hwnd {
                                            if unsafe { IsWindow(h).as_bool() } {
                                                match D3d11Pipeline::new(compute_mode) {
                                                    Ok(mut new_p) => {
                                                        let w = status
                                                            .lock()
                                                            .map(|s| s.width)
                                                            .unwrap_or(1920)
                                                            .max(320);
                                                        let hh = status
                                                            .lock()
                                                            .map(|s| s.height)
                                                            .unwrap_or(1080)
                                                            .max(180);
                                                        match new_p.attach_hwnd(h, w, hh) {
                                                            Ok(()) => {
                                                                set_native_d3d11_active(true);
                                                                if let Ok(mut s) = status.lock() {
                                                                    s.device_created = true;
                                                                    s.swapchain_active = true;
                                                                    s.adapter_name = Some(
                                                                        new_p.adapter_name.clone(),
                                                                    );
                                                                    s.gpu_class =
                                                                        Some(new_p.gpu_class);
                                                                    s.is_hardware_adapter =
                                                                        new_p.is_hardware;
                                                                    s.nv12_srv_supported =
                                                                        new_p.nv12_srv_supported;
                                                                    s.visualizer_shader_ready =
                                                                        new_p.visualizer_pass.is_some();
                                                                    s.visualizer_error =
                                                                        new_p.visualizer_init_error.clone();
                                                                    s.text_rasterizer_ready =
                                                                        new_p.text_rasterizer_ready();
                                                                    s.text_error =
                                                                        new_p.text_error();
                                                                    s.vram_used_bytes =
                                                                        new_p.vram_used_bytes();
                                                                    s.last_error = None;
                                                                }
                                                                unsafe {
                                                                    let insert_after = if always_on_top_state {
                                                                        HWND_TOPMOST
                                                                    } else {
                                                                        HWND_NOTOPMOST
                                                                    };
                                                                    let _ = SetWindowPos(
                                                                        h,
                                                                        insert_after,
                                                                        0,
                                                                        0,
                                                                        0,
                                                                        0,
                                                                        SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                                                                    );
                                                                }
                                                                pipeline = Some(new_p);
                                                                dirty = true;
                                                                recovered = true;
                                                            }
                                                            Err(e) => recover_err = Some(e),
                                                        }
                                                    }
                                                    Err(e) => recover_err = Some(e),
                                                }
                                            }
                                        }
                                        if !recovered {
                                            dirty = false;
                                            set_native_d3d11_active(false);
                                            if let Ok(mut s) = status.lock() {
                                                s.device_created = false;
                                                s.swapchain_active = false;
                                                s.visualizer_shader_ready = false;
                                                s.presented_fps = 0.0;
                                                s.last_error = Some(
                                                    recover_err.unwrap_or_else(|| {
                                                        format!("{} (device recovery failed)", err)
                                                    }),
                                                );
                                            }
                                        }
                                    }
                                } else {
                                    dirty = false;
                                    set_native_d3d11_active(false);
                                    if device_lost {
                                        p.clear_layer_textures();
                                        p.release_external_io();
                                        p.release_visualizer_pass();
                                        p.release_mapping_pass();
                                        p.release_text_pass();
                                        p.detach_swapchain();
                                        pipeline = None;
                                    }
                                    if let Ok(mut s) = status.lock() {
                                        if device_lost {
                                            s.device_created = false;
                                            s.visualizer_shader_ready = false;
                                            s.text_rasterizer_ready = false;
                                            s.spout_active = false;
                                            s.spout_error = None;
                                            s.ndi_active = false;
                                            s.ndi_error = None;
                                        }
                                        s.swapchain_active = false;
                                        s.presented_fps = 0.0;
                                        s.last_error = Some(err);
                                    }
                                }
                            }
                        }
                    }
                } else {
                    let any_playing = if use_multi_layer {
                        layer_clocks.values().any(PresentationClock::is_playing)
                    } else {
                        clock.is_playing()
                    };
                    let wait = match hwnd {
                        Some(h) if unsafe { IsIconic(h).as_bool() } => 32,
                        Some(_) if !any_playing => 32,
                        Some(_) => sleep_ms,
                        None => 32,
                    };
                    thread::sleep(Duration::from_millis(wait));
                }
            }
        }

        pub fn send(&self, cmd: PresenterCommand) -> Result<(), String> {
            let critical = is_critical_presenter_command(&cmd);
            match self.tx.try_send(cmd) {
                Ok(()) => Ok(()),
                Err(mpsc::TrySendError::Full(cmd)) if critical => self
                    .tx
                    .send(cmd)
                    .map_err(|_| "D3D11 presenter command channel closed".to_string()),
                Err(_) => Err("D3D11 presenter command channel full or closed".to_string()),
            }
        }

        pub fn status(&self) -> NativeRendererStatus {
            self.status
                .lock()
                .map(|s| s.clone())
                .unwrap_or_default()
        }

        pub fn shutdown(&mut self) {
            let _ = self.tx.send(PresenterCommand::Shutdown);
            if let Some(handle) = self.join.take() {
                let _ = handle.join();
            }
        }
    }

    impl Drop for NativeD3d11Presenter {
        fn drop(&mut self) {
            self.shutdown();
        }
    }

    /// Runs a real offscreen 4x 1080p60 Direct3D 11 GPU composition soak pass
    /// exercising textured quads with transforms/FX, instanced visualizer shader,
    /// and (when compiled) DirectWrite text overlay rasterization + cache hit path.
    /// Reports `"d3d11_gpu_soak"` on hardware adapters or `"d3d11_warp_soak"` on WARP.
    #[cfg(test)]
    pub fn run_d3d11_soak_benchmark(
        cfg: &crate::native_engine::bench_harness::BenchmarkConfig,
    ) -> Result<crate::native_engine::bench_harness::BenchmarkReport, String> {
        use crate::native_engine::bench_harness::summarize_samples_with_mode;

        let mut pipeline = D3d11Pipeline::new(crate::native_engine::ComputeMode::Auto)?;
        let out_w = cfg.width.max(320);
        let out_h = cfg.height.max(180);
        pipeline.width = out_w;
        pipeline.height = out_h;

        let rt_desc = D3D11_TEXTURE2D_DESC {
            Width: out_w,
            Height: out_h,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
            CPUAccessFlags: 0,
            MiscFlags: 0,
        };
        let mut rt_tex_opt: Option<ID3D11Texture2D> = None;
        unsafe { pipeline.device.CreateTexture2D(&rt_desc, None, Some(&mut rt_tex_opt)) }
            .map_err(|e| format!("Soak CreateTexture2D RTV failed: {}", e))?;
        let rt_tex = rt_tex_opt.ok_or_else(|| "Soak RTV texture was None".to_string())?;
        let mut rtv_opt: Option<ID3D11RenderTargetView> = None;
        unsafe { pipeline.device.CreateRenderTargetView(&rt_tex, None, Some(&mut rtv_opt)) }
            .map_err(|e| format!("Soak CreateRenderTargetView failed: {}", e))?;
        let rtv = rtv_opt.ok_or_else(|| "Soak RTV was None".to_string())?;

        let frame_bytes = vec![128u8; (out_w as usize) * (out_h as usize) * 4];
        let layer_count = cfg.layer_count.clamp(1, 8);
        let mut textures = Vec::with_capacity(layer_count);
        for _ in 0..layer_count {
            let ft = D3d11Pipeline::create_frame_textures(
                &pipeline.device,
                out_w,
                out_h,
                PixelFormat::Bgra8,
            )?;
            upload_plane(&pipeline.context, &ft.plane0, &frame_bytes, (out_w * 4) as usize, out_h as usize)?;
            textures.push(ft);
        }

        let viz = NativeVisualizerLayerState {
            layer_id: "soak-viz".to_string(),
            z_index: 10,
            opacity: 0.8,
            blend_mode: "screen".to_string(),
            config: VisualizerConfig::default(),
            frame: VisualizerSyncFrame {
                bins: (0..64).map(|i| ((i * 4) % 255) as u8).collect(),
                wave: (0..64).map(|i| (128 + ((i % 8) as i32 - 4) * 12) as u8).collect(),
                bass: 0.65,
                mid: 0.45,
                high: 0.3,
            },
        };
        let text_layer = NativeTextOverlayLayer {
            layer_id: "soak-text".to_string(),
            z_index: 20,
            blend_mode: "normal".to_string(),
            spec: crate::native_engine::audio_pipeline::NativeTextOverlaySpec {
                layer_id: "soak-text".to_string(),
                text: "VJexa D3D11 Soak".to_string(),
                font_family: "Segoe UI".to_string(),
                font_size_px: 48.0,
                color_rgba: [1.0, 1.0, 1.0, 1.0],
                bg_color_rgba: [0.0, 0.0, 0.0, 0.0],
                align: "center".to_string(),
                position: "bottom".to_string(),
                offset_x: 0.0,
                offset_y: 0.0,
                opacity: 1.0,
            },
        };

        let mut samples = Vec::with_capacity(cfg.measured_frames);
        for i in 0..(cfg.warmup_frames + cfg.measured_frames) {
            let t0 = Instant::now();
            unsafe {
                pipeline
                    .context
                    .OMSetRenderTargets(Some(&[Some(rtv.clone())]), None);
                pipeline
                    .context
                    .ClearRenderTargetView(&rtv, &[0.0, 0.0, 0.0, 1.0]);
            }
            for (li, ft) in textures.iter().enumerate() {
                let phase = ((i + li * 15) as f32) * 0.02;
                let params = LayerRenderParams {
                    opacity: 0.75,
                    brightness: 1.05,
                    contrast: 1.02,
                    saturation: 1.1,
                    blend_mode: li as u32 % 4,
                    rotation_rad: phase.sin() * 0.15,
                    scale_x: 1.0 + phase.cos() * 0.05,
                    scale_y: 1.0 + phase.cos() * 0.05,
                    vignette: 0.2,
                    rgb_split: 0.002,
                    ..LayerRenderParams::default()
                };
                pipeline
                    .draw_textured_quad(ft, params)
                    .map_err(|(_, e)| e)?;
            }
            pipeline.draw_visualizer_layer(&viz).map_err(|(_, e)| e)?;
            pipeline.draw_text_layer(&text_layer).map_err(|(_, e)| e)?;
            unsafe {
                pipeline.context.Flush();
            }
            let dt_ms = t0.elapsed().as_secs_f64() * 1000.0;
            if i >= cfg.warmup_frames {
                samples.push(dt_ms);
            }
        }

        let mode = if pipeline.is_hardware {
            "d3d11_gpu_soak"
        } else {
            "d3d11_warp_soak"
        };
        Ok(summarize_samples_with_mode(cfg, &samples, mode))
    }
}

#[cfg(all(windows, test))]
pub use win_impl::run_d3d11_soak_benchmark;

#[cfg(windows)]
pub use win_impl::NativeD3d11Presenter;

// ============================================================================
// Non-Windows Fallback Stub
// ============================================================================

#[cfg(not(windows))]
pub struct NativeD3d11Presenter {
    status: Arc<Mutex<NativeRendererStatus>>,
}

#[cfg(not(windows))]
impl NativeD3d11Presenter {
    pub fn spawn() -> Self {
        Self::spawn_with_close_callback(None)
    }

    pub fn spawn_with_close_callback(
        _on_close_requested: Option<CloseRequestedCallback>,
    ) -> Self {
        Self {
            status: Arc::new(Mutex::new(NativeRendererStatus {
                d3d11_compiled: false,
                last_error: Some(
                    "Native Direct3D 11 renderer is only available on Windows.".to_string(),
                ),
                ..NativeRendererStatus::default()
            })),
        }
    }

    pub fn send(&self, _cmd: PresenterCommand) -> Result<(), String> {
        Err("Native Direct3D 11 renderer is only available on Windows.".to_string())
    }

    pub fn status(&self) -> NativeRendererStatus {
        self.status
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default()
    }

    pub fn shutdown(&mut self) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ndc_rect_maps_fullscreen_and_letterbox_correctly() {
        let full = viewport_to_ndc_rect(0.0, 0.0, 1920.0, 1080.0, 1920, 1080);
        assert!((full[0] - (-1.0)).abs() < 1e-4);
        assert!((full[1] - 1.0).abs() < 1e-4);
        assert!((full[2] - 2.0).abs() < 1e-4);
        assert!((full[3] - (-2.0)).abs() < 1e-4);

        let letterbox = viewport_to_ndc_rect(0.0, 135.0, 1920.0, 810.0, 1920, 1080);
        assert!((letterbox[0] - (-1.0)).abs() < 1e-4);
        assert!((letterbox[1] - 0.75).abs() < 1e-4);
        assert!((letterbox[3] - (-1.5)).abs() < 1e-4);
    }

    #[test]
    fn extra_hlsl_shaders_have_valid_entry_points() {
        assert!(YUV420P_EFFECTS_PS_HLSL.contains("tex_u"));
        assert!(YUV420P_EFFECTS_PS_HLSL.contains("tex_v"));
        assert!(YUV420P_EFFECTS_PS_HLSL.contains("hue_shift_rad"));
        assert!(YUV420P_EFFECTS_PS_HLSL.contains("vignette"));
        assert!(YUV420P_EFFECTS_PS_HLSL.contains("rgb_split"));
        assert!(YUV420P_EFFECTS_PS_HLSL.contains("saturate(rgb) * a, a"));
        assert!(BGRA_EFFECTS_PS_HLSL.contains("tex_rgba"));
        assert!(BGRA_EFFECTS_PS_HLSL.contains("hue_shift_rad"));
        assert!(BGRA_EFFECTS_PS_HLSL.contains("vignette"));
        assert!(BGRA_EFFECTS_PS_HLSL.contains("rgb_split"));
        assert!(BGRA_EFFECTS_PS_HLSL.contains("saturate(rgb) * a, a"));
        assert!(
            crate::native_engine::d3d11_renderer::NV12_EFFECTS_PS_HLSL
                .contains("saturate(rgb) * a, a")
        );
        let def = LayerRenderParams::default();
        assert_eq!(def.offset_x, 0.0);
        assert_eq!(def.offset_y, 0.0);
        assert_eq!(def.scale_x, 1.0);
        assert_eq!(def.scale_y, 1.0);
        assert_eq!(def.rotation_rad, 0.0);
        assert_eq!(def.hue_shift_rad, 0.0);
        assert_eq!(def.vignette, 0.0);
        assert_eq!(def.rgb_split, 0.0);
    }

    #[test]
    fn premultiplied_blend_equations_fade_cleanly_at_partial_opacity() {
        let eval = |mode: u32, s: f32, d: f32, a: f32| -> f32 {
            let p = s * a;
            match mode {
                0 => p + d * (1.0 - a),       // normal: ONE, INV_SRC_ALPHA
                1 => p + d * (1.0 - p),       // screen: ONE, INV_SRC_COLOR
                2 => (p + d).clamp(0.0, 1.0), // add: ONE, ONE
                3 => d * p + d * (1.0 - a),   // multiply: DEST_COLOR, INV_SRC_ALPHA
                _ => p + d * (1.0 - a),
            }
        };

        let s = 0.8f32;
        let d = 0.4f32;
        // At opacity 0, every mode must leave destination unchanged.
        for mode in 0..=3 {
            assert!((eval(mode, s, d, 0.0) - d).abs() < 1e-5, "mode {mode} failed at a=0");
        }
        // At partial opacity, screen and multiply match linear interpolation against full blend.
        let screen_full = 1.0 - (1.0 - d) * (1.0 - s);
        let mult_full = d * s;
        assert!((eval(0, s, d, 0.5) - (d + (s - d) * 0.5)).abs() < 1e-5);
        assert!((eval(1, s, d, 0.5) - (d + (screen_full - d) * 0.5)).abs() < 1e-5);
        assert!((eval(2, s, d, 0.5) - (d + s * 0.5)).abs() < 1e-5);
        assert!((eval(3, s, d, 0.5) - (d + (mult_full - d) * 0.5)).abs() < 1e-5);
        // At full opacity, every mode hits its exact classic result.
        assert!((eval(0, s, d, 1.0) - s).abs() < 1e-5);
        assert!((eval(1, s, d, 1.0) - screen_full).abs() < 1e-5);
        assert!((eval(2, s, d, 1.0) - 1.0).abs() < 1e-5);
        assert!((eval(3, s, d, 1.0) - mult_full).abs() < 1e-5);
    }

    #[test]
    fn lifecycle_reuses_parked_hwnd_across_open_close_reopen() {
        let mut lc = OutputWindowLifecycle::default();

        // First open creates the HWND & swapchain.
        let p1 = lc.handle_open(1920, 0, 1920, 1080, true);
        assert!(lc.hwnd_exists);
        assert!(lc.visible);
        assert!(!p1.was_hidden);
        assert!(p1.needs_swapchain_resize);

        // Normal close hides/parks without destroying HWND.
        assert!(lc.handle_close());
        assert!(lc.hwnd_exists);
        assert!(!lc.visible);
        // Duplicate close is a safe no-op.
        assert!(!lc.handle_close());

        // Re-open with identical monitor geometry reuses HWND & swapchain without resize.
        let p2 = lc.handle_open(1920, 0, 1920, 1080, true);
        assert!(lc.hwnd_exists);
        assert!(lc.visible);
        assert!(p2.was_hidden);
        assert!(p2.needs_reposition);
        assert!(!p2.needs_swapchain_resize);

        // Re-open after closing and moving to a differently sized monitor resizes swapchain.
        assert!(lc.handle_close());
        let p3 = lc.handle_open(0, 0, 1280, 720, false);
        assert!(lc.hwnd_exists);
        assert!(p3.was_hidden);
        assert!(p3.needs_reposition);
        assert!(p3.needs_swapchain_resize);

        // Only Shutdown asks to destroy the HWND.
        assert!(lc.handle_shutdown());
        assert!(!lc.hwnd_exists);
        assert!(!lc.visible);
        assert!(!lc.handle_shutdown());
    }

    #[test]
    fn close_signal_and_cursor_policy_behave_accurately() {
        let mut lc = OutputWindowLifecycle::default();
        lc.handle_open(1920, 0, 1920, 1080, true);

        // Esc / WM_CLOSE / Alt+F4 (SC_CLOSE with low nibble bits set) all trigger close.
        assert!(is_output_close_message(true, false, None));
        assert!(is_output_close_message(false, true, None));
        assert!(is_output_close_message(false, false, Some(SC_CLOSE_CMD)));
        assert!(is_output_close_message(false, false, Some(SC_CLOSE_CMD | 0x0002)));
        assert!(!is_output_close_message(false, false, Some(0xF020))); // SC_MINIMIZE
        assert!(!is_output_close_message(false, false, None));

        // First Escape transitions visible -> hidden and notifies app.
        assert!(lc.handle_user_close_request());
        assert!(lc.hwnd_exists);
        assert!(!lc.visible);
        // Repeated Escape while already parked does not emit duplicate close events.
        assert!(!lc.handle_user_close_request());

        // Cursor hidden inside client area, arrow restored outside.
        assert!(should_hide_cursor_for_hit_test(HTCLIENT_CODE as isize));
        assert!(!should_hide_cursor_for_hit_test(2)); // HTCAPTION
        assert!(!should_hide_cursor_for_hit_test(0)); // HTNOWHERE
    }

    #[test]
    fn visualizer_layer_state_round_trips_and_capacity_bounds_hold() {
        assert!(VISUALIZER_INITIAL_CAPACITY >= 16);
        assert!(VISUALIZER_INITIAL_CAPACITY <= VISUALIZER_MAX_INSTANCES);
        let sample = NativeVisualizerLayerState {
            layer_id: "aud-1".to_string(),
            z_index: 2,
            opacity: 0.75,
            blend_mode: "screen".to_string(),
            config: VisualizerConfig::default(),
            frame: VisualizerSyncFrame {
                bins: vec![0, 64, 128, 255],
                wave: vec![128, 160, 96, 128],
                bass: 0.6,
                mid: 0.4,
                high: 0.2,
            },
        };
        let json = serde_json::to_string(&sample).expect("serialize visualizer layer");
        let parsed: NativeVisualizerLayerState =
            serde_json::from_str(&json).expect("deserialize visualizer layer");
        assert_eq!(parsed, sample);
    }

    #[test]
    fn coalescing_command_queue_preserves_critical_commands_and_deduplicates_updates() {
        let mut q = CoalescingCommandQueue::new(8);
        q.push(PresenterCommand::SetBlackout(true));
        for i in 0..20 {
            q.push(PresenterCommand::SetTargetClock {
                position_ms: i * 16,
                playing: true,
                speed: 1.0,
            });
            q.push(PresenterCommand::SetVisualizerLayers(Vec::new()));
        }
        q.push(PresenterCommand::SetFlash(true));
        // Only 1 SetTargetClock + 1 SetVisualizerLayers should survive alongside both critical commands.
        assert_eq!(q.len(), 4);
        assert!(matches!(q.pop_front(), Some(PresenterCommand::SetBlackout(true))));
        assert!(matches!(q.pop_front(), Some(PresenterCommand::SetTargetClock { position_ms: 304, .. })));
        assert!(matches!(q.pop_front(), Some(PresenterCommand::SetVisualizerLayers(_))));
        assert!(matches!(q.pop_front(), Some(PresenterCommand::SetFlash(true))));
        assert!(q.is_empty());

        assert!(YUV420P_EFFECTS_PS_HLSL.contains("cbuffer ColorMatrix : register(b1)"));
        assert_eq!(
            hw_format_to_pixel_format(
                crate::native_engine::d3d11va_decoder::D3d11vaSurfaceFormat::P010
            ),
            PixelFormat::P010
        );
        assert_eq!(
            hw_format_to_pixel_format(
                crate::native_engine::d3d11va_decoder::D3d11vaSurfaceFormat::Nv12
            ),
            PixelFormat::Nv12
        );
    }
}

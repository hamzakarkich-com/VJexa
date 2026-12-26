//! Direct3D 11 rendering foundation, frame transfer planning, pacing, and HLSL shaders.
//!
//! Avoids pulling unverified Win32/D3D11 crates into Cargo.toml while establishing
//! the exact zero-copy texture, multi-layer compositing, device-loss recovery, and
//! shader pipeline interfaces for Windows builds.

use super::queue::PixelFormat;

/// Describes a GPU texture allocated for decoded video frames or render targets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct TextureDesc {
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub array_size: u32,
    pub bind_shader_resource: bool,
    pub bind_render_target: bool,
    pub dynamic_cpu_write: bool,
}

/// Strategy used to make a decoded frame visible to the GPU compositor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum FrameTransferStrategy {
    /// Zero-copy D3D11VA shared NV12 texture SRV (no CPU readback or upload).
    ZeroCopyD3d11vaShared,
    /// Single dynamic-texture upload in native pixel format (shader converts to RGB).
    DynamicPlaneUpload,
    /// Software conversion fallback when planar SRVs are unsupported.
    SoftwareBgraUpload,
}

/// Computes the lowest-copy transfer strategy supported for a decoded frame.
pub fn plan_frame_transfer(
    format: PixelFormat,
    is_hardware_surface: bool,
    supports_nv12_srv: bool,
) -> FrameTransferStrategy {
    if is_hardware_surface && matches!(format, PixelFormat::Nv12 | PixelFormat::P010) && supports_nv12_srv {
        FrameTransferStrategy::ZeroCopyD3d11vaShared
    } else if matches!(format, PixelFormat::Nv12 | PixelFormat::P010 | PixelFormat::Yuv420p)
        && supports_nv12_srv
    {
        FrameTransferStrategy::DynamicPlaneUpload
    } else if matches!(
        format,
        PixelFormat::Bgra8
            | PixelFormat::Rgba8
            | PixelFormat::HapBc1
            | PixelFormat::HapBc3
            | PixelFormat::HapYcocg
    ) {
        FrameTransferStrategy::DynamicPlaneUpload
    } else {
        FrameTransferStrategy::SoftwareBgraUpload
    }
}

/// Normalized viewport rect `[left, top, right, bottom]` in NDC or 0..1 space.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ViewportRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

/// Computes aspect-preserving `contain` or `cover` placement inside the output surface.
pub fn compute_fit_rect(
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
    cover: bool,
) -> ViewportRect {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return ViewportRect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        };
    }
    let sw = src_w as f32;
    let sh = src_h as f32;
    let dw = dst_w as f32;
    let dh = dst_h as f32;
    let scale = if cover {
        (dw / sw).max(dh / sh)
    } else {
        (dw / sw).min(dh / sh)
    };
    let w = sw * scale;
    let h = sh * scale;
    ViewportRect {
        x: (dw - w) * 0.5,
        y: (dh - h) * 0.5,
        width: w,
        height: h,
    }
}

/// Layer descriptor prepared for future multi-layer D3D11 HLSL compositing.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct RenderLayerInput {
    pub layer_id: String,
    pub z_index: i32,
    pub opacity: f32,
    pub blend_mode: String,
    pub mirror_x: bool,
    pub brightness: f32,
    pub contrast: f32,
    pub saturation: f32,
    pub invert: bool,
}

/// Sorts compositing layers back-to-front by `z_index` with deterministic tie-breaking.
pub fn sort_layers_back_to_front(layers: &mut [RenderLayerInput]) {
    layers.sort_by(|a, b| a.z_index.cmp(&b.z_index).then_with(|| a.layer_id.cmp(&b.layer_id)));
}

/// VSync and frame pacing settings for IDXGISwapChain1 presentation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct FramePacingConfig {
    pub refresh_hz: u32,
    pub sync_interval: u32,
    pub allow_tearing: bool,
    pub max_frame_latency: u32,
}

impl FramePacingConfig {
    pub fn balanced_for_integrated_gpu(refresh_hz: u32) -> Self {
        Self {
            refresh_hz: refresh_hz.clamp(24, 240),
            sync_interval: 1,
            allow_tearing: false,
            max_frame_latency: 1,
        }
    }

    pub fn low_latency_dedicated_gpu(refresh_hz: u32) -> Self {
        Self {
            refresh_hz: refresh_hz.clamp(24, 240),
            sync_interval: 1,
            allow_tearing: false,
            max_frame_latency: 2,
        }
    }

    pub fn frame_budget_us(&self) -> u64 {
        let hz = self.refresh_hz.max(1) as u64;
        1_000_000 / hz
    }
}

/// Default consecutive healthy presented frames required before resetting
/// device-loss retry counters so a single fluke frame cannot mask a crash loop.
pub const DEFAULT_RECOVERY_HEALTHY_FRAMES: u32 = 60;

/// Bounded recovery state machine for `DXGI_ERROR_DEVICE_REMOVED` / `DEVICE_RESET`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DeviceLossRecovery {
    pub max_retries: u32,
    pub attempts: u32,
    pub fallen_back: bool,
    #[serde(default)]
    pub healthy_streak: u32,
    #[serde(default = "default_healthy_threshold")]
    pub healthy_threshold: u32,
}

fn default_healthy_threshold() -> u32 {
    DEFAULT_RECOVERY_HEALTHY_FRAMES
}

impl DeviceLossRecovery {
    pub fn new(max_retries: u32) -> Self {
        Self::with_healthy_threshold(max_retries, DEFAULT_RECOVERY_HEALTHY_FRAMES)
    }

    pub fn with_healthy_threshold(max_retries: u32, healthy_threshold: u32) -> Self {
        Self {
            max_retries,
            attempts: 0,
            fallen_back: false,
            healthy_streak: 0,
            healthy_threshold: healthy_threshold.max(1),
        }
    }

    /// Returns `true` if D3D11 device recreation should be attempted, or `false`
    /// once retries are exhausted (caller should switch to software/WebView2).
    pub fn record_device_lost(&mut self) -> bool {
        self.healthy_streak = 0;
        if self.fallen_back || self.attempts >= self.max_retries {
            self.fallen_back = true;
            return false;
        }
        self.attempts = self.attempts.saturating_add(1);
        true
    }

    /// Records one healthy presented frame. Only clears `attempts` once
    /// `healthy_threshold` consecutive healthy frames have succeeded.
    /// Returns `true` on the frame that resets the retry budget.
    pub fn record_healthy_frame(&mut self) -> bool {
        if self.attempts == 0 {
            return false;
        }
        self.healthy_streak = self.healthy_streak.saturating_add(1);
        if self.healthy_streak >= self.healthy_threshold.max(1) {
            self.attempts = 0;
            self.healthy_streak = 0;
            return true;
        }
        false
    }

    pub fn record_recovered(&mut self) {
        self.attempts = 0;
        self.healthy_streak = 0;
    }

    /// Exponential backoff delay in milliseconds (capped at 2000ms).
    pub fn backoff_ms(&self) -> u64 {
        let exp = self.attempts.saturating_sub(1).min(5);
        (100u64 << exp).min(2000)
    }
}

/// Resolved GPU draw pass for one layer on a target output surface.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ResolvedRenderPass {
    pub layer_id: String,
    pub transfer: FrameTransferStrategy,
    pub viewport: ViewportRect,
    pub opacity: f32,
    pub blend_mode: String,
    pub mirror_x: bool,
    pub use_nv12_shader: bool,
}

/// Builds ordered draw passes for synchronized main/secondary output rendering.
pub fn plan_compositor_passes(
    layers: &[RenderLayerInput],
    src_sizes: &[(u32, u32)],
    dst_w: u32,
    dst_h: u32,
    cover: bool,
    format: PixelFormat,
    is_hardware_surface: bool,
    supports_nv12_srv: bool,
) -> Vec<ResolvedRenderPass> {
    let mut ordered: Vec<(RenderLayerInput, (u32, u32))> = layers
        .iter()
        .cloned()
        .enumerate()
        .map(|(idx, layer)| {
            let dims = src_sizes.get(idx).copied().unwrap_or((dst_w, dst_h));
            (layer, dims)
        })
        .collect();
    ordered.sort_by(|(a, _), (b, _)| {
        a.z_index
            .cmp(&b.z_index)
            .then_with(|| a.layer_id.cmp(&b.layer_id))
    });
    let transfer = plan_frame_transfer(format, is_hardware_surface, supports_nv12_srv);
    let use_nv12_shader = matches!(
        format,
        PixelFormat::Nv12 | PixelFormat::P010 | PixelFormat::Yuv420p
    ) && supports_nv12_srv;

    ordered
        .into_iter()
        .filter(|(l, _)| l.opacity > 0.001)
        .map(|(l, (sw, sh))| ResolvedRenderPass {
            layer_id: l.layer_id,
            transfer,
            viewport: compute_fit_rect(sw, sh, dst_w, dst_h, cover),
            opacity: l.opacity.clamp(0.0, 1.0),
            blend_mode: l.blend_mode,
            mirror_x: l.mirror_x,
            use_nv12_shader,
        })
        .collect()
}

/// Integration seam implemented once Windows `d3d11` / `dxgi` crates are enabled.
#[cfg(windows)]
#[allow(dead_code)]
pub trait D3d11DeviceBridge: Send {
    fn adapter_name(&self) -> &str;
    fn supports_d3d11va(&self) -> bool;
    fn supports_nv12_srv(&self) -> bool;
    fn present(&mut self, sync_interval: u32) -> Result<(), String>;
}

static NATIVE_D3D11_ACTIVE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Updates the live runtime flag reflecting whether a native Direct3D 11 swapchain
/// is currently active and presenting frames.
pub fn set_native_d3d11_active(active: bool) {
    NATIVE_D3D11_ACTIVE.store(active, std::sync::atomic::Ordering::Release);
}

/// Reports whether a compiled native Direct3D 11 swapchain renderer is actively running.
pub fn is_native_d3d11_active() -> bool {
    NATIVE_D3D11_ACTIVE.load(std::sync::atomic::Ordering::Acquire)
}

/// Supported YUV-to-RGB color matrices and quantization ranges for GPU decoding shaders.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum YuvColorSpace {
    #[default]
    Bt709Limited,
    Bt709Full,
    Bt601Limited,
    Bt601Full,
    Bt2020Limited,
    Bt2020Full,
}

/// 64-byte, 16-byte-aligned constant buffer bound at pixel shader slot `b1`.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct YuvColorParams {
    /// Row 0: `(r_y, r_u, r_v, 0.0)`.
    pub matrix_row0: [f32; 4],
    /// Row 1: `(g_y, g_u, g_v, 0.0)`.
    pub matrix_row1: [f32; 4],
    /// Row 2: `(b_y, b_u, b_v, 0.0)`.
    pub matrix_row2: [f32; 4],
    /// `(y_offset, y_scale, c_offset, c_scale)` applied in normalized `[0..1]` space.
    pub yuv_offset_scale: [f32; 4],
}

impl Default for YuvColorParams {
    fn default() -> Self {
        yuv_color_params(YuvColorSpace::Bt709Limited)
    }
}

/// Returns the YUV-to-RGB conversion matrix and range normalization constants.
pub fn yuv_color_params(cs: YuvColorSpace) -> YuvColorParams {
    let (kr, kb) = match cs {
        YuvColorSpace::Bt601Limited | YuvColorSpace::Bt601Full => (0.299_f32, 0.114_f32),
        YuvColorSpace::Bt2020Limited | YuvColorSpace::Bt2020Full => (0.2627_f32, 0.0593_f32),
        YuvColorSpace::Bt709Limited | YuvColorSpace::Bt709Full => (0.2126_f32, 0.0722_f32),
    };
    let kg = 1.0 - kr - kb;
    let r_v = 2.0 * (1.0 - kr);
    let b_u = 2.0 * (1.0 - kb);
    let g_u = -2.0 * kb * (1.0 - kb) / kg;
    let g_v = -2.0 * kr * (1.0 - kr) / kg;
    let full = matches!(
        cs,
        YuvColorSpace::Bt601Full | YuvColorSpace::Bt709Full | YuvColorSpace::Bt2020Full
    );
    let yuv_offset_scale = if full {
        [0.0, 1.0, 128.0 / 255.0, 1.0]
    } else {
        [16.0 / 255.0, 255.0 / 219.0, 128.0 / 255.0, 255.0 / 224.0]
    };
    YuvColorParams {
        matrix_row0: [1.0, 0.0, r_v, 0.0],
        matrix_row1: [1.0, g_u, g_v, 0.0],
        matrix_row2: [1.0, b_u, 0.0, 0.0],
        yuv_offset_scale,
    }
}

/// Resolves a `YuvColorSpace` from FFprobe/container metadata, defaulting safely to
/// `Bt709Limited` when metadata is missing (or `Bt601Limited` for explicit SD tags).
pub fn color_space_from_metadata(
    color_space: Option<&str>,
    color_range: Option<&str>,
    width: u32,
    height: u32,
) -> YuvColorSpace {
    let cs = color_space.unwrap_or("").trim().to_ascii_lowercase();
    let range = color_range.unwrap_or("").trim().to_ascii_lowercase();
    let is_full = range == "pc" || range == "jpeg" || range == "full";
    if cs.contains("2020") {
        if is_full {
            YuvColorSpace::Bt2020Full
        } else {
            YuvColorSpace::Bt2020Limited
        }
    } else if cs.contains("601") || cs.contains("170m") || cs.contains("470") {
        if is_full {
            YuvColorSpace::Bt601Full
        } else {
            YuvColorSpace::Bt601Limited
        }
    } else if cs.contains("709") {
        if is_full {
            YuvColorSpace::Bt709Full
        } else {
            YuvColorSpace::Bt709Limited
        }
    } else if width > 0 && height > 0 && height <= 576 && width <= 768 {
        if is_full {
            YuvColorSpace::Bt601Full
        } else {
            YuvColorSpace::Bt601Limited
        }
    } else if is_full {
        YuvColorSpace::Bt709Full
    } else {
        YuvColorSpace::Bt709Limited
    }
}

/// 48-byte, 16-byte-aligned constant buffer for `COMPOSITE_LAYER_VS_HLSL`.
///
/// Supports aspect-preserving per-layer 2D pivot transforms (`scale_xy`,
/// `rotation_rad`, `offset_xy`) plus horizontal UV mirroring.
/// Defaults (`scale = (1,1)`, `rotation_rad = 0`, `offset = (0,0)`) are exact no-ops.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LayerTransformConstants {
    /// Aspect-fitted quad in Direct3D NDC: `(x0, y0, width, height)`.
    pub rect_ndc: [f32; 4],
    /// `(mirror_sign, scale_x, scale_y, rotation_rad)`.
    pub mirror_scale_rot: [f32; 4],
    /// `(offset_x_ndc, offset_y_ndc, viewport_width_px, viewport_height_px)`.
    pub offset_viewport: [f32; 4],
}

impl Default for LayerTransformConstants {
    fn default() -> Self {
        Self {
            rect_ndc: [-1.0, 1.0, 2.0, -2.0],
            mirror_scale_rot: [1.0, 1.0, 1.0, 0.0],
            offset_viewport: [0.0, 0.0, 1920.0, 1080.0],
        }
    }
}

/// Evaluates the exact same 2D pivot transform as `COMPOSITE_LAYER_VS_HLSL` on CPU
/// for cross-platform unit verification.
pub fn transform_quad_point_ndc(p: [f32; 2], c: LayerTransformConstants) -> [f32; 2] {
    let base_x = c.rect_ndc[0] + p[0] * c.rect_ndc[2];
    let base_y = c.rect_ndc[1] + p[1] * c.rect_ndc[3];
    let center_x = c.rect_ndc[0] + 0.5 * c.rect_ndc[2];
    let center_y = c.rect_ndc[1] + 0.5 * c.rect_ndc[3];

    let half_vp_x = (c.offset_viewport[2] * 0.5).max(1.0);
    let half_vp_y = (c.offset_viewport[3] * 0.5).max(1.0);

    let local_px_x = (base_x - center_x) * half_vp_x * c.mirror_scale_rot[1];
    let local_px_y = (base_y - center_y) * half_vp_y * c.mirror_scale_rot[2];

    let rot = c.mirror_scale_rot[3];
    let (s, cs) = rot.sin_cos();
    let rot_px_x = local_px_x * cs - local_px_y * s;
    let rot_px_y = local_px_x * s + local_px_y * cs;

    [
        center_x + rot_px_x / half_vp_x + c.offset_viewport[0],
        center_y + rot_px_y / half_vp_y + c.offset_viewport[1],
    ]
}

/// 32-byte, 16-byte-aligned constant buffer for premultiplied-alpha GPU effects.
///
/// Defaults (`opacity = 1`, `brightness = 1`, `contrast = 1`, `saturation = 1`,
/// `invert_flag = 0`, `hue_shift_rad = 0`, `vignette = 0`, `rgb_split = 0`)
/// are exact mathematical no-ops.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LayerEffectsConstants {
    pub opacity: f32,
    pub brightness: f32,
    pub contrast: f32,
    pub saturation: f32,
    pub invert_flag: f32,
    pub hue_shift_rad: f32,
    pub vignette: f32,
    pub rgb_split: f32,
}

impl Default for LayerEffectsConstants {
    fn default() -> Self {
        Self {
            opacity: 1.0,
            brightness: 1.0,
            contrast: 1.0,
            saturation: 1.0,
            invert_flag: 0.0,
            hue_shift_rad: 0.0,
            vignette: 0.0,
            rgb_split: 0.0,
        }
    }
}

/// Vertex shader for aspect-fitted video/image quads with 2D pivot transform & mirror.
pub const COMPOSITE_LAYER_VS_HLSL: &str = r#"
cbuffer LayerTransform : register(b0) {
    float4 rect_ndc;         // xy = offset, zw = size
    float4 mirror_scale_rot; // x = mirror (1/-1), y = scale_x, z = scale_y, w = rotation_rad
    float4 offset_viewport;  // x = offset_x_ndc, y = offset_y_ndc, z = vp_w, w = vp_h
};

struct VSOut {
    float4 pos : SV_POSITION;
    float2 uv  : TEXCOORD0;
};

VSOut main(uint vid : SV_VertexID) {
    float2 quad[4] = {
        float2(0.0, 0.0),
        float2(1.0, 0.0),
        float2(0.0, 1.0),
        float2(1.0, 1.0),
    };
    float2 p = quad[vid];
    float2 base = rect_ndc.xy + p * rect_ndc.zw;
    float2 center = rect_ndc.xy + 0.5 * rect_ndc.zw;
    float2 half_vp = max(offset_viewport.zw * 0.5, float2(1.0, 1.0));
    float2 local_px = (base - center) * half_vp * mirror_scale_rot.yz;
    float s = sin(mirror_scale_rot.w);
    float c = cos(mirror_scale_rot.w);
    float2 rot_px = float2(
        local_px.x * c - local_px.y * s,
        local_px.x * s + local_px.y * c
    );
    float2 final_ndc = center + (rot_px / half_vp) + offset_viewport.xy;
    VSOut o;
    o.pos = float4(final_ndc, 0.0, 1.0);
    float u = (mirror_scale_rot.x < 0.0) ? (1.0 - p.x) : p.x;
    o.uv = float2(u, p.y);
    return o;
}
"#;

/// Pixel shader converting NV12/P010 directly on the GPU with configurable
/// BT.601 / BT.709 / BT.2020 limited/full color matrix (`b1`) and premultiplied-alpha
/// Resolume-style effects (`b0`, defaults are exact no-ops).
pub const NV12_EFFECTS_PS_HLSL: &str = r#"
Texture2D<float>  tex_y  : register(t0);
Texture2D<float2> tex_uv : register(t1);
SamplerState      samp   : register(s0);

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

float3 sample_nv12_rgb(float2 uv) {
    float y  = (tex_y.Sample(samp, uv) - yuv_offset_scale.x) * yuv_offset_scale.y;
    float2 c = (tex_uv.Sample(samp, uv) - yuv_offset_scale.z) * yuv_offset_scale.w;
    float3 yuv = float3(y, c.x, c.y);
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
    float3 rgb = sample_nv12_rgb(uv);
    if (rgb_split > 0.0001) {
        float2 d = float2(rgb_split, 0.0);
        rgb.r = sample_nv12_rgb(saturate(uv + d)).r;
        rgb.b = sample_nv12_rgb(saturate(uv - d)).b;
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

/// Maps VJexa blend modes to HLSL constant buffer shader mode indices.
pub fn blend_mode_shader_id(mode: &str) -> u32 {
    match mode {
        "screen" => 1,
        "add" | "lighter" => 2,
        "multiply" => 3,
        _ => 0,
    }
}

/// Swapchain surface geometry and VSync state prepared for D3D11 ResizeBuffers.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct SwapchainState {
    pub width: u32,
    pub height: u32,
    pub dpi_scale: f32,
    pub pacing: FramePacingConfig,
    pub buffer_count: u32,
    pub pending_resize: bool,
}

impl SwapchainState {
    pub fn new(width: u32, height: u32, dpi_scale: f32, pacing: FramePacingConfig) -> Self {
        Self {
            width: width.clamp(320, 7680),
            height: height.clamp(180, 4320),
            dpi_scale: if dpi_scale.is_finite() {
                dpi_scale.clamp(0.5, 4.0)
            } else {
                1.0
            },
            pacing,
            buffer_count: 2,
            pending_resize: false,
        }
    }

    pub fn request_resize(&mut self, width: u32, height: u32, dpi_scale: f32) -> bool {
        let next_w = width.clamp(320, 7680);
        let next_h = height.clamp(180, 4320);
        let next_dpi = if dpi_scale.is_finite() {
            dpi_scale.clamp(0.5, 4.0)
        } else {
            self.dpi_scale
        };
        if next_w == self.width
            && next_h == self.height
            && (next_dpi - self.dpi_scale).abs() <= 0.01
        {
            return false;
        }
        self.width = next_w;
        self.height = next_h;
        self.dpi_scale = next_dpi;
        self.pending_resize = true;
        true
    }

    pub fn complete_resize(&mut self) {
        self.pending_resize = false;
    }
}

/// Pixel shader compositing a layer texture over the destination render target
/// with VJexa blend modes (0 = normal, 1 = screen, 2 = add, 3 = multiply).
pub const BLEND_COMPOSITE_PS_HLSL: &str = r#"
Texture2D<float4> tex_dst : register(t0);
Texture2D<float4> tex_src : register(t1);
SamplerState      samp    : register(s0);

cbuffer BlendParams : register(b0) {
    uint  blend_mode;
    float opacity;
    float2 _pad;
};

float4 main(float4 pos : SV_POSITION, float2 uv : TEXCOORD0) : SV_TARGET {
    float4 d = tex_dst.Sample(samp, uv);
    float4 s = tex_src.Sample(samp, uv);
    float a = saturate(s.a * opacity);
    float3 blended = s.rgb;
    if (blend_mode == 1) {
        blended = 1.0 - (1.0 - d.rgb) * (1.0 - s.rgb);
    } else if (blend_mode == 2) {
        blended = saturate(d.rgb + s.rgb);
    } else if (blend_mode == 3) {
        blended = d.rgb * s.rgb;
    }
    return float4(lerp(d.rgb, blended, a), saturate(d.a + a * (1.0 - d.a)));
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_plan_prefers_zero_copy_d3d11va() {
        assert_eq!(
            plan_frame_transfer(PixelFormat::Nv12, true, true),
            FrameTransferStrategy::ZeroCopyD3d11vaShared
        );
        assert_eq!(
            plan_frame_transfer(PixelFormat::Nv12, false, true),
            FrameTransferStrategy::DynamicPlaneUpload
        );
        assert_eq!(
            plan_frame_transfer(PixelFormat::Yuv420p, false, false),
            FrameTransferStrategy::SoftwareBgraUpload
        );
    }

    #[test]
    fn compute_fit_rect_handles_contain_and_cover() {
        let contain = compute_fit_rect(1920, 1080, 1000, 1000, false);
        assert!((contain.width - 1000.0).abs() < 0.01);
        assert!((contain.height - 562.5).abs() < 0.1);
        assert!((contain.y - 218.75).abs() < 0.1);

        let cover = compute_fit_rect(1920, 1080, 1000, 1000, true);
        assert!((cover.height - 1000.0).abs() < 0.01);
        assert!(cover.width > 1000.0);
    }

    #[test]
    fn device_loss_recovery_bounds_retries_and_backoff() {
        let mut r = DeviceLossRecovery::new(2);
        assert!(r.record_device_lost());
        assert_eq!(r.backoff_ms(), 100);
        assert!(r.record_device_lost());
        assert_eq!(r.backoff_ms(), 200);
        assert!(!r.record_device_lost());
        assert!(r.fallen_back);
    }

    #[test]
    fn sort_layers_orders_back_to_front() {
        let mut layers = vec![
            RenderLayerInput {
                layer_id: "b".into(),
                z_index: 5,
                opacity: 1.0,
                blend_mode: "normal".into(),
                mirror_x: false,
                brightness: 1.0,
                contrast: 1.0,
                saturation: 1.0,
                invert: false,
            },
            RenderLayerInput {
                layer_id: "a".into(),
                z_index: 1,
                opacity: 1.0,
                blend_mode: "normal".into(),
                mirror_x: false,
                brightness: 1.0,
                contrast: 1.0,
                saturation: 1.0,
                invert: false,
            },
        ];
        sort_layers_back_to_front(&mut layers);
        assert_eq!(layers[0].layer_id, "a");
        assert_eq!(layers[1].layer_id, "b");
    }

    #[test]
    fn device_loss_recovery_requires_consecutive_healthy_frames() {
        let mut r = DeviceLossRecovery::with_healthy_threshold(3, 4);
        assert!(r.record_device_lost());
        assert_eq!(r.attempts, 1);
        assert!(!r.record_healthy_frame());
        assert!(!r.record_healthy_frame());
        assert!(!r.record_healthy_frame());
        assert_eq!(r.attempts, 1);
        // Device loss before threshold resets the streak.
        assert!(r.record_device_lost());
        assert_eq!(r.attempts, 2);
        assert_eq!(r.healthy_streak, 0);
        // Four consecutive healthy frames reset attempts back to 0.
        assert!(!r.record_healthy_frame());
        assert!(!r.record_healthy_frame());
        assert!(!r.record_healthy_frame());
        assert!(r.record_healthy_frame());
        assert_eq!(r.attempts, 0);
        assert_eq!(r.healthy_streak, 0);
    }

    #[test]
    fn yuv_color_params_are_64_byte_aligned_and_map_metadata_accurately() {
        assert_eq!(std::mem::size_of::<YuvColorParams>(), 64);
        assert_eq!(std::mem::size_of::<YuvColorParams>() % 16, 0);
        assert_eq!(
            color_space_from_metadata(None, None, 1920, 1080),
            YuvColorSpace::Bt709Limited
        );
        assert_eq!(
            color_space_from_metadata(Some("smpte170m"), Some("pc"), 720, 480),
            YuvColorSpace::Bt601Full
        );
        assert_eq!(
            color_space_from_metadata(Some("bt2020nc"), Some("tv"), 3840, 2160),
            YuvColorSpace::Bt2020Limited
        );
        assert_eq!(
            color_space_from_metadata(None, None, 640, 480),
            YuvColorSpace::Bt601Limited
        );
        let bt709 = yuv_color_params(YuvColorSpace::Bt709Limited);
        let bt601 = yuv_color_params(YuvColorSpace::Bt601Limited);
        assert!((bt709.matrix_row0[2] - 1.5748).abs() < 0.001);
        assert!((bt601.matrix_row0[2] - 1.402).abs() < 0.001);
        assert_eq!(yuv_color_params(YuvColorSpace::Bt709Full).yuv_offset_scale[0], 0.0);
    }

    #[test]
    fn hlsl_shaders_contain_expected_entry_points() {
        assert!(COMPOSITE_LAYER_VS_HLSL.contains("SV_VertexID"));
        assert!(NV12_EFFECTS_PS_HLSL.contains("tex_uv"));
        assert!(NV12_EFFECTS_PS_HLSL.contains("ColorMatrix"));
        set_native_d3d11_active(false);
        assert!(!is_native_d3d11_active());
        set_native_d3d11_active(true);
        assert!(is_native_d3d11_active());
        set_native_d3d11_active(false);
    }

    #[test]
    fn plan_compositor_passes_preserves_layer_dimensions_after_sorting() {
        let layers = vec![
            RenderLayerInput {
                layer_id: "top".into(),
                z_index: 10,
                opacity: 0.8,
                blend_mode: "screen".into(),
                mirror_x: false,
                brightness: 1.0,
                contrast: 1.0,
                saturation: 1.0,
                invert: false,
            },
            RenderLayerInput {
                layer_id: "base".into(),
                z_index: 1,
                opacity: 1.0,
                blend_mode: "normal".into(),
                mirror_x: true,
                brightness: 1.0,
                contrast: 1.0,
                saturation: 1.0,
                invert: false,
            },
            RenderLayerInput {
                layer_id: "hidden".into(),
                z_index: 2,
                opacity: 0.0,
                blend_mode: "normal".into(),
                mirror_x: false,
                brightness: 1.0,
                contrast: 1.0,
                saturation: 1.0,
                invert: false,
            },
        ];
        let passes = plan_compositor_passes(
            &layers,
            &[(1280, 720), (1000, 1000), (640, 480)],
            1920,
            1080,
            false,
            PixelFormat::Nv12,
            true,
            true,
        );
        assert_eq!(passes.len(), 2);
        assert_eq!(passes[0].layer_id, "base");
        assert!((passes[0].viewport.width - 1080.0).abs() < 0.1);
        assert!(passes[0].use_nv12_shader);
        assert_eq!(passes[1].layer_id, "top");
        assert!((passes[1].viewport.width - 1920.0).abs() < 0.1);
    }

    #[test]
    fn swapchain_state_and_blend_shader_ids_behave_correctly() {
        let mut sc = SwapchainState::new(
            1920,
            1080,
            1.0,
            FramePacingConfig::balanced_for_integrated_gpu(60),
        );
        assert!(!sc.request_resize(1920, 1080, 1.0));
        assert!(sc.request_resize(2560, 1440, 1.25));
        assert!(sc.pending_resize);
        sc.complete_resize();
        assert!(!sc.pending_resize);

        assert_eq!(blend_mode_shader_id("normal"), 0);
        assert_eq!(blend_mode_shader_id("screen"), 1);
        assert_eq!(blend_mode_shader_id("add"), 2);
        assert_eq!(blend_mode_shader_id("multiply"), 3);
        assert!(BLEND_COMPOSITE_PS_HLSL.contains("BlendParams"));
    }

    #[test]
    fn constant_buffers_are_16_byte_aligned_and_default_transform_is_identity() {
        let tx_size = std::mem::size_of::<LayerTransformConstants>();
        let fx_size = std::mem::size_of::<LayerEffectsConstants>();
        assert_eq!(tx_size, 48);
        assert_eq!(tx_size % 16, 0);
        assert_eq!(fx_size, 32);
        assert_eq!(fx_size % 16, 0);

        let def_tx = LayerTransformConstants::default();
        assert_eq!(transform_quad_point_ndc([0.0, 0.0], def_tx), [-1.0, 1.0]);
        assert_eq!(transform_quad_point_ndc([1.0, 1.0], def_tx), [1.0, -1.0]);
        assert_eq!(transform_quad_point_ndc([0.5, 0.5], def_tx), [0.0, 0.0]);

        // Offset + 90-degree aspect-preserving pivot check.
        let mut rot_tx = LayerTransformConstants {
            rect_ndc: [-0.5, 0.5, 1.0, -1.0],
            mirror_scale_rot: [1.0, 1.0, 1.0, std::f32::consts::FRAC_PI_2],
            offset_viewport: [0.25, -0.1, 1000.0, 1000.0],
        };
        let rotated_center = transform_quad_point_ndc([0.5, 0.5], rot_tx);
        assert!((rotated_center[0] - 0.25).abs() < 1e-5);
        assert!((rotated_center[1] - (-0.1)).abs() < 1e-5);

        rot_tx.offset_viewport = [0.0, 0.0, 1000.0, 1000.0];
        let rotated_right = transform_quad_point_ndc([1.0, 0.5], rot_tx);
        assert!(rotated_right[0].abs() < 1e-5);
        assert!((rotated_right[1] - 0.5).abs() < 1e-5);

        // Shader invariants for expanded effects.
        for marker in ["mirror_scale_rot", "offset_viewport", "SV_VertexID"] {
            assert!(COMPOSITE_LAYER_VS_HLSL.contains(marker), "VS missing {marker}");
        }
        for marker in [
            "hue_shift_rad",
            "vignette",
            "rgb_split",
            "saturate(rgb) * a, a",
        ] {
            assert!(NV12_EFFECTS_PS_HLSL.contains(marker), "NV12 PS missing {marker}");
        }
    }
}

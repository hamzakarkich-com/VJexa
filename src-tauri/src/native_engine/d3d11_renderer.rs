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
    if is_hardware_surface && format == PixelFormat::Nv12 && supports_nv12_srv {
        FrameTransferStrategy::ZeroCopyD3d11vaShared
    } else if matches!(format, PixelFormat::Nv12 | PixelFormat::Yuv420p) && supports_nv12_srv {
        FrameTransferStrategy::DynamicPlaneUpload
    } else if matches!(format, PixelFormat::Bgra8 | PixelFormat::Rgba8) {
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

/// Bounded recovery state machine for `DXGI_ERROR_DEVICE_REMOVED` / `DEVICE_RESET`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DeviceLossRecovery {
    pub max_retries: u32,
    pub attempts: u32,
    pub fallen_back: bool,
}

impl DeviceLossRecovery {
    pub fn new(max_retries: u32) -> Self {
        Self {
            max_retries,
            attempts: 0,
            fallen_back: false,
        }
    }

    /// Returns `true` if D3D11 device recreation should be attempted, or `false`
    /// once retries are exhausted (caller should switch to software/WebView2).
    pub fn record_device_lost(&mut self) -> bool {
        if self.fallen_back || self.attempts >= self.max_retries {
            self.fallen_back = true;
            return false;
        }
        self.attempts = self.attempts.saturating_add(1);
        true
    }

    pub fn record_recovered(&mut self) {
        self.attempts = 0;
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
    let use_nv12_shader =
        matches!(format, PixelFormat::Nv12 | PixelFormat::Yuv420p) && supports_nv12_srv;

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

/// Reports whether a compiled native Direct3D 11 swapchain renderer is active.
pub const fn is_native_d3d11_active() -> bool {
    false
}

/// Vertex shader for fullscreen/aspect-fitted video quads with optional horizontal mirror.
pub const COMPOSITE_LAYER_VS_HLSL: &str = r#"
cbuffer LayerTransform : register(b0) {
    float4 rect_ndc;   // xy = offset, zw = size
    float2 mirror_uv;  // x = 1.0 normal, -1.0 mirror
    float2 _pad;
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
    VSOut o;
    o.pos = float4(rect_ndc.xy + p * rect_ndc.zw, 0.0, 1.0);
    float u = (mirror_uv.x < 0.0) ? (1.0 - p.x) : p.x;
    o.uv = float2(u, p.y);
    return o;
}
"#;

/// Pixel shader converting NV12 (BT.709 limited range) directly on the GPU with basic effects.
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
    float3 _pad;
};

float4 main(float4 pos : SV_POSITION, float2 uv : TEXCOORD0) : SV_TARGET {
    float y  = (tex_y.Sample(samp, uv) - (16.0 / 255.0)) * (255.0 / 219.0);
    float2 c = tex_uv.Sample(samp, uv) - (128.0 / 255.0);
    float u  = c.x * (255.0 / 224.0);
    float v  = c.y * (255.0 / 224.0);

    // BT.709 YCbCr -> linear-ish sRGB
    float3 rgb = float3(
        y + 1.5748 * v,
        y - 0.1873 * u - 0.4681 * v,
        y + 1.8556 * u
    );
    rgb = saturate(rgb);
    rgb *= brightness;
    rgb = (rgb - 0.5) * contrast + 0.5;
    float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
    rgb = lerp(float3(luma, luma, luma), rgb, saturation);
    rgb = lerp(rgb, 1.0 - rgb, invert_flag);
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
    fn hlsl_shaders_contain_expected_entry_points() {
        assert!(COMPOSITE_LAYER_VS_HLSL.contains("SV_VertexID"));
        assert!(NV12_EFFECTS_PS_HLSL.contains("tex_uv"));
        assert!(!is_native_d3d11_active());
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
}

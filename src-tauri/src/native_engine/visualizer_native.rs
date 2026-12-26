//! Pure-Rust GPU-ready visualizer geometry and HLSL shader specification (Phase 1).
//!
//! Converts compact `VisualizerSyncFrame` FFT bins / waveform samples and a
//! `VisualizerConfig` into instanced oriented-quad draw buffers for all 4 VJexa
//! modes (`waveform`, `bars`, `mirror-bars`, `circle`) with zero Canvas2D and
//! zero `shadowBlur` overhead.
//!
//! Each primitive is encoded as a 48-byte, 16-byte-aligned `VisualizerQuadInstance`
//! suitable for direct upload into a D3D11 structured or per-instance vertex buffer.
//! Soft glow halos are emitted in a separate back-pass with `flags = 1.0` so the
//! HLSL pixel shader computes an analytic edge falloff in one pass per quad.

use serde::{Deserialize, Serialize};
use std::f32::consts::{FRAC_PI_2, TAU};

/// Sample count for `waveform` mode (matches `src/lib/visualizerRenderer.ts`).
pub const WAVEFORM_POINTS: usize = 64;
/// Bar count for `bars` and `mirror-bars` modes.
pub const BAR_COUNT: usize = 32;
/// Radial spoke count for `circle` mode.
pub const CIRCLE_SPOKES: usize = 48;
/// Ring segment count approximating the inner circle in `circle` mode.
pub const CIRCLE_SEGMENTS: usize = 64;
/// Use the lower 78% of FFT bins so musical frequencies span the full width.
pub const USABLE_FFT_BIN_RATIO: f32 = 0.78;

/// Default cyan primary color matching `DEFAULT_VISUALIZER_CONFIG.primaryColor`.
pub const DEFAULT_PRIMARY_COLOR: &str = "#2fc4d9";
/// Default amber-gold secondary color matching `DEFAULT_VISUALIZER_CONFIG.secondaryColor`.
pub const DEFAULT_SECONDARY_COLOR: &str = "#e8a547";

/// Instanced vertex shader specification for oriented visualizer quads.
///
/// Consumes `SV_VertexID` (4-vertex triangle strip) and `SV_InstanceID` indexing
/// a `StructuredBuffer<VisualizerQuadInstance>` bound at `t0`. Emits NDC positions,
/// quad-local coordinates `[-1, 1]` for analytic glow falloff, premultiplied color,
/// and the `flags` channel (`0.0` = crisp core, `1.0` = soft halo).
pub const VISUALIZER_INSTANCED_VS_HLSL: &str = r#"
struct VisualizerQuadInstance {
    float2 center_ndc;
    float2 half_size_ndc;
    float  rotation_rad;
    float  flags;
    float2 _pad;
    float4 color_rgba;
};

StructuredBuffer<VisualizerQuadInstance> g_instances : register(t0);

cbuffer VisualizerViewport : register(b0) {
    float2 viewport_size;
    float2 _vp_pad;
};

struct VsOut {
    float4 pos       : SV_POSITION;
    float2 local_uv  : TEXCOORD0;
    float4 color     : COLOR0;
    float  flags     : TEXCOORD1;
};

VsOut main(uint vid : SV_VertexID, uint iid : SV_InstanceID) {
    // Clockwise triangle-strip order in D3D11 NDC (+Y up) so default backface
    // culling (FrontCounterClockwise = FALSE) never discards visualizer quads.
    static const float2 CORNERS[4] = {
        float2(-1.0,  1.0),
        float2( 1.0,  1.0),
        float2(-1.0, -1.0),
        float2( 1.0, -1.0)
    };

    VisualizerQuadInstance inst = g_instances[iid];
    float2 corner = CORNERS[vid];

    // Rotate in pixel space so angled spokes/segments do not shear under non-square aspects.
    float2 half_px = inst.half_size_ndc * (viewport_size * 0.5);
    float2 local_px = corner * half_px;
    float s = sin(inst.rotation_rad);
    float c = cos(inst.rotation_rad);
    float2 rot_px = float2(
        local_px.x * c - local_px.y * s,
        local_px.x * s + local_px.y * c
    );
    float2 offset_ndc = rot_px / max(viewport_size * 0.5, float2(1.0, 1.0));

    VsOut o;
    o.pos = float4(inst.center_ndc + offset_ndc, 0.0, 1.0);
    o.local_uv = corner;
    o.color = inst.color_rgba;
    o.flags = inst.flags;
    return o;
}
"#;

/// Instanced pixel shader emitting premultiplied RGBA with optional analytic glow.
///
/// Zero `shadowBlur` or multi-pass separable blur overhead: core quads (`flags <= 0.5`)
/// render crisply, while glow quads (`flags > 0.5`) apply a smooth quadratic edge falloff.
pub const VISUALIZER_INSTANCED_PS_HLSL: &str = r#"
struct VsOut {
    float4 pos       : SV_POSITION;
    float2 local_uv  : TEXCOORD0;
    float4 color     : COLOR0;
    float  flags     : TEXCOORD1;
};

float4 main(VsOut i) : SV_TARGET {
    float edge_alpha = 1.0;
    if (i.flags > 0.5) {
        float d = max(abs(i.local_uv.x), abs(i.local_uv.y));
        float falloff = saturate(1.0 - d);
        edge_alpha = falloff * falloff;
    }
    float a = saturate(i.color.a * edge_alpha);
    return float4(saturate(i.color.rgb) * a, a);
}
"#;

/// Supported native visualizer modes (mirrors `VisualizerMode` in `src/types.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum VisualizerMode {
    Waveform,
    #[default]
    Bars,
    Circle,
    MirrorBars,
}

/// Visualizer appearance and transform parameters passed from the frontend.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VisualizerConfig {
    pub mode: VisualizerMode,
    pub primary_color: String,
    pub secondary_color: String,
    pub sensitivity: f32,
    pub smoothing: f32,
    pub thickness: f32,
    pub glow: bool,
    pub offset_x: f32,
    pub offset_y: f32,
    pub scale: f32,
}

impl Default for VisualizerConfig {
    fn default() -> Self {
        Self {
            mode: VisualizerMode::Bars,
            primary_color: DEFAULT_PRIMARY_COLOR.to_string(),
            secondary_color: DEFAULT_SECONDARY_COLOR.to_string(),
            sensitivity: 1.2,
            smoothing: 0.72,
            thickness: 3.0,
            glow: true,
            offset_x: 0.0,
            offset_y: 0.0,
            scale: 1.0,
        }
    }
}

impl VisualizerConfig {
    /// Clamps finite numeric values into safe rendering ranges and replaces NaN/Inf.
    pub fn sanitized(&self) -> Self {
        let clamp_or = |v: f32, lo: f32, hi: f32, fallback: f32| {
            if v.is_finite() {
                v.clamp(lo, hi)
            } else {
                fallback
            }
        };
        Self {
            mode: self.mode,
            primary_color: self.primary_color.trim().to_string(),
            secondary_color: self.secondary_color.trim().to_string(),
            sensitivity: clamp_or(self.sensitivity, 0.2, 3.0, 1.2),
            smoothing: clamp_or(self.smoothing, 0.1, 0.95, 0.72),
            thickness: clamp_or(self.thickness, 1.0, 24.0, 3.0),
            glow: self.glow,
            offset_x: clamp_or(self.offset_x, -100.0, 100.0, 0.0),
            offset_y: clamp_or(self.offset_y, -100.0, 100.0, 0.0),
            scale: clamp_or(self.scale, 0.1, 4.0, 1.0),
        }
    }
}

/// Compact per-frame audio analysis payload matching frontend `VisualizerSyncFrame`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct VisualizerSyncFrame {
    pub bins: Vec<u8>,
    pub wave: Vec<u8>,
    pub bass: f32,
    pub mid: f32,
    pub high: f32,
}

/// 48-byte, 16-byte-aligned GPU instance descriptor for a single oriented quad.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct VisualizerQuadInstance {
    /// Quad center in Direct3D NDC (`[-1, 1]`, `+Y` up).
    pub center_ndc: [f32; 2],
    /// Unrotated half-width and half-height in Direct3D NDC extents.
    pub half_size_ndc: [f32; 2],
    /// Counter-clockwise rotation in radians applied in pixel space by the VS.
    pub rotation_rad: f32,
    /// `0.0` = crisp core primitive, `1.0` = analytic soft glow halo primitive.
    pub flags: f32,
    /// Explicit padding to keep `color_rgba` 16-byte aligned and total size 48 bytes.
    pub _pad: [f32; 2],
    /// Straight sRGB/linear-ready `[r, g, b, a]` color; PS premultiplies output.
    pub color_rgba: [f32; 4],
}

/// Separate back-to-front glow + core instance buffers ready for D3D11 upload.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct VisualizerDrawBatch {
    pub mode: VisualizerMode,
    pub width: u32,
    pub height: u32,
    pub glow_instances: Vec<VisualizerQuadInstance>,
    pub core_instances: Vec<VisualizerQuadInstance>,
}

impl VisualizerDrawBatch {
    pub fn total_instances(&self) -> usize {
        self.glow_instances
            .len()
            .saturating_add(self.core_instances.len())
    }

    /// Returns a single contiguous buffer ordered glow-first, core-on-top.
    pub fn all_instances(&self) -> Vec<VisualizerQuadInstance> {
        let mut out = Vec::with_capacity(self.total_instances());
        out.extend_from_slice(&self.glow_instances);
        out.extend_from_slice(&self.core_instances);
        out
    }
}

/// Parses `#RGB` or `#RRGGBB` hex colors into normalized `[r, g, b]` floats.
pub fn parse_hex_color(raw: &str, fallback: [f32; 3]) -> [f32; 3] {
    let trimmed = raw.trim().trim_start_matches('#');
    if !trimmed.is_ascii() {
        return fallback;
    }
    match trimmed.len() {
        3 => {
            let bytes = trimmed.as_bytes();
            let parse_nibble = |b: u8| -> Option<f32> {
                let d = match b {
                    b'0'..=b'9' => (b - b'0') as u8,
                    b'a'..=b'f' => (b - b'a' + 10) as u8,
                    b'A'..=b'F' => (b - b'A' + 10) as u8,
                    _ => return None,
                };
                Some(((d << 4) | d) as f32 / 255.0)
            };
            match (
                parse_nibble(bytes[0]),
                parse_nibble(bytes[1]),
                parse_nibble(bytes[2]),
            ) {
                (Some(r), Some(g), Some(b)) => [r, g, b],
                _ => fallback,
            }
        }
        6 => {
            let r = u8::from_str_radix(&trimmed[0..2], 16).ok();
            let g = u8::from_str_radix(&trimmed[2..4], 16).ok();
            let b = u8::from_str_radix(&trimmed[4..6], 16).ok();
            match (r, g, b) {
                (Some(r), Some(g), Some(b)) => [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0],
                _ => fallback,
            }
        }
        _ => fallback,
    }
}

/// Linearly interpolates between two RGB colors with `t` clamped to `[0, 1]`.
pub fn lerp_color(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    let k = if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.0 };
    [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
    ]
}

/// Samples a scaled FFT magnitude in `[0, 1]` from the lower 78% of bins.
pub fn read_scaled_bin(bins: &[u8], index: usize, total: usize, sensitivity: f32) -> f32 {
    if bins.is_empty() || !sensitivity.is_finite() {
        return 0.0;
    }
    let usable = ((bins.len() as f32 * USABLE_FFT_BIN_RATIO).floor() as usize).max(1);
    let denom = total.max(1);
    let pos = (((index as f64 / denom as f64) * usable as f64).floor() as usize).min(usable - 1);
    ((bins[pos] as f32 / 255.0) * sensitivity).clamp(0.0, 1.0)
}

/// Samples a centered waveform offset in `[-1, 1]` from unsigned 8-bit PCM bytes.
pub fn read_wave_sample(wave: &[u8], index: usize, total: usize, sensitivity: f32) -> f32 {
    if wave.is_empty() || !sensitivity.is_finite() {
        return 0.0;
    }
    let denom = total.max(1);
    let pos =
        (((index as f64 / denom as f64) * wave.len() as f64).floor() as usize).min(wave.len() - 1);
    (((wave[pos] as f32 - 128.0) / 128.0) * sensitivity).clamp(-1.0, 1.0)
}

#[inline]
fn px_to_ndc(x: f32, y: f32, w: f32, h: f32) -> [f32; 2] {
    [(x / w) * 2.0 - 1.0, 1.0 - (y / h) * 2.0]
}

#[inline]
fn make_transform_point(
    pivot_x: f32,
    pivot_y: f32,
    tx: f32,
    ty: f32,
    scale: f32,
) -> impl Fn(f32, f32) -> (f32, f32) {
    move |x, y| {
        let sx = (x - pivot_x) * scale + pivot_x + tx;
        let sy = (y - pivot_y) * scale + pivot_y + ty;
        (sx, sy)
    }
}

#[inline]
fn make_rect_instance(
    cx_px: f32,
    cy_px: f32,
    half_w_px: f32,
    half_h_px: f32,
    rotation_rad: f32,
    color_rgba: [f32; 4],
    is_glow: bool,
    w: f32,
    h: f32,
) -> VisualizerQuadInstance {
    VisualizerQuadInstance {
        center_ndc: px_to_ndc(cx_px, cy_px, w, h),
        half_size_ndc: [(half_w_px / w) * 2.0, (half_h_px / h) * 2.0],
        rotation_rad,
        flags: if is_glow { 1.0 } else { 0.0 },
        _pad: [0.0, 0.0],
        color_rgba,
    }
}

#[inline]
fn push_segment_quad(
    out: &mut Vec<VisualizerQuadInstance>,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    thickness_px: f32,
    color_rgba: [f32; 4],
    is_glow: bool,
    w: f32,
    h: f32,
) {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let len = (dx * dx + dy * dy).sqrt();
    if len <= 1e-4 {
        return;
    }
    let cx = (x0 + x1) * 0.5;
    let cy = (y0 + y1) * 0.5;
    // Pixel space is +Y down while VS rotates in NDC (+Y up), so negate atan2 Y sign.
    let angle = (-dy).atan2(dx);
    let half_w = (len + thickness_px) * 0.5;
    let half_h = (thickness_px * 0.5).max(0.5);
    out.push(make_rect_instance(
        cx,
        cy,
        half_w,
        half_h,
        angle,
        color_rgba,
        is_glow,
        w,
        h,
    ));
}

/// Generates GPU-ready instanced quad buffers for all 4 visualizer modes.
///
/// Safe on zero viewport dimensions, empty audio buffers, and NaN/Inf inputs.
pub fn build_visualizer_draw_batch(
    width: u32,
    height: u32,
    raw_config: &VisualizerConfig,
    frame: &VisualizerSyncFrame,
) -> VisualizerDrawBatch {
    let cfg = raw_config.sanitized();
    let mut batch = VisualizerDrawBatch {
        mode: cfg.mode,
        width,
        height,
        glow_instances: Vec::new(),
        core_instances: Vec::new(),
    };
    if width == 0 || height == 0 {
        return batch;
    }

    let w = width as f32;
    let h = height as f32;
    let scale_unit = w.min(h) / 1080.0;
    let line_width = (cfg.thickness * scale_unit.max(0.75)).max(1.0);
    let glow_pad = (4.0 * scale_unit.max(0.7)).round().max(2.0);

    let pivot_x = w * 0.5;
    let pivot_y = if cfg.mode == VisualizerMode::Bars {
        h * 0.88
    } else {
        h * 0.5
    };
    let tx = (cfg.offset_x / 100.0) * w;
    let ty = (cfg.offset_y / 100.0) * h;
    let xform = make_transform_point(pivot_x, pivot_y, tx, ty, cfg.scale);

    let primary = parse_hex_color(&cfg.primary_color, [0.184, 0.769, 0.851]);
    let secondary = parse_hex_color(&cfg.secondary_color, [0.910, 0.647, 0.278]);

    match cfg.mode {
        VisualizerMode::Waveform => {
            let pad_x = w * 0.06;
            let span_w = w - pad_x * 2.0;
            let center_y = h * 0.5;
            let amp = h * 0.34;
            let seg_count = WAVEFORM_POINTS - 1;
            if cfg.glow {
                batch.glow_instances.reserve(seg_count);
            }
            batch.core_instances.reserve(seg_count);

            let mut prev = {
                let x = pad_x;
                let y = center_y + read_wave_sample(&frame.wave, 0, WAVEFORM_POINTS, cfg.sensitivity) * amp;
                xform(x, y)
            };
            for i in 1..WAVEFORM_POINTS {
                let t = i as f32 / seg_count as f32;
                let x = pad_x + t * span_w;
                let y =
                    center_y + read_wave_sample(&frame.wave, i, WAVEFORM_POINTS, cfg.sensitivity) * amp;
                let next = xform(x, y);
                let rgb = lerp_color(primary, secondary, t);
                let scaled_lw = (line_width * cfg.scale).max(1.0);
                if cfg.glow {
                    push_segment_quad(
                        &mut batch.glow_instances,
                        prev.0,
                        prev.1,
                        next.0,
                        next.1,
                        scaled_lw * 3.2,
                        [rgb[0], rgb[1], rgb[2], 0.28],
                        true,
                        w,
                        h,
                    );
                }
                push_segment_quad(
                    &mut batch.core_instances,
                    prev.0,
                    prev.1,
                    next.0,
                    next.1,
                    scaled_lw,
                    [rgb[0], rgb[1], rgb[2], 1.0],
                    false,
                    w,
                    h,
                );
                prev = next;
            }
        }

        VisualizerMode::Bars => {
            let pad_x = w * 0.08;
            let base_y = h * 0.88;
            let max_h = h * 0.7;
            let total_w = w - pad_x * 2.0;
            let slot_w = total_w / BAR_COUNT as f32;
            let bar_w = (slot_w * 0.68).max(2.0);
            if cfg.glow {
                batch.glow_instances.reserve(BAR_COUNT);
            }
            batch.core_instances.reserve(BAR_COUNT);

            for i in 0..BAR_COUNT {
                let v = read_scaled_bin(&frame.bins, i, BAR_COUNT, cfg.sensitivity);
                let bar_h = (v * max_h).max(3.0);
                let bar_x = pad_x + i as f32 * slot_w + (slot_w - bar_w) * 0.5;
                let (cx, cy) = xform(bar_x + bar_w * 0.5, base_y - bar_h * 0.5);
                let rgb = lerp_color(primary, secondary, (v * 0.65 + 0.35).clamp(0.0, 1.0));
                if cfg.glow {
                    let gw = (bar_w + glow_pad * 2.0) * cfg.scale;
                    let gh = (bar_h + glow_pad) * cfg.scale;
                    batch.glow_instances.push(make_rect_instance(
                        cx,
                        cy - (glow_pad * 0.5 * cfg.scale),
                        gw * 0.5,
                        gh * 0.5,
                        0.0,
                        [rgb[0], rgb[1], rgb[2], 0.22],
                        true,
                        w,
                        h,
                    ));
                }
                batch.core_instances.push(make_rect_instance(
                    cx,
                    cy,
                    (bar_w * cfg.scale) * 0.5,
                    (bar_h * cfg.scale) * 0.5,
                    0.0,
                    [rgb[0], rgb[1], rgb[2], 1.0],
                    false,
                    w,
                    h,
                ));
            }
        }

        VisualizerMode::MirrorBars => {
            let pad_x = w * 0.08;
            let center_y = h * 0.5;
            let max_half_h = h * 0.36;
            let total_w = w - pad_x * 2.0;
            let slot_w = total_w / BAR_COUNT as f32;
            let bar_w = (slot_w * 0.66).max(2.0);
            if cfg.glow {
                batch.glow_instances.reserve(BAR_COUNT);
            }
            batch.core_instances.reserve(BAR_COUNT);

            for i in 0..BAR_COUNT {
                let v = read_scaled_bin(&frame.bins, i, BAR_COUNT, cfg.sensitivity);
                let bar_half = (v * max_half_h).max(2.0);
                let bar_x = pad_x + i as f32 * slot_w + (slot_w - bar_w) * 0.5;
                let (cx, cy) = xform(bar_x + bar_w * 0.5, center_y);
                let t = i as f32 / (BAR_COUNT - 1) as f32;
                let rgb = lerp_color(primary, secondary, t);
                if cfg.glow {
                    batch.glow_instances.push(make_rect_instance(
                        cx,
                        cy,
                        ((bar_w + glow_pad * 2.0) * cfg.scale) * 0.5,
                        (bar_half + glow_pad) * cfg.scale,
                        0.0,
                        [rgb[0], rgb[1], rgb[2], 0.22],
                        true,
                        w,
                        h,
                    ));
                }
                batch.core_instances.push(make_rect_instance(
                    cx,
                    cy,
                    (bar_w * cfg.scale) * 0.5,
                    bar_half * cfg.scale,
                    0.0,
                    [rgb[0], rgb[1], rgb[2], 1.0],
                    false,
                    w,
                    h,
                ));
            }
        }

        VisualizerMode::Circle => {
            let cx = w * 0.5;
            let cy = h * 0.5;
            let safe_bass = if frame.bass.is_finite() { frame.bass } else { 0.0 };
            let bass_boost = (safe_bass * cfg.sensitivity * 0.14).clamp(0.0, 0.2);
            let base_radius = w.min(h) * (0.2 + bass_boost);
            let max_out = w.min(h) * 0.22;
            let r0 = base_radius + 4.0 * scale_unit.max(0.7);
            let ring_lw = (line_width * 0.9).max(1.5) * cfg.scale;
            let spoke_lw = line_width.max(1.5) * cfg.scale;
            let glow_lw = (line_width * 2.8).max(3.0) * cfg.scale;

            if cfg.glow {
                batch.glow_instances.reserve(CIRCLE_SEGMENTS + CIRCLE_SPOKES);
            }
            batch.core_instances.reserve(CIRCLE_SEGMENTS + CIRCLE_SPOKES);

            for i in 0..CIRCLE_SEGMENTS {
                let a0 = (i as f32 / CIRCLE_SEGMENTS as f32) * TAU - FRAC_PI_2;
                let a1 = ((i + 1) as f32 / CIRCLE_SEGMENTS as f32) * TAU - FRAC_PI_2;
                let p0 = xform(cx + a0.cos() * base_radius, cy + a0.sin() * base_radius);
                let p1 = xform(cx + a1.cos() * base_radius, cy + a1.sin() * base_radius);
                let t = (a0.cos() * 0.5 + 0.5).clamp(0.0, 1.0);
                let rgb = lerp_color(primary, secondary, t);
                if cfg.glow {
                    push_segment_quad(
                        &mut batch.glow_instances,
                        p0.0,
                        p0.1,
                        p1.0,
                        p1.1,
                        glow_lw,
                        [rgb[0], rgb[1], rgb[2], 0.26],
                        true,
                        w,
                        h,
                    );
                }
                push_segment_quad(
                    &mut batch.core_instances,
                    p0.0,
                    p0.1,
                    p1.0,
                    p1.1,
                    ring_lw,
                    [rgb[0], rgb[1], rgb[2], 1.0],
                    false,
                    w,
                    h,
                );
            }

            for i in 0..CIRCLE_SPOKES {
                let v = read_scaled_bin(&frame.bins, i, CIRCLE_SPOKES, cfg.sensitivity);
                let angle = (i as f32 / CIRCLE_SPOKES as f32) * TAU - FRAC_PI_2;
                let r1 = r0 + (v * max_out).max(3.0);
                let cos_a = angle.cos();
                let sin_a = angle.sin();
                let p0 = xform(cx + cos_a * r0, cy + sin_a * r0);
                let p1 = xform(cx + cos_a * r1, cy + sin_a * r1);
                let t = (cos_a * 0.5 + 0.5).clamp(0.0, 1.0);
                let rgb = lerp_color(primary, secondary, t);
                if cfg.glow {
                    push_segment_quad(
                        &mut batch.glow_instances,
                        p0.0,
                        p0.1,
                        p1.0,
                        p1.1,
                        glow_lw,
                        [rgb[0], rgb[1], rgb[2], 0.26],
                        true,
                        w,
                        h,
                    );
                }
                push_segment_quad(
                    &mut batch.core_instances,
                    p0.0,
                    p0.1,
                    p1.0,
                    p1.1,
                    spoke_lw,
                    [rgb[0], rgb[1], rgb[2], 1.0],
                    false,
                    w,
                    h,
                );
            }
        }
    }

    batch
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{align_of, size_of};

    fn sample_frame() -> VisualizerSyncFrame {
        VisualizerSyncFrame {
            bins: (0..64).map(|i| ((i * 7) % 255) as u8).collect(),
            wave: (0..128)
                .map(|i| (128.0 + (i as f32 * 0.25).sin() * 90.0) as u8)
                .collect(),
            bass: 0.7,
            mid: 0.45,
            high: 0.3,
        }
    }

    fn assert_all_finite(batch: &VisualizerDrawBatch) {
        for inst in batch.glow_instances.iter().chain(batch.core_instances.iter()) {
            assert!(inst.center_ndc[0].is_finite() && inst.center_ndc[1].is_finite());
            assert!(inst.half_size_ndc[0].is_finite() && inst.half_size_ndc[1].is_finite());
            assert!(inst.half_size_ndc[0] > 0.0 && inst.half_size_ndc[1] > 0.0);
            assert!(inst.rotation_rad.is_finite());
            assert!(inst.flags.is_finite());
            for c in inst.color_rgba {
                assert!(c.is_finite() && (0.0..=1.0).contains(&c));
            }
        }
    }

    #[test]
    fn quad_instance_matches_48_byte_gpu_layout() {
        assert_eq!(size_of::<VisualizerQuadInstance>(), 48);
        assert_eq!(align_of::<VisualizerQuadInstance>(), 4);
    }

    #[test]
    fn parses_hex_colors_with_short_long_and_fallback_forms() {
        let fallback = [0.2, 0.3, 0.4];
        assert_eq!(parse_hex_color("#ff0080", fallback)[0], 1.0);
        assert_eq!(parse_hex_color("#ff0080", fallback)[1], 0.0);
        assert!((parse_hex_color("#0f0", fallback)[1] - 1.0).abs() < 1e-6);
        assert_eq!(parse_hex_color("not-a-color", fallback), fallback);
        assert_eq!(parse_hex_color("#12345", fallback), fallback);
    }

    #[test]
    fn builds_expected_instance_counts_for_all_four_modes() {
        let frame = sample_frame();
        let cases = [
            (VisualizerMode::Waveform, WAVEFORM_POINTS - 1),
            (VisualizerMode::Bars, BAR_COUNT),
            (VisualizerMode::MirrorBars, BAR_COUNT),
            (VisualizerMode::Circle, CIRCLE_SEGMENTS + CIRCLE_SPOKES),
        ];

        for (mode, expected_core) in cases {
            let cfg_glow = VisualizerConfig {
                mode,
                glow: true,
                ..VisualizerConfig::default()
            };
            let batch = build_visualizer_draw_batch(1920, 1080, &cfg_glow, &frame);
            assert_eq!(batch.core_instances.len(), expected_core);
            assert_eq!(batch.glow_instances.len(), expected_core);
            assert_eq!(batch.total_instances(), expected_core * 2);
            assert!(batch.glow_instances.iter().all(|q| q.flags > 0.5));
            assert!(batch.core_instances.iter().all(|q| q.flags <= 0.5));
            assert_all_finite(&batch);

            // Ordering puts glow pass strictly before crisp core pass.
            let combined = batch.all_instances();
            assert_eq!(combined.len(), expected_core * 2);
            assert!(combined[0].flags > 0.5);
            assert!(combined[expected_core].flags <= 0.5);

            // Disabling glow halves instance count cleanly.
            let cfg_no_glow = VisualizerConfig {
                glow: false,
                ..cfg_glow
            };
            let no_glow_batch = build_visualizer_draw_batch(1920, 1080, &cfg_no_glow, &frame);
            assert!(no_glow_batch.glow_instances.is_empty());
            assert_eq!(no_glow_batch.core_instances.len(), expected_core);
            assert_all_finite(&no_glow_batch);
        }
    }

    #[test]
    fn handles_zero_viewport_empty_audio_and_nan_config_safely() {
        let frame = sample_frame();
        let empty = VisualizerSyncFrame::default();
        let nan_cfg = VisualizerConfig {
            mode: VisualizerMode::Circle,
            primary_color: "bad".into(),
            secondary_color: "".into(),
            sensitivity: f32::NAN,
            smoothing: f32::INFINITY,
            thickness: f32::NEG_INFINITY,
            glow: true,
            offset_x: f32::NAN,
            offset_y: f32::INFINITY,
            scale: f32::NAN,
        };

        let zero_vp = build_visualizer_draw_batch(0, 1080, &nan_cfg, &frame);
        assert_eq!(zero_vp.total_instances(), 0);

        let silent = build_visualizer_draw_batch(1280, 720, &nan_cfg, &empty);
        assert_eq!(silent.core_instances.len(), CIRCLE_SEGMENTS + CIRCLE_SPOKES);
        assert_all_finite(&silent);

        let mut nan_audio = empty;
        nan_audio.bass = f32::NAN;
        let safe_nan = build_visualizer_draw_batch(1280, 720, &nan_cfg, &nan_audio);
        assert_all_finite(&safe_nan);
    }

    #[test]
    fn applies_transform_offsets_and_mode_specific_scale_pivot() {
        let frame = VisualizerSyncFrame::default();
        let base_cfg = VisualizerConfig {
            mode: VisualizerMode::Bars,
            glow: false,
            offset_x: 0.0,
            offset_y: 0.0,
            scale: 1.0,
            ..VisualizerConfig::default()
        };
        let shifted_cfg = VisualizerConfig {
            offset_x: 10.0,
            offset_y: -10.0,
            ..base_cfg.clone()
        };

        let base = build_visualizer_draw_batch(1000, 1000, &base_cfg, &frame);
        let shifted = build_visualizer_draw_batch(1000, 1000, &shifted_cfg, &frame);
        // +10% X -> +0.2 NDC; -10% Y (up in screen space) -> +0.2 NDC.
        assert!((shifted.core_instances[0].center_ndc[0] - base.core_instances[0].center_ndc[0] - 0.2).abs() < 1e-4);
        assert!((shifted.core_instances[0].center_ndc[1] - base.core_instances[0].center_ndc[1] - 0.2).abs() < 1e-4);

        let scaled_cfg = VisualizerConfig {
            scale: 2.0,
            ..base_cfg
        };
        let scaled = build_visualizer_draw_batch(1000, 1000, &scaled_cfg, &frame);
        assert!(scaled.core_instances[0].half_size_ndc[0] > base.core_instances[0].half_size_ndc[0] * 1.9);
    }

    #[test]
    fn shader_specs_define_entry_points_premultiplied_output_and_glow_branch() {
        assert!(VISUALIZER_INSTANCED_VS_HLSL.contains("main(uint vid : SV_VertexID, uint iid : SV_InstanceID)"));
        assert!(VISUALIZER_INSTANCED_VS_HLSL.contains("StructuredBuffer<VisualizerQuadInstance>"));
        assert!(VISUALIZER_INSTANCED_PS_HLSL.contains("float4 main(VsOut i) : SV_TARGET"));
        assert!(VISUALIZER_INSTANCED_PS_HLSL.contains("i.flags > 0.5"));
        assert!(VISUALIZER_INSTANCED_PS_HLSL.contains("saturate(i.color.rgb) * a, a"));
        assert!(!VISUALIZER_INSTANCED_PS_HLSL.contains("shadowBlur"));
    }

    #[test]
    fn parse_hex_color_handles_non_ascii_without_panicking() {
        let fallback = [0.25, 0.5, 0.75];
        assert_eq!(parse_hex_color("aééa", fallback), fallback);
        assert_eq!(parse_hex_color("#ééé", fallback), fallback);
        assert_eq!(parse_hex_color("é", fallback), fallback);
        assert_eq!(parse_hex_color("#f0a", fallback), [1.0, 0.0, 0xaa as f32 / 255.0]);
        assert_eq!(parse_hex_color("#336699", fallback), [0x33 as f32 / 255.0, 0x66 as f32 / 255.0, 0x99 as f32 / 255.0]);
    }
}

//! Pure-Rust multi-slice 4-corner projective homography solver and D3D11 warp shader.
//!
//! Zero external dependencies beyond `serde`. Supports both legacy single-quad
//! `OutputMappingConfig` payloads and multi-slice projector mapping with source
//! crop rects, edge-blend gamma curves, per-slice flip/brightness/bypass, and a
//! built-in alignment test grid pattern. Strict guards fall back cleanly to
//! exact identity on degenerate, collinear, concave, singular, or non-finite inputs.

use serde::{Deserialize, Serialize};

/// Hard cap on concurrent output mapping slices for predictable GPU frame times.
pub const MAX_OUTPUT_SLICES: usize = 8;

/// Normalized 2D point in top-left-origin output space (`[0..1]`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point2D {
    pub x: f32,
    pub y: f32,
}

impl Default for Point2D {
    fn default() -> Self {
        Self { x: 0.0, y: 0.0 }
    }
}

/// Normalized source crop rectangle (`[0..1]`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SourceCropRect {
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default = "default_one")]
    pub w: f32,
    #[serde(default = "default_one")]
    pub h: f32,
}

impl Default for SourceCropRect {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            w: 1.0,
            h: 1.0,
        }
    }
}

/// Per-slice mapping definition (source crop -> destination 4-corner quad).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputSliceConfig {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub bypass: bool,
    #[serde(default)]
    pub src_rect: SourceCropRect,
    #[serde(default = "default_tl")]
    pub top_left: Point2D,
    #[serde(default = "default_tr")]
    pub top_right: Point2D,
    #[serde(default = "default_br")]
    pub bottom_right: Point2D,
    #[serde(default = "default_bl")]
    pub bottom_left: Point2D,
    #[serde(default)]
    pub soft_edge_left: f32,
    #[serde(default)]
    pub soft_edge_right: f32,
    #[serde(default)]
    pub soft_edge_top: f32,
    #[serde(default)]
    pub soft_edge_bottom: f32,
    #[serde(default = "default_gamma")]
    pub soft_edge_gamma: f32,
    #[serde(default = "default_one")]
    pub brightness: f32,
    #[serde(default)]
    pub flip_x: bool,
    #[serde(default)]
    pub flip_y: bool,
}

impl Default for OutputSliceConfig {
    fn default() -> Self {
        Self {
            id: "default".to_string(),
            name: "Main".to_string(),
            enabled: true,
            bypass: false,
            src_rect: SourceCropRect::default(),
            top_left: default_tl(),
            top_right: default_tr(),
            bottom_right: default_br(),
            bottom_left: default_bl(),
            soft_edge_left: 0.0,
            soft_edge_right: 0.0,
            soft_edge_top: 0.0,
            soft_edge_bottom: 0.0,
            soft_edge_gamma: default_gamma(),
            brightness: 1.0,
            flip_x: false,
            flip_y: false,
        }
    }
}

/// Persisted and IPC-ready output mapping configuration (legacy single-quad + multi-slice).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputMappingConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_tl")]
    pub top_left: Point2D,
    #[serde(default = "default_tr")]
    pub top_right: Point2D,
    #[serde(default = "default_br")]
    pub bottom_right: Point2D,
    #[serde(default = "default_bl")]
    pub bottom_left: Point2D,
    #[serde(default)]
    pub soft_edge_left: f32,
    #[serde(default)]
    pub soft_edge_right: f32,
    #[serde(default)]
    pub soft_edge_top: f32,
    #[serde(default)]
    pub soft_edge_bottom: f32,
    #[serde(default = "default_gamma")]
    pub soft_edge_gamma: f32,
    #[serde(default)]
    pub test_pattern: bool,
    #[serde(default)]
    pub slices: Vec<OutputSliceConfig>,
}

fn default_tl() -> Point2D {
    Point2D { x: 0.0, y: 0.0 }
}
fn default_tr() -> Point2D {
    Point2D { x: 1.0, y: 0.0 }
}
fn default_br() -> Point2D {
    Point2D { x: 1.0, y: 1.0 }
}
fn default_bl() -> Point2D {
    Point2D { x: 0.0, y: 1.0 }
}
fn default_one() -> f32 {
    1.0
}
fn default_gamma() -> f32 {
    2.0
}
fn default_true() -> bool {
    true
}

impl Default for OutputMappingConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            top_left: default_tl(),
            top_right: default_tr(),
            bottom_right: default_br(),
            bottom_left: default_bl(),
            soft_edge_left: 0.0,
            soft_edge_right: 0.0,
            soft_edge_top: 0.0,
            soft_edge_bottom: 0.0,
            soft_edge_gamma: default_gamma(),
            test_pattern: false,
            slices: Vec::new(),
        }
    }
}

fn clamp_finite(v: f32, lo: f32, hi: f32, fallback: f32) -> f32 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        fallback
    }
}

impl SourceCropRect {
    pub fn sanitized(&self) -> Self {
        let x = clamp_finite(self.x, 0.0, 0.99, 0.0);
        let y = clamp_finite(self.y, 0.0, 0.99, 0.0);
        let max_w = (1.0 - x).max(0.01);
        let max_h = (1.0 - y).max(0.01);
        let w = clamp_finite(self.w, 0.01, max_w, max_w);
        let h = clamp_finite(self.h, 0.01, max_h, max_h);
        Self { x, y, w, h }
    }
}

impl OutputSliceConfig {
    pub fn sanitized(&self) -> Self {
        Self {
            id: self.id.trim().chars().take(64).collect(),
            name: self.name.trim().chars().take(64).collect(),
            enabled: self.enabled,
            bypass: self.bypass,
            src_rect: self.src_rect.sanitized(),
            top_left: Point2D {
                x: clamp_finite(self.top_left.x, -0.5, 1.5, 0.0),
                y: clamp_finite(self.top_left.y, -0.5, 1.5, 0.0),
            },
            top_right: Point2D {
                x: clamp_finite(self.top_right.x, -0.5, 1.5, 1.0),
                y: clamp_finite(self.top_right.y, -0.5, 1.5, 0.0),
            },
            bottom_right: Point2D {
                x: clamp_finite(self.bottom_right.x, -0.5, 1.5, 1.0),
                y: clamp_finite(self.bottom_right.y, -0.5, 1.5, 1.0),
            },
            bottom_left: Point2D {
                x: clamp_finite(self.bottom_left.x, -0.5, 1.5, 0.0),
                y: clamp_finite(self.bottom_left.y, -0.5, 1.5, 1.0),
            },
            soft_edge_left: clamp_finite(self.soft_edge_left, 0.0, 0.4, 0.0),
            soft_edge_right: clamp_finite(self.soft_edge_right, 0.0, 0.4, 0.0),
            soft_edge_top: clamp_finite(self.soft_edge_top, 0.0, 0.4, 0.0),
            soft_edge_bottom: clamp_finite(self.soft_edge_bottom, 0.0, 0.4, 0.0),
            soft_edge_gamma: clamp_finite(self.soft_edge_gamma, 0.5, 3.0, 2.0),
            brightness: clamp_finite(self.brightness, 0.0, 2.0, 1.0),
            flip_x: self.flip_x,
            flip_y: self.flip_y,
        }
    }

    pub fn is_identity(&self) -> bool {
        if self.bypass || !self.enabled {
            return true;
        }
        let s = self.sanitized();
        let eps = 1e-4_f32;
        s.src_rect.x.abs() <= eps
            && s.src_rect.y.abs() <= eps
            && (s.src_rect.w - 1.0).abs() <= eps
            && (s.src_rect.h - 1.0).abs() <= eps
            && s.top_left.x.abs() <= eps
            && s.top_left.y.abs() <= eps
            && (s.top_right.x - 1.0).abs() <= eps
            && s.top_right.y.abs() <= eps
            && (s.bottom_right.x - 1.0).abs() <= eps
            && (s.bottom_right.y - 1.0).abs() <= eps
            && s.bottom_left.x.abs() <= eps
            && (s.bottom_left.y - 1.0).abs() <= eps
            && s.soft_edge_left <= eps
            && s.soft_edge_right <= eps
            && s.soft_edge_top <= eps
            && s.soft_edge_bottom <= eps
            && (s.brightness - 1.0).abs() <= eps
            && !s.flip_x
            && !s.flip_y
    }
}

impl OutputMappingConfig {
    pub fn sanitized(&self) -> Self {
        Self {
            enabled: self.enabled,
            top_left: Point2D {
                x: clamp_finite(self.top_left.x, -0.5, 1.5, 0.0),
                y: clamp_finite(self.top_left.y, -0.5, 1.5, 0.0),
            },
            top_right: Point2D {
                x: clamp_finite(self.top_right.x, -0.5, 1.5, 1.0),
                y: clamp_finite(self.top_right.y, -0.5, 1.5, 0.0),
            },
            bottom_right: Point2D {
                x: clamp_finite(self.bottom_right.x, -0.5, 1.5, 1.0),
                y: clamp_finite(self.bottom_right.y, -0.5, 1.5, 1.0),
            },
            bottom_left: Point2D {
                x: clamp_finite(self.bottom_left.x, -0.5, 1.5, 0.0),
                y: clamp_finite(self.bottom_left.y, -0.5, 1.5, 1.0),
            },
            soft_edge_left: clamp_finite(self.soft_edge_left, 0.0, 0.4, 0.0),
            soft_edge_right: clamp_finite(self.soft_edge_right, 0.0, 0.4, 0.0),
            soft_edge_top: clamp_finite(self.soft_edge_top, 0.0, 0.4, 0.0),
            soft_edge_bottom: clamp_finite(self.soft_edge_bottom, 0.0, 0.4, 0.0),
            soft_edge_gamma: clamp_finite(self.soft_edge_gamma, 0.5, 3.0, 2.0),
            test_pattern: self.test_pattern,
            slices: self
                .slices
                .iter()
                .take(MAX_OUTPUT_SLICES)
                .map(OutputSliceConfig::sanitized)
                .collect(),
        }
    }

    /// Returns enabled slices, synthesizing the legacy single-quad slice when `slices` is empty.
    pub fn resolve_active_slices(&self) -> Vec<OutputSliceConfig> {
        let s = self.sanitized();
        if !s.slices.is_empty() {
            return s.slices.into_iter().filter(|sl| sl.enabled).collect();
        }
        vec![OutputSliceConfig {
            id: "default".to_string(),
            name: "Main".to_string(),
            enabled: true,
            bypass: false,
            src_rect: SourceCropRect::default(),
            top_left: s.top_left,
            top_right: s.top_right,
            bottom_right: s.bottom_right,
            bottom_left: s.bottom_left,
            soft_edge_left: s.soft_edge_left,
            soft_edge_right: s.soft_edge_right,
            soft_edge_top: s.soft_edge_top,
            soft_edge_bottom: s.soft_edge_bottom,
            soft_edge_gamma: s.soft_edge_gamma,
            brightness: 1.0,
            flip_x: false,
            flip_y: false,
        }]
    }

    pub fn is_identity(&self) -> bool {
        if !self.enabled {
            return true;
        }
        let s = self.sanitized();
        if s.test_pattern {
            return false;
        }
        if !s.slices.is_empty() {
            if s.slices.len() != 1 {
                return false;
            }
            return s.slices[0].is_identity();
        }
        let eps = 1e-4_f32;
        (s.top_left.x - 0.0).abs() <= eps
            && (s.top_left.y - 0.0).abs() <= eps
            && (s.top_right.x - 1.0).abs() <= eps
            && (s.top_right.y - 0.0).abs() <= eps
            && (s.bottom_right.x - 1.0).abs() <= eps
            && (s.bottom_right.y - 1.0).abs() <= eps
            && (s.bottom_left.x - 0.0).abs() <= eps
            && (s.bottom_left.y - 1.0).abs() <= eps
            && s.soft_edge_left <= eps
            && s.soft_edge_right <= eps
            && s.soft_edge_top <= eps
            && s.soft_edge_bottom <= eps
    }
}

/// 16-byte-aligned GPU constant buffer (112 bytes) for per-slice D3D11 corner-pin warp passes.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OutputMappingConstants {
    /// Inverse homography row 0: `(h00, h01, h02, 0.0)`.
    pub inv_row0: [f32; 4],
    /// Inverse homography row 1: `(h10, h11, h12, 0.0)`.
    pub inv_row1: [f32; 4],
    /// Inverse homography row 2: `(h20, h21, h22, 0.0)`.
    pub inv_row2: [f32; 4],
    /// Soft-edge blend margins: `(left, right, top, bottom)` in `0.0..=0.4`.
    pub soft_edges: [f32; 4],
    /// Source crop rectangle: `(x, y, w, h)` in `0.0..=1.0`.
    pub src_rect: [f32; 4],
    /// Slice parameters: `(soft_edge_gamma, brightness, flip_x, flip_y)`.
    pub params: [f32; 4],
    /// Flags: `(test_pattern, bypass, 0.0, 0.0)`.
    pub flags: [f32; 4],
}

impl Default for OutputMappingConstants {
    fn default() -> Self {
        Self {
            inv_row0: [1.0, 0.0, 0.0, 0.0],
            inv_row1: [0.0, 1.0, 0.0, 0.0],
            inv_row2: [0.0, 0.0, 1.0, 0.0],
            soft_edges: [0.0, 0.0, 0.0, 0.0],
            src_rect: [0.0, 0.0, 1.0, 1.0],
            params: [2.0, 1.0, 0.0, 0.0],
            flags: [0.0, 0.0, 0.0, 0.0],
        }
    }
}

/// Result of solving a 4-corner homography (row-major 3x3 matrices).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HomographySolution {
    pub forward: [f64; 9],
    pub inverse: [f64; 9],
    pub valid: bool,
}

const IDENTITY_F64: [f64; 9] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];

fn cross2(ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    ax * by - ay * bx
}

fn is_convex_positive_quad(p: [Point2D; 4]) -> bool {
    let mut area2 = 0.0_f64;
    for i in 0..4 {
        let a = p[i];
        let b = p[(i + 1) % 4];
        let c = p[(i + 2) % 4];
        if !a.x.is_finite() || !a.y.is_finite() {
            return false;
        }
        let turn = cross2(
            (b.x - a.x) as f64,
            (b.y - a.y) as f64,
            (c.x - b.x) as f64,
            (c.y - b.y) as f64,
        );
        if turn <= 1e-6 {
            return false;
        }
        area2 += cross2(a.x as f64, a.y as f64, b.x as f64, b.y as f64);
    }
    area2.abs() * 0.5 > 1e-4
}

pub fn invert_mat3(m: [f64; 9]) -> Option<[f64; 9]> {
    let [a, b, c, d, e, f, g, h, i] = m;
    let ca = e * i - f * h;
    let cb = -(d * i - f * g);
    let cc = d * h - e * g;
    let cd = -(b * i - c * h);
    let ce = a * i - c * g;
    let cf = -(a * h - b * g);
    let cg = b * f - c * e;
    let ch = -(a * f - c * d);
    let ci = a * e - b * d;
    let det = a * ca + b * cb + c * cc;
    if !det.is_finite() || det.abs() < 1e-7 {
        return None;
    }
    let inv_det = 1.0 / det;
    let mut out = [
        ca * inv_det,
        cd * inv_det,
        cg * inv_det,
        cb * inv_det,
        ce * inv_det,
        ch * inv_det,
        cc * inv_det,
        cf * inv_det,
        ci * inv_det,
    ];
    if !out.iter().all(|v| v.is_finite()) {
        return None;
    }
    if out[8].abs() > 1e-6 {
        let s = 1.0 / out[8];
        for v in &mut out {
            *v *= s;
        }
    }
    Some(out)
}

pub fn project_point(m: [f64; 9], p: Point2D) -> Option<Point2D> {
    let px = p.x as f64;
    let py = p.y as f64;
    let w = m[6] * px + m[7] * py + m[8];
    if !w.is_finite() || w.abs() < 1e-6 {
        return None;
    }
    let x = (m[0] * px + m[1] * py + m[2]) / w;
    let y = (m[3] * px + m[4] * py + m[5]) / w;
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    Some(Point2D {
        x: x as f32,
        y: y as f32,
    })
}

pub fn solve_quad_homography(
    top_left: Point2D,
    top_right: Point2D,
    bottom_right: Point2D,
    bottom_left: Point2D,
) -> HomographySolution {
    let pts = [top_left, top_right, bottom_right, bottom_left];
    let eps = 1e-4_f32;
    if pts[0].x.abs() <= eps
        && pts[0].y.abs() <= eps
        && (pts[1].x - 1.0).abs() <= eps
        && pts[1].y.abs() <= eps
        && (pts[2].x - 1.0).abs() <= eps
        && (pts[2].y - 1.0).abs() <= eps
        && pts[3].x.abs() <= eps
        && (pts[3].y - 1.0).abs() <= eps
    {
        return HomographySolution {
            forward: IDENTITY_F64,
            inverse: IDENTITY_F64,
            valid: true,
        };
    }
    if !is_convex_positive_quad(pts) {
        return HomographySolution {
            forward: IDENTITY_F64,
            inverse: IDENTITY_F64,
            valid: false,
        };
    }
    let (x0, y0) = (pts[0].x as f64, pts[0].y as f64);
    let (x1, y1) = (pts[1].x as f64, pts[1].y as f64);
    let (x2, y2) = (pts[2].x as f64, pts[2].y as f64);
    let (x3, y3) = (pts[3].x as f64, pts[3].y as f64);

    let dx1 = x1 - x2;
    let dy1 = y1 - y2;
    let dx2 = x3 - x2;
    let dy2 = y3 - y2;
    let sx = x0 - x1 + x2 - x3;
    let sy = y0 - y1 + y2 - y3;

    let det = dx1 * dy2 - dx2 * dy1;
    if !det.is_finite() || det.abs() < 1e-6 {
        return HomographySolution {
            forward: IDENTITY_F64,
            inverse: IDENTITY_F64,
            valid: false,
        };
    }
    let g = (sx * dy2 - dx2 * sy) / det;
    let h = (dx1 * sy - sx * dy1) / det;
    if !g.is_finite()
        || !h.is_finite()
        || (g + 1.0).abs() < 1e-5
        || (h + 1.0).abs() < 1e-5
        || (g + h + 1.0).abs() < 1e-5
    {
        return HomographySolution {
            forward: IDENTITY_F64,
            inverse: IDENTITY_F64,
            valid: false,
        };
    }

    let a = x1 - x0 + g * x1;
    let b = x3 - x0 + h * x3;
    let c = x0;
    let d = y1 - y0 + g * y1;
    let e = y3 - y0 + h * y3;
    let f = y0;
    let forward = [a, b, c, d, e, f, g, h, 1.0];
    match invert_mat3(forward) {
        Some(inverse) => HomographySolution {
            forward,
            inverse,
            valid: true,
        },
        None => HomographySolution {
            forward: IDENTITY_F64,
            inverse: IDENTITY_F64,
            valid: false,
        },
    }
}

/// Solves unit square `[0..1]^2` <-> configured target quad homography.
pub fn solve_homography(cfg: &OutputMappingConfig) -> HomographySolution {
    if !cfg.enabled || cfg.is_identity() {
        return HomographySolution {
            forward: IDENTITY_F64,
            inverse: IDENTITY_F64,
            valid: true,
        };
    }
    let s = cfg.sanitized();
    solve_quad_homography(s.top_left, s.top_right, s.bottom_right, s.bottom_left)
}

/// Packs one slice (or synthesized legacy quad) into a 112-byte D3D11 constant buffer.
pub fn build_slice_mapping_constants(
    slice: &OutputSliceConfig,
    test_pattern: bool,
) -> OutputMappingConstants {
    let s = slice.sanitized();
    if s.bypass {
        return OutputMappingConstants {
            flags: [if test_pattern { 1.0 } else { 0.0 }, 1.0, 0.0, 0.0],
            ..OutputMappingConstants::default()
        };
    }
    let sol = solve_quad_homography(s.top_left, s.top_right, s.bottom_right, s.bottom_left);
    let m = sol.inverse;
    OutputMappingConstants {
        inv_row0: [m[0] as f32, m[1] as f32, m[2] as f32, 0.0],
        inv_row1: [m[3] as f32, m[4] as f32, m[5] as f32, 0.0],
        inv_row2: [m[6] as f32, m[7] as f32, m[8] as f32, 0.0],
        soft_edges: [
            s.soft_edge_left,
            s.soft_edge_right,
            s.soft_edge_top,
            s.soft_edge_bottom,
        ],
        src_rect: [s.src_rect.x, s.src_rect.y, s.src_rect.w, s.src_rect.h],
        params: [
            s.soft_edge_gamma,
            s.brightness,
            if s.flip_x { 1.0 } else { 0.0 },
            if s.flip_y { 1.0 } else { 0.0 },
        ],
        flags: [if test_pattern { 1.0 } else { 0.0 }, 0.0, 0.0, 0.0],
    }
}

/// Packs the primary single-quad mapping into a 112-byte D3D11 constant buffer.
pub fn build_mapping_constants(cfg: &OutputMappingConfig) -> OutputMappingConstants {
    if !cfg.enabled {
        return OutputMappingConstants::default();
    }
    let slices = cfg.resolve_active_slices();
    let Some(first) = slices.first() else {
        return OutputMappingConstants::default();
    };
    build_slice_mapping_constants(first, cfg.test_pattern)
}

/// Fullscreen triangle-strip vertex shader for the final output warp pass.
pub const OUTPUT_MAPPING_VS_HLSL: &str = r#"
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
    float2 uv = quad[vid];
    VSOut o;
    o.pos = float4(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    o.uv = uv;
    return o;
}
"#;

/// Pixel shader applying inverse 3x3 homography warp, source crop, flip, brightness,
/// gamma-corrected soft-edge blending, and optional alignment test grid pattern.
/// Emits alpha = 0 outside the slice quad so multi-slice additive/alpha stacking
/// composites cleanly over the cleared black backbuffer.
pub const OUTPUT_MAPPING_PS_HLSL: &str = r#"
Texture2D<float4> tex_scene : register(t0);
SamplerState      samp      : register(s0);

cbuffer OutputMapping : register(b0) {
    float4 inv_row0;
    float4 inv_row1;
    float4 inv_row2;
    float4 soft_edges; // x=left, y=right, z=top, w=bottom
    float4 src_rect;   // x, y, w, h
    float4 params;     // x=soft_edge_gamma, y=brightness, z=flip_x, w=flip_y
    float4 flags;      // x=test_pattern, y=bypass, z=0, w=0
};

float3 sample_test_pattern(float2 u) {
    // Crisp dark slate grid + cyan major axes + amber border + corner circles.
    float3 bg = float3(0.082, 0.090, 0.106); // #15171b
    float2 grid_minor = abs(frac(u * 16.0 - 0.5) - 0.5);
    float minor_line = step(min(grid_minor.x, grid_minor.y), 0.03);
    float2 grid_major = abs(frac(u * 4.0 - 0.5) - 0.5);
    float major_line = step(min(grid_major.x, grid_major.y), 0.025);
    float3 col = bg;
    col = lerp(col, float3(0.24, 0.27, 0.32), minor_line * 0.65);
    col = lerp(col, float3(0.184, 0.769, 0.851), major_line * 0.9); // #2fc4d9
    float border = step(u.x, 0.012) + step(1.0 - u.x, 0.012) + step(u.y, 0.018) + step(1.0 - u.y, 0.018);
    col = lerp(col, float3(0.941, 0.643, 0.227), saturate(border)); // #f0a43a
    float diag = abs(u.x - u.y) < 0.005 || abs(u.x + u.y - 1.0) < 0.005 ? 1.0 : 0.0;
    col = lerp(col, float3(0.941, 0.643, 0.227), diag * 0.75);
    float dist_c = length(u - 0.5);
    float ring = smoothstep(0.008, 0.002, abs(dist_c - 0.25));
    col = lerp(col, float3(1.0, 1.0, 1.0), ring * 0.9);
    return col;
}

float4 main(float4 pos : SV_POSITION, float2 uv : TEXCOORD0) : SV_TARGET {
    float3 hp = float3(uv, 1.0);
    float w = dot(inv_row2.xyz, hp);
    if (abs(w) < 0.0001) {
        return float4(0.0, 0.0, 0.0, 0.0);
    }
    float2 q_uv = float2(dot(inv_row0.xyz, hp), dot(inv_row1.xyz, hp)) / w;
    if (q_uv.x < 0.0 || q_uv.x > 1.0 || q_uv.y < 0.0 || q_uv.y > 1.0) {
        return float4(0.0, 0.0, 0.0, 0.0);
    }
    float2 flipped = float2(
        params.z > 0.5 ? (1.0 - q_uv.x) : q_uv.x,
        params.w > 0.5 ? (1.0 - q_uv.y) : q_uv.y
    );
    float2 sample_uv = src_rect.xy + flipped * src_rect.zw;
    float3 rgb;
    if (flags.x > 0.5) {
        rgb = sample_test_pattern(q_uv);
    } else if (flags.y > 0.5) {
        rgb = tex_scene.Sample(samp, uv).rgb;
    } else {
        rgb = tex_scene.Sample(samp, sample_uv).rgb * max(params.y, 0.0);
    }
    float gamma = clamp(params.x, 0.5, 3.0);
    float atten = 1.0;
    if (flags.y < 0.5) {
        if (soft_edges.x > 0.0001) atten *= pow(saturate(q_uv.x / soft_edges.x), gamma);
        if (soft_edges.y > 0.0001) atten *= pow(saturate((1.0 - q_uv.x) / soft_edges.y), gamma);
        if (soft_edges.z > 0.0001) atten *= pow(saturate(q_uv.y / soft_edges.z), gamma);
        if (soft_edges.w > 0.0001) atten *= pow(saturate((1.0 - q_uv.y) / soft_edges.w), gamma);
    }
    return float4(saturate(rgb * atten), 1.0);
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constants_are_16_byte_aligned_and_112_bytes() {
        assert_eq!(std::mem::size_of::<OutputMappingConstants>(), 112);
        assert_eq!(std::mem::size_of::<OutputMappingConstants>() % 16, 0);
    }

    #[test]
    fn identity_round_trips_unit_quad() {
        let cfg = OutputMappingConfig {
            enabled: true,
            ..OutputMappingConfig::default()
        };
        assert!(cfg.is_identity());
        let sol = solve_homography(&cfg);
        assert!(sol.valid);
        for p in [
            Point2D { x: 0.0, y: 0.0 },
            Point2D { x: 1.0, y: 0.0 },
            Point2D { x: 1.0, y: 1.0 },
            Point2D { x: 0.0, y: 1.0 },
            Point2D { x: 0.3, y: 0.7 },
        ] {
            let fwd = project_point(sol.forward, p).unwrap();
            let inv = project_point(sol.inverse, fwd).unwrap();
            assert!((fwd.x - p.x).abs() < 1e-5);
            assert!((fwd.y - p.y).abs() < 1e-5);
            assert!((inv.x - p.x).abs() < 1e-5);
            assert!((inv.y - p.y).abs() < 1e-5);
        }
    }

    #[test]
    fn solves_translation_scale_and_perspective_trapezoid() {
        let trap = OutputMappingConfig {
            enabled: true,
            top_left: Point2D { x: 0.15, y: 0.1 },
            top_right: Point2D { x: 0.85, y: 0.08 },
            bottom_right: Point2D { x: 0.95, y: 0.92 },
            bottom_left: Point2D { x: 0.05, y: 0.9 },
            soft_edge_left: 0.1,
            soft_edge_right: 0.1,
            soft_edge_top: 0.0,
            soft_edge_bottom: 0.05,
            soft_edge_gamma: 2.2,
            test_pattern: false,
            slices: Vec::new(),
        };
        assert!(!trap.is_identity());
        let sol = solve_homography(&trap);
        assert!(sol.valid);
        let pairs = [
            (Point2D { x: 0.0, y: 0.0 }, trap.top_left),
            (Point2D { x: 1.0, y: 0.0 }, trap.top_right),
            (Point2D { x: 1.0, y: 1.0 }, trap.bottom_right),
            (Point2D { x: 0.0, y: 1.0 }, trap.bottom_left),
        ];
        for (unit, target) in pairs {
            let mapped = project_point(sol.forward, unit).unwrap();
            assert!((mapped.x - target.x).abs() < 1e-4);
            assert!((mapped.y - target.y).abs() < 1e-4);
            let back = project_point(sol.inverse, mapped).unwrap();
            assert!((back.x - unit.x).abs() < 1e-4);
            assert!((back.y - unit.y).abs() < 1e-4);
        }
    }

    #[test]
    fn multi_slice_and_test_pattern_sanitize_and_deserialize_legacy_json() {
        let legacy_json = r#"{"enabled":true,"topLeft":{"x":0.1,"y":0.1},"topRight":{"x":0.9,"y":0.1},"bottomRight":{"x":0.9,"y":0.9},"bottomLeft":{"x":0.1,"y":0.9}}"#;
        let parsed: OutputMappingConfig = serde_json::from_str(legacy_json).expect("legacy parse");
        assert!(parsed.enabled);
        assert!(!parsed.test_pattern);
        assert_eq!(parsed.soft_edge_gamma, 2.0);
        assert!(parsed.slices.is_empty());
        assert_eq!(parsed.resolve_active_slices().len(), 1);

        let multi = OutputMappingConfig {
            enabled: true,
            test_pattern: true,
            slices: vec![
                OutputSliceConfig {
                    id: "left".into(),
                    name: "Left Screen".into(),
                    enabled: true,
                    src_rect: SourceCropRect {
                        x: 0.0,
                        y: 0.0,
                        w: 0.5,
                        h: 1.0,
                    },
                    top_left: Point2D { x: 0.0, y: 0.0 },
                    top_right: Point2D { x: 0.5, y: 0.0 },
                    bottom_right: Point2D { x: 0.5, y: 1.0 },
                    bottom_left: Point2D { x: 0.0, y: 1.0 },
                    soft_edge_right: 0.12,
                    soft_edge_gamma: 2.4,
                    brightness: 1.2,
                    flip_x: true,
                    ..OutputSliceConfig::default()
                },
                OutputSliceConfig {
                    id: "disabled".into(),
                    enabled: false,
                    ..OutputSliceConfig::default()
                },
            ],
            ..OutputMappingConfig::default()
        };
        assert!(!multi.is_identity());
        let active = multi.resolve_active_slices();
        assert_eq!(active.len(), 1);
        let cb = build_slice_mapping_constants(&active[0], multi.test_pattern);
        assert_eq!(cb.src_rect, [0.0, 0.0, 0.5, 1.0]);
        assert!((cb.params[0] - 2.4).abs() < 1e-5);
        assert!((cb.params[1] - 1.2).abs() < 1e-5);
        assert_eq!(cb.params[2], 1.0);
        assert_eq!(cb.flags[0], 1.0);
    }

    #[test]
    fn degenerate_collinear_and_nan_quads_fall_back_to_identity() {
        let collinear = OutputMappingConfig {
            enabled: true,
            top_left: Point2D { x: 0.0, y: 0.0 },
            top_right: Point2D { x: 0.5, y: 0.5 },
            bottom_right: Point2D { x: 1.0, y: 1.0 },
            bottom_left: Point2D { x: 0.25, y: 0.25 },
            ..OutputMappingConfig::default()
        };
        let sol = solve_homography(&collinear);
        assert!(!sol.valid);
        assert_eq!(sol.inverse, IDENTITY_F64);

        let c = build_mapping_constants(&OutputMappingConfig {
            enabled: true,
            top_left: Point2D {
                x: f32::NAN,
                y: f32::INFINITY,
            },
            soft_edge_left: f32::NAN,
            soft_edge_gamma: f32::INFINITY,
            ..OutputMappingConfig::default()
        });
        assert!(c.inv_row0.iter().all(|v| v.is_finite()));
        assert_eq!(c.soft_edges[0], 0.0);
        assert_eq!(c.params[0], 2.0);
    }
}

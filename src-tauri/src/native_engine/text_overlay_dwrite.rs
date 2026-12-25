//! Native Windows DirectWrite / Direct2D text overlay cache & rasterizer seam.
//!
//! Consumes `NativeTextOverlaySpec` (`audio_pipeline.rs`), generates deterministic
//! cache keys keyed by text/style/dimensions so static text uploads to D3D11 once
//! and skips per-frame rasterization, and gates Direct2D/DirectWrite COM calls
//! behind `#[cfg(all(windows, feature = "native-directwrite"))]` while keeping
//! honest WebView2 overlay fallback when disabled or for unsupported scripts/states.

use super::audio_pipeline::NativeTextOverlaySpec;
use serde::{Deserialize, Serialize};

/// Max cached text textures retained in GPU/CPU metadata before LRU eviction.
pub const MAX_TEXT_CACHE_ENTRIES: usize = 16;

/// Resolved text overlay readiness reported to `SourceDecoderPool`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRasterizerStatus {
    pub compiled_with_directwrite: bool,
    pub available: bool,
    pub reason: Option<String>,
}

impl Default for TextRasterizerStatus {
    fn default() -> Self {
        let compiled = cfg!(all(windows, feature = "native-directwrite"));
        Self {
            compiled_with_directwrite: compiled,
            available: compiled,
            reason: if compiled {
                None
            } else {
                Some("DirectWrite native text feature not enabled; routing text layers to WebView2 overlay.".to_string())
            },
        }
    }
}

/// Deterministic cache key uniquely identifying a rasterized text texture.
pub fn text_spec_cache_key(spec: &NativeTextOverlaySpec, width: u32, height: u32) -> String {
    format!(
        "{}|{}|{}|{:.2}|{:.3},{:.3},{:.3},{:.3}|{:.3},{:.3},{:.3},{:.3}|{}|{}|{:.2},{:.2}|{:.3}|{}x{}",
        spec.layer_id,
        spec.text,
        spec.font_family,
        spec.font_size_px,
        spec.color_rgba[0],
        spec.color_rgba[1],
        spec.color_rgba[2],
        spec.color_rgba[3],
        spec.bg_color_rgba[0],
        spec.bg_color_rgba[1],
        spec.bg_color_rgba[2],
        spec.bg_color_rgba[3],
        spec.align,
        spec.position,
        spec.offset_x,
        spec.offset_y,
        spec.opacity,
        width.max(1),
        height.max(1),
    )
}

/// Parses CSS `#RGB`, `#RRGGBB`, or `#RRGGBBAA` hex color strings into straight RGBA `[0..1]`.
pub fn parse_css_hex_rgba(raw: &str, fallback: [f32; 4]) -> [f32; 4] {
    let hex = raw.trim().trim_start_matches('#');
    match hex.len() {
        3 => {
            let b = hex.as_bytes();
            let nibble = |c: u8| -> Option<f32> {
                let d = match c {
                    b'0'..=b'9' => c - b'0',
                    b'a'..=b'f' => c - b'a' + 10,
                    b'A'..=b'F' => c - b'A' + 10,
                    _ => return None,
                };
                Some(((d << 4) | d) as f32 / 255.0)
            };
            match (nibble(b[0]), nibble(b[1]), nibble(b[2])) {
                (Some(r), Some(g), Some(bl)) => [r, g, bl, 1.0],
                _ => fallback,
            }
        }
        6 => {
            let r = u8::from_str_radix(&hex[0..2], 16).ok();
            let g = u8::from_str_radix(&hex[2..4], 16).ok();
            let b = u8::from_str_radix(&hex[4..6], 16).ok();
            match (r, g, b) {
                (Some(r), Some(g), Some(b)) => [
                    r as f32 / 255.0,
                    g as f32 / 255.0,
                    b as f32 / 255.0,
                    1.0,
                ],
                _ => fallback,
            }
        }
        8 => {
            let r = u8::from_str_radix(&hex[0..2], 16).ok();
            let g = u8::from_str_radix(&hex[2..4], 16).ok();
            let b = u8::from_str_radix(&hex[4..6], 16).ok();
            let a = u8::from_str_radix(&hex[6..8], 16).ok();
            match (r, g, b, a) {
                (Some(r), Some(g), Some(b), Some(a)) => [
                    r as f32 / 255.0,
                    g as f32 / 255.0,
                    b as f32 / 255.0,
                    a as f32 / 255.0,
                ],
                _ => fallback,
            }
        }
        _ => fallback,
    }
}

/// Computes normalized `[0..1]` anchor rectangle origin for a text overlay spec.
pub fn resolve_text_anchor_y(position: &str, height: f32, offset_y_pct: f32) -> f32 {
    let base = match position {
        "top" => height * 0.14,
        "center" => height * 0.50,
        _ => height * 0.84,
    };
    let safe_off = if offset_y_pct.is_finite() {
        offset_y_pct.clamp(-100.0, 100.0)
    } else {
        0.0
    };
    (base + (safe_off / 100.0) * height).clamp(0.0, height)
}

/// Returns `true` when the text layer is eligible for native DirectWrite rasterization
/// in this build (false whenever feature disabled or text is empty/non-native).
pub fn is_native_text_supported(spec: &NativeTextOverlaySpec) -> bool {
    if spec.text.trim().is_empty() {
        return false;
    }
    cfg!(all(windows, feature = "native-directwrite"))
}

#[cfg(all(windows, feature = "native-directwrite"))]
pub mod dwrite_win {
    use super::*;
    use windows::core::{Interface, HSTRING};
    use windows::Win32::Graphics::Direct2D::Common::{
        D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_PIXEL_FORMAT, D2D_POINT_2F, D2D_RECT_F,
    };
    use windows::Win32::Graphics::Direct2D::{
        D2D1CreateFactory, ID2D1Factory, D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT,
        D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_RENDER_TARGET_PROPERTIES,
    };
    use windows::Win32::Graphics::Direct3D11::ID3D11Texture2D;
    use windows::Win32::Graphics::DirectWrite::{
        DWriteCreateFactory, IDWriteFactory, DWRITE_FACTORY_TYPE_SHARED,
        DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT_BOLD,
        DWRITE_PARAGRAPH_ALIGNMENT_CENTER, DWRITE_TEXT_ALIGNMENT_CENTER,
        DWRITE_TEXT_ALIGNMENT_LEADING, DWRITE_TEXT_ALIGNMENT_TRAILING,
    };
    use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
    use windows::Win32::Graphics::Dxgi::IDXGISurface;

    /// Renders a `NativeTextOverlaySpec` directly onto a BGRA8 D3D11 texture
    /// backed by a DXGI surface render target (zero CPU readback).
    pub fn render_spec_into_d3d11_texture(
        texture: &ID3D11Texture2D,
        spec: &NativeTextOverlaySpec,
        width: u32,
        height: u32,
    ) -> Result<(), String> {
        let surface: IDXGISurface = texture
            .cast()
            .map_err(|e| format!("DirectWrite IDXGISurface cast failed: {}", e))?;
        let d2d_factory: ID2D1Factory = unsafe {
            D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)
        }
        .map_err(|e| format!("D2D1CreateFactory failed: {}", e))?;
        let dwrite_factory: IDWriteFactory = unsafe {
            DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)
        }
        .map_err(|e| format!("DWriteCreateFactory failed: {}", e))?;

        let rt_props = D2D1_RENDER_TARGET_PROPERTIES {
            r#type: Default::default(),
            pixelFormat: D2D1_PIXEL_FORMAT {
                format: DXGI_FORMAT_B8G8R8A8_UNORM,
                alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
            },
            dpiX: 96.0,
            dpiY: 96.0,
            usage: Default::default(),
            minLevel: Default::default(),
        };
        let rt = unsafe { d2d_factory.CreateDxgiSurfaceRenderTarget(&surface, &rt_props) }
            .map_err(|e| format!("CreateDxgiSurfaceRenderTarget failed: {}", e))?;

        let w = width.max(1) as f32;
        let h = height.max(1) as f32;
        let font_family = HSTRING::from(if spec.font_family.trim().is_empty() {
            "Segoe UI"
        } else {
            spec.font_family.trim()
        });
        let locale = HSTRING::from("en-US");
        let font_px = if spec.font_size_px.is_finite() {
            (spec.font_size_px * (h / 1080.0).max(0.25)).clamp(12.0, 320.0)
        } else {
            72.0
        };
        let fmt = unsafe {
            dwrite_factory.CreateTextFormat(
                &font_family,
                None,
                DWRITE_FONT_WEIGHT_BOLD,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                font_px,
                &locale,
            )
        }
        .map_err(|e| format!("CreateTextFormat failed: {}", e))?;

        let alignment = match spec.align.as_str() {
            "left" => DWRITE_TEXT_ALIGNMENT_LEADING,
            "right" => DWRITE_TEXT_ALIGNMENT_TRAILING,
            _ => DWRITE_TEXT_ALIGNMENT_CENTER,
        };
        unsafe {
            let _ = fmt.SetTextAlignment(alignment);
            let _ = fmt.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
        }

        let wide: Vec<u16> = spec.text.encode_utf16().collect();
        let layout = unsafe { dwrite_factory.CreateTextLayout(&wide, &fmt, w * 0.92, h * 0.4) }
            .map_err(|e| format!("CreateTextLayout failed: {}", e))?;

        let fg = D2D1_COLOR_F {
            r: spec.color_rgba[0].clamp(0.0, 1.0),
            g: spec.color_rgba[1].clamp(0.0, 1.0),
            b: spec.color_rgba[2].clamp(0.0, 1.0),
            a: (spec.color_rgba[3] * spec.opacity).clamp(0.0, 1.0),
        };
        let bg = D2D1_COLOR_F {
            r: spec.bg_color_rgba[0].clamp(0.0, 1.0),
            g: spec.bg_color_rgba[1].clamp(0.0, 1.0),
            b: spec.bg_color_rgba[2].clamp(0.0, 1.0),
            a: spec.bg_color_rgba[3].clamp(0.0, 1.0),
        };
        let fg_brush = unsafe { rt.CreateSolidColorBrush(&fg, None) }
            .map_err(|e| format!("CreateSolidColorBrush(fg) failed: {}", e))?;
        let bg_brush = unsafe { rt.CreateSolidColorBrush(&bg, None) }
            .map_err(|e| format!("CreateSolidColorBrush(bg) failed: {}", e))?;

        let anchor_y = resolve_text_anchor_y(&spec.position, h, spec.offset_y);
        let offset_x = if spec.offset_x.is_finite() {
            (spec.offset_x.clamp(-100.0, 100.0) / 100.0) * w
        } else {
            0.0
        };
        let origin_x = w * 0.04 + offset_x;
        let origin_y = (anchor_y - h * 0.2).clamp(0.0, h);

        unsafe {
            rt.BeginDraw();
            rt.Clear(Some(&D2D1_COLOR_F {
                r: 0.0,
                g: 0.0,
                b: 0.0,
                a: 0.0,
            }));
            if bg.a > 0.004 {
                rt.FillRectangle(
                    &D2D_RECT_F {
                        left: origin_x,
                        top: origin_y,
                        right: origin_x + w * 0.92,
                        bottom: origin_y + h * 0.4,
                    },
                    &bg_brush,
                );
            }
            rt.DrawTextLayout(
                D2D_POINT_2F {
                    x: origin_x,
                    y: origin_y,
                },
                &layout,
                &fg_brush,
                D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT,
            );
            rt.EndDraw(None, None)
                .map_err(|e| format!("Direct2D EndDraw failed: {}", e))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_key_changes_when_text_or_size_changes() {
        let mut spec = NativeTextOverlaySpec {
            layer_id: "t1".to_string(),
            text: "LIVE SET".to_string(),
            ..NativeTextOverlaySpec::default()
        };
        let k1 = text_spec_cache_key(&spec, 1920, 1080);
        let k2 = text_spec_cache_key(&spec, 1920, 1080);
        assert_eq!(k1, k2);
        let k_size = text_spec_cache_key(&spec, 1280, 720);
        assert_ne!(k1, k_size);
        spec.text = "VJEXA".to_string();
        assert_ne!(k1, text_spec_cache_key(&spec, 1920, 1080));
    }

    #[test]
    fn parses_hex_rgba_variants_and_anchor_positions() {
        assert_eq!(parse_css_hex_rgba("#fff", [0.0; 4]), [1.0, 1.0, 1.0, 1.0]);
        assert!((parse_css_hex_rgba("#2fc4d9", [0.0; 4])[1] - (0xc4 as f32 / 255.0)).abs() < 1e-4);
        assert!((parse_css_hex_rgba("#00000080", [1.0; 4])[3] - (0x80 as f32 / 255.0)).abs() < 1e-4);
        assert_eq!(parse_css_hex_rgba("invalid", [0.1, 0.2, 0.3, 0.4]), [0.1, 0.2, 0.3, 0.4]);

        assert!(resolve_text_anchor_y("top", 1080.0, 0.0) < resolve_text_anchor_y("center", 1080.0, 0.0));
        assert!(resolve_text_anchor_y("center", 1080.0, 0.0) < resolve_text_anchor_y("bottom", 1080.0, 0.0));
    }

    #[test]
    fn status_honestly_reflects_feature_gate() {
        let status = TextRasterizerStatus::default();
        assert_eq!(
            status.compiled_with_directwrite,
            cfg!(all(windows, feature = "native-directwrite"))
        );
        let empty = NativeTextOverlaySpec::default();
        assert!(!is_native_text_supported(&empty));
    }
}

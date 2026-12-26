//! Native Windows DirectWrite / Direct2D text overlay cache & rasterizer.
//!
//! Consumes `NativeTextOverlaySpec` (`audio_pipeline.rs`), generates deterministic
//! cache keys keyed by text/style/dimensions, maintains an LRU GPU texture cache
//! capped at `MAX_TEXT_CACHE_ENTRIES` so static text rasterizes once and uploads
//! directly to D3D11 with zero per-frame rasterization, reuses Direct2D/DirectWrite
//! factories across frames, and handles system locale, font fallback, and RTL
//! (Arabic/Hebrew/Unicode) shaping. Direct2D/DirectWrite COM calls are gated behind
//! `#[cfg(all(windows, feature = "native-directwrite"))]` while keeping honest
//! WebView2 overlay fallback when disabled, unsupported, or on any COM failure.

use super::audio_pipeline::NativeTextOverlaySpec;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};

/// Max cached text textures retained in GPU/CPU metadata before LRU eviction.
pub const MAX_TEXT_CACHE_ENTRIES: usize = 16;

/// Windows font fallback candidates ordered for broad Latin, Arabic, and Unicode coverage.
pub const DEFAULT_FONT_FALLBACK_CHAIN: &[&str] = &[
    "Segoe UI",
    "Tahoma",
    "Arial",
    "Segoe UI Symbol",
];

/// Premultiplied-alpha BGRA8 pixel shader for Direct2D/DirectWrite text surfaces.
/// Direct2D emits `D2D1_ALPHA_MODE_PREMULTIPLIED`, so unlike straight-alpha PNG/video
/// layers this shader must NOT multiply RGB by alpha a second time.
pub const PREMUL_TEXT_PS_HLSL: &str = r#"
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

float4 main(float4 pos : SV_POSITION, float2 uv : TEXCOORD0) : SV_TARGET {
    float4 s = tex_rgba.Sample(samp, uv);
    return s * saturate(opacity);
}
"#;

/// Resolved text overlay readiness reported to `SourceDecoderPool` and IPC callers.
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

/// Declarative z-ordered text overlay layer streamed to the D3D11 render thread.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTextOverlayLayer {
    pub layer_id: String,
    pub z_index: i32,
    pub blend_mode: String,
    pub spec: NativeTextOverlaySpec,
}

/// Base reading direction inferred from text content (Unicode strong-character scan).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextDirection {
    Ltr,
    Rtl,
}

/// Alignment relative to DirectWrite's reading direction to preserve physical left/right CSS alignment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhysicalTextAlign {
    Leading,
    Center,
    Trailing,
}

/// Snapshot of LRU text texture cache effectiveness.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextCacheStats {
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
    pub entries: usize,
    pub capacity: usize,
}

/// Bounded, zero-`unsafe` LRU cache keyed by `text_spec_cache_key`.
///
/// The front of `order` holds the least-recently-used key; the back holds the
/// most-recently-used key. Capacity defaults to `MAX_TEXT_CACHE_ENTRIES` (`16`).
pub struct LruTextCache<V> {
    capacity: usize,
    map: HashMap<String, V>,
    order: VecDeque<String>,
    hits: u64,
    misses: u64,
    evictions: u64,
}

impl<V> Default for LruTextCache<V> {
    fn default() -> Self {
        Self::new()
    }
}

impl<V> LruTextCache<V> {
    pub fn new() -> Self {
        Self::with_capacity(MAX_TEXT_CACHE_ENTRIES)
    }

    pub fn with_capacity(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self {
            capacity: cap,
            map: HashMap::with_capacity(cap),
            order: VecDeque::with_capacity(cap),
            hits: 0,
            misses: 0,
            evictions: 0,
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.map.contains_key(key)
    }

    pub fn stats(&self) -> TextCacheStats {
        TextCacheStats {
            hits: self.hits,
            misses: self.misses,
            evictions: self.evictions,
            entries: self.map.len(),
            capacity: self.capacity,
        }
    }

    /// Returns cached keys ordered from least-recently-used to most-recently-used.
    #[cfg(test)]
    pub fn keys_lru_to_mru(&self) -> Vec<&str> {
        self.order.iter().map(String::as_str).collect()
    }

    fn touch_key(&mut self, key: &str) {
        if self.order.back().map(String::as_str) == Some(key) {
            return;
        }
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            if let Some(existing) = self.order.remove(pos) {
                self.order.push_back(existing);
            }
        }
    }

    /// Looks up a cached value, promoting it to MRU and recording a hit or miss.
    pub fn get(&mut self, key: &str) -> Option<&V> {
        if self.map.contains_key(key) {
            self.hits = self.hits.saturating_add(1);
            self.touch_key(key);
            self.map.get(key)
        } else {
            self.misses = self.misses.saturating_add(1);
            None
        }
    }

    /// Inserts or updates `key`, evicting the least-recently-used entry when over capacity.
    /// Returns the evicted `(key, value)` pair if an eviction occurred.
    pub fn insert(&mut self, key: String, value: V) -> Option<(String, V)> {
        if self.map.contains_key(&key) {
            self.map.insert(key.clone(), value);
            self.touch_key(&key);
            return None;
        }
        let evicted = if self.map.len() >= self.capacity {
            if let Some(lru_key) = self.order.pop_front() {
                self.evictions = self.evictions.saturating_add(1);
                self.map.remove(&lru_key).map(|v| (lru_key, v))
            } else {
                None
            }
        } else {
            None
        };
        self.order.push_back(key.clone());
        self.map.insert(key, value);
        evicted
    }

    /// Returns a reference to the cached value if present (recording a hit), or invokes
    /// `build` once to populate the cache (recording a miss). If `build` returns `Err`,
    /// nothing is inserted or evicted.
    ///
    /// The boolean in `Ok((&V, bool))` is `true` on a cache hit and `false` on a miss.
    pub fn get_or_try_insert_with<E, F>(&mut self, key: String, build: F) -> Result<(&V, bool), E>
    where
        F: FnOnce() -> Result<V, E>,
    {
        if self.map.contains_key(&key) {
            self.hits = self.hits.saturating_add(1);
            self.touch_key(&key);
            return Ok((
                self.map
                    .get(&key)
                    .expect("key verified present in LruTextCache"),
                true,
            ));
        }
        self.misses = self.misses.saturating_add(1);
        let value = build()?;
        let _ = self.insert(key.clone(), value);
        Ok((
            self.map
                .get(&key)
                .expect("inserted key present in LruTextCache"),
            false,
        ))
    }

    pub fn remove(&mut self, key: &str) -> Option<V> {
        let removed = self.map.remove(key)?;
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            self.order.remove(pos);
        }
        Some(removed)
    }

    /// Drops cached entries whose keys are not in `keep`, preserving LRU order for survivors.
    pub fn retain_keys(&mut self, keep: &HashSet<String>) -> usize {
        let before = self.map.len();
        self.map.retain(|k, _| keep.contains(k));
        self.order.retain(|k| keep.contains(k));
        before.saturating_sub(self.map.len())
    }

    pub fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
    }
}

fn clean_key_f32(v: f32) -> f32 {
    if !v.is_finite() || v == 0.0 {
        0.0
    } else {
        v
    }
}

/// Deterministic cache key uniquely identifying a rasterized text texture.
/// String fields are length-prefixed so arbitrary text containing `|` never collides.
pub fn text_spec_cache_key(spec: &NativeTextOverlaySpec, width: u32, height: u32) -> String {
    let family = spec.font_family.trim();
    format!(
        "{}:{}|{}:{}|{}:{}|{:.2}|{:.3},{:.3},{:.3},{:.3}|{:.3},{:.3},{:.3},{:.3}|{}:{}|{}:{}|{:.2},{:.2}|{:.3}|{}x{}",
        spec.layer_id.len(),
        spec.layer_id,
        spec.text.len(),
        spec.text,
        family.len(),
        family,
        clean_key_f32(spec.font_size_px),
        clean_key_f32(spec.color_rgba[0]),
        clean_key_f32(spec.color_rgba[1]),
        clean_key_f32(spec.color_rgba[2]),
        clean_key_f32(spec.color_rgba[3]),
        clean_key_f32(spec.bg_color_rgba[0]),
        clean_key_f32(spec.bg_color_rgba[1]),
        clean_key_f32(spec.bg_color_rgba[2]),
        clean_key_f32(spec.bg_color_rgba[3]),
        spec.align.len(),
        spec.align,
        spec.position.len(),
        spec.position,
        clean_key_f32(spec.offset_x),
        clean_key_f32(spec.offset_y),
        clean_key_f32(spec.opacity),
        width.max(1),
        height.max(1),
    )
}

/// Returns `true` when `ch` belongs to a strong right-to-left script block or RTL mark.
pub fn is_rtl_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{0590}'..='\u{05FF}' // Hebrew
            | '\u{0600}'..='\u{06FF}' // Arabic
            | '\u{0700}'..='\u{074F}' // Syriac
            | '\u{0750}'..='\u{077F}' // Arabic Supplement
            | '\u{0780}'..='\u{07BF}' // Thaana
            | '\u{07C0}'..='\u{07FF}' // NKo
            | '\u{08A0}'..='\u{08FF}' // Arabic Extended-A
            | '\u{200F}' // Right-to-Left Mark (RLM)
            | '\u{202B}' // Right-to-Left Embedding (RLE)
            | '\u{202E}' // Right-to-Left Override (RLO)
            | '\u{2067}' // Right-to-Left Isolate (RLI)
            | '\u{FB1D}'..='\u{FDFF}' // Hebrew & Arabic Presentation Forms-A
            | '\u{FE70}'..='\u{FEFF}' // Arabic Presentation Forms-B
    )
}

fn is_strong_ltr_char(ch: char) -> bool {
    ch.is_ascii_alphabetic()
        || matches!(
            ch,
            '\u{00C0}'..='\u{02AF}' // Latin-1 Supplement .. IPA Extensions
                | '\u{0370}'..='\u{052F}' // Greek, Coptic, Cyrillic
                | '\u{200E}' // Left-to-Right Mark (LRM)
                | '\u{202A}' // Left-to-Right Embedding (LRE)
                | '\u{202D}' // Left-to-Right Override (LRO)
                | '\u{2066}' // Left-to-Right Isolate (LRI)
        )
}

/// Returns `true` if the string contains any RTL script characters (e.g., Arabic/Hebrew).
pub fn contains_rtl_script(text: &str) -> bool {
    text.chars().any(is_rtl_char)
}

/// Infers base reading direction using the first strong directional character
/// (Unicode Bidi P2/P3 rule approximation).
pub fn resolve_reading_direction(text: &str) -> TextDirection {
    for ch in text.chars() {
        if is_rtl_char(ch) {
            return TextDirection::Rtl;
        }
        if is_strong_ltr_char(ch) {
            return TextDirection::Ltr;
        }
    }
    TextDirection::Ltr
}

/// Maps CSS physical text alignment (`left`/`center`/`right`) onto DirectWrite
/// leading/center/trailing semantics accounting for the base reading direction.
pub fn resolve_physical_alignment(align: &str, direction: TextDirection) -> PhysicalTextAlign {
    match align.trim().to_ascii_lowercase().as_str() {
        "left" => match direction {
            TextDirection::Ltr => PhysicalTextAlign::Leading,
            TextDirection::Rtl => PhysicalTextAlign::Trailing,
        },
        "right" => match direction {
            TextDirection::Ltr => PhysicalTextAlign::Trailing,
            TextDirection::Rtl => PhysicalTextAlign::Leading,
        },
        _ => PhysicalTextAlign::Center,
    }
}

/// Resolves the DirectWrite locale name without hardcoding `"en-US"`.
/// An empty string instructs DirectWrite to honor the active OS user locale.
pub fn resolve_locale_name(preferred: Option<&str>) -> String {
    match preferred.map(str::trim) {
        Some(loc) if !loc.is_empty() => loc.to_string(),
        _ => String::new(),
    }
}

/// Builds an ordered font-family fallback list starting with the requested family
/// (if non-empty) followed by broad Windows Latin/Arabic/Unicode fallbacks.
pub fn resolve_font_candidates(requested: &str) -> Vec<&str> {
    let trimmed = requested.trim();
    let mut out = Vec::with_capacity(DEFAULT_FONT_FALLBACK_CHAIN.len() + 1);
    if !trimmed.is_empty() {
        out.push(trimmed);
    }
    for &fallback in DEFAULT_FONT_FALLBACK_CHAIN {
        if !out.iter().any(|c| c.eq_ignore_ascii_case(fallback)) {
            out.push(fallback);
        }
    }
    out
}

/// Returns `true` only when the text overlay background box should be filled.
/// `bg_color_rgba[3] == 0.0` (matching `DEFAULT_TEXT_CONFIG.bgOpacity = 0`) is transparent.
pub fn should_draw_text_background(spec: &NativeTextOverlaySpec) -> bool {
    spec.bg_color_rgba[3].is_finite()
        && spec.bg_color_rgba[3] > 0.001
        && spec.opacity.is_finite()
        && spec.opacity > 0.001
}

/// Parses CSS `#RGB`, `#RRGGBB`, or `#RRGGBBAA` hex color strings into straight RGBA `[0..1]`.
pub fn parse_css_hex_rgba(raw: &str, fallback: [f32; 4]) -> [f32; 4] {
    let hex = raw.trim().trim_start_matches('#');
    if !hex.is_ascii() {
        return fallback;
    }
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

/// Computes pixel horizontal offset from normalized percent `[-100..100]`.
pub fn resolve_text_offset_x(width: f32, offset_x_pct: f32) -> f32 {
    if offset_x_pct.is_finite() {
        (offset_x_pct.clamp(-100.0, 100.0) / 100.0) * width.max(0.0)
    } else {
        0.0
    }
}

/// Computes vertical anchor position in pixels for a text overlay spec.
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

/// Computes the tight-fit text card rectangle `(box_x, box_y, box_w, box_h, radius)`
/// matching `drawTextOverlay` (`src/lib/media.ts`) metrics 1:1.
pub fn compute_text_box_rect(
    viewport_w: f32,
    viewport_h: f32,
    font_px: f32,
    measured_text_w: f32,
    measured_text_h: f32,
    align: &str,
    position: &str,
    offset_x_pct: f32,
    offset_y_pct: f32,
) -> (f32, f32, f32, f32, f32) {
    let w = viewport_w.max(1.0);
    let h = viewport_h.max(1.0);
    let safe_font = if font_px.is_finite() { font_px.max(12.0) } else { 48.0 };
    let pad_x = (safe_font * 0.55).round();
    let pad_y = (safe_font * 0.30).round();
    let margin_x = (w * 0.06).round();
    let margin_y = (h * 0.08).round();

    let safe_mw = if measured_text_w.is_finite() { measured_text_w.max(0.0) } else { 0.0 };
    let safe_mh = if measured_text_h.is_finite() { measured_text_h.max(safe_font * 1.24) } else { safe_font * 1.24 };
    let box_w = (safe_mw + pad_x * 2.0).min((w - margin_x).max(pad_x * 2.0));
    let box_h = (safe_mh + pad_y * 2.0).min(h);

    let offset_x = resolve_text_offset_x(w, offset_x_pct);
    let safe_off_y = if offset_y_pct.is_finite() {
        (offset_y_pct.clamp(-100.0, 100.0) / 100.0) * h
    } else {
        0.0
    };

    let box_x = match align.trim().to_ascii_lowercase().as_str() {
        "left" => margin_x,
        "right" => w - margin_x - box_w,
        _ => (w - box_w) * 0.5,
    } + offset_x;

    let anchor_y = match position {
        "top" => margin_y + box_h * 0.5,
        "center" => h * 0.5,
        _ => h - margin_y - box_h * 0.5,
    } + safe_off_y;
    let box_y = (anchor_y - box_h * 0.5).clamp(0.0, (h - box_h).max(0.0));
    let radius = (safe_font * 0.16).round().max(4.0);
    (box_x, box_y, box_w, box_h, radius)
}

/// Cross-platform validation checking whether a text spec is well-formed for rasterization.
pub fn is_text_spec_rasterizable(spec: &NativeTextOverlaySpec) -> bool {
    if spec.text.trim().is_empty() {
        return false;
    }
    if !spec.font_size_px.is_finite() || spec.font_size_px <= 0.0 {
        return false;
    }
    if !spec.opacity.is_finite() {
        return false;
    }
    true
}

/// Returns `true` when the text layer is eligible for native DirectWrite rasterization
/// in this build (false whenever feature disabled, text empty, or spec invalid).
pub fn is_native_text_supported(spec: &NativeTextOverlaySpec) -> bool {
    if !is_text_spec_rasterizable(spec) {
        return false;
    }
    cfg!(all(windows, feature = "native-directwrite"))
}

#[cfg(all(windows, feature = "native-directwrite"))]
pub mod dwrite_win {
    use super::*;
    use windows::core::{Interface, HSTRING};
    use windows::Win32::Foundation::BOOL;
    use windows::Win32::Graphics::Direct2D::Common::{
        D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_PIXEL_FORMAT, D2D_POINT_2F, D2D_RECT_F,
    };
    use windows::Win32::Graphics::Direct2D::{
        D2D1CreateFactory, ID2D1Factory, D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT,
        D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_FEATURE_LEVEL_DEFAULT,
        D2D1_RENDER_TARGET_PROPERTIES, D2D1_RENDER_TARGET_TYPE_DEFAULT,
        D2D1_RENDER_TARGET_USAGE_NONE, D2D1_ROUNDED_RECT,
    };
    use windows::Win32::Graphics::Direct3D11::{
        ID3D11Device, ID3D11ShaderResourceView, ID3D11Texture2D, D3D11_BIND_RENDER_TARGET,
        D3D11_BIND_SHADER_RESOURCE, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
    };
    use windows::Win32::Graphics::DirectWrite::{
        DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection, DWRITE_FACTORY_TYPE_SHARED,
        DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT_BOLD,
        DWRITE_PARAGRAPH_ALIGNMENT_CENTER, DWRITE_READING_DIRECTION_LEFT_TO_RIGHT,
        DWRITE_READING_DIRECTION_RIGHT_TO_LEFT, DWRITE_TEXT_ALIGNMENT_CENTER,
        DWRITE_TEXT_ALIGNMENT_LEADING, DWRITE_TEXT_ALIGNMENT_TRAILING, DWRITE_TEXT_METRICS,
        DWRITE_WORD_WRAPPING_WRAP,
    };
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
    use windows::Win32::Graphics::Dxgi::IDXGISurface;

    /// Cached BGRA8 premultiplied-alpha GPU texture rasterized via Direct2D/DirectWrite.
    pub struct CachedTextTexture {
        pub texture: ID3D11Texture2D,
        pub srv: ID3D11ShaderResourceView,
        pub width: u32,
        pub height: u32,
        pub cache_key: String,
    }

    /// Reusable Direct2D + DirectWrite factories initialized once per renderer lifetime.
    pub struct DWriteFactoryCache {
        d2d_factory: ID2D1Factory,
        dwrite_factory: IDWriteFactory,
        system_fonts: Option<IDWriteFontCollection>,
    }

    impl DWriteFactoryCache {
        pub fn new() -> Result<Self, String> {
            let d2d_factory: ID2D1Factory =
                unsafe { D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None) }
                    .map_err(|e| format!("D2D1CreateFactory failed: {}", e))?;
            let dwrite_factory: IDWriteFactory =
                unsafe { DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED) }
                    .map_err(|e| format!("DWriteCreateFactory failed: {}", e))?;
            let mut system_fonts: Option<IDWriteFontCollection> = None;
            let _ = unsafe { dwrite_factory.GetSystemFontCollection(&mut system_fonts, false) };
            Ok(Self {
                d2d_factory,
                dwrite_factory,
                system_fonts,
            })
        }

        /// Picks the first installed font family matching the requested family or fallback chain.
        /// DirectWrite's built-in font fallback still resolves missing glyphs (Arabic, CJK, emoji).
        pub fn resolve_installed_font_family(&self, requested: &str) -> String {
            let candidates = resolve_font_candidates(requested);
            if let Some(col) = self.system_fonts.as_ref() {
                for &candidate in &candidates {
                    let wide = HSTRING::from(candidate);
                    let mut index = 0u32;
                    let mut exists = BOOL::default();
                    if unsafe { col.FindFamilyName(&wide, &mut index, &mut exists) }.is_ok()
                        && exists.as_bool()
                    {
                        return candidate.to_string();
                    }
                }
            }
            candidates
                .first()
                .copied()
                .unwrap_or("Segoe UI")
                .to_string()
        }

        /// Renders a `NativeTextOverlaySpec` directly onto a BGRA8 D3D11 texture backed
        /// by a DXGI surface render target (zero CPU readback, reused D2D1/DWrite factories).
        pub fn render_spec_into_d3d11_texture(
            &self,
            texture: &ID3D11Texture2D,
            spec: &NativeTextOverlaySpec,
            width: u32,
            height: u32,
        ) -> Result<(), String> {
            let surface: IDXGISurface = texture
                .cast()
                .map_err(|e| format!("DirectWrite IDXGISurface cast failed: {}", e))?;

            let rt_props = D2D1_RENDER_TARGET_PROPERTIES {
                r#type: D2D1_RENDER_TARGET_TYPE_DEFAULT,
                pixelFormat: D2D1_PIXEL_FORMAT {
                    format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                },
                dpiX: 96.0,
                dpiY: 96.0,
                usage: D2D1_RENDER_TARGET_USAGE_NONE,
                minLevel: D2D1_FEATURE_LEVEL_DEFAULT,
            };
            let rt = unsafe { self.d2d_factory.CreateDxgiSurfaceRenderTarget(&surface, &rt_props) }
                .map_err(|e| format!("CreateDxgiSurfaceRenderTarget failed: {}", e))?;

            let w = width.max(1) as f32;
            let h = height.max(1) as f32;
            let font_family = HSTRING::from(self.resolve_installed_font_family(&spec.font_family));
            // Empty locale string tells DirectWrite to use the active OS user locale (no hardcoded "en-US").
            let locale = HSTRING::from(resolve_locale_name(None));
            let font_px = if spec.font_size_px.is_finite() {
                (spec.font_size_px * (h / 1080.0).max(0.25)).clamp(12.0, 320.0)
            } else {
                72.0
            };
            let fmt = unsafe {
                self.dwrite_factory.CreateTextFormat(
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

            let direction = resolve_reading_direction(&spec.text);
            let reading_dir = match direction {
                TextDirection::Rtl => DWRITE_READING_DIRECTION_RIGHT_TO_LEFT,
                TextDirection::Ltr => DWRITE_READING_DIRECTION_LEFT_TO_RIGHT,
            };
            let alignment = match resolve_physical_alignment(&spec.align, direction) {
                PhysicalTextAlign::Leading => DWRITE_TEXT_ALIGNMENT_LEADING,
                PhysicalTextAlign::Trailing => DWRITE_TEXT_ALIGNMENT_TRAILING,
                PhysicalTextAlign::Center => DWRITE_TEXT_ALIGNMENT_CENTER,
            };
            unsafe {
                let _ = fmt.SetReadingDirection(reading_dir);
                let _ = fmt.SetTextAlignment(alignment);
                let _ = fmt.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
                let _ = fmt.SetWordWrapping(DWRITE_WORD_WRAPPING_WRAP);
            }

            let margin_x = (w * 0.06).round();
            let pad_x = (font_px * 0.55).round();
            let pad_y = (font_px * 0.30).round();
            let max_text_w = (w - margin_x - pad_x * 2.0).max(10.0);
            let max_text_h = (h - pad_y * 2.0).max(font_px);
            let wide: Vec<u16> = spec.text.encode_utf16().collect();
            let measure_layout =
                unsafe { self.dwrite_factory.CreateTextLayout(&wide, &fmt, max_text_w, max_text_h) }
                    .map_err(|e| format!("CreateTextLayout failed: {}", e))?;
            let mut metrics = DWRITE_TEXT_METRICS::default();
            let _ = unsafe { measure_layout.GetMetrics(&mut metrics) };
            let (origin_x, origin_y, box_w, box_h, radius) = compute_text_box_rect(
                w,
                h,
                font_px,
                metrics.widthIncludingTrailingWhitespace.max(metrics.width),
                metrics.height,
                &spec.align,
                &spec.position,
                spec.offset_x,
                spec.offset_y,
            );
            let inner_w = (box_w - pad_x * 2.0).max(10.0);
            let inner_h = (box_h - pad_y * 2.0).max(font_px);
            let layout =
                unsafe { self.dwrite_factory.CreateTextLayout(&wide, &fmt, inner_w, inner_h) }
                    .map_err(|e| format!("CreateTextLayout failed: {}", e))?;

            let opacity = if spec.opacity.is_finite() {
                spec.opacity.clamp(0.0, 1.0)
            } else {
                1.0
            };
            let fg = D2D1_COLOR_F {
                r: spec.color_rgba[0].clamp(0.0, 1.0),
                g: spec.color_rgba[1].clamp(0.0, 1.0),
                b: spec.color_rgba[2].clamp(0.0, 1.0),
                a: (spec.color_rgba[3].clamp(0.0, 1.0) * opacity).clamp(0.0, 1.0),
            };
            let fg_brush = unsafe { rt.CreateSolidColorBrush(&fg, None) }
                .map_err(|e| format!("CreateSolidColorBrush(fg) failed: {}", e))?;

            let draw_bg = should_draw_text_background(spec);
            let bg_brush = if draw_bg {
                let bg = D2D1_COLOR_F {
                    r: spec.bg_color_rgba[0].clamp(0.0, 1.0),
                    g: spec.bg_color_rgba[1].clamp(0.0, 1.0),
                    b: spec.bg_color_rgba[2].clamp(0.0, 1.0),
                    a: (spec.bg_color_rgba[3].clamp(0.0, 1.0) * opacity).clamp(0.0, 1.0),
                };
                Some(
                    unsafe { rt.CreateSolidColorBrush(&bg, None) }
                        .map_err(|e| format!("CreateSolidColorBrush(bg) failed: {}", e))?,
                )
            } else {
                None
            };

            unsafe {
                rt.BeginDraw();
                rt.Clear(Some(&D2D1_COLOR_F {
                    r: 0.0,
                    g: 0.0,
                    b: 0.0,
                    a: 0.0,
                }));
                if let Some(bg_b) = bg_brush.as_ref() {
                    rt.FillRoundedRectangle(
                        &D2D1_ROUNDED_RECT {
                            rect: D2D_RECT_F {
                                left: origin_x,
                                top: origin_y,
                                right: origin_x + box_w,
                                bottom: origin_y + box_h,
                            },
                            radiusX: radius,
                            radiusY: radius,
                        },
                        bg_b,
                    );
                }
                rt.DrawTextLayout(
                    D2D_POINT_2F {
                        x: origin_x + pad_x,
                        y: origin_y + pad_y,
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

    /// Reusable DirectWrite/Direct2D renderer paired with an LRU GPU texture cache
    /// capped at `MAX_TEXT_CACHE_ENTRIES` (16).
    pub struct DWriteTextCache {
        factories: DWriteFactoryCache,
        cache: LruTextCache<CachedTextTexture>,
    }

    impl DWriteTextCache {
        pub fn new() -> Result<Self, String> {
            Ok(Self {
                factories: DWriteFactoryCache::new()?,
                cache: LruTextCache::new(),
            })
        }

        pub fn stats(&self) -> TextCacheStats {
            self.cache.stats()
        }

        pub fn clear_textures(&mut self) {
            self.cache.clear();
        }

        /// Returns a cached BGRA8 GPU text texture on cache hit (zero rasterization),
        /// or rasterizes once into a new DXGI-backed D3D11 texture on cache miss.
        ///
        /// Returns `Ok((texture, was_cache_hit))`.
        pub fn get_or_rasterize(
            &mut self,
            device: &ID3D11Device,
            spec: &NativeTextOverlaySpec,
            width: u32,
            height: u32,
        ) -> Result<(&CachedTextTexture, bool), String> {
            let w = width.max(1);
            let h = height.max(1);
            let key = text_spec_cache_key(spec, w, h);
            let factories = &self.factories;
            let key_clone = key.clone();
            self.cache.get_or_try_insert_with(key, move || {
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
                    .map_err(|e| format!("DirectWrite CreateTexture2D failed: {}", e))?;
                let texture =
                    tex_opt.ok_or_else(|| "DirectWrite Texture2D was None".to_string())?;

                factories.render_spec_into_d3d11_texture(&texture, spec, w, h)?;

                let mut srv_opt: Option<ID3D11ShaderResourceView> = None;
                unsafe { device.CreateShaderResourceView(&texture, None, Some(&mut srv_opt)) }
                    .map_err(|e| format!("DirectWrite CreateShaderResourceView failed: {}", e))?;
                let srv =
                    srv_opt.ok_or_else(|| "DirectWrite SRV was None".to_string())?;

                Ok(CachedTextTexture {
                    texture,
                    srv,
                    width: w,
                    height: h,
                    cache_key: key_clone,
                })
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_spec(layer_id: &str, text: &str) -> NativeTextOverlaySpec {
        NativeTextOverlaySpec {
            layer_id: layer_id.to_string(),
            text: text.to_string(),
            ..NativeTextOverlaySpec::default()
        }
    }

    #[test]
    fn cache_key_changes_when_text_style_offset_opacity_or_size_changes() {
        let mut spec = make_spec("t1", "LIVE SET");
        let k1 = text_spec_cache_key(&spec, 1920, 1080);
        assert_eq!(k1, text_spec_cache_key(&spec, 1920, 1080));
        assert_ne!(k1, text_spec_cache_key(&spec, 1280, 720));

        // Negative zero and NaN normalize deterministically.
        spec.offset_x = -0.0;
        assert_eq!(k1, text_spec_cache_key(&spec, 1920, 1080));

        spec.offset_x = 12.5;
        assert_ne!(k1, text_spec_cache_key(&spec, 1920, 1080));
        spec.offset_x = 0.0;

        spec.opacity = 0.5;
        assert_ne!(k1, text_spec_cache_key(&spec, 1920, 1080));
        spec.opacity = 1.0;

        spec.text = "VJEXA".to_string();
        assert_ne!(k1, text_spec_cache_key(&spec, 1920, 1080));
    }

    #[test]
    fn lru_cache_hits_static_text_without_rebuilding_and_evicts_oldest_at_cap() {
        let mut cache: LruTextCache<usize> = LruTextCache::new();
        assert_eq!(cache.capacity(), MAX_TEXT_CACHE_ENTRIES);
        assert_eq!(MAX_TEXT_CACHE_ENTRIES, 16);

        let mut builds = 0usize;
        for i in 0..MAX_TEXT_CACHE_ENTRIES {
            let key = text_spec_cache_key(&make_spec("t1", &format!("Line {}", i)), 1920, 1080);
            let (val, hit) = cache
                .get_or_try_insert_with(key, || {
                    builds += 1;
                    Ok::<usize, String>(i)
                })
                .unwrap();
            assert!(!hit);
            assert_eq!(*val, i);
        }
        assert_eq!(builds, 16);
        assert_eq!(cache.len(), 16);

        // Accessing item 0 promotes it to MRU and must NOT trigger a rebuild.
        let key0 = text_spec_cache_key(&make_spec("t1", "Line 0"), 1920, 1080);
        let (v0, hit0) = cache
            .get_or_try_insert_with(key0.clone(), || {
                builds += 1;
                Ok::<usize, String>(999)
            })
            .unwrap();
        assert!(hit0);
        assert_eq!(*v0, 0);
        assert_eq!(builds, 16);

        // Inserting item 16 must evict item 1 (now LRU), keeping item 0 alive.
        let key1 = text_spec_cache_key(&make_spec("t1", "Line 1"), 1920, 1080);
        let key16 = text_spec_cache_key(&make_spec("t1", "Line 16"), 1920, 1080);
        let (_, hit16) = cache
            .get_or_try_insert_with(key16.clone(), || {
                builds += 1;
                Ok::<usize, String>(16)
            })
            .unwrap();
        assert!(!hit16);
        assert_eq!(builds, 17);
        assert_eq!(cache.len(), 16);
        assert!(cache.contains_key(&key0));
        assert!(cache.contains_key(&key16));
        assert!(!cache.contains_key(&key1));

        let stats = cache.stats();
        assert_eq!(stats.hits, 1);
        assert_eq!(stats.misses, 17);
        assert_eq!(stats.evictions, 1);
        assert_eq!(stats.entries, 16);
        assert_eq!(cache.keys_lru_to_mru().last().copied(), Some(key16.as_str()));

        // Failed build must neither insert nor evict an existing entry.
        let res = cache.get_or_try_insert_with("fail-key".to_string(), || {
            Err::<usize, String>("COM error".to_string())
        });
        assert!(res.is_err());
        assert_eq!(cache.len(), 16);
        assert!(cache.contains_key(&key0));
    }

    #[test]
    fn handles_retain_remove_and_clear_preserving_lru_order() {
        let mut cache: LruTextCache<u32> = LruTextCache::with_capacity(3);
        cache.insert("a".to_string(), 1);
        cache.insert("b".to_string(), 2);
        cache.insert("c".to_string(), 3);
        assert_eq!(cache.get("a"), Some(&1));
        assert_eq!(cache.keys_lru_to_mru(), vec!["b", "c", "a"]);

        let keep: HashSet<String> = ["a".to_string(), "b".to_string()].into_iter().collect();
        assert_eq!(cache.retain_keys(&keep), 1);
        assert_eq!(cache.keys_lru_to_mru(), vec!["b", "a"]);

        assert_eq!(cache.remove("b"), Some(2));
        assert_eq!(cache.len(), 1);
        cache.clear();
        assert!(cache.is_empty());
    }

    #[test]
    fn detects_rtl_arabic_hebrew_locale_fallback_and_transparent_bg() {
        assert!(!contains_rtl_script("VJexa Live 2026"));
        assert!(contains_rtl_script("عرض مباشر VJexa"));
        assert!(contains_rtl_script("שלום עולם"));

        assert_eq!(resolve_reading_direction("مرحبا بكم في VJexa"), TextDirection::Rtl);
        assert_eq!(resolve_reading_direction("123 عرض مباشر"), TextDirection::Rtl);
        assert_eq!(resolve_reading_direction("VJexa مرحبا"), TextDirection::Ltr);
        assert_eq!(resolve_reading_direction("12345"), TextDirection::Ltr);

        // Physical left/right alignment stays physically anchored even on RTL text.
        assert_eq!(
            resolve_physical_alignment("left", TextDirection::Ltr),
            PhysicalTextAlign::Leading
        );
        assert_eq!(
            resolve_physical_alignment("left", TextDirection::Rtl),
            PhysicalTextAlign::Trailing
        );
        assert_eq!(
            resolve_physical_alignment("right", TextDirection::Rtl),
            PhysicalTextAlign::Leading
        );
        assert_eq!(
            resolve_physical_alignment("center", TextDirection::Rtl),
            PhysicalTextAlign::Center
        );

        // Locale must never default to hardcoded "en-US".
        assert_eq!(resolve_locale_name(None), "");
        assert_eq!(resolve_locale_name(Some("   ")), "");
        assert_eq!(resolve_locale_name(Some("ar-MA")), "ar-MA");

        // Font fallback chain preserves custom family first and deduplicates defaults.
        let custom = resolve_font_candidates("Cairo");
        assert_eq!(custom[0], "Cairo");
        assert!(custom.contains(&"Segoe UI"));
        assert!(custom.contains(&"Tahoma"));
        let empty = resolve_font_candidates("  ");
        assert_eq!(empty[0], "Segoe UI");
        let dedup = resolve_font_candidates("segoe ui");
        assert_eq!(dedup.iter().filter(|f| f.eq_ignore_ascii_case("Segoe UI")).count(), 1);

        // Default background opacity 0.0 is transparent (no background fill).
        let transparent = make_spec("t1", "VJexa Live");
        assert_eq!(transparent.bg_color_rgba[3], 0.0);
        assert!(!should_draw_text_background(&transparent));

        let mut opaque_bg = transparent.clone();
        opaque_bg.bg_color_rgba = [0.0, 0.0, 0.0, 0.65];
        assert!(should_draw_text_background(&opaque_bg));
        opaque_bg.opacity = 0.0;
        assert!(!should_draw_text_background(&opaque_bg));
    }

    #[test]
    fn parses_hex_rgba_variants_and_anchor_positions() {
        assert_eq!(parse_css_hex_rgba("#fff", [0.0; 4]), [1.0, 1.0, 1.0, 1.0]);
        assert!((parse_css_hex_rgba("#2fc4d9", [0.0; 4])[1] - (0xc4 as f32 / 255.0)).abs() < 1e-4);
        assert!((parse_css_hex_rgba("#00000080", [1.0; 4])[3] - (0x80 as f32 / 255.0)).abs() < 1e-4);
        assert_eq!(parse_css_hex_rgba("invalid", [0.1, 0.2, 0.3, 0.4]), [0.1, 0.2, 0.3, 0.4]);

        assert!(resolve_text_anchor_y("top", 1080.0, 0.0) < resolve_text_anchor_y("center", 1080.0, 0.0));
        assert!(resolve_text_anchor_y("center", 1080.0, 0.0) < resolve_text_anchor_y("bottom", 1080.0, 0.0));
        assert!((resolve_text_offset_x(1920.0, 25.0) - 480.0).abs() < 1e-3);
        assert_eq!(resolve_text_offset_x(1920.0, f32::NAN), 0.0);
    }

    #[test]
    fn status_and_support_check_honestly_reflect_feature_gate_and_spec_validity() {
        let status = TextRasterizerStatus::default();
        assert_eq!(
            status.compiled_with_directwrite,
            cfg!(all(windows, feature = "native-directwrite"))
        );
        let empty = NativeTextOverlaySpec::default();
        assert!(!is_text_spec_rasterizable(&empty));
        assert!(!is_native_text_supported(&empty));

        let mut bad_font = make_spec("t1", "Hello");
        bad_font.font_size_px = f32::NAN;
        assert!(!is_text_spec_rasterizable(&bad_font));
        assert!(!is_native_text_supported(&bad_font));

        let valid = make_spec("t1", "عرض مباشر");
        assert!(is_text_spec_rasterizable(&valid));
        assert_eq!(
            is_native_text_supported(&valid),
            cfg!(all(windows, feature = "native-directwrite"))
        );
    }

    #[test]
    fn hex_parser_rejects_multibyte_utf8_and_cache_key_prevents_pipe_collisions() {
        let fallback = [0.25, 0.5, 0.75, 1.0];
        // "ééé" is 6 UTF-8 bytes and "éééé" is 8 UTF-8 bytes — must not panic.
        assert_eq!(parse_css_hex_rgba("ééé", fallback), fallback);
        assert_eq!(parse_css_hex_rgba("#éééé", fallback), fallback);

        let a = make_spec("l1|a", "b");
        let b = make_spec("l1", "a|b");
        assert_ne!(
            text_spec_cache_key(&a, 1920, 1080),
            text_spec_cache_key(&b, 1920, 1080)
        );
    }

    #[test]
    fn compute_text_box_rect_matches_preview_card_metrics() {
        let (x, y, bw, bh, r) = compute_text_box_rect(
            1920.0, 1080.0, 50.0, 300.0, 62.0, "center", "bottom", 0.0, 0.0,
        );
        // pad_x = round(50 * 0.55) = 28, pad_y = round(50 * 0.30) = 15, margin_y = round(1080 * 0.08) = 86
        assert!((bw - 356.0).abs() < 1e-3);
        assert!((bh - 92.0).abs() < 1e-3);
        assert!((x - (1920.0 - 356.0) * 0.5).abs() < 1e-3);
        assert!((y - (1080.0 - 86.0 - 92.0)).abs() < 1e-3);
        assert!((r - 8.0).abs() < 1e-3);

        // Left-top with offsets anchors at margin_x (115) and margin_y (86) plus offsets.
        let (lx, ly, lbw, _, _) = compute_text_box_rect(
            1920.0, 1080.0, 50.0, 200.0, 62.0, "left", "top", 10.0, 5.0,
        );
        assert!((lx - (115.0 + 192.0)).abs() < 1e-3);
        assert!((ly - (86.0 + 54.0)).abs() < 1e-3);
        assert!((lbw - 256.0).abs() < 1e-3);
    }
}

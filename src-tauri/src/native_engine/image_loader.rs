//! Native still image decoder and bounded LRU frame cache for Direct3D 11 layers.
//!
//! Decodes local static images (`png`, `jpg`, `jpeg`, `webp`, `bmp`) directly in
//! pure Rust (zero FFmpeg subprocess spawns, zero C dependencies) into tightly
//! packed **straight `RGBA8`** pixel buffers ready for `BGRA_EFFECTS_PS_HLSL`,
//! which applies color effects in unpremultiplied space and emits exact
//! premultiplied output `float4(saturate(rgb) * a, a)`.
//!
//! Transparent pixels (`alpha == 0`) have their RGB channels zeroed to prevent
//! linear-sampling halos around alpha edges while preserving semi-transparent
//! pixels cleanly for effects and `normal`/`screen`/`add`/`multiply` blending.
//! Animated `.gif` files are intentionally rejected here so they remain on the
//! WebView2 animated compositor path.

use super::decoder::validate_media_path;
use super::layer_pool::normalize_source_key;
use super::queue::{DecodedFrame, PixelFormat};
use super::GpuClass;
use image::imageops::FilterType;
use image::{ImageFormat, ImageReader, Limits};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

/// Supported static image extensions decoded natively on D3D11.
/// Animated `.gif` stays on WebView2 Output.
pub const SUPPORTED_STATIC_IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp"];

/// Hard upper bound on encoded file size read from disk (64 MiB).
pub const MAX_IMAGE_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// Hard decoder input dimension cap passed to `image::Limits`.
pub const MAX_DECODE_DIMENSION: u32 = 16_384;

/// Hard decoder scratch/output allocation cap passed to `image::Limits` (512 MiB).
pub const MAX_DECODE_ALLOC_BYTES: u64 = 512 * 1024 * 1024;

/// Per-GPU resolution and memory budget for decoded still image frames.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageBudget {
    pub max_width: u32,
    pub max_height: u32,
    pub max_pixels: u64,
    pub max_cache_bytes: usize,
    pub max_cache_entries: usize,
}

impl ImageBudget {
    /// Returns conservative decode and cache budgets tuned for each GPU tier.
    pub fn for_gpu(gpu_class: GpuClass) -> Self {
        match gpu_class {
            GpuClass::IntegratedIntel | GpuClass::IntegratedAmd => Self {
                max_width: 1920,
                max_height: 1080,
                max_pixels: 1920 * 1080,
                max_cache_bytes: 64 * 1024 * 1024,
                max_cache_entries: 12,
            },
            GpuClass::Software => Self {
                max_width: 1280,
                max_height: 720,
                max_pixels: 1280 * 720,
                max_cache_bytes: 32 * 1024 * 1024,
                max_cache_entries: 8,
            },
            GpuClass::DedicatedNvidia | GpuClass::DedicatedAmd => Self {
                max_width: 3840,
                max_height: 2160,
                max_pixels: 3840 * 2160,
                max_cache_bytes: 256 * 1024 * 1024,
                max_cache_entries: 24,
            },
            GpuClass::Unknown => Self {
                max_width: 1920,
                max_height: 1080,
                max_pixels: 1920 * 1080,
                max_cache_bytes: 96 * 1024 * 1024,
                max_cache_entries: 16,
            },
        }
    }
}

/// Structured errors returned by the native still image loader without panicking.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ImageLoadError {
    InvalidPath(String),
    UnsupportedExtension(String),
    FileTooLarge {
        size_bytes: u64,
        max_bytes: u64,
    },
    BudgetExceeded {
        required_bytes: usize,
        max_cache_bytes: usize,
    },
    DecodeFailed(String),
    IoError(String),
}

impl std::fmt::Display for ImageLoadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidPath(p) => write!(f, "Invalid image path: {}", p),
            Self::UnsupportedExtension(ext) => {
                write!(f, "Unsupported static image format: {}", ext)
            }
            Self::FileTooLarge {
                size_bytes,
                max_bytes,
            } => write!(
                f,
                "Image file size ({} bytes) exceeds {} byte limit",
                size_bytes, max_bytes
            ),
            Self::BudgetExceeded {
                required_bytes,
                max_cache_bytes,
            } => write!(
                f,
                "Decoded image ({} bytes) exceeds cache budget ({} bytes)",
                required_bytes, max_cache_bytes
            ),
            Self::DecodeFailed(msg) => write!(f, "Image decode failed: {}", msg),
            Self::IoError(msg) => write!(f, "Image I/O error: {}", msg),
        }
    }
}

impl std::error::Error for ImageLoadError {}

/// Returns `true` if `path` has a supported static image extension (`png`/`jpg`/`jpeg`/`webp`/`bmp`).
pub fn is_supported_static_image_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| SUPPORTED_STATIC_IMAGE_EXTS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Validates and normalizes a local static image path using existing verbatim
/// path stripping and `decoder::validate_media_path` helpers.
pub fn validate_static_image_path(raw: &str) -> Result<PathBuf, ImageLoadError> {
    let stripped = crate::strip_windows_verbatim_str(raw.trim());
    let validated =
        validate_media_path(&stripped).map_err(|e| ImageLoadError::InvalidPath(e.to_string()))?;
    let path = PathBuf::from(&validated);
    if !is_supported_static_image_ext(&path) {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| format!(".{}", s.to_ascii_lowercase()))
            .unwrap_or_else(|| "<none>".to_string());
        return Err(ImageLoadError::UnsupportedExtension(ext));
    }
    Ok(path)
}

/// Computes aspect-preserving target dimensions clamped to `budget` without upscaling.
pub fn compute_clamped_image_dims(width: u32, height: u32, budget: ImageBudget) -> (u32, u32) {
    if width == 0 || height == 0 {
        return (0, 0);
    }
    let max_w = budget.max_width.max(1) as f64;
    let max_h = budget.max_height.max(1) as f64;
    let max_px = budget.max_pixels.max(1) as f64;
    let w = width as f64;
    let h = height as f64;

    let mut scale = (max_w / w).min(max_h / h).min(1.0);
    let current_px = w * h * scale * scale;
    if current_px > max_px {
        scale *= (max_px / current_px).sqrt();
    }

    if scale >= 0.999_999 {
        return (width, height);
    }
    let target_w = ((w * scale).round() as u32).clamp(1, budget.max_width.max(1));
    let target_h = ((h * scale).round() as u32).clamp(1, budget.max_height.max(1));
    (target_w, target_h)
}

/// Zeroes RGB channels on fully transparent pixels (`alpha == 0`) to eliminate
/// bilinear filtering halos on GPU while leaving semi-transparent pixels in
/// straight `RGBA8` layout for `BGRA_EFFECTS_PS_HLSL` (which premultiplies after
/// applying brightness/contrast/saturation/invert).
pub fn clean_transparent_rgb_fringe(rgba: &mut [u8]) {
    for px in rgba.chunks_exact_mut(4) {
        if px[3] == 0 {
            px[0] = 0;
            px[1] = 0;
            px[2] = 0;
        }
    }
}

/// Converts straight `RGBA8` pixels to premultiplied `RGBA8` in place using
/// exact integer rounding (`(c * a + 127) / 255`).
///
/// Note: The current `BGRA_EFFECTS_PS_HLSL` shader premultiplies on output
/// (`saturate(rgb) * a`), so decoded frames stored in `ImageFrameCache` stay
/// straight + fringe-cleaned to prevent double-premultiplication.
pub fn premultiply_rgba8_in_place(rgba: &mut [u8]) {
    for px in rgba.chunks_exact_mut(4) {
        let a = px[3] as u16;
        if a == 255 {
            continue;
        }
        if a == 0 {
            px[0] = 0;
            px[1] = 0;
            px[2] = 0;
            continue;
        }
        px[0] = ((px[0] as u16 * a + 127) / 255) as u8;
        px[1] = ((px[1] as u16 * a + 127) / 255) as u8;
        px[2] = ((px[2] as u16 * a + 127) / 255) as u8;
    }
}

fn is_allowed_image_format(fmt: ImageFormat) -> bool {
    matches!(
        fmt,
        ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Bmp
    )
}

/// Decodes encoded image bytes (`png`/`jpeg`/`webp`/`bmp`) into a tightly packed,
/// fringe-cleaned straight `RGBA8` `DecodedFrame` clamped to `budget`.
pub fn decode_image_bytes_to_rgba8(
    bytes: &[u8],
    budget: ImageBudget,
) -> Result<DecodedFrame, ImageLoadError> {
    if bytes.is_empty() {
        return Err(ImageLoadError::DecodeFailed("empty image buffer".to_string()));
    }

    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| ImageLoadError::DecodeFailed(format!("format probe failed: {}", e)))?;

    let detected = reader
        .format()
        .ok_or_else(|| ImageLoadError::DecodeFailed("unrecognized image format".to_string()))?;
    if !is_allowed_image_format(detected) {
        return Err(ImageLoadError::UnsupportedExtension(format!("{:?}", detected)));
    }

    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DECODE_DIMENSION);
    limits.max_image_height = Some(MAX_DECODE_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);
    reader.limits(limits);

    let decoded = reader
        .decode()
        .map_err(|e| ImageLoadError::DecodeFailed(e.to_string()))?;

    let rgba = decoded.into_rgba8();
    let src_w = rgba.width();
    let src_h = rgba.height();
    let (target_w, target_h) = compute_clamped_image_dims(src_w, src_h, budget);
    if target_w == 0 || target_h == 0 {
        return Err(ImageLoadError::DecodeFailed(
            "image has zero dimensions".to_string(),
        ));
    }

    let final_rgba = if target_w < src_w || target_h < src_h {
        image::imageops::resize(&rgba, target_w, target_h, FilterType::Triangle)
    } else {
        rgba
    };

    let mut raw = final_rgba.into_raw();
    let expected = PixelFormat::Rgba8
        .expected_byte_len(target_w, target_h)
        .ok_or_else(|| ImageLoadError::BudgetExceeded {
            required_bytes: usize::MAX,
            max_cache_bytes: budget.max_cache_bytes,
        })?;
    if raw.len() != expected {
        return Err(ImageLoadError::DecodeFailed(format!(
            "unexpected RGBA8 buffer length: got {}, expected {}",
            raw.len(),
            expected
        )));
    }
    if expected > budget.max_cache_bytes {
        return Err(ImageLoadError::BudgetExceeded {
            required_bytes: expected,
            max_cache_bytes: budget.max_cache_bytes,
        });
    }

    clean_transparent_rgb_fringe(&mut raw);

    Ok(DecodedFrame::cpu_frame_us(
        0,
        1_000_000,
        target_w,
        target_h,
        PixelFormat::Rgba8,
        0,
        raw,
    ))
}

/// Reads and decodes a validated local image file with strict size limits.
pub fn decode_image_file_to_rgba8(
    path: &Path,
    budget: ImageBudget,
) -> Result<DecodedFrame, ImageLoadError> {
    let meta = fs::metadata(path).map_err(|e| ImageLoadError::IoError(e.to_string()))?;
    if meta.len() > MAX_IMAGE_FILE_BYTES {
        return Err(ImageLoadError::FileTooLarge {
            size_bytes: meta.len(),
            max_bytes: MAX_IMAGE_FILE_BYTES,
        });
    }

    let file = File::open(path).map_err(|e| ImageLoadError::IoError(e.to_string()))?;
    let mut bytes = Vec::with_capacity((meta.len() as usize).min(4 * 1024 * 1024));
    let read_len = file
        .take(MAX_IMAGE_FILE_BYTES.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| ImageLoadError::IoError(e.to_string()))?;
    if (read_len as u64) > MAX_IMAGE_FILE_BYTES {
        return Err(ImageLoadError::FileTooLarge {
            size_bytes: read_len as u64,
            max_bytes: MAX_IMAGE_FILE_BYTES,
        });
    }

    decode_image_bytes_to_rgba8(&bytes, budget)
}

/// Cache key combining normalized source path with file size and mtime so
/// overwritten files on disk invalidate stale cached textures automatically.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ImageCacheKey {
    pub source_key: String,
    pub file_size: u64,
    pub mtime_nanos: u128,
}

impl ImageCacheKey {
    pub fn from_path_and_meta(path: &Path, meta: &fs::Metadata) -> Self {
        let stripped = crate::strip_windows_verbatim_str(&path.to_string_lossy());
        let source_key = normalize_source_key(&stripped);
        let file_size = meta.len();
        let mtime_nanos = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        Self {
            source_key,
            file_size,
            mtime_nanos,
        }
    }
}

#[derive(Debug)]
struct CachedImageEntry {
    key: ImageCacheKey,
    frame: Arc<DecodedFrame>,
    byte_size: usize,
    generation: u64,
    last_used_tick: u64,
}

/// Bounded LRU cache of decoded static `RGBA8` image frames keyed by normalized
/// source path + file size + modification timestamp.
#[derive(Debug)]
pub struct ImageFrameCache {
    budget: ImageBudget,
    entries: HashMap<String, CachedImageEntry>,
    total_bytes: usize,
    tick: u64,
    next_generation: u64,
    hits: u64,
    misses: u64,
}

impl ImageFrameCache {
    pub fn new(budget: ImageBudget) -> Self {
        Self {
            budget: ImageBudget {
                max_width: budget.max_width.max(1),
                max_height: budget.max_height.max(1),
                max_pixels: budget.max_pixels.max(1),
                max_cache_bytes: budget.max_cache_bytes.max(1),
                max_cache_entries: budget.max_cache_entries.max(1),
            },
            entries: HashMap::new(),
            total_bytes: 0,
            tick: 0,
            next_generation: 1,
            hits: 0,
            misses: 0,
        }
    }

    pub fn for_gpu(gpu_class: GpuClass) -> Self {
        Self::new(ImageBudget::for_gpu(gpu_class))
    }

    pub fn budget(&self) -> ImageBudget {
        self.budget
    }

    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn hits(&self) -> u64 {
        self.hits
    }

    pub fn misses(&self) -> u64 {
        self.misses
    }

    fn next_tick(&mut self) -> u64 {
        self.tick = self.tick.saturating_add(1);
        self.tick
    }

    fn alloc_generation(&mut self) -> u64 {
        let gen = self.next_generation;
        self.next_generation = self.next_generation.saturating_add(1).max(1);
        gen
    }

    /// Returns a cached `(frame, generation)` if `key` matches exactly, or calls
    /// `loader` once, stores the frame within budget, and returns it.
    pub fn get_or_insert_with<F>(
        &mut self,
        key: ImageCacheKey,
        loader: F,
    ) -> Result<(Arc<DecodedFrame>, u64), ImageLoadError>
    where
        F: FnOnce(ImageBudget) -> Result<DecodedFrame, ImageLoadError>,
    {
        if let Some(existing) = self.entries.get(&key.source_key) {
            if existing.key == key {
                let tick = self.next_tick();
                let entry = self
                    .entries
                    .get_mut(&key.source_key)
                    .expect("entry checked present");
                entry.last_used_tick = tick;
                self.hits = self.hits.saturating_add(1);
                return Ok((Arc::clone(&entry.frame), entry.generation));
            }
        }

        self.misses = self.misses.saturating_add(1);
        let frame = loader(self.budget)?;
        let byte_size = frame.byte_len;
        if byte_size > self.budget.max_cache_bytes {
            return Err(ImageLoadError::BudgetExceeded {
                required_bytes: byte_size,
                max_cache_bytes: self.budget.max_cache_bytes,
            });
        }

        // Remove any stale version for the same source key before accounting for the new frame.
        if let Some(prev) = self.entries.remove(&key.source_key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.byte_size);
        }

        // Evict least-recently-used entries until byte and count budgets fit.
        self.evict_for_insert(byte_size);

        let generation = self.alloc_generation();
        let tick = self.next_tick();
        let arc_frame = Arc::new(frame);
        self.total_bytes = self.total_bytes.saturating_add(byte_size);
        let source_key = key.source_key.clone();
        self.entries.insert(
            source_key,
            CachedImageEntry {
                key,
                frame: Arc::clone(&arc_frame),
                byte_size,
                generation,
                last_used_tick: tick,
            },
        );
        Ok((arc_frame, generation))
    }

    /// Validates, stats, and fetches a local static image from cache or disk.
    /// Zero disk reads occur when path, size, and mtime match an existing entry.
    pub fn get_or_load(
        &mut self,
        raw_path: &str,
    ) -> Result<(Arc<DecodedFrame>, u64), ImageLoadError> {
        let path = validate_static_image_path(raw_path)?;
        let meta = fs::metadata(&path).map_err(|e| ImageLoadError::IoError(e.to_string()))?;
        if meta.len() > MAX_IMAGE_FILE_BYTES {
            return Err(ImageLoadError::FileTooLarge {
                size_bytes: meta.len(),
                max_bytes: MAX_IMAGE_FILE_BYTES,
            });
        }
        let key = ImageCacheKey::from_path_and_meta(&path, &meta);
        self.get_or_insert_with(key, |budget| decode_image_file_to_rgba8(&path, budget))
    }

    /// Evicts entries not present in `active_keys` and returns the evicted count.
    pub fn retain_sources(&mut self, active_keys: &HashSet<String>) -> usize {
        let before = self.entries.len();
        let mut reclaimed = 0usize;
        self.entries.retain(|k, entry| {
            let keep = active_keys.contains(k);
            if !keep {
                reclaimed = reclaimed.saturating_add(entry.byte_size);
            }
            keep
        });
        self.total_bytes = self.total_bytes.saturating_sub(reclaimed);
        before.saturating_sub(self.entries.len())
    }

    fn evict_for_insert(&mut self, needed_bytes: usize) {
        while !self.entries.is_empty()
            && (self.entries.len() >= self.budget.max_cache_entries
                || self.total_bytes.saturating_add(needed_bytes) > self.budget.max_cache_bytes)
        {
            let Some(victim_key) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_used_tick)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(evicted) = self.entries.remove(&victim_key) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.byte_size);
            }
        }
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgba};
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "vjexa_image_loader_test_{}_{}_{}",
            label,
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn encode_test_png(width: u32, height: u32, pixels: Vec<u8>) -> Vec<u8> {
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_raw(width, height, pixels).expect("valid rgba buffer");
        let mut cursor = Cursor::new(Vec::new());
        img.write_to(&mut cursor, ImageFormat::Png)
            .expect("encode png");
        cursor.into_inner()
    }

    #[test]
    fn budget_clamping_scales_down_oversized_images_without_upscaling() {
        let igpu = ImageBudget::for_gpu(GpuClass::IntegratedIntel);
        let dgpu = ImageBudget::for_gpu(GpuClass::DedicatedNvidia);
        assert!(igpu.max_cache_bytes < dgpu.max_cache_bytes);
        assert!(igpu.max_pixels < dgpu.max_pixels);

        // 8K image downscales to 1080p on integrated GPU while preserving 16:9 aspect.
        let (w, h) = compute_clamped_image_dims(7680, 4320, igpu);
        assert_eq!((w, h), (1920, 1080));

        // 4K image stays full-res on dedicated GPU.
        let (dw, dh) = compute_clamped_image_dims(3840, 2160, dgpu);
        assert_eq!((dw, dh), (3840, 2160));

        // Small image is never upscaled.
        let (sw, sh) = compute_clamped_image_dims(320, 180, igpu);
        assert_eq!((sw, sh), (320, 180));

        // Software tier caps at 720p.
        let sw_budget = ImageBudget::for_gpu(GpuClass::Software);
        let (sw_w, sw_h) = compute_clamped_image_dims(1920, 1080, sw_budget);
        assert_eq!((sw_w, sw_h), (1280, 720));

        // Zero dims stay zero.
        assert_eq!(compute_clamped_image_dims(0, 100, igpu), (0, 0));
    }

    #[test]
    fn rejects_invalid_paths_unsupported_extensions_and_corrupted_bytes() {
        let dir = temp_dir("invalid");
        let gif = dir.join("anim.gif");
        let txt = dir.join("notes.txt");
        let mp4 = dir.join("video.mp4");
        let bad_png = dir.join("broken.png");
        fs::write(&gif, b"GIF89a").unwrap();
        fs::write(&txt, b"hello").unwrap();
        fs::write(&mp4, b"notvideo").unwrap();
        fs::write(&bad_png, b"not-a-valid-png").unwrap();

        assert!(matches!(
            validate_static_image_path(""),
            Err(ImageLoadError::InvalidPath(_))
        ));
        assert!(matches!(
            validate_static_image_path(&dir.join("missing.png").to_string_lossy()),
            Err(ImageLoadError::InvalidPath(_))
        ));
        assert!(matches!(
            validate_static_image_path(&gif.to_string_lossy()),
            Err(ImageLoadError::UnsupportedExtension(_))
        ));
        assert!(matches!(
            validate_static_image_path(&txt.to_string_lossy()),
            Err(ImageLoadError::UnsupportedExtension(_))
        ));
        assert!(matches!(
            validate_static_image_path(&mp4.to_string_lossy()),
            Err(ImageLoadError::UnsupportedExtension(_))
        ));

        let mut cache = ImageFrameCache::for_gpu(GpuClass::IntegratedIntel);
        assert!(matches!(
            cache.get_or_load(&bad_png.to_string_lossy()),
            Err(ImageLoadError::DecodeFailed(_))
        ));
        assert!(matches!(
            decode_image_bytes_to_rgba8(b"", ImageBudget::for_gpu(GpuClass::Unknown)),
            Err(ImageLoadError::DecodeFailed(_))
        ));
        assert!(matches!(
            decode_image_bytes_to_rgba8(b"GIF89a\x01\x00\x01\x00", ImageBudget::for_gpu(GpuClass::Unknown)),
            Err(ImageLoadError::DecodeFailed(_) | ImageLoadError::UnsupportedExtension(_))
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn decodes_rgba8_fringe_cleaned_and_premultiplies_accurately() {
        // 2x1 PNG:
        //   pixel 0: transparent with dirty white RGB (255, 255, 255, 0) -> RGB must be zeroed
        //   pixel 1: semi-transparent red (200, 100, 50, 128) -> kept straight for shader effects
        let png = encode_test_png(2, 1, vec![255, 255, 255, 0, 200, 100, 50, 128]);
        let frame = decode_image_bytes_to_rgba8(&png, ImageBudget::for_gpu(GpuClass::IntegratedIntel))
            .expect("png decode should succeed");
        assert_eq!(frame.format, PixelFormat::Rgba8);
        assert_eq!((frame.width, frame.height), (2, 1));
        assert_eq!(frame.byte_len, 8);

        let mut raw = frame.data.expect("cpu rgba8 data present");
        assert_eq!(&raw[0..4], &[0, 0, 0, 0]);
        assert_eq!(&raw[4..8], &[200, 100, 50, 128]);

        // Verify exact premultiplication helper math.
        premultiply_rgba8_in_place(&mut raw);
        assert_eq!(&raw[0..4], &[0, 0, 0, 0]);
        assert_eq!(&raw[4..8], &[100, 50, 25, 128]);
    }

    #[test]
    fn decodes_and_downscales_oversized_png_from_disk_with_cache_hit_and_eviction() {
        let dir = temp_dir("cache");
        let path_a = dir.join("a.png");
        let path_b = dir.join("b.png");

        let mut pixels_a = vec![0u8; 8 * 4 * 4];
        for px in pixels_a.chunks_exact_mut(4) {
            px.copy_from_slice(&[47, 196, 217, 255]);
        }
        fs::write(&path_a, encode_test_png(8, 4, pixels_a)).unwrap();
        fs::write(&path_b, encode_test_png(4, 4, vec![240u8; 4 * 4 * 4])).unwrap();

        let tight_budget = ImageBudget {
            max_width: 4,
            max_height: 4,
            max_pixels: 16,
            max_cache_bytes: 64,
            max_cache_entries: 2,
        };
        let mut cache = ImageFrameCache::new(tight_budget);

        let (frame1, gen1) = cache.get_or_load(&path_a.to_string_lossy()).expect("load a");
        assert_eq!((frame1.width, frame1.height), (4, 2)); // downscaled from 8x4
        assert_eq!(frame1.byte_len, 32);
        assert_eq!(cache.misses(), 1);
        assert_eq!(cache.hits(), 0);

        // Repeated load hits cache with zero extra decode and identical Arc/generation.
        let (frame2, gen2) = cache.get_or_load(&path_a.to_string_lossy()).expect("cache hit a");
        assert!(Arc::ptr_eq(&frame1, &frame2));
        assert_eq!(gen1, gen2);
        assert_eq!(cache.hits(), 1);
        assert_eq!(cache.misses(), 1);

        // Loading b (64 bytes) evicts LRU a (32 bytes) to stay strictly inside 64-byte budget.
        let (frame_b, _) = cache.get_or_load(&path_b.to_string_lossy()).expect("load b");
        assert_eq!(frame_b.byte_len, 64);
        assert_eq!(cache.len(), 1);
        assert_eq!(cache.total_bytes(), 64);

        // Unreferenced retain clears remaining cached image immediately.
        let evicted = cache.retain_sources(&HashSet::new());
        assert_eq!(evicted, 1);
        assert!(cache.is_empty());
        assert_eq!(cache.total_bytes(), 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cache_invalidates_when_file_size_or_mtime_changes_and_rejects_oversized_entry() {
        let mut cache = ImageFrameCache::new(ImageBudget {
            max_width: 16,
            max_height: 16,
            max_pixels: 256,
            max_cache_bytes: 32,
            max_cache_entries: 4,
        });

        let k1 = ImageCacheKey {
            source_key: "logo.png".into(),
            file_size: 100,
            mtime_nanos: 1,
        };
        let k2 = ImageCacheKey {
            source_key: "logo.png".into(),
            file_size: 100,
            mtime_nanos: 2,
        };

        let (_, g1) = cache
            .get_or_insert_with(k1.clone(), |_| {
                Ok(DecodedFrame::cpu_frame_us(0, 1000, 2, 2, PixelFormat::Rgba8, 0, vec![1; 16]))
            })
            .unwrap();
        let (_, g1_hit) = cache
            .get_or_insert_with(k1, |_| panic!("must hit cache"))
            .unwrap();
        assert_eq!(g1, g1_hit);

        // Updated mtime triggers reload with a higher generation and preserves byte accounting.
        let (_, g2) = cache
            .get_or_insert_with(k2, |_| {
                Ok(DecodedFrame::cpu_frame_us(0, 1000, 2, 2, PixelFormat::Rgba8, 0, vec![2; 16]))
            })
            .unwrap();
        assert!(g2 > g1);
        assert_eq!(cache.total_bytes(), 16);

        // Frame exceeding max_cache_bytes is rejected cleanly without corrupting cache state.
        let too_big = ImageCacheKey {
            source_key: "huge.png".into(),
            file_size: 999,
            mtime_nanos: 1,
        };
        let err = cache
            .get_or_insert_with(too_big, |_| {
                Ok(DecodedFrame::cpu_frame_us(0, 1000, 4, 4, PixelFormat::Rgba8, 0, vec![3; 64]))
            })
            .unwrap_err();
        assert!(matches!(err, ImageLoadError::BudgetExceeded { .. }));
        assert_eq!(cache.len(), 1);
        assert_eq!(cache.total_bytes(), 16);
    }
}

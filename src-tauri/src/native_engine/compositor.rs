//! Multi-layer GPU compositor orchestrator, texture pool, and output surface tracker.
//!
//! Maps VJexa's existing `playback::EngineSnapshot` directly into ordered render
//! passes without changing saved project formats or introducing a duplicate
//! frontend playback controller.

use super::d3d11_renderer::{plan_compositor_passes, RenderLayerInput, ResolvedRenderPass};
use super::queue::PixelFormat;
use crate::playback::EngineSnapshot;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Tracks an active rendering target (Main Preview or secondary Output window).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompositorSurface {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub dpi_scale: f32,
    pub cover_mode: bool,
    pub needs_resize: bool,
}

impl CompositorSurface {
    pub fn new(id: &str, width: u32, height: u32, dpi_scale: f32, cover_mode: bool) -> Self {
        Self {
            id: id.to_string(),
            width: width.clamp(320, 7680),
            height: height.clamp(180, 4320),
            dpi_scale: if dpi_scale.is_finite() {
                dpi_scale.clamp(0.5, 4.0)
            } else {
                1.0
            },
            cover_mode,
            needs_resize: false,
        }
    }

    pub fn update_geometry(&mut self, width: u32, height: u32, dpi_scale: f32) -> bool {
        let next_w = width.clamp(320, 7680);
        let next_h = height.clamp(180, 4320);
        let next_dpi = if dpi_scale.is_finite() {
            dpi_scale.clamp(0.5, 4.0)
        } else {
            self.dpi_scale
        };
        let changed = next_w != self.width
            || next_h != self.height
            || (next_dpi - self.dpi_scale).abs() > 0.01;
        if changed {
            self.width = next_w;
            self.height = next_h;
            self.dpi_scale = next_dpi;
            self.needs_resize = true;
        }
        changed
    }

    pub fn mark_resized(&mut self) {
        self.needs_resize = false;
    }
}

/// GPU texture slot metadata tracked for reuse and leak-free reclamation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TextureSlot {
    pub layer_id: String,
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub byte_size: usize,
    pub reuse_count: u64,
}

/// Tracks allocated texture slots so unchanged frames reuse GPU memory safely.
#[derive(Debug, Default)]
pub struct GpuTexturePool {
    slots: HashMap<String, TextureSlot>,
    max_vram_bytes: usize,
    total_bytes: usize,
}

impl GpuTexturePool {
    pub fn new(max_vram_bytes: usize) -> Self {
        Self {
            slots: HashMap::new(),
            max_vram_bytes: max_vram_bytes.max(16 * 1024 * 1024),
            total_bytes: 0,
        }
    }

    /// Ensures a texture slot exists for `layer_id`. Returns `true` if reused.
    pub fn acquire(
        &mut self,
        layer_id: &str,
        width: u32,
        height: u32,
        format: PixelFormat,
    ) -> Result<bool, String> {
        let byte_size = format
            .expected_byte_len(width, height)
            .ok_or_else(|| "Texture dimensions overflow byte limit".to_string())?;

        let existing_bytes = if let Some(existing) = self.slots.get_mut(layer_id) {
            if existing.width == width && existing.height == height && existing.format == format {
                existing.reuse_count = existing.reuse_count.saturating_add(1);
                return Ok(true);
            }
            existing.byte_size
        } else {
            0
        };

        let projected_bytes = self
            .total_bytes
            .saturating_sub(existing_bytes)
            .saturating_add(byte_size);
        if projected_bytes > self.max_vram_bytes {
            return Err("GPU texture pool VRAM budget exceeded".to_string());
        }

        self.total_bytes = projected_bytes;
        self.slots.insert(
            layer_id.to_string(),
            TextureSlot {
                layer_id: layer_id.to_string(),
                width,
                height,
                format,
                byte_size,
                reuse_count: 0,
            },
        );
        Ok(false)
    }

    /// Releases texture slots for layers no longer present in the active scene.
    pub fn retain_layers(&mut self, active_ids: &HashSet<String>) -> usize {
        let before = self.slots.len();
        let mut reclaimed = 0usize;
        self.slots.retain(|id, slot| {
            let keep = active_ids.contains(id);
            if !keep {
                reclaimed = reclaimed.saturating_add(slot.byte_size);
            }
            keep
        });
        self.total_bytes = self.total_bytes.saturating_sub(reclaimed);
        before.saturating_sub(self.slots.len())
    }

    pub fn set_max_vram_bytes(&mut self, max_vram_bytes: usize) {
        self.max_vram_bytes = max_vram_bytes.max(16 * 1024 * 1024);
    }

    pub fn max_vram_bytes(&self) -> usize {
        self.max_vram_bytes
    }

    /// Estimates tight GPU allocation bytes for a texture surface.
    pub fn estimate_pixel_bytes(width: u32, height: u32, format: PixelFormat) -> usize {
        format.expected_byte_len(width, height).unwrap_or(0)
    }

    /// Tracks an arbitrary GPU texture or render target allocation without rejecting
    /// live frames (returns `true` if total VRAM now exceeds `max_vram_bytes`).
    pub fn set_external_bytes(
        &mut self,
        key: &str,
        width: u32,
        height: u32,
        format: PixelFormat,
        byte_size: usize,
    ) -> bool {
        let prev = self.slots.get(key).map(|s| s.byte_size).unwrap_or(0);
        self.total_bytes = self.total_bytes.saturating_sub(prev).saturating_add(byte_size);
        let reuse_count = self
            .slots
            .get(key)
            .map(|s| s.reuse_count.saturating_add(1))
            .unwrap_or(0);
        self.slots.insert(
            key.to_string(),
            TextureSlot {
                layer_id: key.to_string(),
                width,
                height,
                format,
                byte_size,
                reuse_count,
            },
        );
        self.total_bytes > self.max_vram_bytes
    }

    /// Removes a tracked slot and subtracts its bytes from `total_bytes`.
    pub fn remove_slot(&mut self, key: &str) -> bool {
        if let Some(removed) = self.slots.remove(key) {
            self.total_bytes = self.total_bytes.saturating_sub(removed.byte_size);
            true
        } else {
            false
        }
    }

    pub fn clear(&mut self) {
        self.slots.clear();
        self.total_bytes = 0;
    }

    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    pub fn active_count(&self) -> usize {
        self.slots.len()
    }
}

/// Resolved frame plan shared by synchronized Main Preview and Output surfaces.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompositeFramePlan {
    pub surface_id: String,
    pub blackout: bool,
    pub passes: Vec<ResolvedRenderPass>,
    pub unique_sources: Vec<String>,
    pub requires_fallback: bool,
    pub fallback_reason: Option<String>,
}

/// Maps VJexa's existing `EngineSnapshot` into a compositor plan without losing
/// fidelity or silently dropping unsupported layer types.
pub fn build_frame_plan(
    snapshot: &EngineSnapshot,
    surface: &CompositorSurface,
    source_dims: &HashMap<String, (u32, u32)>,
    format: PixelFormat,
    is_hardware_surface: bool,
    supports_nv12_srv: bool,
) -> CompositeFramePlan {
    let mut unique_sources = Vec::new();
    let mut seen_sources = HashSet::new();
    for layer in &snapshot.layers {
        if layer.enabled && !layer.path.is_empty() && seen_sources.insert(layer.path.clone()) {
            unique_sources.push(layer.path.clone());
        }
    }

    if snapshot.blackout {
        return CompositeFramePlan {
            surface_id: surface.id.clone(),
            blackout: true,
            passes: Vec::new(),
            unique_sources,
            requires_fallback: false,
            fallback_reason: None,
        };
    }

    let mut unsupported_reason: Option<String> = None;
    let master_op = (snapshot.master_opacity / 100.0).clamp(0.0, 1.0);
    let mut inputs = Vec::new();
    let mut src_sizes = Vec::new();

    for layer in &snapshot.layers {
        if !layer.enabled {
            continue;
        }
        // Camera, text, and audio visualizer layers remain on WebView2 canvas compositor.
        if layer.media_type == "camera" || layer.media_type == "text" || layer.media_type == "audio"
        {
            unsupported_reason = Some(format!(
                "Layer '{}' ({}) requires WebView2 compositor fallback.",
                layer.name, layer.media_type
            ));
            continue;
        }
        let eff_opacity = ((layer.opacity / 100.0) * master_op * layer.fade_factor).clamp(0.0, 1.0);
        if eff_opacity <= 0.001 {
            continue;
        }
        inputs.push(RenderLayerInput {
            layer_id: layer.id.clone(),
            z_index: layer.z_index,
            opacity: eff_opacity,
            blend_mode: layer.blend_mode.clone(),
            mirror_x: false,
            brightness: 1.0,
            contrast: 1.0,
            saturation: 1.0,
            invert: false,
        });
        let dims = source_dims
            .get(&layer.path)
            .copied()
            .unwrap_or((surface.width, surface.height));
        src_sizes.push(dims);
    }

    let passes = plan_compositor_passes(
        &inputs,
        &src_sizes,
        surface.width,
        surface.height,
        surface.cover_mode,
        format,
        is_hardware_surface,
        supports_nv12_srv,
    );

    CompositeFramePlan {
        surface_id: surface.id.clone(),
        blackout: false,
        passes,
        unique_sources,
        requires_fallback: unsupported_reason.is_some(),
        fallback_reason: unsupported_reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playback::NativeLayerState;

    fn sample_layer(id: &str, path: &str, media_type: &str, z: i32) -> NativeLayerState {
        NativeLayerState {
            id: id.into(),
            name: format!("Layer {}", id),
            media_type: media_type.into(),
            path: path.into(),
            z_index: z,
            enabled: true,
            playing: true,
            opacity: 100.0,
            fade_factor: 1.0,
            blend_mode: "normal".into(),
            volume: 100.0,
            mute: false,
            loop_enabled: true,
            ..NativeLayerState::default()
        }
    }

    #[test]
    fn texture_pool_reuses_slots_and_reclaims_removed_layers() {
        let mut pool = GpuTexturePool::new(64 * 1024 * 1024);
        assert!(!pool.acquire("l1", 1920, 1080, PixelFormat::Nv12).unwrap());
        assert!(pool.acquire("l1", 1920, 1080, PixelFormat::Nv12).unwrap());
        assert_eq!(pool.active_count(), 1);
        assert_eq!(pool.total_bytes(), 3_110_400);

        let keep: HashSet<String> = HashSet::new();
        assert_eq!(pool.retain_layers(&keep), 1);
        assert_eq!(pool.total_bytes(), 0);
    }

    #[test]
    fn texture_pool_preserves_total_bytes_when_resize_exceeds_budget() {
        let mut pool = GpuTexturePool::new(16 * 1024 * 1024);
        assert!(!pool.acquire("l1", 1920, 1080, PixelFormat::Nv12).unwrap());
        let initial_bytes = pool.total_bytes();
        assert!(pool.acquire("l1", 7680, 4320, PixelFormat::Rgba8).is_err());
        assert_eq!(pool.active_count(), 1);
        assert_eq!(pool.total_bytes(), initial_bytes);
    }

    #[test]
    fn surface_resize_tracks_resolution_and_dpi_changes() {
        let mut surf = CompositorSurface::new("output", 1920, 1080, 1.0, false);
        assert!(!surf.update_geometry(1920, 1080, 1.0));
        assert!(surf.update_geometry(2560, 1440, 1.5));
        assert!(surf.needs_resize);
        surf.mark_resized();
        assert!(!surf.needs_resize);
    }

    #[test]
    fn frame_plan_deduplicates_sources_and_flags_unsupported_layers() {
        let snap = EngineSnapshot {
            layers: vec![
                sample_layer("l1", "C:\\media\\loop.mp4", "video", 1),
                sample_layer("l2", "C:\\media\\loop.mp4", "video", 2),
            ],
            blackout: false,
            master_opacity: 80.0,
            master_volume: 100.0,
            master_mute: false,
            output_width: 1920,
            output_height: 1080,
            fit_mode: "contain".into(),
        };
        let surf = CompositorSurface::new("output", 1920, 1080, 1.0, false);
        let plan = build_frame_plan(&snap, &surf, &HashMap::new(), PixelFormat::Nv12, true, true);
        assert_eq!(plan.unique_sources.len(), 1);
        assert_eq!(plan.passes.len(), 2);
        assert!((plan.passes[0].opacity - 0.8).abs() < 0.01);
        assert!(!plan.requires_fallback);

        let mut text_snap = snap;
        text_snap
            .layers
            .push(sample_layer("txt", "text://1", "text", 3));
        let text_plan =
            build_frame_plan(&text_snap, &surf, &HashMap::new(), PixelFormat::Nv12, true, true);
        assert!(text_plan.requires_fallback);
        assert!(text_plan.fallback_reason.unwrap().contains("text"));
    }
}

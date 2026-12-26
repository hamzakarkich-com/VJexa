//! Multi-layer deduplicated native decoder pool for VJexa (Phase 1).
//!
//! Maps active `EngineSnapshot` video layers to a bounded pool of `DecoderWorker`
//! instances keyed by normalized source path so:
//! - Duplicate layers referencing the same video file share ONE FFmpeg decoder and
//!   one `DecodedFrameQueue` (zero redundant decode across layers).
//! - Unreferenced decoders are shut down immediately with zero zombie processes.
//! - Total concurrent decoders stay capped per GPU class (`GpuClass`).
//! - Layers requiring WebView2 compositing (`text`, `camera`, `audio`) are flagged
//!   explicitly without silently dropping them.

use super::audio_pipeline::NativeTextOverlaySpec;
use super::d3d11_backend::LayerRenderParams;
use super::d3d11_renderer::blend_mode_shader_id;
use super::decoder::{DecoderCommand, DecoderWorker};
use super::hap_decoder::is_hap_file_candidate;
use super::image_loader::{is_supported_static_image_ext, ImageFrameCache};
use super::queue::{DecodedFrame, DecodedFrameQueue};
use super::text_overlay_dwrite::is_native_text_supported;
use super::GpuClass;
use crate::playback::{EngineSnapshot, NativeLayerState};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Returns a conservative concurrent decoder budget balanced for the active GPU class.
pub fn max_decoders_for_gpu(gpu_class: GpuClass) -> usize {
    match gpu_class {
        GpuClass::IntegratedIntel | GpuClass::IntegratedAmd => 4,
        GpuClass::Software => 2,
        GpuClass::DedicatedNvidia | GpuClass::DedicatedAmd => 8,
        GpuClass::Unknown => 6,
    }
}

/// Normalizes a media path into a deduplication key.
/// Windows paths are compared case-insensitively with normalized backslashes.
pub fn normalize_source_key(path: &str) -> String {
    let trimmed = path.trim();
    #[cfg(windows)]
    {
        return trimmed.replace('/', "\\").to_ascii_lowercase();
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

struct SourceSlot {
    #[allow(dead_code)]
    path: String,
    worker: DecoderWorker,
    playing: bool,
    loop_enabled: bool,
    speed: f64,
    ref_layer_ids: HashSet<String>,
}

/// Source transport backing a native compositor layer binding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NativeLayerSourceKind {
    Video,
    Image,
}

/// Runtime multi-layer binding passed into the multi-layer D3D11 compositor loop.
pub struct NativeLayerBinding {
    pub layer_id: String,
    pub source_key: String,
    pub path: String,
    pub source_kind: NativeLayerSourceKind,
    pub z_index: i32,
    pub playing: bool,
    pub loop_enabled: bool,
    pub speed: f64,
    pub params: LayerRenderParams,
    /// Present for pooled video layers fed by an FFmpeg `DecoderWorker`.
    pub frame_queue: Option<Arc<DecodedFrameQueue>>,
    /// Present for static `image` layers decoded directly into straight fringe-cleaned `RGBA8`.
    pub static_frame: Option<Arc<DecodedFrame>>,
    /// Monotonic generation incremented when a cached image reloads (e.g. file mtime changed).
    pub static_frame_generation: u64,
    /// True when Media Foundation `d3d11va-mf` is expected to feed this layer without an FFmpeg pipe.
    pub hw_mf_requested: bool,
}

/// Serializable summary of a single pooled native video or image layer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NativeLayerSummary {
    pub layer_id: String,
    pub path: String,
    pub z_index: i32,
    pub playing: bool,
    pub loop_enabled: bool,
    pub opacity: f32,
    pub blend_mode: String,
    pub shared_source: bool,
}

/// Honest status snapshot for the multi-layer native decoder pool.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MultiLayerPoolStatus {
    pub max_decoders: usize,
    pub active_decoders: usize,
    pub active_video_layers: usize,
    #[serde(default)]
    pub active_image_layers: usize,
    #[serde(default)]
    pub cached_images: usize,
    #[serde(default)]
    pub cached_image_bytes: usize,
    #[serde(default)]
    pub active_audio_layers: usize,
    #[serde(default)]
    pub active_text_layers: usize,
    pub deduplicated_layers: usize,
    pub skipped_over_budget: usize,
    pub evicted_decoders: usize,
    pub requires_webview2_overlay: bool,
    pub fallback_reason: Option<String>,
    pub layers: Vec<NativeLayerSummary>,
}

struct DesiredSourceMeta {
    path: String,
    any_playing: bool,
    any_loop: bool,
    highest_z: i32,
    start_ms: u64,
    speed: f64,
    layer_ids: HashSet<String>,
}

/// Bounded pool of deduplicated `DecoderWorker`s and cached static images shared
/// by active native video and still-image layers.
pub struct SourceDecoderPool {
    slots: HashMap<String, SourceSlot>,
    image_cache: ImageFrameCache,
    max_decoders: usize,
    hw_mf_enabled: bool,
    hw_failed_keys: HashSet<String>,
    last_status: MultiLayerPoolStatus,
}

impl SourceDecoderPool {
    pub fn new(max_decoders: usize) -> Self {
        let clamped = max_decoders.clamp(1, 16);
        Self {
            slots: HashMap::new(),
            image_cache: ImageFrameCache::for_gpu(GpuClass::Unknown),
            max_decoders: clamped,
            hw_mf_enabled: false,
            hw_failed_keys: HashSet::new(),
            last_status: MultiLayerPoolStatus {
                max_decoders: clamped,
                ..MultiLayerPoolStatus::default()
            },
        }
    }

    pub fn for_gpu(gpu_class: GpuClass) -> Self {
        let clamped = max_decoders_for_gpu(gpu_class).clamp(1, 16);
        Self {
            slots: HashMap::new(),
            image_cache: ImageFrameCache::for_gpu(gpu_class),
            max_decoders: clamped,
            hw_mf_enabled: false,
            hw_failed_keys: HashSet::new(),
            last_status: MultiLayerPoolStatus {
                max_decoders: clamped,
                ..MultiLayerPoolStatus::default()
            },
        }
    }

    /// Enables or disables skipping duplicate FFmpeg subprocess workers for files
    /// eligible for the native `d3d11va-mf` zero-copy decoder path.
    pub fn set_hw_mf_enabled(&mut self, enabled: bool) {
        self.hw_mf_enabled = enabled;
    }

    pub fn hw_mf_enabled(&self) -> bool {
        self.hw_mf_enabled
    }

    /// Records a path where `d3d11va-mf` failed to open/decode so future syncs
    /// fall back to spawning an FFmpeg `DecoderWorker` for that file.
    /// Returns `true` if this path was newly added.
    pub fn mark_hw_failed(&mut self, path: &str) -> bool {
        self.hw_failed_keys.insert(normalize_source_key(path))
    }

    /// Clears recorded `d3d11va-mf` failures (e.g. after D3D11 device recreation).
    pub fn clear_hw_failed(&mut self) {
        self.hw_failed_keys.clear();
    }

    /// Reconfigures decoder and static-image cache budgets to match the detected runtime GPU.
    pub fn reconfigure_for_gpu(&mut self, gpu_class: GpuClass) {
        let new_max = max_decoders_for_gpu(gpu_class).clamp(1, 16);
        self.max_decoders = new_max;
        self.last_status.max_decoders = new_max;
        self.image_cache = ImageFrameCache::for_gpu(gpu_class);
    }

    pub fn set_max_decoders(&mut self, max_decoders: usize) {
        self.max_decoders = max_decoders.clamp(1, 16);
        self.last_status.max_decoders = self.max_decoders;
    }

    pub fn max_decoders(&self) -> usize {
        self.max_decoders
    }

    pub fn active_decoder_count(&self) -> usize {
        self.slots.len()
    }

    pub fn status(&self) -> MultiLayerPoolStatus {
        self.last_status.clone()
    }

    pub fn frame_queue_for_source(&self, path: &str) -> Option<Arc<DecodedFrameQueue>> {
        let key = normalize_source_key(path);
        self.slots.get(&key).map(|slot| slot.worker.frame_queue())
    }

    /// Re-opens active decoders with the updated hardware/software decode policy
    /// while preserving each slot's current position, play state, and loop flag.
    pub fn reconfigure_hw_decode(&mut self, prefer_hw: bool) {
        for slot in self.slots.values() {
            let ds = slot.worker.status();
            if let Some(active_path) = ds.path {
                let _ = slot.worker.send(DecoderCommand::Open {
                    path: active_path,
                    prefer_hw,
                    autoplay: slot.playing,
                    loop_enabled: slot.loop_enabled,
                    start_ms: ds.position_ms,
                });
            }
        }
    }

    /// Reconciles active decoders with `snap`, conservatively treating audio layers
    /// as requiring WebView2 fallback when the caller has no verified D3D11 visualizer pass.
    pub fn sync_snapshot(
        &mut self,
        snap: &EngineSnapshot,
        max_frames_per_decoder: usize,
        max_bytes_per_decoder: usize,
        app_managed_dir: Option<&PathBuf>,
        prefer_hw: bool,
    ) -> (Vec<NativeLayerBinding>, MultiLayerPoolStatus) {
        self.sync_snapshot_with_visualizer(
            snap,
            max_frames_per_decoder,
            max_bytes_per_decoder,
            app_managed_dir,
            prefer_hw,
            false,
        )
    }

    /// Reconciles active decoders with `snap` while factoring in whether the D3D11
    /// instanced audio visualizer shader compiled cleanly (`visualizer_shader_ready`).
    pub fn sync_snapshot_with_visualizer(
        &mut self,
        snap: &EngineSnapshot,
        max_frames_per_decoder: usize,
        max_bytes_per_decoder: usize,
        app_managed_dir: Option<&PathBuf>,
        prefer_hw: bool,
        visualizer_shader_ready: bool,
    ) -> (Vec<NativeLayerBinding>, MultiLayerPoolStatus) {
        self.sync_snapshot_with_capabilities(
            snap,
            max_frames_per_decoder,
            max_bytes_per_decoder,
            app_managed_dir,
            prefer_hw,
            visualizer_shader_ready,
            false,
            None,
        )
    }

    /// Reconciles active decoders with `snap` while factoring in both D3D11 visualizer
    /// shader readiness and native DirectWrite text rasterizer readiness/specs.
    #[allow(clippy::too_many_arguments)]
    pub fn sync_snapshot_with_capabilities(
        &mut self,
        snap: &EngineSnapshot,
        max_frames_per_decoder: usize,
        max_bytes_per_decoder: usize,
        app_managed_dir: Option<&PathBuf>,
        prefer_hw: bool,
        visualizer_shader_ready: bool,
        native_text_ready: bool,
        text_specs: Option<&HashMap<String, NativeTextOverlaySpec>>,
    ) -> (Vec<NativeLayerBinding>, MultiLayerPoolStatus) {
        let mut enabled_layers: Vec<&NativeLayerState> =
            snap.layers.iter().filter(|l| l.enabled).collect();
        enabled_layers.sort_by(|a, b| a.z_index.cmp(&b.z_index).then_with(|| a.id.cmp(&b.id)));

        let mut requires_webview2_overlay = false;
        let mut fallback_reason: Option<String> = None;
        let mut video_layers: Vec<&NativeLayerState> = Vec::new();
        let mut image_layers: Vec<(&NativeLayerState, String, Arc<DecodedFrame>, u64)> =
            Vec::new();
        let mut active_audio_layers = 0usize;
        let mut active_text_layers = 0usize;
        let mut active_image_keys: HashSet<String> = HashSet::new();
        let mut image_ref_counts: HashMap<String, usize> = HashMap::new();
        let mut desired: HashMap<String, DesiredSourceMeta> = HashMap::new();

        for layer in enabled_layers {
            if layer.media_type == "camera" {
                requires_webview2_overlay = true;
                if fallback_reason.is_none() {
                    fallback_reason = Some(format!(
                        "Layer '{}' (camera) requires WebView2 overlay compositing.",
                        layer.name
                    ));
                }
                continue;
            }
            if layer.media_type == "text" {
                let supported = native_text_ready
                    && text_specs
                        .and_then(|specs| specs.get(&layer.id))
                        .map(is_native_text_supported)
                        .unwrap_or(false);
                if supported {
                    active_text_layers = active_text_layers.saturating_add(1);
                } else {
                    requires_webview2_overlay = true;
                    if fallback_reason.is_none() {
                        let reason = if !native_text_ready {
                            "native DirectWrite text rasterizer unavailable"
                        } else if text_specs.and_then(|s| s.get(&layer.id)).is_none() {
                            "missing native text overlay specification"
                        } else {
                            "text overlay spec not eligible for native rasterization"
                        };
                        fallback_reason = Some(format!(
                            "Layer '{}' (text) requires WebView2 overlay ({}).",
                            layer.name, reason
                        ));
                    }
                }
                continue;
            }
            if layer.media_type == "audio" {
                if visualizer_shader_ready {
                    active_audio_layers = active_audio_layers.saturating_add(1);
                } else {
                    requires_webview2_overlay = true;
                    if fallback_reason.is_none() {
                        fallback_reason = Some(format!(
                            "Layer '{}' (audio) requires WebView2 overlay (native visualizer shader unavailable).",
                            layer.name
                        ));
                    }
                }
                continue;
            }
            if layer.media_type == "image" {
                let trimmed = layer.path.trim();
                let cleaned = crate::strip_windows_verbatim_str(trimmed);
                if trimmed.is_empty() || !is_supported_static_image_ext(Path::new(&cleaned)) {
                    requires_webview2_overlay = true;
                    if fallback_reason.is_none() {
                        fallback_reason = Some(format!(
                            "Layer '{}' (image) uses an unsupported or animated format requiring WebView2 Output.",
                            layer.name
                        ));
                    }
                    continue;
                }
                match self.image_cache.get_or_load(trimmed) {
                    Ok((frame, generation)) => {
                        let key = normalize_source_key(&cleaned);
                        active_image_keys.insert(key.clone());
                        *image_ref_counts.entry(key.clone()).or_insert(0) += 1;
                        image_layers.push((layer, key, frame, generation));
                    }
                    Err(err) => {
                        requires_webview2_overlay = true;
                        if fallback_reason.is_none() {
                            fallback_reason = Some(format!(
                                "Layer '{}' (image) fell back to WebView2 Output: {}",
                                layer.name, err
                            ));
                        }
                    }
                }
                continue;
            }
            if layer.media_type != "video" || layer.path.trim().is_empty() {
                continue;
            }

            let key = normalize_source_key(&layer.path);
            let layer_speed = if layer.speed.is_finite() {
                (layer.speed as f64).clamp(0.25, 4.0)
            } else {
                1.0
            };
            let meta = desired.entry(key).or_insert_with(|| DesiredSourceMeta {
                path: layer.path.clone(),
                any_playing: false,
                any_loop: false,
                highest_z: layer.z_index,
                start_ms: layer.position_ms,
                speed: layer_speed,
                layer_ids: HashSet::new(),
            });
            meta.any_playing = meta.any_playing || layer.playing;
            meta.any_loop = meta.any_loop || layer.loop_enabled;
            if layer.z_index >= meta.highest_z {
                meta.highest_z = layer.z_index;
                meta.start_ms = layer.position_ms;
                meta.speed = layer_speed;
            }
            meta.layer_ids.insert(layer.id.clone());
            video_layers.push(layer);
        }

        // Evict cached images that are no longer referenced by any active static image layer.
        self.image_cache.retain_sources(&active_image_keys);

        // Determine which desired video paths are handled directly by `d3d11va-mf`
        // so we do not spawn duplicate FFmpeg subprocess workers for them.
        let hw_mf_keys: HashSet<String> = if self.hw_mf_enabled {
            desired
                .iter()
                .filter(|(key, meta)| {
                    !is_hap_file_candidate(&meta.path) && !self.hw_failed_keys.contains(*key)
                })
                .map(|(key, _)| key.clone())
                .collect()
        } else {
            HashSet::new()
        };

        // Evict decoders whose source path is no longer referenced or now owned by `d3d11va-mf`.
        let mut evicted_decoders = 0usize;
        let stale_keys: Vec<String> = self
            .slots
            .keys()
            .filter(|k| !desired.contains_key(*k) || hw_mf_keys.contains(*k))
            .cloned()
            .collect();
        for key in stale_keys {
            if let Some(mut slot) = self.slots.remove(&key) {
                slot.worker.shutdown();
                evicted_decoders = evicted_decoders.saturating_add(1);
            }
        }

        // Update existing decoders first, then spawn missing ones prioritizing top z_index layers.
        let mut missing_keys: Vec<(String, i32)> = Vec::new();
        for (key, meta) in &desired {
            if hw_mf_keys.contains(key) {
                continue;
            }
            let should_play = meta.any_playing && !snap.blackout;
            if let Some(slot) = self.slots.get_mut(key) {
                slot.ref_layer_ids = meta.layer_ids.clone();
                if slot.loop_enabled != meta.any_loop {
                    slot.loop_enabled = meta.any_loop;
                    let _ = slot.worker.send(DecoderCommand::SetLoop {
                        enabled: meta.any_loop,
                    });
                }
                if (slot.speed - meta.speed).abs() > 0.001 {
                    slot.speed = meta.speed;
                    let _ = slot.worker.send(DecoderCommand::SetSpeed {
                        speed: meta.speed,
                    });
                }
                if slot.playing != should_play {
                    slot.playing = should_play;
                    let _ = slot.worker.send(if should_play {
                        DecoderCommand::Play
                    } else {
                        DecoderCommand::Pause
                    });
                }
            } else {
                missing_keys.push((key.clone(), meta.highest_z));
            }
        }

        // Highest z_index gets decoder slots first when over budget.
        missing_keys.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

        let mut skipped_over_budget = 0usize;
        for (key, _) in missing_keys {
            if self.slots.len() >= self.max_decoders {
                skipped_over_budget = skipped_over_budget.saturating_add(1);
                continue;
            }
            let Some(meta) = desired.get(&key) else {
                continue;
            };
            let should_play = meta.any_playing && !snap.blackout;
            let worker = DecoderWorker::spawn_with_app_dir(
                max_frames_per_decoder,
                max_bytes_per_decoder,
                16,
                app_managed_dir.cloned(),
            );
            let _ = worker.send(DecoderCommand::Open {
                path: meta.path.clone(),
                prefer_hw,
                autoplay: should_play,
                loop_enabled: meta.any_loop,
                start_ms: meta.start_ms,
            });
            if (meta.speed - 1.0).abs() > 0.001 {
                let _ = worker.send(DecoderCommand::SetSpeed {
                    speed: meta.speed,
                });
            }
            self.slots.insert(
                key,
                SourceSlot {
                    path: meta.path.clone(),
                    worker,
                    playing: should_play,
                    loop_enabled: meta.any_loop,
                    speed: meta.speed,
                    ref_layer_ids: meta.layer_ids.clone(),
                },
            );
        }

        let master_op = (snap.master_opacity / 100.0).clamp(0.0, 1.0);
        let cover = snap.fit_mode == "cover";
        let mut bindings: Vec<NativeLayerBinding> = Vec::new();
        let mut summaries: Vec<NativeLayerSummary> = Vec::new();

        for layer in &video_layers {
            let key = normalize_source_key(&layer.path);
            let eff_opacity =
                ((layer.opacity / 100.0) * master_op * layer.fade_factor).clamp(0.0, 1.0);
            let effective_playing = layer.playing && !snap.blackout;

            if hw_mf_keys.contains(&key) {
                let Some(meta) = desired.get(&key) else {
                    continue;
                };
                let shared_source = meta.layer_ids.len() > 1;
                bindings.push(NativeLayerBinding {
                    layer_id: layer.id.clone(),
                    source_key: key,
                    path: layer.path.clone(),
                    source_kind: NativeLayerSourceKind::Video,
                    z_index: layer.z_index,
                    playing: effective_playing,
                    loop_enabled: layer.loop_enabled,
                    speed: meta.speed,
                    params: layer_state_to_render_params(layer, eff_opacity, cover),
                    frame_queue: None,
                    static_frame: None,
                    static_frame_generation: 0,
                    hw_mf_requested: true,
                });
                summaries.push(NativeLayerSummary {
                    layer_id: layer.id.clone(),
                    path: layer.path.clone(),
                    z_index: layer.z_index,
                    playing: effective_playing,
                    loop_enabled: layer.loop_enabled,
                    opacity: eff_opacity,
                    blend_mode: layer.blend_mode.clone(),
                    shared_source,
                });
                continue;
            }

            let Some(slot) = self.slots.get(&key) else {
                continue;
            };
            let shared_source = slot.ref_layer_ids.len() > 1;

            bindings.push(NativeLayerBinding {
                layer_id: layer.id.clone(),
                source_key: key,
                path: layer.path.clone(),
                source_kind: NativeLayerSourceKind::Video,
                z_index: layer.z_index,
                playing: effective_playing,
                loop_enabled: layer.loop_enabled,
                speed: slot.speed,
                params: layer_state_to_render_params(layer, eff_opacity, cover),
                frame_queue: Some(slot.worker.frame_queue()),
                static_frame: None,
                static_frame_generation: 0,
                hw_mf_requested: false,
            });
            summaries.push(NativeLayerSummary {
                layer_id: layer.id.clone(),
                path: layer.path.clone(),
                z_index: layer.z_index,
                playing: effective_playing,
                loop_enabled: layer.loop_enabled,
                opacity: eff_opacity,
                blend_mode: layer.blend_mode.clone(),
                shared_source,
            });
        }

        let active_video_layers = bindings.len();

        for (layer, key, frame, generation) in image_layers {
            let eff_opacity =
                ((layer.opacity / 100.0) * master_op * layer.fade_factor).clamp(0.0, 1.0);
            let shared_source = image_ref_counts.get(&key).copied().unwrap_or(1) > 1;
            bindings.push(NativeLayerBinding {
                layer_id: layer.id.clone(),
                source_key: key,
                path: layer.path.clone(),
                source_kind: NativeLayerSourceKind::Image,
                z_index: layer.z_index,
                playing: false,
                loop_enabled: false,
                speed: 1.0,
                params: layer_state_to_render_params(layer, eff_opacity, cover),
                frame_queue: None,
                static_frame: Some(frame),
                static_frame_generation: generation,
                hw_mf_requested: false,
            });
            summaries.push(NativeLayerSummary {
                layer_id: layer.id.clone(),
                path: layer.path.clone(),
                z_index: layer.z_index,
                playing: false,
                loop_enabled: false,
                opacity: eff_opacity,
                blend_mode: layer.blend_mode.clone(),
                shared_source,
            });
        }

        // Preserve exact bottom-to-top compositing order across mixed video + image layers.
        bindings.sort_by(|a, b| a.z_index.cmp(&b.z_index).then_with(|| a.layer_id.cmp(&b.layer_id)));
        summaries.sort_by(|a, b| a.z_index.cmp(&b.z_index).then_with(|| a.layer_id.cmp(&b.layer_id)));

        let active_image_layers = bindings.len().saturating_sub(active_video_layers);
        let active_decoders = self.slots.len();
        let deduplicated_layers = active_video_layers.saturating_sub(active_decoders);

        let status = MultiLayerPoolStatus {
            max_decoders: self.max_decoders,
            active_decoders,
            active_video_layers,
            active_image_layers,
            cached_images: self.image_cache.len(),
            cached_image_bytes: self.image_cache.total_bytes(),
            active_audio_layers,
            active_text_layers,
            deduplicated_layers,
            skipped_over_budget,
            evicted_decoders,
            requires_webview2_overlay,
            fallback_reason,
            layers: summaries,
        };
        self.last_status = status.clone();
        (bindings, status)
    }

    /// Cleanly terminates all pooled FFmpeg decoder threads and releases queued/cached memory.
    pub fn shutdown_all(&mut self) -> usize {
        let count = self.slots.len();
        for (_, mut slot) in self.slots.drain() {
            slot.worker.shutdown();
        }
        self.image_cache.clear();
        self.last_status = MultiLayerPoolStatus {
            max_decoders: self.max_decoders,
            evicted_decoders: count,
            ..MultiLayerPoolStatus::default()
        };
        count
    }
}

impl Drop for SourceDecoderPool {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}

/// Converts a sanitized `NativeLayerState` into GPU shader `LayerRenderParams`.
/// NDC Y points up while UI Y points down, so `offset_y` and `rotation_deg` are negated
/// to match Canvas2D and WebGL visually.
pub fn layer_state_to_render_params(
    layer: &NativeLayerState,
    opacity: f32,
    cover: bool,
) -> LayerRenderParams {
    let safe_finite = |v: f32, lo: f32, hi: f32, fallback: f32| {
        if v.is_finite() {
            v.clamp(lo, hi)
        } else {
            fallback
        }
    };
    LayerRenderParams {
        opacity: safe_finite(opacity, 0.0, 1.0, 1.0),
        brightness: safe_finite(layer.brightness, 0.0, 200.0, 100.0) / 100.0,
        contrast: safe_finite(layer.contrast, 0.0, 200.0, 100.0) / 100.0,
        saturation: safe_finite(layer.saturation, 0.0, 200.0, 100.0) / 100.0,
        invert: layer.invert,
        mirror_x: layer.mirror_x,
        cover,
        blend_mode: blend_mode_shader_id(&layer.blend_mode),
        offset_x: (safe_finite(layer.offset_x, -100.0, 100.0, 0.0) / 100.0) * 2.0,
        offset_y: -(safe_finite(layer.offset_y, -100.0, 100.0, 0.0) / 100.0) * 2.0,
        scale_x: safe_finite(layer.scale_x, 0.1, 4.0, 1.0),
        scale_y: safe_finite(layer.scale_y, 0.1, 4.0, 1.0),
        rotation_rad: -safe_finite(layer.rotation_deg, -360.0, 360.0, 0.0).to_radians(),
        hue_shift_rad: safe_finite(layer.hue_shift_deg, -360.0, 360.0, 0.0).to_radians(),
        vignette: (safe_finite(layer.vignette, 0.0, 100.0, 0.0) / 100.0).clamp(0.0, 1.0),
        rgb_split: (safe_finite(layer.rgb_split, 0.0, 100.0, 0.0) / 100.0 * 0.05)
            .clamp(0.0, 0.05),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_layer(id: &str, path: &str, media_type: &str, z_index: i32) -> NativeLayerState {
        NativeLayerState {
            id: id.to_string(),
            name: format!("Layer {}", id),
            media_type: media_type.to_string(),
            path: path.to_string(),
            z_index,
            enabled: true,
            playing: true,
            opacity: 100.0,
            fade_factor: 1.0,
            blend_mode: "normal".to_string(),
            volume: 100.0,
            mute: false,
            loop_enabled: true,
            ..NativeLayerState::default()
        }
    }

    #[test]
    fn maps_layer_transform_and_effects_to_d3d11_units() {
        let mut layer = make_layer("fx1", "clip.mp4", "video", 0);
        layer.offset_x = 25.0;
        layer.offset_y = 50.0;
        layer.scale_x = 1.5;
        layer.scale_y = 0.75;
        layer.rotation_deg = 90.0;
        layer.brightness = 150.0;
        layer.contrast = 80.0;
        layer.saturation = 120.0;
        layer.hue_shift_deg = -90.0;
        layer.vignette = 60.0;
        layer.rgb_split = 50.0;
        layer.invert = true;
        layer.mirror_x = true;
        layer.blend_mode = "screen".to_string();

        let p = layer_state_to_render_params(&layer, 0.7, true);
        assert!((p.opacity - 0.7).abs() < 1e-5);
        assert!(p.cover);
        assert_eq!(p.blend_mode, 1);
        assert!((p.offset_x - 0.5).abs() < 1e-5);
        assert!((p.offset_y - (-1.0)).abs() < 1e-5);
        assert!((p.scale_x - 1.5).abs() < 1e-5);
        assert!((p.scale_y - 0.75).abs() < 1e-5);
        assert!((p.rotation_rad - (-std::f32::consts::FRAC_PI_2)).abs() < 1e-5);
        assert!((p.brightness - 1.5).abs() < 1e-5);
        assert!((p.contrast - 0.8).abs() < 1e-5);
        assert!((p.saturation - 1.2).abs() < 1e-5);
        assert!((p.hue_shift_rad - (-std::f32::consts::FRAC_PI_2)).abs() < 1e-5);
        assert!((p.vignette - 0.6).abs() < 1e-5);
        assert!((p.rgb_split - 0.025).abs() < 1e-5);
        assert!(p.invert);
        assert!(p.mirror_x);

        // Non-finite inputs must fall back cleanly to exact no-op defaults.
        let mut bad = make_layer("bad", "clip.mp4", "video", 0);
        bad.offset_x = f32::NAN;
        bad.scale_x = f32::INFINITY;
        bad.rotation_deg = f32::NEG_INFINITY;
        bad.hue_shift_deg = f32::NAN;
        bad.vignette = f32::INFINITY;
        bad.rgb_split = f32::NAN;
        let bp = layer_state_to_render_params(&bad, f32::NAN, false);
        assert_eq!(bp.opacity, 1.0);
        assert_eq!(bp.offset_x, 0.0);
        assert_eq!(bp.scale_x, 1.0);
        assert_eq!(bp.rotation_rad, 0.0);
        assert_eq!(bp.hue_shift_rad, 0.0);
        assert_eq!(bp.vignette, 0.0);
        assert_eq!(bp.rgb_split, 0.0);
    }

    fn make_snapshot(layers: Vec<NativeLayerState>, blackout: bool) -> EngineSnapshot {
        EngineSnapshot {
            layers,
            blackout,
            master_opacity: 100.0,
            master_volume: 100.0,
            master_mute: false,
            output_width: 1920,
            output_height: 1080,
            fit_mode: "contain".to_string(),
        }
    }

    #[test]
    fn gpu_decoder_budget_scales_for_integrated_and_dedicated_gpus() {
        assert_eq!(max_decoders_for_gpu(GpuClass::Software), 2);
        assert_eq!(max_decoders_for_gpu(GpuClass::IntegratedIntel), 4);
        assert_eq!(max_decoders_for_gpu(GpuClass::DedicatedNvidia), 8);
    }

    #[test]
    fn deduplicates_shared_video_sources_and_reclaims_when_all_layers_stop() {
        let mut pool = SourceDecoderPool::new(4);
        let snap = make_snapshot(
            vec![
                make_layer("l2", "/nonexistent/loop.mp4", "video", 2),
                make_layer("l1", "/nonexistent/loop.mp4", "video", 1),
            ],
            false,
        );

        let (bindings, st) = pool.sync_snapshot(&snap, 2, 1024 * 1024, None, false);
        assert_eq!(st.active_decoders, 1);
        assert_eq!(st.active_video_layers, 2);
        assert_eq!(st.deduplicated_layers, 1);
        assert_eq!(bindings[0].layer_id, "l1");
        assert_eq!(bindings[1].layer_id, "l2");
        assert!(Arc::ptr_eq(
            bindings[0].frame_queue.as_ref().expect("video queue"),
            bindings[1].frame_queue.as_ref().expect("video queue"),
        ));
        assert!(st.layers[0].shared_source);
        assert!(st.layers[1].shared_source);

        // Removing only one referencing layer must keep the shared decoder alive.
        let one_left = make_snapshot(
            vec![make_layer("l2", "/nonexistent/loop.mp4", "video", 2)],
            false,
        );
        let (_, st2) = pool.sync_snapshot(&one_left, 2, 1024 * 1024, None, false);
        assert_eq!(st2.active_decoders, 1);
        assert_eq!(st2.evicted_decoders, 0);
        assert_eq!(st2.deduplicated_layers, 0);
        assert!(!st2.layers[0].shared_source);

        // Removing the last layer must shut down and evict the decoder.
        let empty = make_snapshot(Vec::new(), false);
        let (bindings3, st3) = pool.sync_snapshot(&empty, 2, 1024 * 1024, None, false);
        assert!(bindings3.is_empty());
        assert_eq!(st3.active_decoders, 0);
        assert_eq!(st3.evicted_decoders, 1);
    }

    #[test]
    fn enforces_max_decoders_budget_prioritizing_top_z_layers() {
        let mut pool = SourceDecoderPool::new(2);
        let snap = make_snapshot(
            vec![
                make_layer("low", "/nonexistent/a.mp4", "video", 1),
                make_layer("mid", "/nonexistent/b.mp4", "video", 5),
                make_layer("top", "/nonexistent/c.mp4", "video", 10),
            ],
            false,
        );

        let (bindings, st) = pool.sync_snapshot(&snap, 2, 1024 * 1024, None, false);
        assert_eq!(st.active_decoders, 2);
        assert_eq!(st.skipped_over_budget, 1);
        let ids: Vec<&str> = bindings.iter().map(|b| b.layer_id.as_str()).collect();
        assert_eq!(ids, vec!["mid", "top"]);
        assert_eq!(pool.shutdown_all(), 2);
    }

    #[test]
    fn flags_overlay_layers_and_respects_blackout_without_evicting() {
        let mut pool = SourceDecoderPool::new(4);
        let mut text = make_layer("txt", "text://1", "text", 3);
        text.playing = false;
        let snap = make_snapshot(
            vec![make_layer("vid", "/nonexistent/v.mp4", "video", 1), text],
            true,
        );

        let (bindings, st) = pool.sync_snapshot(&snap, 2, 1024 * 1024, None, false);
        assert_eq!(st.active_decoders, 1);
        assert!(st.requires_webview2_overlay);
        assert!(st.fallback_reason.is_some());
        assert!(!bindings[0].playing);
        assert_eq!(pool.shutdown_all(), 1);
    }

    #[test]
    fn mixes_static_image_and_video_layers_in_z_order_with_zero_extra_decoders() {
        use image::{ImageBuffer, ImageFormat, Rgba};
        use std::io::Cursor;

        let dir = std::env::temp_dir().join(format!(
            "vjexa_layer_pool_img_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let img_path = dir.join("logo.png");
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_raw(2, 2, vec![255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255])
                .unwrap();
        let mut cursor = Cursor::new(Vec::new());
        img.write_to(&mut cursor, ImageFormat::Png).unwrap();
        std::fs::write(&img_path, cursor.into_inner()).unwrap();

        let mut pool = SourceDecoderPool::for_gpu(GpuClass::IntegratedIntel);
        let mut img_layer = make_layer("img1", &img_path.to_string_lossy(), "image", 5);
        img_layer.blend_mode = "screen".to_string();
        img_layer.playing = false;
        let vid_layer = make_layer("vid1", "/nonexistent/bg.mp4", "video", 1);

        let snap = make_snapshot(vec![img_layer, vid_layer], false);
        let (bindings, st) = pool.sync_snapshot(&snap, 2, 1024 * 1024, None, false);

        assert!(!st.requires_webview2_overlay);
        assert!(st.fallback_reason.is_none());
        assert_eq!(st.active_decoders, 1);
        assert_eq!(st.active_video_layers, 1);
        assert_eq!(st.active_image_layers, 1);
        assert_eq!(st.cached_images, 1);
        assert_eq!(st.cached_image_bytes, 16);
        assert_eq!(bindings[0].layer_id, "vid1");
        assert_eq!(bindings[0].source_kind, NativeLayerSourceKind::Video);
        assert!(bindings[0].frame_queue.is_some());
        assert!(bindings[0].static_frame.is_none());
        assert_eq!(bindings[1].layer_id, "img1");
        assert_eq!(bindings[1].source_kind, NativeLayerSourceKind::Image);
        assert_eq!(bindings[1].params.blend_mode, 1); // screen
        assert!(bindings[1].frame_queue.is_none());
        assert!(bindings[1].static_frame.is_some());
        assert!(bindings[1].static_frame_generation >= 1);

        // Removing the image layer evicts it from the cache immediately.
        let vid_only = make_snapshot(vec![make_layer("vid1", "/nonexistent/bg.mp4", "video", 1)], false);
        let (_, st2) = pool.sync_snapshot(&vid_only, 2, 1024 * 1024, None, false);
        assert_eq!(st2.active_image_layers, 0);
        assert_eq!(st2.cached_images, 0);
        assert_eq!(st2.cached_image_bytes, 0);

        // Re-adding and shutting down clears image cache too.
        let mut img_again = make_layer("img2", &img_path.to_string_lossy(), "image", 2);
        img_again.playing = false;
        let _ = pool.sync_snapshot(&make_snapshot(vec![img_again], false), 2, 1024 * 1024, None, false);
        let _ = pool.shutdown_all();
        assert_eq!(pool.image_cache.len(), 0);
        assert_eq!(pool.image_cache.total_bytes(), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn flags_animated_gif_and_failed_static_images_for_webview2_fallback() {
        let mut pool = SourceDecoderPool::new(4);
        let mut gif = make_layer("gif1", "/nonexistent/anim.gif", "image", 1);
        gif.playing = false;
        let (_, st_gif) = pool.sync_snapshot(&make_snapshot(vec![gif], false), 2, 1024 * 1024, None, false);
        assert!(st_gif.requires_webview2_overlay);
        assert_eq!(st_gif.active_image_layers, 0);
        assert!(st_gif.fallback_reason.is_some());

        let mut missing_png = make_layer("img_missing", "/nonexistent/missing.png", "image", 1);
        missing_png.playing = false;
        let (_, st_missing) =
            pool.sync_snapshot(&make_snapshot(vec![missing_png], false), 2, 1024 * 1024, None, false);
        assert!(st_missing.requires_webview2_overlay);
        assert_eq!(st_missing.active_image_layers, 0);
        assert!(st_missing.fallback_reason.is_some());
    }

    #[test]
    fn tracks_audio_layers_based_on_visualizer_shader_readiness_and_keeps_camera_text_fallback() {
        let mut pool = SourceDecoderPool::new(4);
        let audio = make_layer("aud1", "", "audio", 2);
        let snap = make_snapshot(vec![audio], false);

        // Shader unavailable -> honest WebView2 fallback.
        let (_, st_off) = pool.sync_snapshot_with_visualizer(&snap, 2, 1024, None, false, false);
        assert!(st_off.requires_webview2_overlay);
        assert_eq!(st_off.active_audio_layers, 0);
        assert!(st_off.fallback_reason.is_some());

        // Shader ready -> native visualizer pass handles audio without forcing WebView2.
        let (_, st_on) = pool.sync_snapshot_with_visualizer(&snap, 2, 1024, None, false, true);
        assert!(!st_on.requires_webview2_overlay);
        assert_eq!(st_on.active_audio_layers, 1);
        assert!(st_on.fallback_reason.is_none());

        // Text and camera still force WebView2 overlay even when visualizer shader is ready.
        let text = make_layer("txt1", "text://1", "text", 3);
        let (_, st_txt) = pool.sync_snapshot_with_visualizer(
            &make_snapshot(vec![make_layer("aud2", "", "audio", 2), text], false),
            2,
            1024,
            None,
            false,
            true,
        );
        assert!(st_txt.requires_webview2_overlay);
        assert_eq!(st_txt.active_audio_layers, 1);
        assert_eq!(st_txt.active_text_layers, 0);
        assert!(st_txt.fallback_reason.is_some());
    }

    #[test]
    fn text_overlay_contract_honestly_gates_native_directwrite_support() {
        let mut pool = SourceDecoderPool::new(4);
        let text = make_layer("txt1", "text://1", "text", 3);
        let snap = make_snapshot(vec![text], false);

        let mut specs = HashMap::new();
        specs.insert(
            "txt1".to_string(),
            NativeTextOverlaySpec {
                layer_id: "txt1".to_string(),
                text: "VJexa مرحبا".to_string(),
                ..NativeTextOverlaySpec::default()
            },
        );

        // Runtime unavailable (e.g. default CI or COM failure) -> always WebView2 fallback.
        let (_, st_unavail) = pool.sync_snapshot_with_capabilities(
            &snap,
            2,
            1024,
            None,
            false,
            true,
            false,
            Some(&specs),
        );
        assert!(st_unavail.requires_webview2_overlay);
        assert_eq!(st_unavail.active_text_layers, 0);
        assert!(st_unavail.fallback_reason.is_some());

        // Missing spec -> always WebView2 fallback even if rasterizer reports ready.
        let (_, st_missing_spec) = pool.sync_snapshot_with_capabilities(
            &snap,
            2,
            1024,
            None,
            false,
            true,
            true,
            None,
        );
        assert!(st_missing_spec.requires_webview2_overlay);
        assert_eq!(st_missing_spec.active_text_layers, 0);

        // With spec present, outcome matches compiled DirectWrite feature honestly.
        let (_, st_with_spec) = pool.sync_snapshot_with_capabilities(
            &snap,
            2,
            1024,
            None,
            false,
            true,
            true,
            Some(&specs),
        );
        let expect_native = cfg!(all(windows, feature = "native-directwrite"));
        assert_eq!(!st_with_spec.requires_webview2_overlay, expect_native);
        assert_eq!(st_with_spec.active_text_layers, usize::from(expect_native));
    }

    #[test]
    fn hw_mf_skips_duplicate_ffmpeg_worker_and_falls_back_on_failure() {
        let mut pool = SourceDecoderPool::for_gpu(GpuClass::DedicatedNvidia);
        assert_eq!(pool.max_decoders(), 8);
        pool.reconfigure_for_gpu(GpuClass::Software);
        assert_eq!(pool.max_decoders(), 2);

        pool.set_hw_mf_enabled(true);
        let snap = make_snapshot(
            vec![make_layer("v1", "C:\\clips\\demo.mp4", "video", 1)],
            false,
        );
        let (bindings, st) = pool.sync_snapshot(&snap, 2, 1024, None, true);
        assert_eq!(pool.active_decoder_count(), 0);
        assert_eq!(bindings.len(), 1);
        assert!(bindings[0].hw_mf_requested);
        assert!(bindings[0].frame_queue.is_none());
        assert_eq!(st.active_video_layers, 1);

        // Once MF reports a failure for this path, next sync spawns FFmpeg fallback worker.
        assert!(pool.mark_hw_failed("C:\\clips\\demo.mp4"));
        let (fallback_bindings, _) = pool.sync_snapshot(&snap, 2, 1024, None, true);
        assert_eq!(pool.active_decoder_count(), 1);
        assert_eq!(fallback_bindings.len(), 1);
        assert!(!fallback_bindings[0].hw_mf_requested);
        assert!(fallback_bindings[0].frame_queue.is_some());

        // Clearing failures (e.g. device-lost reset) returns eligibility to d3d11va-mf.
        pool.clear_hw_failed();
        let (re_bindings, re_st) = pool.sync_snapshot(&snap, 2, 1024, None, true);
        assert_eq!(pool.active_decoder_count(), 0);
        assert_eq!(re_st.evicted_decoders, 1);
        assert!(re_bindings[0].hw_mf_requested);
    }
}

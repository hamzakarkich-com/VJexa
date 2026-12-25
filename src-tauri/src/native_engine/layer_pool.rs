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

use super::d3d11_backend::LayerRenderParams;
use super::d3d11_renderer::blend_mode_shader_id;
use super::decoder::{DecoderCommand, DecoderWorker};
use super::queue::DecodedFrameQueue;
use super::GpuClass;
use crate::playback::{EngineSnapshot, NativeLayerState};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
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
    ref_layer_ids: HashSet<String>,
}

/// Runtime multi-layer binding passed into a future multi-layer D3D11 compositor loop.
pub struct NativeLayerBinding {
    pub layer_id: String,
    pub source_key: String,
    pub path: String,
    pub z_index: i32,
    pub playing: bool,
    pub loop_enabled: bool,
    pub params: LayerRenderParams,
    pub frame_queue: Arc<DecodedFrameQueue>,
}

/// Serializable summary of a single pooled native video layer.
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
    layer_ids: HashSet<String>,
}

/// Bounded pool of deduplicated `DecoderWorker`s shared by active native video layers.
pub struct SourceDecoderPool {
    slots: HashMap<String, SourceSlot>,
    max_decoders: usize,
    last_status: MultiLayerPoolStatus,
}

impl SourceDecoderPool {
    pub fn new(max_decoders: usize) -> Self {
        let clamped = max_decoders.clamp(1, 16);
        Self {
            slots: HashMap::new(),
            max_decoders: clamped,
            last_status: MultiLayerPoolStatus {
                max_decoders: clamped,
                ..MultiLayerPoolStatus::default()
            },
        }
    }

    pub fn for_gpu(gpu_class: GpuClass) -> Self {
        Self::new(max_decoders_for_gpu(gpu_class))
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

    /// Reconciles active decoders with `snap`, reusing decoders for duplicate paths,
    /// shutting down unreferenced decoders, and enforcing `self.max_decoders`.
    pub fn sync_snapshot(
        &mut self,
        snap: &EngineSnapshot,
        max_frames_per_decoder: usize,
        max_bytes_per_decoder: usize,
        app_managed_dir: Option<&PathBuf>,
        prefer_hw: bool,
    ) -> (Vec<NativeLayerBinding>, MultiLayerPoolStatus) {
        let mut enabled_layers: Vec<&NativeLayerState> =
            snap.layers.iter().filter(|l| l.enabled).collect();
        enabled_layers.sort_by(|a, b| a.z_index.cmp(&b.z_index).then_with(|| a.id.cmp(&b.id)));

        let mut requires_webview2_overlay = false;
        let mut fallback_reason: Option<String> = None;
        let mut video_layers: Vec<&NativeLayerState> = Vec::new();
        let mut desired: HashMap<String, DesiredSourceMeta> = HashMap::new();

        for layer in enabled_layers {
            if layer.media_type == "camera"
                || layer.media_type == "text"
                || layer.media_type == "audio"
                || layer.media_type == "image"
            {
                requires_webview2_overlay = true;
                if fallback_reason.is_none() {
                    fallback_reason = Some(format!(
                        "Layer '{}' ({}) requires WebView2 overlay compositing.",
                        layer.name, layer.media_type
                    ));
                }
                continue;
            }
            if layer.media_type != "video" || layer.path.trim().is_empty() {
                continue;
            }

            let key = normalize_source_key(&layer.path);
            let meta = desired.entry(key).or_insert_with(|| DesiredSourceMeta {
                path: layer.path.clone(),
                any_playing: false,
                any_loop: false,
                highest_z: layer.z_index,
                layer_ids: HashSet::new(),
            });
            meta.any_playing = meta.any_playing || layer.playing;
            meta.any_loop = meta.any_loop || layer.loop_enabled;
            if layer.z_index > meta.highest_z {
                meta.highest_z = layer.z_index;
            }
            meta.layer_ids.insert(layer.id.clone());
            video_layers.push(layer);
        }

        // Evict decoders whose source path is no longer referenced by any active video layer.
        let mut evicted_decoders = 0usize;
        let stale_keys: Vec<String> = self
            .slots
            .keys()
            .filter(|k| !desired.contains_key(*k))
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
            let should_play = meta.any_playing && !snap.blackout;
            if let Some(slot) = self.slots.get_mut(key) {
                slot.ref_layer_ids = meta.layer_ids.clone();
                if slot.loop_enabled != meta.any_loop {
                    slot.loop_enabled = meta.any_loop;
                    let _ = slot.worker.send(DecoderCommand::SetLoop {
                        enabled: meta.any_loop,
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
                start_ms: 0,
            });
            self.slots.insert(
                key,
                SourceSlot {
                    path: meta.path.clone(),
                    worker,
                    playing: should_play,
                    loop_enabled: meta.any_loop,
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
            let Some(slot) = self.slots.get(&key) else {
                continue;
            };
            let eff_opacity =
                ((layer.opacity / 100.0) * master_op * layer.fade_factor).clamp(0.0, 1.0);
            let shared_source = slot.ref_layer_ids.len() > 1;
            let effective_playing = layer.playing && !snap.blackout;

            bindings.push(NativeLayerBinding {
                layer_id: layer.id.clone(),
                source_key: key,
                path: layer.path.clone(),
                z_index: layer.z_index,
                playing: effective_playing,
                loop_enabled: layer.loop_enabled,
                params: LayerRenderParams {
                    opacity: eff_opacity,
                    cover,
                    blend_mode: blend_mode_shader_id(&layer.blend_mode),
                    ..LayerRenderParams::default()
                },
                frame_queue: slot.worker.frame_queue(),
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
        let active_decoders = self.slots.len();
        let deduplicated_layers = active_video_layers.saturating_sub(active_decoders);

        let status = MultiLayerPoolStatus {
            max_decoders: self.max_decoders,
            active_decoders,
            active_video_layers,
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

    /// Cleanly terminates all pooled FFmpeg decoder threads and releases queued memory.
    pub fn shutdown_all(&mut self) -> usize {
        let count = self.slots.len();
        for (_, mut slot) in self.slots.drain() {
            slot.worker.shutdown();
        }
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
        }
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
        assert!(Arc::ptr_eq(&bindings[0].frame_queue, &bindings[1].frame_queue));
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
}

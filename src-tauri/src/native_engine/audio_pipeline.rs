//! Pure-Rust Audio -> FFT -> Visualizer pipeline seam and native text overlay spec.
//!
//! Connects the existing lock-free/bounded `AudioRingBuffer` (`audio_engine.rs`),
//! zero-allocation radix-2 Cooley-Tukey `RealtimeFftAnalyzer` (`fft.rs`), and
//! GPU-instanced `build_visualizer_draw_batch` (`visualizer_native.rs`) behind a
//! clean `AudioFrameSource` trait so future `cpal`/WASAPI capture backends can
//! plug in without altering the D3D11 presenter or WebView2 audio playback.
//!
//! Zero external dependencies beyond `std` and `serde`.

use super::audio_engine::{compute_effective_volume, AudioRingBuffer, LayerAudioState, MasterAudioState};
use super::fft::{BeatAnalysis, RealtimeFftAnalyzer};
use super::visualizer_native::{
    build_visualizer_draw_batch, VisualizerConfig, VisualizerDrawBatch, VisualizerSyncFrame,
};
use serde::{Deserialize, Serialize};

/// Pull seam for future native audio backends (WASAPI loopback, `cpal`, decoded PCM).
pub trait AudioFrameSource {
    /// Pulls up to `out_interleaved.len()` interleaved stereo `f32` samples (`[L, R, L, R, ...]`).
    /// Returns the number of stereo frames written (underruns are zero-padded by caller).
    fn read_stereo_frames(&mut self, out_interleaved: &mut [f32]) -> usize;

    /// Sample rate in Hz of the produced stream.
    fn sample_rate_hz(&self) -> u32;
}

/// Default `AudioFrameSource` backed by the bounded `AudioRingBuffer`.
pub struct RingBufferAudioSource {
    buffer: AudioRingBuffer,
    sample_rate_hz: u32,
}

impl RingBufferAudioSource {
    pub fn new(capacity_frames: usize, sample_rate_hz: u32) -> Self {
        Self {
            buffer: AudioRingBuffer::new(capacity_frames),
            sample_rate_hz: sample_rate_hz.max(8_000),
        }
    }

    /// Pushes interleaved stereo PCM frames into the underlying ring buffer.
    pub fn push_interleaved(&mut self, interleaved_stereo: &[f32]) -> usize {
        self.buffer.push_interleaved(interleaved_stereo)
    }

    pub fn available_frames(&self) -> usize {
        self.buffer.available_read_frames()
    }

    pub fn clear(&mut self) {
        self.buffer.clear();
    }
}

impl AudioFrameSource for RingBufferAudioSource {
    fn read_stereo_frames(&mut self, out_interleaved: &mut [f32]) -> usize {
        let frames_requested = out_interleaved.len() / 2;
        if frames_requested == 0 {
            return 0;
        }
        let target = &mut out_interleaved[..frames_requested * 2];
        let _underrun = self.buffer.pop_interleaved_padded(target);
        frames_requested
    }

    fn sample_rate_hz(&self) -> u32 {
        self.sample_rate_hz
    }
}

/// Steady-state zero-allocation bridge: stereo PCM -> ring buffer -> mono downmix
/// -> radix-2 FFT + beat onset -> `VisualizerSyncFrame` -> `VisualizerDrawBatch`.
pub struct NativeAudioVisualizerPipeline {
    fft: RealtimeFftAnalyzer,
    stereo_scratch: Vec<f32>,
    mono_scratch: Vec<f32>,
    frame: VisualizerSyncFrame,
    last_beat: BeatAnalysis,
}

impl NativeAudioVisualizerPipeline {
    pub fn new(sample_rate_hz: u32, fft_size: usize) -> Self {
        let safe_sr = sample_rate_hz.max(8_000);
        let safe_fft = fft_size.next_power_of_two().clamp(128, 4096);
        let fft = RealtimeFftAnalyzer::new(safe_sr, safe_fft);
        let frame = fft.allocate_output_frame();
        Self {
            fft,
            stereo_scratch: vec![0.0_f32; safe_fft * 2],
            mono_scratch: vec![0.0_f32; safe_fft],
            frame,
            last_beat: BeatAnalysis::default(),
        }
    }

    /// Reads one FFT window from `source`, applies gain/mute matching WebView2 math,
    /// updates the cached `VisualizerSyncFrame`, and returns beat onset metrics.
    /// Performs zero heap allocations during steady-state execution.
    pub fn tick(
        &mut self,
        source: &mut impl AudioFrameSource,
        layer_audio: &LayerAudioState,
        master_audio: &MasterAudioState,
    ) -> BeatAnalysis {
        let gain = compute_effective_volume(layer_audio, master_audio);
        let n = self.mono_scratch.len();
        let stereo_len = n * 2;
        if self.stereo_scratch.len() < stereo_len {
            self.stereo_scratch.resize(stereo_len, 0.0);
        }
        let read_frames = source
            .read_stereo_frames(&mut self.stereo_scratch[..stereo_len])
            .min(n);

        for i in 0..read_frames {
            let l = self.stereo_scratch[i * 2];
            let r = self.stereo_scratch[i * 2 + 1];
            let mono = 0.5 * (if l.is_finite() { l } else { 0.0 }
                + if r.is_finite() { r } else { 0.0 });
            self.mono_scratch[i] = (mono * gain).clamp(-1.0, 1.0);
        }
        for i in read_frames..n {
            self.mono_scratch[i] = 0.0;
        }

        let beat = self.fft.process_into(&self.mono_scratch[..n], &mut self.frame);
        self.last_beat = beat;
        beat
    }

    pub fn current_frame(&self) -> &VisualizerSyncFrame {
        &self.frame
    }

    pub fn last_beat(&self) -> BeatAnalysis {
        self.last_beat
    }

    /// Produces GPU-ready `VisualizerQuadInstance` draw batches directly from the
    /// latest analyzed FFT frame without allocating intermediate frames.
    pub fn build_draw_batch(
        &self,
        viewport_w: u32,
        viewport_h: u32,
        config: &VisualizerConfig,
    ) -> VisualizerDrawBatch {
        build_visualizer_draw_batch(viewport_w, viewport_h, config, &self.frame)
    }
}

/// Declarative text overlay specification for future native DirectWrite/Direct2D
/// rendering on Windows. Intentionally holds no raw COM/DirectWrite pointers yet;
/// text layers continue routing safely to WebView2 (`requires_webview2_overlay = true`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTextOverlaySpec {
    pub layer_id: String,
    pub text: String,
    pub font_family: String,
    pub font_size_px: f32,
    pub color_rgba: [f32; 4],
    pub bg_color_rgba: [f32; 4],
    pub align: String,
    pub position: String,
    pub offset_x: f32,
    pub offset_y: f32,
    pub opacity: f32,
}

impl Default for NativeTextOverlaySpec {
    fn default() -> Self {
        Self {
            layer_id: String::new(),
            text: String::new(),
            font_family: "Segoe UI".to_string(),
            font_size_px: 72.0,
            color_rgba: [1.0, 1.0, 1.0, 1.0],
            bg_color_rgba: [0.0, 0.0, 0.0, 0.0],
            align: "center".to_string(),
            position: "bottom".to_string(),
            offset_x: 0.0,
            offset_y: 0.0,
            opacity: 1.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    #[test]
    fn stereo_pcm_flows_through_ring_buffer_fft_to_visualizer_instances() {
        const SR: u32 = 48_000;
        const FFT_SIZE: usize = 512;

        let mut source = RingBufferAudioSource::new(FFT_SIZE * 2, SR);
        let mut interleaved = vec![0.0_f32; FFT_SIZE * 2];
        // Generate a clean 93.75 Hz bass tone (exact bin = 1 at 48kHz/512)
        let freq = 93.75_f32;
        for i in 0..FFT_SIZE {
            let s = (TAU * freq * (i as f32) / (SR as f32)).sin() * 0.85;
            interleaved[i * 2] = s;
            interleaved[i * 2 + 1] = s;
        }
        source.push_interleaved(&interleaved);

        let mut pipeline = NativeAudioVisualizerPipeline::new(SR, FFT_SIZE);
        let layer_audio = LayerAudioState {
            media_type: "audio".to_string(),
            enabled: true,
            volume: 100.0,
            mute: false,
            fade_factor: 1.0,
        };
        let master_audio = MasterAudioState {
            volume: 100.0,
            mute: false,
            blackout: false,
        };

        let beat = pipeline.tick(&mut source, &layer_audio, &master_audio);
        assert!(beat.spectral_flux.is_finite());
        assert!(pipeline.current_frame().bass > 0.05);

        let cfg = VisualizerConfig::default();
        let batch = pipeline.build_draw_batch(1920, 1080, &cfg);
        let instances = batch.all_instances();
        assert!(!instances.is_empty());
        for inst in &instances {
            assert!(inst.center_ndc.iter().all(|v| v.is_finite()));
            assert!(inst.half_size_ndc.iter().all(|v| v.is_finite() && *v > 0.0));
            assert!(inst.rotation_rad.is_finite());
            assert!(inst.color_rgba.iter().all(|v| v.is_finite()));
        }
    }

    #[test]
    fn muted_master_zeroes_fft_energy_safely() {
        let mut source = RingBufferAudioSource::new(512, 48_000);
        let interleaved = vec![0.75_f32; 512];
        source.push_interleaved(&interleaved);
        let mut pipeline = NativeAudioVisualizerPipeline::new(48_000, 256);
        let layer_audio = LayerAudioState {
            media_type: "audio".to_string(),
            enabled: true,
            volume: 100.0,
            mute: false,
            fade_factor: 1.0,
        };
        let master_muted = MasterAudioState {
            volume: 100.0,
            mute: true,
            blackout: false,
        };
        let beat = pipeline.tick(&mut source, &layer_audio, &master_muted);
        assert!(beat.spectral_flux.abs() < 1e-6);
        assert!(pipeline.current_frame().bass.abs() < 1e-6);
    }
}

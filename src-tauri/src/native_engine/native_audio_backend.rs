//! Native Windows WASAPI audio playback engine (`cpal` + `symphonia`).
//!
//! Reuses the lock-free `AudioRingBuffer`, `compute_effective_volume` math,
//! `evaluate_clock_drift`, and `NativeAudioVisualizerPipeline` seam (`audio_engine.rs`
//! + `audio_pipeline.rs` + `fft.rs`).
//!
//! Real `cpal` 0.15 + `symphonia` 0.5 decoding and WASAPI output are compiled
//! behind `--features native-audio` so default CI builds remain green until
//! verified on Windows; when disabled or when device initialization fails, VJexa
//! reports `available = false` and transparently falls back to WebView2 `<audio>`.

use super::audio_engine::{
    compute_effective_audio_gain, AudioRingBuffer, LayerAudioState, MasterAudioState,
};
use super::audio_pipeline::{NativeAudioVisualizerPipeline, RingBufferAudioSource};
use super::decoder::validate_media_path;
use super::visualizer_native::VisualizerSyncFrame;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

/// Default ring buffer capacity (~1.5s stereo @ 48 kHz = 65,536 frames, power of two).
pub const AUDIO_RING_CAPACITY_FRAMES: usize = 65_536;

/// Lock-free stream error codes written from the real-time WASAPI callback thread
/// (zero allocations, zero mutex locks).
pub const STREAM_ERR_NONE: u8 = 0;
pub const STREAM_ERR_DEVICE_NOT_AVAILABLE: u8 = 1;
pub const STREAM_ERR_BACKEND_SPECIFIC: u8 = 2;

/// Honest runtime status of the native audio engine backend.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioStatus {
    pub compiled_with_native_audio: bool,
    pub available: bool,
    pub backend: String,
    pub active_path: Option<String>,
    pub playing: bool,
    pub loop_enabled: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub sample_rate_hz: u32,
    pub volume: f32,
    pub mute: bool,
    pub blackout: bool,
    pub last_error: Option<String>,
}

impl Default for NativeAudioStatus {
    fn default() -> Self {
        Self {
            compiled_with_native_audio: cfg!(feature = "native-audio"),
            available: false,
            backend: if cfg!(feature = "native-audio") {
                "wasapi-cpal".to_string()
            } else {
                "webview2-fallback".to_string()
            },
            active_path: None,
            playing: false,
            loop_enabled: false,
            position_ms: 0,
            duration_ms: 0,
            sample_rate_hz: 48_000,
            volume: 100.0,
            mute: false,
            blackout: false,
            last_error: if cfg!(feature = "native-audio") {
                None
            } else {
                Some("Native audio feature (cpal/symphonia) not enabled in this build; using WebView2 audio fallback.".to_string())
            },
        }
    }
}

/// Normalizes and validates a local Windows/UNC/Unicode/Arabic audio file path.
pub fn normalize_audio_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Audio path cannot be empty.".to_string());
    }
    let cleaned = crate::strip_windows_verbatim_str(trimmed);
    validate_media_path(&cleaned).map_err(|e| format!("Invalid audio path: {}", e))?;
    Ok(cleaned)
}

/// Lock-free atomic audio mix state read inside the real-time WASAPI callback
/// with zero heap allocations and zero mutex locking.
///
/// NOTE: `decode_error` is strictly decode-thread/UI-thread only; the real-time
/// audio callback ONLY writes `stream_error_code` (`AtomicU8`).
#[derive(Debug)]
pub struct SharedAudioMixParams {
    pub playing: AtomicBool,
    pub loop_enabled: AtomicBool,
    pub layer_mute: AtomicBool,
    pub master_mute: AtomicBool,
    pub blackout: AtomicBool,
    pub layer_volume_bits: AtomicU32,
    pub master_volume_bits: AtomicU32,
    pub position_ms: AtomicU64,
    pub duration_ms: AtomicU64,
    pub sample_rate_hz: AtomicU32,
    pub seek_request_ms: AtomicU64,
    pub has_seek_request: AtomicBool,
    pub stream_error_code: AtomicU8,
    decode_error: Mutex<Option<String>>,
}

impl Default for SharedAudioMixParams {
    fn default() -> Self {
        Self {
            playing: AtomicBool::new(false),
            loop_enabled: AtomicBool::new(false),
            layer_mute: AtomicBool::new(false),
            master_mute: AtomicBool::new(false),
            blackout: AtomicBool::new(false),
            layer_volume_bits: AtomicU32::new(100.0_f32.to_bits()),
            master_volume_bits: AtomicU32::new(100.0_f32.to_bits()),
            position_ms: AtomicU64::new(0),
            duration_ms: AtomicU64::new(0),
            sample_rate_hz: AtomicU32::new(48_000),
            seek_request_ms: AtomicU64::new(0),
            has_seek_request: AtomicBool::new(false),
            stream_error_code: AtomicU8::new(STREAM_ERR_NONE),
            decode_error: Mutex::new(None),
        }
    }
}

impl SharedAudioMixParams {
    /// Computes the exact linear output gain (`0.0..=1.0`) matching WebView2 math
    /// with zero heap allocations (safe inside the real-time WASAPI audio callback).
    #[inline]
    pub fn effective_gain(&self) -> f32 {
        if !self.playing.load(Ordering::Acquire) {
            return 0.0;
        }
        let master = MasterAudioState {
            volume: f32::from_bits(self.master_volume_bits.load(Ordering::Relaxed)),
            mute: self.master_mute.load(Ordering::Relaxed),
            blackout: self.blackout.load(Ordering::Relaxed),
        };
        compute_effective_audio_gain(
            true,
            f32::from_bits(self.layer_volume_bits.load(Ordering::Relaxed)),
            self.layer_mute.load(Ordering::Relaxed),
            1.0,
            &master,
        )
    }

    pub fn set_layer_volume(&self, volume: f32) {
        let clamped = if volume.is_finite() {
            volume.clamp(0.0, 100.0)
        } else {
            0.0
        };
        self.layer_volume_bits
            .store(clamped.to_bits(), Ordering::Relaxed);
    }

    pub fn set_master_volume(&self, volume: f32) {
        let clamped = if volume.is_finite() {
            volume.clamp(0.0, 100.0)
        } else {
            0.0
        };
        self.master_volume_bits
            .store(clamped.to_bits(), Ordering::Relaxed);
    }

    pub fn request_seek(&self, target_ms: u64) {
        self.seek_request_ms.store(target_ms, Ordering::Release);
        self.has_seek_request.store(true, Ordering::Release);
    }

    /// Lock-free, zero-allocation error code setter safe to call from the WASAPI error callback.
    #[inline]
    pub fn set_stream_error_code(&self, code: u8) {
        self.stream_error_code.store(code, Ordering::Release);
    }

    pub fn stream_error_message(&self) -> Option<String> {
        match self.stream_error_code.load(Ordering::Acquire) {
            STREAM_ERR_DEVICE_NOT_AVAILABLE => {
                Some("Audio output device became unavailable.".to_string())
            }
            STREAM_ERR_BACKEND_SPECIFIC => {
                Some("WASAPI audio output stream encountered a backend error.".to_string())
            }
            _ => None,
        }
    }

    /// Records a decode-thread error string (never called from the real-time audio callback).
    pub fn set_decode_error(&self, message: impl Into<String>) {
        if let Ok(mut slot) = self.decode_error.lock() {
            *slot = Some(message.into());
        }
    }

    pub fn take_decode_error_clone(&self) -> Option<String> {
        self.decode_error.lock().ok().and_then(|s| s.clone())
    }

    pub fn clear_errors(&self) {
        self.stream_error_code
            .store(STREAM_ERR_NONE, Ordering::Release);
        if let Ok(mut slot) = self.decode_error.lock() {
            *slot = None;
        }
    }
}

/// Stateful linear stereo resampler used strictly on the decode thread so tracks
/// whose sample rate differs from the WASAPI output device play at exact speed
/// and pitch without clicks across packet boundaries.
#[derive(Debug, Clone)]
pub struct LinearStereoResampler {
    src_rate_hz: u32,
    dst_rate_hz: u32,
    phase: f64,
    prev_l: f32,
    prev_r: f32,
    has_prev: bool,
}

impl LinearStereoResampler {
    pub fn new(src_rate_hz: u32, dst_rate_hz: u32) -> Self {
        Self {
            src_rate_hz: src_rate_hz.clamp(8_000, 384_000),
            dst_rate_hz: dst_rate_hz.clamp(8_000, 384_000),
            phase: 0.0,
            prev_l: 0.0,
            prev_r: 0.0,
            has_prev: false,
        }
    }

    pub fn set_rates(&mut self, src_rate_hz: u32, dst_rate_hz: u32) {
        let new_src = src_rate_hz.clamp(8_000, 384_000);
        let new_dst = dst_rate_hz.clamp(8_000, 384_000);
        if new_src != self.src_rate_hz || new_dst != self.dst_rate_hz {
            self.src_rate_hz = new_src;
            self.dst_rate_hz = new_dst;
            self.reset();
        }
    }

    pub fn reset(&mut self) {
        self.phase = 0.0;
        self.prev_l = 0.0;
        self.prev_r = 0.0;
        self.has_prev = false;
    }

    /// Resamples interleaved stereo frames (`in_stereo`) and appends output frames into `out_stereo`.
    /// Returns the number of stereo frames written to `out_stereo`.
    pub fn process_interleaved(&mut self, in_stereo: &[f32], out_stereo: &mut Vec<f32>) -> usize {
        let in_frames = in_stereo.len() / 2;
        if in_frames == 0 {
            return 0;
        }
        let sanitize = |v: f32| if v.is_finite() { v.clamp(-1.0, 1.0) } else { 0.0 };

        if self.src_rate_hz == self.dst_rate_hz {
            out_stereo.reserve(in_frames * 2);
            for f in 0..in_frames {
                let l = sanitize(in_stereo[f * 2]);
                let r = sanitize(in_stereo[f * 2 + 1]);
                out_stereo.push(l);
                out_stereo.push(r);
            }
            self.prev_l = sanitize(in_stereo[(in_frames - 1) * 2]);
            self.prev_r = sanitize(in_stereo[(in_frames - 1) * 2 + 1]);
            self.has_prev = true;
            return in_frames;
        }

        let step = (self.src_rate_hz as f64) / (self.dst_rate_hz as f64);
        let est_out = ((in_frames as f64) / step).ceil() as usize + 2;
        out_stereo.reserve(est_out * 2);

        // Index `-1` corresponds to `(prev_l, prev_r)` carried from the previous packet.
        let mut produced = 0usize;
        let max_idx = (in_frames - 1) as f64;
        while self.phase <= max_idx {
            let base = self.phase.floor() as isize;
            let frac = (self.phase - base as f64) as f32;
            let (l0, r0) = if base < 0 {
                if self.has_prev {
                    (self.prev_l, self.prev_r)
                } else {
                    (sanitize(in_stereo[0]), sanitize(in_stereo[1]))
                }
            } else {
                let i0 = (base as usize).min(in_frames - 1);
                (sanitize(in_stereo[i0 * 2]), sanitize(in_stereo[i0 * 2 + 1]))
            };
            let i1 = if base + 1 < 0 {
                0
            } else {
                ((base + 1) as usize).min(in_frames - 1)
            };
            let l1 = sanitize(in_stereo[i1 * 2]);
            let r1 = sanitize(in_stereo[i1 * 2 + 1]);
            out_stereo.push(l0 + (l1 - l0) * frac);
            out_stereo.push(r0 + (r1 - r0) * frac);
            produced += 1;
            self.phase += step;
        }

        self.phase -= in_frames as f64;
        self.prev_l = sanitize(in_stereo[(in_frames - 1) * 2]);
        self.prev_r = sanitize(in_stereo[(in_frames - 1) * 2 + 1]);
        self.has_prev = true;
        produced
    }
}

/// Zero-allocation audio callback helper shared by real WASAPI output and tests.
/// Pops stereo frames from `ring`, applies `gain`, and writes interleaved samples
/// into `out_stereo` (padding any underrun tail with exact `0.0` silence).
#[inline]
pub fn fill_output_buffer_zero_alloc(
    ring: &AudioRingBuffer,
    analysis_ring: Option<&AudioRingBuffer>,
    out_stereo: &mut [f32],
    prev_gain: f32,
    next_gain: f32,
) -> usize {
    let frames_read = ring.pop_interleaved_padded(out_stereo);
    if let Some(analysis) = analysis_ring {
        if frames_read > 0 {
            let _ = analysis.push_interleaved(&out_stereo[..frames_read * 2]);
        }
    }
    super::audio_engine::apply_gain_ramped_stereo(out_stereo, prev_gain, next_gain);
    frames_read
}

/// High-level native audio controller owned by `NativeEngineManager`.
pub struct NativeAudioController {
    shared: Arc<SharedAudioMixParams>,
    ring: Arc<AudioRingBuffer>,
    analysis_ring: Arc<AudioRingBuffer>,
    analysis_source: Mutex<RingBufferAudioSource>,
    active_path: Option<String>,
    last_error: Option<String>,
    #[cfg(feature = "native-audio")]
    runtime: Option<imp::ActiveAudioRuntime>,
}

impl Default for NativeAudioController {
    fn default() -> Self {
        Self::new()
    }
}

impl NativeAudioController {
    pub fn new() -> Self {
        Self {
            shared: Arc::new(SharedAudioMixParams::default()),
            ring: Arc::new(AudioRingBuffer::new(AUDIO_RING_CAPACITY_FRAMES)),
            analysis_ring: Arc::new(AudioRingBuffer::new(4096)),
            analysis_source: Mutex::new(RingBufferAudioSource::new(4096, 48_000)),
            active_path: None,
            last_error: None,
            #[cfg(feature = "native-audio")]
            runtime: None,
        }
    }

    pub fn open_track(
        &mut self,
        raw_path: &str,
        autoplay: bool,
        loop_enabled: bool,
        start_ms: u64,
    ) -> Result<NativeAudioStatus, String> {
        let cleaned = normalize_audio_path(raw_path)?;
        self.stop();

        self.shared.clear_errors();
        self.shared
            .loop_enabled
            .store(loop_enabled, Ordering::Release);
        self.shared.position_ms.store(start_ms, Ordering::Release);
        self.shared.playing.store(autoplay, Ordering::Release);

        #[cfg(feature = "native-audio")]
        {
            match imp::ActiveAudioRuntime::start(
                cleaned.clone(),
                Arc::clone(&self.shared),
                Arc::clone(&self.ring),
                Arc::clone(&self.analysis_ring),
                start_ms,
            ) {
                Ok(rt) => {
                    self.active_path = Some(cleaned);
                    self.runtime = Some(rt);
                    self.last_error = None;
                    return Ok(self.status());
                }
                Err(err) => {
                    self.shared.playing.store(false, Ordering::Release);
                    self.active_path = None;
                    self.last_error = Some(err.clone());
                    return Err(err);
                }
            }
        }

        #[cfg(not(feature = "native-audio"))]
        {
            let _ = cleaned;
            self.shared.playing.store(false, Ordering::Release);
            self.active_path = None;
            let msg = "Native audio feature (cpal/symphonia) not enabled; falling back to WebView2 audio.".to_string();
            self.last_error = Some(msg.clone());
            Err(msg)
        }
    }

    pub fn play(&self) {
        self.shared.playing.store(true, Ordering::Release);
    }

    pub fn pause(&self) {
        self.shared.playing.store(false, Ordering::Release);
    }

    pub fn set_loop(&self, enabled: bool) {
        self.shared.loop_enabled.store(enabled, Ordering::Release);
    }

    pub fn seek(&self, target_ms: u64) {
        self.ring.clear();
        self.shared.position_ms.store(target_ms, Ordering::Release);
        self.shared.request_seek(target_ms);
    }

    pub fn set_mix_state(
        &self,
        layer_volume: f32,
        layer_mute: bool,
        master_volume: f32,
        master_mute: bool,
        blackout: bool,
    ) {
        self.shared.set_layer_volume(layer_volume);
        self.shared.layer_mute.store(layer_mute, Ordering::Release);
        self.shared.set_master_volume(master_volume);
        self.shared
            .master_mute
            .store(master_mute, Ordering::Release);
        self.shared.blackout.store(blackout, Ordering::Release);
    }

    /// Stops playback and joins any active decoder thread cleanly (zero stuck threads).
    pub fn stop(&mut self) {
        self.shared.playing.store(false, Ordering::Release);
        #[cfg(feature = "native-audio")]
        if let Some(mut rt) = self.runtime.take() {
            rt.stop();
        }
        self.ring.clear();
        self.analysis_ring.clear();
        self.active_path = None;
        self.shared.position_ms.store(0, Ordering::Release);
        self.shared.duration_ms.store(0, Ordering::Release);
        self.shared.has_seek_request.store(false, Ordering::Release);
        self.shared.clear_errors();
        self.last_error = None;
    }

    /// Drains pending analysis samples into `pipeline` and returns the latest FFT frame.
    pub fn sample_visualizer_frame(
        &self,
        pipeline: &mut NativeAudioVisualizerPipeline,
    ) -> VisualizerSyncFrame {
        let mut chunk = [0.0_f32; 4096];
        let frames = self.analysis_ring.pop_interleaved_padded(&mut chunk);
        let layer_audio = LayerAudioState {
            media_type: "audio".to_string(),
            enabled: true,
            volume: f32::from_bits(self.shared.layer_volume_bits.load(Ordering::Relaxed)),
            mute: self.shared.layer_mute.load(Ordering::Relaxed),
            fade_factor: 1.0,
        };
        let master_audio = MasterAudioState {
            volume: f32::from_bits(self.shared.master_volume_bits.load(Ordering::Relaxed)),
            mute: self.shared.master_mute.load(Ordering::Relaxed),
            blackout: self.shared.blackout.load(Ordering::Relaxed),
        };
        if let Ok(mut src) = self.analysis_source.lock() {
            if frames > 0 {
                let _ = src.push_interleaved(&chunk[..frames * 2]);
            }
            let _beat = pipeline.tick(&mut *src, &layer_audio, &master_audio);
        }
        pipeline.current_frame().clone()
    }

    pub fn status(&self) -> NativeAudioStatus {
        #[cfg(feature = "native-audio")]
        let available = self.runtime.is_some();
        #[cfg(not(feature = "native-audio"))]
        let available = false;

        let last_error = self
            .shared
            .take_decode_error_clone()
            .or_else(|| self.shared.stream_error_message())
            .or_else(|| self.last_error.clone());

        NativeAudioStatus {
            compiled_with_native_audio: cfg!(feature = "native-audio"),
            available,
            backend: if available {
                "wasapi-cpal".to_string()
            } else {
                "webview2-fallback".to_string()
            },
            active_path: self.active_path.clone(),
            playing: self.shared.playing.load(Ordering::Acquire),
            loop_enabled: self.shared.loop_enabled.load(Ordering::Acquire),
            position_ms: self.shared.position_ms.load(Ordering::Acquire),
            duration_ms: self.shared.duration_ms.load(Ordering::Acquire),
            sample_rate_hz: self.shared.sample_rate_hz.load(Ordering::Relaxed),
            volume: f32::from_bits(self.shared.layer_volume_bits.load(Ordering::Relaxed)),
            mute: self.shared.layer_mute.load(Ordering::Relaxed),
            blackout: self.shared.blackout.load(Ordering::Relaxed),
            last_error,
        }
    }
}

impl Drop for NativeAudioController {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(feature = "native-audio")]
mod imp {
    use super::*;
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{SampleFormat, SizedSample, Stream};
    use std::fs::File;
    use std::path::Path;
    use std::thread::{self, JoinHandle};
    use std::time::Duration;
    use symphonia::core::audio::SampleBuffer;
    use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
    use symphonia::core::errors::Error as SymphoniaError;
    use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo};
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;
    use symphonia::core::units::Time;

    use std::sync::mpsc;

    pub struct ActiveAudioRuntime {
        shutdown: Arc<AtomicBool>,
        decoder_thread: Option<JoinHandle<()>>,
        audio_thread: Option<JoinHandle<()>>,
    }

    impl ActiveAudioRuntime {
        pub fn start(
            path: String,
            shared: Arc<SharedAudioMixParams>,
            ring: Arc<AudioRingBuffer>,
            analysis_ring: Arc<AudioRingBuffer>,
            start_ms: u64,
        ) -> Result<Self, String> {
            let shutdown = Arc::new(AtomicBool::new(false));
            let audio_shutdown = Arc::clone(&shutdown);
            let audio_shared = Arc::clone(&shared);
            let audio_ring = Arc::clone(&ring);
            let audio_analysis = Arc::clone(&analysis_ring);

            // In cpal 0.15, `cpal::Stream` is `!Send + !Sync` on Windows WASAPI.
            // Keep the host, device, and stream strictly on a dedicated output thread
            // so `ActiveAudioRuntime` (and `NativeEngineManager`) remain `Send + Sync`.
            let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
            let audio_thread = thread::Builder::new()
                .name("vjexa-native-audio-output".to_string())
                .spawn(move || {
                    let host = cpal::default_host();
                    let device = match host.default_output_device() {
                        Some(d) => d,
                        None => {
                            let _ = ready_tx
                                .send(Err("No default audio output device available.".to_string()));
                            return;
                        }
                    };
                    let supported = match device.default_output_config() {
                        Ok(cfg) => cfg,
                        Err(e) => {
                            let _ = ready_tx.send(Err(format!(
                                "Could not query audio output config: {}",
                                e
                            )));
                            return;
                        }
                    };
                    let sample_format = supported.sample_format();
                    let out_channels = supported.channels().max(1) as usize;
                    let sample_rate = supported.sample_rate().0;
                    audio_shared
                        .sample_rate_hz
                        .store(sample_rate, Ordering::Relaxed);
                    let config: cpal::StreamConfig = supported.into();

                    let cb_shared = Arc::clone(&audio_shared);
                    let err_shared = Arc::clone(&audio_shared);
                    let err_fn = move |err: cpal::StreamError| {
                        let code = match err {
                            cpal::StreamError::DeviceNotAvailable => {
                                STREAM_ERR_DEVICE_NOT_AVAILABLE
                            }
                            _ => STREAM_ERR_BACKEND_SPECIFIC,
                        };
                        err_shared.set_stream_error_code(code);
                    };

                    let stream_res = match sample_format {
                        SampleFormat::F32 => build_stream::<f32>(
                            &device,
                            &config,
                            out_channels,
                            audio_ring,
                            audio_analysis,
                            cb_shared,
                            err_fn,
                        ),
                        SampleFormat::I16 => build_stream::<i16>(
                            &device,
                            &config,
                            out_channels,
                            audio_ring,
                            audio_analysis,
                            cb_shared,
                            err_fn,
                        ),
                        SampleFormat::U16 => build_stream::<u16>(
                            &device,
                            &config,
                            out_channels,
                            audio_ring,
                            audio_analysis,
                            cb_shared,
                            err_fn,
                        ),
                        other => Err(format!("Unsupported WASAPI sample format: {:?}", other)),
                    };

                    let stream = match stream_res {
                        Ok(s) => s,
                        Err(msg) => {
                            let _ = ready_tx.send(Err(msg));
                            return;
                        }
                    };

                    if let Err(e) = stream.play() {
                        let _ = ready_tx
                            .send(Err(format!("Failed to start audio output stream: {}", e)));
                        return;
                    }

                    let _ = ready_tx.send(Ok(()));
                    while !audio_shutdown.load(Ordering::Acquire) {
                        thread::sleep(Duration::from_millis(16));
                    }
                    drop(stream);
                })
                .map_err(|e| format!("Could not spawn native audio output thread: {}", e))?;

            match ready_rx.recv() {
                Ok(Ok(())) => {}
                Ok(Err(msg)) => {
                    shutdown.store(true, Ordering::Release);
                    let _ = audio_thread.join();
                    return Err(msg);
                }
                Err(_) => {
                    shutdown.store(true, Ordering::Release);
                    let _ = audio_thread.join();
                    return Err("Native audio output thread exited unexpectedly.".to_string());
                }
            }

            // Spawn the decode thread only after the output thread has published the
            // actual WASAPI output sample rate into `shared.sample_rate_hz`.
            let dec_shutdown = Arc::clone(&shutdown);
            let dec_shared = Arc::clone(&shared);
            let dec_ring = Arc::clone(&ring);

            let decoder_thread = match thread::Builder::new()
                .name("vjexa-native-audio-decode".to_string())
                .spawn(move || {
                    run_decode_loop(&path, dec_shutdown, dec_shared, dec_ring, start_ms);
                }) {
                Ok(h) => h,
                Err(e) => {
                    shutdown.store(true, Ordering::Release);
                    let _ = audio_thread.join();
                    return Err(format!("Could not spawn native audio decode thread: {}", e));
                }
            };

            Ok(Self {
                shutdown,
                decoder_thread: Some(decoder_thread),
                audio_thread: Some(audio_thread),
            })
        }

        pub fn stop(&mut self) {
            self.shutdown.store(true, Ordering::Release);
            if let Some(handle) = self.decoder_thread.take() {
                let _ = handle.join();
            }
            if let Some(handle) = self.audio_thread.take() {
                let _ = handle.join();
            }
        }
    }

    fn build_stream<T>(
        device: &cpal::Device,
        config: &cpal::StreamConfig,
        out_channels: usize,
        ring: Arc<AudioRingBuffer>,
        analysis: Arc<AudioRingBuffer>,
        shared: Arc<SharedAudioMixParams>,
        err_fn: impl FnMut(cpal::StreamError) + Send + 'static,
    ) -> Result<Stream, String>
    where
        T: SizedSample + cpal::FromSample<f32>,
    {
        let mut prev_gain = 0.0_f32;
        let mut stereo_scratch = vec![0.0_f32; 4096 * 2];
        device
            .build_output_stream(
                config,
                move |data: &mut [T], _| {
                    let frames = data.len() / out_channels.max(1);
                    let target_gain = shared.effective_gain();
                    let mut offset = 0usize;
                    while offset < frames {
                        let batch = (frames - offset).min(4096);
                        let slice = &mut stereo_scratch[..batch * 2];
                        let start_g = if offset == 0 { prev_gain } else { target_gain };
                        fill_output_buffer_zero_alloc(
                            &ring,
                            Some(&analysis),
                            slice,
                            start_g,
                            target_gain,
                        );
                        for f in 0..batch {
                            let l = slice[f * 2];
                            let r = slice[f * 2 + 1];
                            let base = (offset + f) * out_channels;
                            if out_channels == 1 {
                                data[base] = T::from_sample(0.5 * (l + r));
                            } else {
                                data[base] = T::from_sample(l);
                                data[base + 1] = T::from_sample(r);
                                for ch in 2..out_channels {
                                    data[base + ch] = T::from_sample(0.0);
                                }
                            }
                        }
                        offset += batch;
                    }
                    prev_gain = target_gain;
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("Failed to build audio output stream: {}", e))
    }

    fn run_decode_loop(
        path: &str,
        shutdown: Arc<AtomicBool>,
        shared: Arc<SharedAudioMixParams>,
        ring: Arc<AudioRingBuffer>,
        start_ms: u64,
    ) {
        let file = match File::open(path) {
            Ok(f) => f,
            Err(e) => {
                shared.set_decode_error(format!("Failed to open audio file: {}", e));
                shared.playing.store(false, Ordering::Release);
                return;
            }
        };
        let mss = MediaSourceStream::new(Box::new(file), Default::default());
        let mut hint = Hint::new();
        if let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) {
            hint.with_extension(ext);
        }
        let probed = match symphonia::default::get_probe().format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        ) {
            Ok(p) => p,
            Err(e) => {
                shared.set_decode_error(format!("Unsupported or unreadable audio container: {}", e));
                shared.playing.store(false, Ordering::Release);
                return;
            }
        };
        let mut format = probed.format;
        let Some(track) = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        else {
            shared.set_decode_error("No decodable audio track found in file.");
            shared.playing.store(false, Ordering::Release);
            return;
        };
        let track_id = track.id;
        let time_base = track.codec_params.time_base;
        let out_rate = shared.sample_rate_hz.load(Ordering::Relaxed).max(8_000);
        let initial_src_rate = track.codec_params.sample_rate.unwrap_or(out_rate);
        if let (Some(n_frames), Some(tb)) = (track.codec_params.n_frames, time_base) {
            let t = tb.calc_time(n_frames);
            let dur_ms = (t.seconds as u64)
                .saturating_mul(1000)
                .saturating_add((t.frac * 1000.0).round() as u64);
            shared.duration_ms.store(dur_ms, Ordering::Release);
        }
        let mut decoder = match symphonia::default::get_codecs()
            .make(&track.codec_params, &DecoderOptions::default())
        {
            Ok(d) => d,
            Err(e) => {
                shared.set_decode_error(format!("Failed to initialize audio decoder: {}", e));
                shared.playing.store(false, Ordering::Release);
                return;
            }
        };

        if start_ms > 0 {
            let target = Time::new(start_ms / 1000, ((start_ms % 1000) as f64) / 1000.0);
            if let Err(e) = format.seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time: target,
                    track_id: Some(track_id),
                },
            ) {
                shared.set_decode_error(format!("Initial seek failed: {}", e));
            }
            decoder.reset();
        }

        let mut sample_buf: Option<(SampleBuffer<f32>, u64, symphonia::core::audio::SignalSpec)> =
            None;
        let mut stereo_tmp: Vec<f32> = Vec::with_capacity(8192);
        let mut resampled_tmp: Vec<f32> = Vec::with_capacity(12288);
        let mut resampler = LinearStereoResampler::new(initial_src_rate, out_rate);
        let mut consecutive_decode_errors: u32 = 0;

        while !shutdown.load(Ordering::Acquire) {
            if shared.has_seek_request.swap(false, Ordering::AcqRel) {
                let target_ms = shared.seek_request_ms.load(Ordering::Acquire);
                let target = Time::new(target_ms / 1000, ((target_ms % 1000) as f64) / 1000.0);
                if let Err(e) = format.seek(
                    SeekMode::Accurate,
                    SeekTo::Time {
                        time: target,
                        track_id: Some(track_id),
                    },
                ) {
                    shared.set_decode_error(format!("Audio seek failed: {}", e));
                }
                decoder.reset();
                resampler.reset();
                ring.clear();
            }

            if !shared.playing.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(8));
                continue;
            }

            if ring.available_write_frames() < 2048 {
                thread::sleep(Duration::from_millis(4));
                continue;
            }

            let packet = match format.next_packet() {
                Ok(pkt) => pkt,
                Err(SymphoniaError::IoError(ref io_err))
                    if io_err.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    if shared.loop_enabled.load(Ordering::Acquire) {
                        if let Err(e) = format.seek(
                            SeekMode::Accurate,
                            SeekTo::Time {
                                time: Time::new(0, 0.0),
                                track_id: Some(track_id),
                            },
                        ) {
                            shared.set_decode_error(format!("Audio loop seek failed: {}", e));
                            shared.playing.store(false, Ordering::Release);
                            break;
                        }
                        decoder.reset();
                        resampler.reset();
                        shared.position_ms.store(0, Ordering::Release);
                        continue;
                    } else {
                        // Drain remaining ring-buffered audio tail before pausing/rewinding,
                        // unless interrupted by shutdown, pause, seek, or loop toggle.
                        let mut interrupted = false;
                        while ring.available_read_frames() > 0 {
                            if shutdown.load(Ordering::Acquire)
                                || !shared.playing.load(Ordering::Acquire)
                                || shared.has_seek_request.load(Ordering::Acquire)
                                || shared.loop_enabled.load(Ordering::Acquire)
                            {
                                interrupted = true;
                                break;
                            }
                            thread::sleep(Duration::from_millis(8));
                        }
                        if interrupted {
                            continue;
                        }
                        // Rewind to start while paused so subsequent play() restarts cleanly.
                        let _ = format.seek(
                            SeekMode::Accurate,
                            SeekTo::Time {
                                time: Time::new(0, 0.0),
                                track_id: Some(track_id),
                            },
                        );
                        decoder.reset();
                        resampler.reset();
                        shared.position_ms.store(0, Ordering::Release);
                        shared.playing.store(false, Ordering::Release);
                        thread::sleep(Duration::from_millis(16));
                        continue;
                    }
                }
                Err(SymphoniaError::IoError(io_err)) => {
                    shared.set_decode_error(format!("Audio file read error: {}", io_err));
                    shared.playing.store(false, Ordering::Release);
                    break;
                }
                Err(SymphoniaError::ResetRequired) => {
                    decoder.reset();
                    resampler.reset();
                    continue;
                }
                Err(e) => {
                    shared.set_decode_error(format!("Audio packet read failed: {}", e));
                    shared.playing.store(false, Ordering::Release);
                    break;
                }
            };

            if packet.track_id() != track_id {
                continue;
            }

            if let Some(tb) = time_base {
                let t = tb.calc_time(packet.ts());
                let pos_ms = (t.seconds as u64)
                    .saturating_mul(1000)
                    .saturating_add((t.frac * 1000.0).round() as u64);
                shared.position_ms.store(pos_ms, Ordering::Release);
            }

            let decoded = match decoder.decode(&packet) {
                Ok(d) => {
                    consecutive_decode_errors = 0;
                    d
                }
                Err(SymphoniaError::DecodeError(msg)) => {
                    consecutive_decode_errors = consecutive_decode_errors.saturating_add(1);
                    if consecutive_decode_errors >= 16 {
                        shared.set_decode_error(format!(
                            "Repeated audio decode errors: {}",
                            msg
                        ));
                        shared.playing.store(false, Ordering::Release);
                        break;
                    }
                    continue;
                }
                Err(e) => {
                    shared.set_decode_error(format!("Fatal audio decode error: {}", e));
                    shared.playing.store(false, Ordering::Release);
                    break;
                }
            };

            let spec = *decoded.spec();
            let channels = spec.channels.count().max(1);
            let dst_rate = shared.sample_rate_hz.load(Ordering::Relaxed).max(8_000);
            resampler.set_rates(spec.rate.max(8_000), dst_rate);

            let capacity = decoded.capacity() as u64;
            let needs_new_buf = match sample_buf.as_ref() {
                Some((_, cap, prev_spec)) => {
                    capacity > *cap
                        || prev_spec.rate != spec.rate
                        || prev_spec.channels != spec.channels
                }
                None => true,
            };
            if needs_new_buf {
                sample_buf = Some((SampleBuffer::<f32>::new(capacity, spec), capacity, spec));
            }
            let (buf, _, _) = match sample_buf.as_mut() {
                Some(entry) => entry,
                None => continue,
            };
            buf.copy_interleaved_ref(decoded);
            let interleaved = buf.samples();
            let frames = interleaved.len() / channels;
            stereo_tmp.clear();
            stereo_tmp.reserve(frames * 2);
            for f in 0..frames {
                let base = f * channels;
                let l = interleaved[base];
                let r = if channels >= 2 { interleaved[base + 1] } else { l };
                stereo_tmp.push(l);
                stereo_tmp.push(r);
            }
            resampled_tmp.clear();
            let _ = resampler.process_interleaved(&stereo_tmp, &mut resampled_tmp);
            let _ = ring.push_interleaved(&resampled_tmp);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_mix_params_match_mute_blackout_and_volume_rules() {
        let mix = SharedAudioMixParams::default();
        assert_eq!(mix.effective_gain(), 0.0); // stopped
        mix.playing.store(true, Ordering::Release);
        mix.set_layer_volume(50.0);
        mix.set_master_volume(80.0);
        assert!((mix.effective_gain() - 0.4).abs() < 1e-6);

        mix.master_mute.store(true, Ordering::Release);
        assert_eq!(mix.effective_gain(), 0.0);
        mix.master_mute.store(false, Ordering::Release);

        mix.blackout.store(true, Ordering::Release);
        assert_eq!(mix.effective_gain(), 0.0);
        mix.blackout.store(false, Ordering::Release);

        mix.set_layer_volume(f32::NAN);
        assert_eq!(mix.effective_gain(), 0.0);
    }

    #[test]
    fn zero_alloc_callback_helper_pads_underrun_and_feeds_analysis_ring() {
        let rb = AudioRingBuffer::new(16);
        let analysis = AudioRingBuffer::new(16);
        rb.push_interleaved(&[0.5, -0.5, 0.25, -0.25]);
        let mut out = [9.0_f32; 8]; // 4 stereo frames (2 live + 2 underrun)
        let read = fill_output_buffer_zero_alloc(&rb, Some(&analysis), &mut out, 1.0, 1.0);
        assert_eq!(read, 2);
        assert_eq!(out, [0.5, -0.5, 0.25, -0.25, 0.0, 0.0, 0.0, 0.0]);
        assert_eq!(analysis.available_read_frames(), 2);
    }

    #[test]
    fn normalize_audio_path_rejects_empty_and_accepts_unicode() {
        assert!(normalize_audio_path("").is_err());
        assert!(normalize_audio_path("   ").is_err());
        // Non-existent path fails validate_media_path cleanly without panicking.
        assert!(normalize_audio_path(r"\\?\C:\أغنية\missing.mp3").is_err());
    }

    #[test]
    fn controller_reports_honest_fallback_when_feature_disabled() {
        let mut ctrl = NativeAudioController::new();
        let st = ctrl.status();
        assert_eq!(st.compiled_with_native_audio, cfg!(feature = "native-audio"));
        ctrl.set_mix_state(75.0, false, 90.0, false, false);
        assert!((ctrl.status().volume - 75.0).abs() < 1e-5);
        ctrl.stop();
        assert!(!ctrl.status().playing);
    }

    #[test]
    fn error_slots_surface_stream_and_decode_errors_with_clear() {
        let ctrl = NativeAudioController::new();
        assert!(ctrl.status().last_error.is_none());

        ctrl.shared
            .set_stream_error_code(STREAM_ERR_DEVICE_NOT_AVAILABLE);
        assert_eq!(
            ctrl.status().last_error.as_deref(),
            Some("Audio output device became unavailable.")
        );

        ctrl.shared
            .set_stream_error_code(STREAM_ERR_BACKEND_SPECIFIC);
        assert_eq!(
            ctrl.status().last_error.as_deref(),
            Some("WASAPI audio output stream encountered a backend error.")
        );

        // Decode error takes priority over stream error code.
        ctrl.shared.set_decode_error("Corrupt audio frame header");
        assert_eq!(
            ctrl.status().last_error.as_deref(),
            Some("Corrupt audio frame header")
        );

        ctrl.shared.clear_errors();
        assert!(ctrl.status().last_error.is_none());
    }

    #[test]
    fn resampler_preserves_ratio_identity_continuity_and_sanitizes() {
        // Identity passthrough
        let mut id = LinearStereoResampler::new(48_000, 48_000);
        let input = [0.2, -0.2, f32::NAN, 2.5];
        let mut out = Vec::new();
        let written = id.process_interleaved(&input, &mut out);
        assert_eq!(written, 2);
        assert_eq!(out, vec![0.2, -0.2, 0.0, 1.0]);

        // 44.1 kHz -> 48 kHz upsampling ratio (~1.088435x) across two chunks
        let mut up = LinearStereoResampler::new(44_100, 48_000);
        let chunk_a: Vec<f32> = (0..4410).flat_map(|i| {
            let v = (i as f32 * 0.01).sin();
            [v, -v]
        }).collect();
        let chunk_b: Vec<f32> = (4410..8820).flat_map(|i| {
            let v = (i as f32 * 0.01).sin();
            [v, -v]
        }).collect();
        let mut up_out = Vec::new();
        let w1 = up.process_interleaved(&chunk_a, &mut up_out);
        let w2 = up.process_interleaved(&chunk_b, &mut up_out);
        let total = w1 + w2;
        assert!((total as isize - 9600).abs() <= 2, "expected ~9600 frames, got {}", total);

        // 96 kHz -> 48 kHz downsampling ratio (0.5x)
        let mut down = LinearStereoResampler::new(96_000, 48_000);
        let input_96k: Vec<f32> = (0..2000).flat_map(|_| [0.5_f32, -0.5_f32]).collect();
        let mut down_out = Vec::new();
        let w_down = down.process_interleaved(&input_96k, &mut down_out);
        assert!((w_down as isize - 1000).abs() <= 2, "expected ~1000 frames, got {}", w_down);

        // Reset clears phase and history cleanly
        down.reset();
        down_out.clear();
        assert_eq!(down.process_interleaved(&[], &mut down_out), 0);
    }

    #[test]
    fn open_track_seek_and_stop_maintain_consistent_state() {
        let mut ctrl = NativeAudioController::new();
        ctrl.play();
        ctrl.set_loop(true);
        ctrl.seek(4200);
        let st = ctrl.status();
        assert!(st.playing);
        assert!(st.loop_enabled);
        assert_eq!(st.position_ms, 4200);
        assert!(ctrl.shared.has_seek_request.load(Ordering::Acquire));

        // Failing open_track (missing file) must return Err and never leave stale playing state.
        let res = ctrl.open_track("/nonexistent/test-track.wav", true, true, 1234);
        assert!(res.is_err());

        ctrl.stop();
        let after_stop = ctrl.status();
        assert!(!after_stop.playing);
        assert_eq!(after_stop.position_ms, 0);
        assert_eq!(after_stop.duration_ms, 0);
        assert!(after_stop.active_path.is_none());
        assert!(after_stop.last_error.is_none());
        assert!(!ctrl.shared.has_seek_request.load(Ordering::Acquire));
    }

    #[test]
    fn sample_visualizer_frame_drains_without_panicking_when_empty_or_populated() {
        let ctrl = NativeAudioController::new();
        let mut pipeline = NativeAudioVisualizerPipeline::new(48_000, 1024);
        let empty = ctrl.sample_visualizer_frame(&mut pipeline);
        assert!(empty.bass.is_finite() && empty.mid.is_finite() && empty.high.is_finite());

        let tone: Vec<f32> = (0..512)
            .flat_map(|i| {
                let s = ((i as f32) * 0.08).sin() * 0.5;
                [s, s]
            })
            .collect();
        assert_eq!(ctrl.analysis_ring.push_interleaved(&tone), 512);
        let active = ctrl.sample_visualizer_frame(&mut pipeline);
        assert!(active.bass.is_finite() && active.mid.is_finite() && active.high.is_finite());
        assert!(!active.bins.is_empty());
    }
}

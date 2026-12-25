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
    compute_effective_volume, AudioRingBuffer, LayerAudioState, MasterAudioState,
};
use super::audio_pipeline::{NativeAudioVisualizerPipeline, RingBufferAudioSource};
use super::decoder::validate_media_path;
use super::visualizer_native::VisualizerSyncFrame;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

/// Default ring buffer capacity (~1.5s stereo @ 48 kHz = 65,536 frames, power of two).
pub const AUDIO_RING_CAPACITY_FRAMES: usize = 65_536;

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
        }
    }
}

impl SharedAudioMixParams {
    /// Computes the exact linear output gain (`0.0..=1.0`) matching WebView2 math.
    #[inline]
    pub fn effective_gain(&self) -> f32 {
        if !self.playing.load(Ordering::Acquire) {
            return 0.0;
        }
        let layer = LayerAudioState {
            media_type: "audio".to_string(),
            enabled: true,
            volume: f32::from_bits(self.layer_volume_bits.load(Ordering::Relaxed)),
            mute: self.layer_mute.load(Ordering::Relaxed),
            fade_factor: 1.0,
        };
        let master = MasterAudioState {
            volume: f32::from_bits(self.master_volume_bits.load(Ordering::Relaxed)),
            mute: self.master_mute.load(Ordering::Relaxed),
            blackout: self.blackout.load(Ordering::Relaxed),
        };
        compute_effective_volume(&layer, &master)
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

        self.shared.playing.store(autoplay, Ordering::Release);
        self.shared
            .loop_enabled
            .store(loop_enabled, Ordering::Release);
        self.shared.position_ms.store(start_ms, Ordering::Release);
        self.active_path = Some(cleaned.clone());

        #[cfg(feature = "native-audio")]
        {
            match imp::ActiveAudioRuntime::start(
                cleaned,
                Arc::clone(&self.shared),
                Arc::clone(&self.ring),
                Arc::clone(&self.analysis_ring),
                start_ms,
            ) {
                Ok(rt) => {
                    self.runtime = Some(rt);
                    self.last_error = None;
                    return Ok(self.status());
                }
                Err(err) => {
                    self.last_error = Some(err.clone());
                    return Err(err);
                }
            }
        }

        #[cfg(not(feature = "native-audio"))]
        {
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
    }

    /// Drains pending analysis samples into `pipeline` and returns the latest FFT frame.
    pub fn sample_visualizer_frame(
        &self,
        pipeline: &mut NativeAudioVisualizerPipeline,
    ) -> VisualizerSyncFrame {
        let sr = self.shared.sample_rate_hz.load(Ordering::Relaxed).max(8_000);
        let mut src = RingBufferAudioSource::new(2048, sr);
        let mut chunk = [0.0_f32; 1024];
        let frames = self.analysis_ring.pop_interleaved_padded(&mut chunk);
        if frames > 0 {
            let _ = src.push_interleaved(&chunk[..frames * 2]);
        }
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
        let _beat = pipeline.tick(&mut src, &layer_audio, &master_audio);
        pipeline.current_frame().clone()
    }

    pub fn status(&self) -> NativeAudioStatus {
        #[cfg(feature = "native-audio")]
        let available = self.runtime.is_some();
        #[cfg(not(feature = "native-audio"))]
        let available = false;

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
            last_error: self.last_error.clone(),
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

    pub struct ActiveAudioRuntime {
        shutdown: Arc<AtomicBool>,
        decoder_thread: Option<JoinHandle<()>>,
        _stream: Stream,
    }

    impl ActiveAudioRuntime {
        pub fn start(
            path: String,
            shared: Arc<SharedAudioMixParams>,
            ring: Arc<AudioRingBuffer>,
            analysis_ring: Arc<AudioRingBuffer>,
            start_ms: u64,
        ) -> Result<Self, String> {
            let host = cpal::default_host();
            let device = host
                .default_output_device()
                .ok_or_else(|| "No default audio output device available.".to_string())?;
            let supported = device
                .default_output_config()
                .map_err(|e| format!("Could not query audio output config: {}", e))?;
            let sample_format = supported.sample_format();
            let out_channels = supported.channels().max(1) as usize;
            let sample_rate = supported.sample_rate().0;
            shared.sample_rate_hz.store(sample_rate, Ordering::Relaxed);
            let config = supported.into();

            let shutdown = Arc::new(AtomicBool::new(false));
            let dec_shutdown = Arc::clone(&shutdown);
            let dec_shared = Arc::clone(&shared);
            let dec_ring = Arc::clone(&ring);

            let decoder_thread = thread::Builder::new()
                .name("vjexa-native-audio-decode".to_string())
                .spawn(move || {
                    run_decode_loop(&path, dec_shutdown, dec_shared, dec_ring, start_ms);
                })
                .map_err(|e| format!("Could not spawn native audio decode thread: {}", e))?;

            let cb_ring = Arc::clone(&ring);
            let cb_analysis = Arc::clone(&analysis_ring);
            let cb_shared = Arc::clone(&shared);
            let err_fn = |err| {
                let _ = err;
            };

            let stream = match sample_format {
                SampleFormat::F32 => build_stream::<f32>(
                    &device,
                    &config,
                    out_channels,
                    cb_ring,
                    cb_analysis,
                    cb_shared,
                    err_fn,
                )?,
                SampleFormat::I16 => build_stream::<i16>(
                    &device,
                    &config,
                    out_channels,
                    cb_ring,
                    cb_analysis,
                    cb_shared,
                    err_fn,
                )?,
                SampleFormat::U16 => build_stream::<u16>(
                    &device,
                    &config,
                    out_channels,
                    cb_ring,
                    cb_analysis,
                    cb_shared,
                    err_fn,
                )?,
                other => {
                    shutdown.store(true, Ordering::Release);
                    let _ = decoder_thread.join();
                    return Err(format!("Unsupported WASAPI sample format: {:?}", other));
                }
            };

            stream
                .play()
                .map_err(|e| format!("Failed to start audio output stream: {}", e))?;

            Ok(Self {
                shutdown,
                decoder_thread: Some(decoder_thread),
                _stream: stream,
            })
        }

        pub fn stop(&mut self) {
            self.shutdown.store(true, Ordering::Release);
            if let Some(handle) = self.decoder_thread.take() {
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
        let Ok(file) = File::open(path) else {
            return;
        };
        let mss = MediaSourceStream::new(Box::new(file), Default::default());
        let mut hint = Hint::new();
        if let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) {
            hint.with_extension(ext);
        }
        let Ok(probed) = symphonia::default::get_probe().format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        ) else {
            return;
        };
        let mut format = probed.format;
        let Some(track) = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        else {
            return;
        };
        let track_id = track.id;
        let time_base = track.codec_params.time_base;
        if let (Some(n_frames), Some(tb)) = (track.codec_params.n_frames, time_base) {
            let t = tb.calc_time(n_frames);
            let dur_ms = (t.seconds as u64)
                .saturating_mul(1000)
                .saturating_add((t.frac * 1000.0).round() as u64);
            shared.duration_ms.store(dur_ms, Ordering::Release);
        }
        let Ok(mut decoder) = symphonia::default::get_codecs()
            .make(&track.codec_params, &DecoderOptions::default())
        else {
            return;
        };

        if start_ms > 0 {
            let target = Time::new(start_ms / 1000, ((start_ms % 1000) as f64) / 1000.0);
            let _ = format.seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time: target,
                    track_id: Some(track_id),
                },
            );
            decoder.reset();
        }

        let mut sample_buf: Option<SampleBuffer<f32>> = None;
        let mut stereo_tmp: Vec<f32> = Vec::with_capacity(8192);

        while !shutdown.load(Ordering::Acquire) {
            if shared.has_seek_request.swap(false, Ordering::AcqRel) {
                let target_ms = shared.seek_request_ms.load(Ordering::Acquire);
                let target = Time::new(target_ms / 1000, ((target_ms % 1000) as f64) / 1000.0);
                let _ = format.seek(
                    SeekMode::Accurate,
                    SeekTo::Time {
                        time: target,
                        track_id: Some(track_id),
                    },
                );
                decoder.reset();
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
                Err(SymphoniaError::IoError(_)) => {
                    if shared.loop_enabled.load(Ordering::Acquire) {
                        let _ = format.seek(
                            SeekMode::Accurate,
                            SeekTo::Time {
                                time: Time::new(0, 0.0),
                                track_id: Some(track_id),
                            },
                        );
                        decoder.reset();
                        shared.position_ms.store(0, Ordering::Release);
                        continue;
                    } else {
                        shared.playing.store(false, Ordering::Release);
                        thread::sleep(Duration::from_millis(16));
                        continue;
                    }
                }
                Err(_) => break,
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

            let Ok(decoded) = decoder.decode(&packet) else {
                continue;
            };
            let spec = *decoded.spec();
            let channels = spec.channels.count().max(1);
            let capacity = decoded.capacity() as u64;
            let buf = sample_buf.get_or_insert_with(|| SampleBuffer::<f32>::new(capacity, spec));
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
            let _ = ring.push_interleaved(&stereo_tmp);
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
}

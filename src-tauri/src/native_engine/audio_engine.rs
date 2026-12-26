//! Pure-Rust native audio engine foundation seam (Phase 2, Slice A).
//!
//! Zero external audio crates (`cpal`/`symphonia` intentionally deferred until
//! Windows CI validates Phases 0–1). Provides deterministic, unit-testable
//! building blocks ready to wire to a real WASAPI/cpal callback later:
//! - Lock-free, bounded stereo `f32` SPSC ring buffer (`AudioRingBuffer`) with
//!   underrun silence padding.
//! - Layer/master/blackout gain math matching `PlaybackEngine.computeEffectiveVolume()`.
//! - Audio-vs-`PresentationClock` drift tracker recommending hold, gentle
//!   click-free resample adjustment, or hard seek step.
//! - Type-enforced mic/loopback feedback safety invariant so capture buffers
//!   can never be routed into speaker output buffers.

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU32, AtomicUsize, Ordering};

/// Number of interleaved channels in the native mix bus (stereo).
pub const STEREO_CHANNELS: usize = 2;

/// Smallest allowed ring buffer frame capacity (rounded up to a power of two).
pub const MIN_RING_FRAMES: usize = 2;

/// Largest allowed ring buffer frame capacity (~10s @ 48 kHz = 480k -> rounded to 524,288).
pub const MAX_RING_FRAMES: usize = 524_288;

/// Drift deadband below which audio plays at nominal 1.0x rate (ms).
pub const DRIFT_DEADBAND_MS: f64 = 15.0;

/// Drift threshold above which audio performs a hard step/seek instead of resampling (ms).
pub const DRIFT_HARD_STEP_MS: f64 = 250.0;

/// Maximum gentle pitch/tempo nudge applied for click-free drift recovery (+/- 1.5%).
pub const MAX_RESAMPLE_ADJUST: f64 = 0.015;

// ============================================================================
// 1. Lock-Free Bounded Stereo PCM Ring Buffer (zero `unsafe`)
// ============================================================================

/// Wait-free, lock-free single-producer / single-consumer (SPSC) stereo `f32`
/// PCM ring buffer backed by `AtomicU32` bit slots so there is zero `unsafe`
/// code and zero mutex contention inside real-time audio callbacks.
pub struct AudioRingBuffer {
    slots: Box<[AtomicU32]>,
    capacity_frames: usize,
    mask: usize,
    read_frame: AtomicUsize,
    write_frame: AtomicUsize,
    clear_epoch: AtomicU64,
    consumer_epoch: AtomicU64,
    pending_clear_frame: AtomicUsize,
    underrun_frames: AtomicU64,
    dropped_frames: AtomicU64,
}

impl AudioRingBuffer {
    /// Creates a stereo ring buffer rounded up to a power of two frame count.
    pub fn new(requested_frames: usize) -> Self {
        let clamped = requested_frames.clamp(MIN_RING_FRAMES, MAX_RING_FRAMES);
        let capacity_frames = clamped.next_power_of_two();
        let total_samples = capacity_frames * STEREO_CHANNELS;
        let slots: Vec<AtomicU32> = (0..total_samples).map(|_| AtomicU32::new(0)).collect();
        Self {
            slots: slots.into_boxed_slice(),
            capacity_frames,
            mask: capacity_frames - 1,
            read_frame: AtomicUsize::new(0),
            write_frame: AtomicUsize::new(0),
            clear_epoch: AtomicU64::new(0),
            consumer_epoch: AtomicU64::new(0),
            pending_clear_frame: AtomicUsize::new(0),
            underrun_frames: AtomicU64::new(0),
            dropped_frames: AtomicU64::new(0),
        }
    }

    pub fn capacity_frames(&self) -> usize {
        self.capacity_frames
    }

    pub fn available_read_frames(&self) -> usize {
        let w = self.write_frame.load(Ordering::Acquire);
        let r = self.read_frame.load(Ordering::Acquire);
        w.wrapping_sub(r).min(self.capacity_frames)
    }

    pub fn available_write_frames(&self) -> usize {
        self.capacity_frames
            .saturating_sub(self.available_read_frames())
    }

    pub fn underrun_frames(&self) -> u64 {
        self.underrun_frames.load(Ordering::Relaxed)
    }

    pub fn dropped_frames(&self) -> u64 {
        self.dropped_frames.load(Ordering::Relaxed)
    }

    /// Pushes interleaved stereo `[L, R, L, R, ...]` samples without blocking.
    /// Trailing odd sample (if input length is not even) is ignored.
    /// Returns the number of stereo frames successfully written.
    pub fn push_interleaved(&self, samples: &[f32]) -> usize {
        let in_frames = samples.len() / STEREO_CHANNELS;
        if in_frames == 0 {
            return 0;
        }
        let write = self.write_frame.load(Ordering::Relaxed);
        let read = self.read_frame.load(Ordering::Acquire);
        let used = write.wrapping_sub(read).min(self.capacity_frames);
        let free = self.capacity_frames - used;
        let to_write = in_frames.min(free);

        for i in 0..to_write {
            let slot_frame = write.wrapping_add(i) & self.mask;
            let base = slot_frame * STEREO_CHANNELS;
            let l = sanitize_pcm(samples[i * STEREO_CHANNELS]);
            let r = sanitize_pcm(samples[i * STEREO_CHANNELS + 1]);
            self.slots[base].store(l.to_bits(), Ordering::Relaxed);
            self.slots[base + 1].store(r.to_bits(), Ordering::Relaxed);
        }

        if to_write > 0 {
            self.write_frame
                .store(write.wrapping_add(to_write), Ordering::Release);
        }
        if in_frames > to_write {
            self.dropped_frames
                .fetch_add((in_frames - to_write) as u64, Ordering::Relaxed);
        }
        to_write
    }

    /// Pops interleaved stereo frames into `out`, padding any underrun tail
    /// with exact `0.0` silence so audio hardware never replays stale memory.
    /// Returns the number of live (non-padded) frames popped.
    pub fn pop_interleaved_padded(&self, out: &mut [f32]) -> usize {
        let out_frames = out.len() / STEREO_CHANNELS;
        if out_frames == 0 {
            return 0;
        }
        let mut read = self.read_frame.load(Ordering::Relaxed);
        let write = self.write_frame.load(Ordering::Acquire);
        let clear_ep = self.clear_epoch.load(Ordering::Acquire);
        if clear_ep != self.consumer_epoch.load(Ordering::Relaxed) {
            let target = self.pending_clear_frame.load(Ordering::Acquire);
            self.consumer_epoch.store(clear_ep, Ordering::Relaxed);
            let used = write.wrapping_sub(read).min(self.capacity_frames);
            let ahead = target.wrapping_sub(read);
            if ahead > 0 && ahead <= used {
                read = target;
                self.read_frame.store(read, Ordering::Release);
            }
        }
        let available = write.wrapping_sub(read).min(self.capacity_frames);
        let to_read = out_frames.min(available);

        for i in 0..to_read {
            let slot_frame = read.wrapping_add(i) & self.mask;
            let base = slot_frame * STEREO_CHANNELS;
            out[i * STEREO_CHANNELS] = f32::from_bits(self.slots[base].load(Ordering::Relaxed));
            out[i * STEREO_CHANNELS + 1] =
                f32::from_bits(self.slots[base + 1].load(Ordering::Relaxed));
        }

        if to_read > 0 {
            self.read_frame
                .store(read.wrapping_add(to_read), Ordering::Release);
        }

        // Pad any underrun tail (and trailing odd sample, if present) with silence.
        let live_samples = to_read * STEREO_CHANNELS;
        for sample in &mut out[live_samples..] {
            *sample = 0.0;
        }
        let missing_frames = out_frames - to_read;
        if missing_frames > 0 {
            self.underrun_frames
                .fetch_add(missing_frames as u64, Ordering::Relaxed);
        }
        to_read
    }

    /// Convenience wrapper guaranteeing decoded audio can write into `OutputMixBuffer`.
    pub fn pop_into_output(&self, dst: &mut OutputMixBuffer) -> usize {
        self.pop_interleaved_padded(&mut dst.samples)
    }

    /// Requests a wait-free flush of all currently buffered unread frames up to the
    /// current write cursor. The consumer applies the cursor advance on its next
    /// pop so `read_frame` stays strictly single-writer (zero SPSC race).
    pub fn clear(&self) {
        let w = self.write_frame.load(Ordering::Acquire);
        self.pending_clear_frame.store(w, Ordering::Release);
        self.clear_epoch.fetch_add(1, Ordering::Release);
    }

    /// Returns `true` when a `clear()` flush is waiting to be consumed.
    pub fn has_pending_clear(&self) -> bool {
        self.clear_epoch.load(Ordering::Acquire) != self.consumer_epoch.load(Ordering::Acquire)
    }
}

#[inline]
fn sanitize_pcm(s: f32) -> f32 {
    if s.is_finite() {
        s.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

// ============================================================================
// 2. Volume, Mute & Blackout Math (matches PlaybackEngine.computeEffectiveVolume)
// ============================================================================

/// Per-layer audio mixing parameters matching frontend `LayerState`.
#[derive(Debug, Clone, PartialEq)]
pub struct LayerAudioState {
    pub media_type: String,
    pub enabled: bool,
    /// Layer volume percentage (`0.0..=100.0`).
    pub volume: f32,
    pub mute: bool,
    /// Crossfade/transition multiplier (`0.0..=1.0`).
    pub fade_factor: f32,
}

/// Master bus audio parameters matching frontend `PlaybackEngine`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MasterAudioState {
    /// Master volume percentage (`0.0..=100.0`).
    pub volume: f32,
    pub mute: bool,
    pub blackout: bool,
}

impl Default for MasterAudioState {
    fn default() -> Self {
        Self {
            volume: 100.0,
            mute: false,
            blackout: false,
        }
    }
}

/// Zero-allocation effective linear audio gain (`0.0..=1.0`) safe for real-time audio callbacks.
#[inline]
pub fn compute_effective_audio_gain(
    enabled: bool,
    layer_volume: f32,
    layer_mute: bool,
    fade_factor: f32,
    master: &MasterAudioState,
) -> f32 {
    if layer_mute || !enabled || master.mute || master.blackout {
        return 0.0;
    }
    let layer_vol = if layer_volume.is_finite() {
        layer_volume.clamp(0.0, 100.0) / 100.0
    } else {
        0.0
    };
    let master_vol = if master.volume.is_finite() {
        master.volume.clamp(0.0, 100.0) / 100.0
    } else {
        0.0
    };
    let fade = if fade_factor.is_finite() {
        fade_factor.clamp(0.0, 1.0)
    } else {
        0.0
    };
    (layer_vol * master_vol * fade).clamp(0.0, 1.0)
}

/// Computes the effective linear audio gain (`0.0..=1.0`) for a layer, matching
/// `PlaybackEngine.computeEffectiveVolume()` exactly.
pub fn compute_effective_volume(layer: &LayerAudioState, master: &MasterAudioState) -> f32 {
    if layer.media_type != "video" && layer.media_type != "audio" {
        return 0.0;
    }
    compute_effective_audio_gain(
        layer.enabled,
        layer.volume,
        layer.mute,
        layer.fade_factor,
        master,
    )
}

/// Applies a constant linear gain across interleaved stereo PCM samples.
pub fn apply_gain_in_place(samples: &mut [f32], gain: f32) {
    let g = if gain.is_finite() {
        gain.clamp(0.0, 1.0)
    } else {
        0.0
    };
    if g == 0.0 {
        samples.fill(0.0);
        return;
    }
    if (g - 1.0).abs() <= 1e-6 {
        return;
    }
    for s in samples.iter_mut() {
        *s *= g;
    }
}

/// Applies a linear per-frame gain ramp across interleaved stereo samples to
/// avoid audible clicks during mute, fade, or blackout transitions.
pub fn apply_gain_ramped_stereo(samples: &mut [f32], from_gain: f32, to_gain: f32) {
    let frames = samples.len() / STEREO_CHANNELS;
    if frames == 0 {
        return;
    }
    let g0 = if from_gain.is_finite() {
        from_gain.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let g1 = if to_gain.is_finite() {
        to_gain.clamp(0.0, 1.0)
    } else {
        0.0
    };
    if (g0 - g1).abs() <= 1e-6 {
        apply_gain_in_place(samples, g1);
        return;
    }
    let denom = frames.max(1) as f32;
    for frame in 0..frames {
        let t = (frame as f32 + 1.0) / denom;
        let g = g0 + (g1 - g0) * t;
        samples[frame * STEREO_CHANNELS] *= g;
        samples[frame * STEREO_CHANNELS + 1] *= g;
    }
}

// ============================================================================
// 3. Audio vs PresentationClock Drift Correction
// ============================================================================

/// Recommended correction comparing audio sample clock to `PresentationClock`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum DriftAction {
    /// Drift is inside the inaudible deadband; keep nominal 1.0x playback rate.
    Hold,
    /// Gently adjust playback resample ratio (`0.985..=1.015`) without clicks.
    Resample { rate_factor: f64 },
    /// Drift exceeded hard threshold; step/seek audio clock by `delta_us`.
    HardStep { delta_us: i64 },
}

/// Stateless drift evaluation helper comparing `audio_pts_us` against the
/// authoritative video `presentation_pts_us` (positive drift = audio is behind).
pub fn evaluate_clock_drift(audio_pts_us: u64, presentation_pts_us: u64) -> DriftAction {
    let delta_us = presentation_pts_us as i128 - audio_pts_us as i128;
    let drift_ms = (delta_us as f64) / 1000.0;
    let abs_ms = drift_ms.abs();

    if abs_ms <= DRIFT_DEADBAND_MS {
        return DriftAction::Hold;
    }
    if abs_ms > DRIFT_HARD_STEP_MS {
        let clamped_step = delta_us.clamp(i64::MIN as i128, i64::MAX as i128) as i64;
        return DriftAction::HardStep {
            delta_us: clamped_step,
        };
    }
    // Proportional gentle rate nudge: reaches +/-1.5% near the 250 ms threshold.
    let norm = (abs_ms - DRIFT_DEADBAND_MS) / (DRIFT_HARD_STEP_MS - DRIFT_DEADBAND_MS);
    let mag = (norm * MAX_RESAMPLE_ADJUST).clamp(0.0, MAX_RESAMPLE_ADJUST);
    let rate_factor = if drift_ms > 0.0 {
        1.0 + mag // audio behind -> speed up slightly
    } else {
        1.0 - mag // audio ahead -> slow down slightly
    };
    DriftAction::Resample { rate_factor }
}

// ============================================================================
// 4. Strict Mic / Loopback Feedback Safety Invariant Types
// ============================================================================

/// Read-only audio buffer strictly reserved for mic/loopback FFT analysis.
///
/// By design, `CaptureBuffer` exposes NO conversion into `OutputMixBuffer`,
/// NO mutable slice access, and NO speaker-routing method so live input can
/// never accidentally feed back into stage speakers.
#[derive(Debug, Clone)]
pub struct CaptureBuffer {
    samples: Vec<f32>,
    sample_rate_hz: u32,
}

impl CaptureBuffer {
    pub fn from_analysis_samples(samples: Vec<f32>, sample_rate_hz: u32) -> Self {
        Self {
            samples,
            sample_rate_hz,
        }
    }

    pub fn as_samples(&self) -> &[f32] {
        &self.samples
    }

    pub fn sample_rate_hz(&self) -> u32 {
        self.sample_rate_hz
    }

    /// Computes RMS energy strictly for visualizer/analysis metering.
    pub fn rms_energy(&self) -> f32 {
        if self.samples.is_empty() {
            return 0.0;
        }
        let sum_sq: f64 = self
            .samples
            .iter()
            .filter(|s| s.is_finite())
            .map(|&s| (s as f64) * (s as f64))
            .sum();
        ((sum_sq / self.samples.len() as f64).sqrt() as f32).clamp(0.0, 1.0)
    }
}

/// Speaker output mix buffer accepting ONLY decoded clip/media audio (never `CaptureBuffer`).
#[derive(Debug, Clone)]
pub struct OutputMixBuffer {
    samples: Vec<f32>,
}

impl OutputMixBuffer {
    pub fn new_stereo(frames: usize) -> Self {
        Self {
            samples: vec![0.0; frames * STEREO_CHANNELS],
        }
    }

    pub fn frames(&self) -> usize {
        self.samples.len() / STEREO_CHANNELS
    }

    pub fn as_samples(&self) -> &[f32] {
        &self.samples
    }

    pub fn as_samples_mut(&mut self) -> &mut [f32] {
        &mut self.samples
    }

    /// Clears output buffer to exact silence.
    pub fn clear_silence(&mut self) {
        self.samples.fill(0.0);
    }
}

/// Audio source domain tag enforced by `FeedbackSafetyGuard`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioSourceDomain {
    /// Local media clip audio decoded from disk (allowed on speaker output).
    DecodedMedia,
    /// Live microphone capture (strictly analysis-only; NEVER routed to speakers).
    MicrophoneCapture,
    /// System loopback capture (strictly analysis-only; NEVER routed to speakers).
    SystemLoopbackCapture,
}

/// Runtime feedback-loop guard complementing the `CaptureBuffer` / `OutputMixBuffer`
/// type boundary. Capture domains can never be approved for speaker output.
#[derive(Debug)]
pub struct FeedbackSafetyGuard {
    capture_active: AtomicBool,
}

impl Default for FeedbackSafetyGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl FeedbackSafetyGuard {
    pub fn new() -> Self {
        Self {
            capture_active: AtomicBool::new(false),
        }
    }

    pub fn set_capture_active(&self, active: bool) {
        self.capture_active.store(active, Ordering::Release);
    }

    pub fn is_capture_active(&self) -> bool {
        self.capture_active.load(Ordering::Acquire)
    }

    /// Always returns `true` only for decoded media; mic and loopback capture
    /// are unconditionally blocked from speaker routing to prevent howling/feedback.
    pub const fn may_route_to_speakers(source: AudioSourceDomain) -> bool {
        matches!(source, AudioSourceDomain::DecodedMedia)
    }

    /// Attempts to validate a speaker routing request, returning an explicit error
    /// if a capture source tries to enter the output mix bus.
    pub fn assert_speaker_route_allowed(
        &self,
        source: AudioSourceDomain,
    ) -> Result<(), &'static str> {
        if Self::may_route_to_speakers(source) {
            Ok(())
        } else {
            Err("Capture/loopback input is strictly isolated from speaker output to prevent feedback")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_layer(media_type: &str, volume: f32, mute: bool, enabled: bool, fade: f32) -> LayerAudioState {
        LayerAudioState {
            media_type: media_type.to_string(),
            enabled,
            volume,
            mute,
            fade_factor: fade,
        }
    }

    #[test]
    fn ring_buffer_wraps_cleanly_drops_overflow_and_pads_underruns_with_silence() {
        let rb = AudioRingBuffer::new(3); // rounds up to 4 frames
        assert_eq!(rb.capacity_frames(), 4);
        assert_eq!(rb.available_read_frames(), 0);
        assert_eq!(rb.available_write_frames(), 4);

        // Push 3 stereo frames.
        let written = rb.push_interleaved(&[0.1, -0.1, 0.2, -0.2, 0.3, -0.3]);
        assert_eq!(written, 3);
        assert_eq!(rb.available_read_frames(), 3);

        // Pop 2 frames -> 1 left in ring.
        let mut out = [9.0f32; 4];
        assert_eq!(rb.pop_interleaved_padded(&mut out), 2);
        assert_eq!(out, [0.1, -0.1, 0.2, -0.2]);

        // Push 5 frames (only 3 free -> 2 dropped, wraps around boundary).
        let written2 = rb.push_interleaved(&[
            0.4, -0.4, 0.5, -0.5, 0.6, -0.6, 0.7, -0.7, 0.8, -0.8,
        ]);
        assert_eq!(written2, 3);
        assert_eq!(rb.dropped_frames(), 2);

        // Pop 6 frames into OutputMixBuffer -> 4 live frames + 2 silence-padded frames.
        let mut mix = OutputMixBuffer::new_stereo(6);
        mix.as_samples_mut().fill(1.0);
        assert_eq!(rb.pop_into_output(&mut mix), 4);
        assert_eq!(
            mix.as_samples(),
            &[0.3, -0.3, 0.4, -0.4, 0.5, -0.5, 0.6, -0.6, 0.0, 0.0, 0.0, 0.0]
        );
        assert_eq!(rb.underrun_frames(), 2);

        // NaN/Inf pushed samples are sanitized to silence.
        rb.push_interleaved(&[f32::NAN, f32::INFINITY]);
        let mut clean = [1.0f32; 2];
        assert_eq!(rb.pop_interleaved_padded(&mut clean), 1);
        assert_eq!(clean, [0.0, 0.0]);
    }

    #[test]
    fn effective_volume_matches_playback_engine_rules() {
        let master = MasterAudioState {
            volume: 80.0,
            mute: false,
            blackout: false,
        };
        let audio = make_layer("audio", 50.0, false, true, 0.5);
        assert!((compute_effective_volume(&audio, &master) - 0.2).abs() < 1e-6);

        let video = make_layer("video", 100.0, false, true, 1.0);
        assert!((compute_effective_volume(&video, &master) - 0.8).abs() < 1e-6);

        // Image/text/camera layers always output 0 gain.
        assert_eq!(
            compute_effective_volume(&make_layer("image", 100.0, false, true, 1.0), &master),
            0.0
        );
        assert_eq!(
            compute_effective_volume(&make_layer("text", 100.0, false, true, 1.0), &master),
            0.0
        );
        // Layer mute, disabled, master mute, and blackout force silence.
        assert_eq!(
            compute_effective_volume(&make_layer("audio", 100.0, true, true, 1.0), &master),
            0.0
        );
        assert_eq!(
            compute_effective_volume(&make_layer("audio", 100.0, false, false, 1.0), &master),
            0.0
        );
        assert_eq!(
            compute_effective_volume(
                &audio,
                &MasterAudioState {
                    mute: true,
                    ..master
                }
            ),
            0.0
        );
        assert_eq!(
            compute_effective_volume(
                &audio,
                &MasterAudioState {
                    blackout: true,
                    ..master
                }
            ),
            0.0
        );
        // Non-finite inputs fail safe to 0.
        assert_eq!(
            compute_effective_volume(&make_layer("audio", f32::NAN, false, true, 1.0), &master),
            0.0
        );

        // Ramped gain avoids sudden step from 1.0 to 0.0.
        let mut buf = [1.0f32, 1.0, 1.0, 1.0];
        apply_gain_ramped_stereo(&mut buf, 1.0, 0.0);
        assert!((buf[0] - 0.5).abs() < 1e-6);
        assert!((buf[2] - 0.0).abs() < 1e-6);
    }

    #[test]
    fn clock_drift_correction_holds_deadband_resamples_small_and_steps_large() {
        // Inside 15 ms deadband -> Hold.
        assert_eq!(evaluate_clock_drift(1_000_000, 1_010_000), DriftAction::Hold);
        assert_eq!(evaluate_clock_drift(1_010_000, 1_000_000), DriftAction::Hold);

        // Audio behind by 100 ms -> gentle speed-up (> 1.0, <= 1.015).
        match evaluate_clock_drift(1_000_000, 1_100_000) {
            DriftAction::Resample { rate_factor } => {
                assert!(rate_factor > 1.0 && rate_factor <= 1.0 + MAX_RESAMPLE_ADJUST);
            }
            other => panic!("expected Resample, got {:?}", other),
        }

        // Audio ahead by 100 ms -> gentle slow-down (< 1.0, >= 0.985).
        match evaluate_clock_drift(1_100_000, 1_000_000) {
            DriftAction::Resample { rate_factor } => {
                assert!(rate_factor < 1.0 && rate_factor >= 1.0 - MAX_RESAMPLE_ADJUST);
            }
            other => panic!("expected Resample, got {:?}", other),
        }

        // Large drift (> 250 ms) -> HardStep with signed microsecond delta.
        assert_eq!(
            evaluate_clock_drift(1_000_000, 1_400_000),
            DriftAction::HardStep { delta_us: 400_000 }
        );
        assert_eq!(
            evaluate_clock_drift(1_400_000, 1_000_000),
            DriftAction::HardStep { delta_us: -400_000 }
        );
    }

    #[test]
    fn feedback_safety_blocks_capture_and_loopback_from_speaker_output() {
        let guard = FeedbackSafetyGuard::new();
        guard.set_capture_active(true);
        assert!(guard.is_capture_active());

        assert!(FeedbackSafetyGuard::may_route_to_speakers(
            AudioSourceDomain::DecodedMedia
        ));
        assert!(!FeedbackSafetyGuard::may_route_to_speakers(
            AudioSourceDomain::MicrophoneCapture
        ));
        assert!(!FeedbackSafetyGuard::may_route_to_speakers(
            AudioSourceDomain::SystemLoopbackCapture
        ));

        assert!(guard
            .assert_speaker_route_allowed(AudioSourceDomain::DecodedMedia)
            .is_ok());
        assert!(guard
            .assert_speaker_route_allowed(AudioSourceDomain::MicrophoneCapture)
            .is_err());
        assert!(guard
            .assert_speaker_route_allowed(AudioSourceDomain::SystemLoopbackCapture)
            .is_err());

        // CaptureBuffer remains analysis-only.
        let cap = CaptureBuffer::from_analysis_samples(vec![0.5, -0.5, 0.5, -0.5], 48_000);
        assert_eq!(cap.sample_rate_hz(), 48_000);
        assert!((cap.rms_energy() - 0.5).abs() < 1e-6);
    }

    #[test]
    fn ring_buffer_clear_drops_stale_frames_and_preserves_post_clear_frames() {
        let rb = AudioRingBuffer::new(8);
        assert_eq!(rb.push_interleaved(&[0.1, -0.1, 0.2, -0.2, 0.3, -0.3]), 3);
        rb.clear();
        assert!(rb.has_pending_clear());

        // New frames pushed after clear() must survive the consumer flush.
        assert_eq!(rb.push_interleaved(&[0.8, -0.8, 0.9, -0.9]), 2);
        let mut out = [0.0f32; 6];
        let popped = rb.pop_interleaved_padded(&mut out);
        assert_eq!(popped, 2);
        assert_eq!(out, [0.8, -0.8, 0.9, -0.9, 0.0, 0.0]);
        assert!(!rb.has_pending_clear());
    }

    #[test]
    fn ring_buffer_clear_works_when_full_without_dropping_new_frames() {
        let rb = AudioRingBuffer::new(4);
        assert_eq!(
            rb.push_interleaved(&[0.1, 0.1, 0.2, 0.2, 0.3, 0.3, 0.4, 0.4]),
            4
        );
        rb.clear();
        let mut out = [1.0f32; 4];
        assert_eq!(rb.pop_interleaved_padded(&mut out), 0);
        assert_eq!(out, [0.0, 0.0, 0.0, 0.0]);
        assert_eq!(rb.available_read_frames(), 0);
    }

    #[test]
    fn zero_alloc_effective_audio_gain_matches_rules_and_handles_non_finite() {
        let master = MasterAudioState {
            volume: 80.0,
            mute: false,
            blackout: false,
        };
        assert!((compute_effective_audio_gain(true, 50.0, false, 0.5, &master) - 0.2).abs() < 1e-6);
        assert_eq!(compute_effective_audio_gain(false, 100.0, false, 1.0, &master), 0.0);
        assert_eq!(compute_effective_audio_gain(true, f32::NAN, false, 1.0, &master), 0.0);
        assert_eq!(compute_effective_audio_gain(true, 100.0, true, 1.0, &master), 0.0);
        let blackout_master = MasterAudioState { blackout: true, ..master };
        assert_eq!(compute_effective_audio_gain(true, 100.0, false, 1.0, &blackout_master), 0.0);
    }
}

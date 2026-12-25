//! Pure-Rust real-time radix-2 Cooley-Tukey FFT, band extractor, and beat detector.
//!
//! Zero external crates (`std` only) and zero heap allocations per steady-state
//! callback when using `process_into`. Produces `VisualizerSyncFrame` values
//! directly consumable by `visualizer_native::build_visualizer_draw_batch`.

use super::visualizer_native::VisualizerSyncFrame;
use std::f32::consts::TAU;

/// Default FFT window size (512 samples ≈ 10.7 ms @ 48 kHz).
pub const DEFAULT_FFT_SIZE: usize = 512;

/// Default compact frequency bin count matching frontend `VisualizerSyncFrame`.
pub const DEFAULT_BIN_COUNT: usize = 64;

/// Default waveform preview sample count matching frontend `VisualizerSyncFrame`.
pub const DEFAULT_WAVE_COUNT: usize = 64;

/// Result of a single FFT + beat analysis frame.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct BeatAnalysis {
    /// True on the frame a musical onset/beat is detected.
    pub is_beat: bool,
    /// Normalized beat strength (`0.0..=1.0`).
    pub beat_strength: f32,
    /// Positive half-wave rectified spectral energy flux (`>= 0.0`).
    pub spectral_flux: f32,
}

/// Zero-allocation real-time audio spectrum analyzer and onset/beat detector.
///
/// Precomputes bit-reversal indices, twiddle factors, and Hann window weights
/// once at construction so `process_into` performs zero heap allocations and
/// zero trigonometric calls per audio callback.
pub struct RealtimeFftAnalyzer {
    fft_size: usize,
    log2_n: usize,
    half_n: usize,
    sample_rate_hz: f32,
    bin_count: usize,
    wave_count: usize,
    smoothing: f32,
    hann: Box<[f32]>,
    hann_norm: f32,
    bit_rev: Box<[usize]>,
    twiddle_cos: Box<[f32]>,
    twiddle_sin: Box<[f32]>,
    re: Box<[f32]>,
    im: Box<[f32]>,
    prev_mag: Box<[f32]>,
    smooth_bins: Box<[f32]>,
    bass_smooth: f32,
    mid_smooth: f32,
    high_smooth: f32,
    flux_avg: f32,
    flux_var: f32,
    cooldown_frames: u32,
    cooldown_remaining: u32,
    sensitivity: f32,
}

impl RealtimeFftAnalyzer {
    /// Creates a new analyzer. `fft_size` is clamped to `[64, 4096]` and rounded
    /// down to the nearest power of two if needed.
    pub fn new(sample_rate_hz: u32, fft_size: usize) -> Self {
        let clamped = fft_size.clamp(64, 4096);
        let n = if clamped.is_power_of_two() {
            clamped
        } else {
            clamped.next_power_of_two() >> 1
        };
        let log2_n = n.trailing_zeros() as usize;
        let half_n = n / 2;
        let sr = (sample_rate_hz.max(8_000)) as f32;

        // Precompute Hann window and coherent gain normalization factor.
        let mut hann = vec![0.0f32; n];
        let mut hann_sum = 0.0f32;
        let denom = (n - 1).max(1) as f32;
        for (i, w) in hann.iter_mut().enumerate() {
            let val = 0.5 * (1.0 - (TAU * i as f32 / denom).cos());
            *w = val;
            hann_sum += val;
        }
        let hann_norm = if hann_sum > 1e-6 {
            2.0 / hann_sum
        } else {
            1.0 / n as f32
        };

        // Precompute bit-reversal permutation table.
        let mut bit_rev = vec![0usize; n];
        for (i, slot) in bit_rev.iter_mut().enumerate() {
            let mut x = i;
            let mut r = 0usize;
            for _ in 0..log2_n {
                r = (r << 1) | (x & 1);
                x >>= 1;
            }
            *slot = r;
        }

        // Precompute twiddle factors for stages of size 2..=N.
        let mut twiddle_cos = vec![0.0f32; half_n];
        let mut twiddle_sin = vec![0.0f32; half_n];
        for k in 0..half_n {
            let angle = -TAU * k as f32 / n as f32;
            twiddle_cos[k] = angle.cos();
            twiddle_sin[k] = angle.sin();
        }

        Self {
            fft_size: n,
            log2_n,
            half_n,
            sample_rate_hz: sr,
            bin_count: DEFAULT_BIN_COUNT,
            wave_count: DEFAULT_WAVE_COUNT,
            smoothing: 0.72,
            hann: hann.into_boxed_slice(),
            hann_norm,
            bit_rev: bit_rev.into_boxed_slice(),
            twiddle_cos: twiddle_cos.into_boxed_slice(),
            twiddle_sin: twiddle_sin.into_boxed_slice(),
            re: vec![0.0f32; n].into_boxed_slice(),
            im: vec![0.0f32; n].into_boxed_slice(),
            prev_mag: vec![0.0f32; half_n].into_boxed_slice(),
            smooth_bins: vec![0.0f32; DEFAULT_BIN_COUNT].into_boxed_slice(),
            bass_smooth: 0.0,
            mid_smooth: 0.0,
            high_smooth: 0.0,
            flux_avg: 0.0,
            flux_var: 0.0,
            cooldown_frames: 6,
            cooldown_remaining: 0,
            sensitivity: 1.45,
        }
    }

    pub fn fft_size(&self) -> usize {
        self.fft_size
    }

    pub fn set_smoothing(&mut self, smoothing: f32) {
        self.smoothing = if smoothing.is_finite() {
            smoothing.clamp(0.0, 0.95)
        } else {
            0.72
        };
    }

    pub fn set_beat_cooldown_frames(&mut self, frames: u32) {
        self.cooldown_frames = frames.clamp(1, 60);
    }

    pub fn set_beat_sensitivity(&mut self, sensitivity: f32) {
        self.sensitivity = if sensitivity.is_finite() {
            sensitivity.clamp(0.5, 4.0)
        } else {
            1.45
        };
    }

    /// Pre-sizes a `VisualizerSyncFrame` so subsequent `process_into` calls allocate zero bytes.
    pub fn allocate_output_frame(&self) -> VisualizerSyncFrame {
        VisualizerSyncFrame {
            bins: vec![0u8; self.bin_count],
            wave: vec![128u8; self.wave_count],
            bass: 0.0,
            mid: 0.0,
            high: 0.0,
        }
    }

    /// Resets smoothed spectrum and beat detector history to silence.
    pub fn reset(&mut self) {
        self.re.fill(0.0);
        self.im.fill(0.0);
        self.prev_mag.fill(0.0);
        self.smooth_bins.fill(0.0);
        self.bass_smooth = 0.0;
        self.mid_smooth = 0.0;
        self.high_smooth = 0.0;
        self.flux_avg = 0.0;
        self.flux_var = 0.0;
        self.cooldown_remaining = 0;
    }

    /// Convenience helper allocating a fresh frame (for tests/non-realtime callers).
    pub fn process(&mut self, mono_samples: &[f32]) -> (VisualizerSyncFrame, BeatAnalysis) {
        let mut frame = self.allocate_output_frame();
        let beat = self.process_into(mono_samples, &mut frame);
        (frame, beat)
    }

    /// Runs windowed radix-2 FFT, band extraction, and beat detection in place.
    /// Performs **zero heap allocations** when `out.bins.len() == 64` and `out.wave.len() == 64`.
    pub fn process_into(&mut self, mono_samples: &[f32], out: &mut VisualizerSyncFrame) -> BeatAnalysis {
        if out.bins.len() != self.bin_count {
            out.bins.resize(self.bin_count, 0);
        }
        if out.wave.len() != self.wave_count {
            out.wave.resize(self.wave_count, 128);
        }

        // 1. Copy sanitized, Hann-windowed samples into bit-reversed scratch slots.
        let n = self.fft_size;
        for i in 0..n {
            let raw = mono_samples.get(i).copied().unwrap_or(0.0);
            let clean = sanitize_sample(raw);
            let dst = self.bit_rev[i];
            self.re[dst] = clean * self.hann[i];
            self.im[dst] = 0.0;
        }

        // Downsample time-domain waveform directly into `out.wave` (`128` = silence).
        let wave_src_len = mono_samples.len().min(n).max(1);
        for wi in 0..self.wave_count {
            let idx = (wi * wave_src_len) / self.wave_count;
            let raw = mono_samples.get(idx).copied().unwrap_or(0.0);
            let clean = sanitize_sample(raw);
            out.wave[wi] = ((clean * 127.0) + 128.0).round().clamp(0.0, 255.0) as u8;
        }

        // 2. Iterative in-place radix-2 Cooley-Tukey FFT (zero allocations, zero trig).
        let mut size = 2usize;
        for _stage in 0..self.log2_n {
            let half = size / 2;
            let step = n / size;
            let mut start = 0usize;
            while start < n {
                for j in 0..half {
                    let tw_idx = j * step;
                    let wr = self.twiddle_cos[tw_idx];
                    let wi = self.twiddle_sin[tw_idx];

                    let even = start + j;
                    let odd = even + half;

                    let tr = wr * self.re[odd] - wi * self.im[odd];
                    let ti = wr * self.im[odd] + wi * self.re[odd];

                    self.re[odd] = self.re[even] - tr;
                    self.im[odd] = self.im[even] - ti;
                    self.re[even] += tr;
                    self.im[even] += ti;
                }
                start += size;
            }
            size <<= 1;
        }

        // 3. Extract normalized magnitudes, band energies, and positive spectral flux.
        let hz_per_bin = self.sample_rate_hz / n as f32;
        let mut bass_sum = 0.0f32;
        let mut bass_cnt = 0u32;
        let mut mid_sum = 0.0f32;
        let mut mid_cnt = 0u32;
        let mut high_sum = 0.0f32;
        let mut high_cnt = 0u32;
        let mut flux = 0.0f32;

        for k in 0..self.half_n {
            let rr = self.re[k];
            let ii = self.im[k];
            // DC bin (k == 0) is scaled by 0.5 since it has no negative-frequency mirror.
            let scale = if k == 0 {
                self.hann_norm * 0.5
            } else {
                self.hann_norm
            };
            let mag = (rr * rr + ii * ii).sqrt() * scale;
            let clean_mag = if mag.is_finite() { mag.clamp(0.0, 1.0) } else { 0.0 };

            // Weight low/mid spectral flux more heavily so kicks & snares drive beats cleanly.
            let freq = k as f32 * hz_per_bin;
            if k > 0 && clean_mag > self.prev_mag[k] {
                let weight = if freq <= 250.0 {
                    2.0
                } else if freq <= 2_000.0 {
                    1.0
                } else {
                    0.45
                };
                flux += (clean_mag - self.prev_mag[k]) * weight;
            }
            self.prev_mag[k] = clean_mag;

            if (20.0..=250.0).contains(&freq) {
                bass_sum += clean_mag;
                bass_cnt += 1;
            } else if freq > 250.0 && freq <= 2_000.0 {
                mid_sum += clean_mag;
                mid_cnt += 1;
            } else if freq > 2_000.0 && freq <= 12_000.0 {
                high_sum += clean_mag;
                high_cnt += 1;
            }
        }

        // Map raw FFT bins into compact 64-bin output with exponential smoothing.
        let alpha = self.smoothing;
        let inv_alpha = 1.0 - alpha;
        for bi in 0..self.bin_count {
            let lo = (bi * self.half_n) / self.bin_count;
            let hi = (((bi + 1) * self.half_n) / self.bin_count).max(lo + 1).min(self.half_n);
            let mut peak = 0.0f32;
            for k in lo..hi {
                if self.prev_mag[k] > peak {
                    peak = self.prev_mag[k];
                }
            }
            let smoothed = self.smooth_bins[bi] * alpha + peak * inv_alpha;
            self.smooth_bins[bi] = smoothed;
            out.bins[bi] = (smoothed * 255.0).round().clamp(0.0, 255.0) as u8;
        }

        let bass_raw = if bass_cnt > 0 { bass_sum / bass_cnt as f32 } else { 0.0 };
        let mid_raw = if mid_cnt > 0 { mid_sum / mid_cnt as f32 } else { 0.0 };
        let high_raw = if high_cnt > 0 { high_sum / high_cnt as f32 } else { 0.0 };

        // Attack quickly and decay smoothly so visual reactivity feels tight.
        self.bass_smooth = smooth_band(self.bass_smooth, bass_raw, alpha);
        self.mid_smooth = smooth_band(self.mid_smooth, mid_raw, alpha);
        self.high_smooth = smooth_band(self.high_smooth, high_raw, alpha);

        out.bass = self.bass_smooth;
        out.mid = self.mid_smooth;
        out.high = self.high_smooth;

        // 4. Adaptive energy-flux beat detector with cooldown.
        let flux_clean = if flux.is_finite() { flux.max(0.0) } else { 0.0 };
        let diff = flux_clean - self.flux_avg;
        let std_dev = self.flux_var.max(0.0).sqrt();
        let threshold = (self.flux_avg + std_dev * self.sensitivity).max(0.18);

        let mut is_beat = false;
        let mut beat_strength = 0.0f32;
        if self.cooldown_remaining > 0 {
            self.cooldown_remaining -= 1;
        } else if flux_clean > threshold {
            is_beat = true;
            beat_strength = ((flux_clean - threshold) / threshold.max(0.05)).clamp(0.25, 1.0);
            self.cooldown_remaining = self.cooldown_frames;
        }

        // Update exponential moving mean and variance AFTER threshold check so
        // the current onset does not mask itself.
        const STAT_ALPHA: f32 = 0.90;
        self.flux_avg = self.flux_avg * STAT_ALPHA + flux_clean * (1.0 - STAT_ALPHA);
        self.flux_var = self.flux_var * STAT_ALPHA + (diff * diff) * (1.0 - STAT_ALPHA);

        BeatAnalysis {
            is_beat,
            beat_strength,
            spectral_flux: flux_clean,
        }
    }

    /// Returns the index of the strongest non-DC magnitude bin from the last FFT pass.
    pub fn dominant_bin(&self) -> (usize, f32) {
        let mut best_idx = 0usize;
        let mut best_val = 0.0f32;
        for k in 1..self.half_n {
            if self.prev_mag[k] > best_val {
                best_val = self.prev_mag[k];
                best_idx = k;
            }
        }
        (best_idx, best_val)
    }

    /// Returns the DC bin (`k = 0`) magnitude from the last FFT pass.
    pub fn dc_magnitude(&self) -> f32 {
        self.prev_mag.first().copied().unwrap_or(0.0)
    }
}

#[inline]
fn sanitize_sample(s: f32) -> f32 {
    if s.is_finite() {
        s.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

#[inline]
fn smooth_band(prev: f32, next: f32, smoothing: f32) -> f32 {
    let clamped = if next.is_finite() { next.clamp(0.0, 1.0) } else { 0.0 };
    if clamped >= prev {
        // Fast attack for crisp kicks/transients.
        prev * 0.25 + clamped * 0.75
    } else {
        prev * smoothing + clamped * (1.0 - smoothing)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_outputs_zero_bins_centered_wave_and_no_beat() {
        let mut fft = RealtimeFftAnalyzer::new(48_000, 512);
        let silence = vec![0.0f32; 512];
        let (frame, beat) = fft.process(&silence);
        assert!(frame.bins.iter().all(|&b| b == 0));
        assert!(frame.wave.iter().all(|&w| w == 128));
        assert_eq!(frame.bass, 0.0);
        assert_eq!(frame.mid, 0.0);
        assert_eq!(frame.high, 0.0);
        assert!(!beat.is_beat);
        assert_eq!(beat.spectral_flux, 0.0);
    }

    #[test]
    fn dc_offset_concentrates_energy_in_bin_zero() {
        let mut fft = RealtimeFftAnalyzer::new(48_000, 256);
        fft.set_smoothing(0.0);
        let dc = vec![0.75f32; 256];
        let (frame, _beat) = fft.process(&dc);
        let dc_mag = fft.dc_magnitude();
        assert!((dc_mag - 0.75).abs() < 0.05, "expected DC ~0.75, got {dc_mag}");
        assert!(frame.bins[0] > 170);
        // Symmetric Hann window puts main-lobe energy into k=0 and k=1; bins k>=2 stay near zero.
        let max_sidelobe = fft.prev_mag[2..].iter().copied().fold(0.0f32, f32::max);
        assert!(
            max_sidelobe < 0.05,
            "expected minimal sidelobe leakage for k>=2, got {max_sidelobe}"
        );
    }

    #[test]
    fn pure_sine_wave_peaks_at_exact_target_bin() {
        let sr = 48_000u32;
        let n = 512usize;
        let target_bin = 16usize; // 16 * 48000 / 512 = 1500 Hz (mid band)
        let freq = target_bin as f32 * sr as f32 / n as f32;
        let signal: Vec<f32> = (0..n)
            .map(|i| (TAU * freq * i as f32 / sr as f32).sin())
            .collect();

        let mut fft = RealtimeFftAnalyzer::new(sr, n);
        fft.set_smoothing(0.0);
        let (frame, _beat) = fft.process(&signal);
        let (peak_bin, peak_mag) = fft.dominant_bin();
        assert_eq!(peak_bin, target_bin);
        assert!(peak_mag > 0.85, "expected peak near 1.0, got {peak_mag}");
        assert!(frame.mid > frame.bass && frame.mid > frame.high);
    }

    #[test]
    fn nan_and_inf_inputs_are_clamped_safely() {
        let mut fft = RealtimeFftAnalyzer::new(48_000, 256);
        let bad = vec![f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 99.0, -99.0];
        let mut padded = vec![0.0f32; 256];
        for i in 0..bad.len() {
            padded[i] = bad[i];
        }
        let (frame, beat) = fft.process(&padded);
        assert!(frame.bass.is_finite());
        assert!(frame.mid.is_finite());
        assert!(frame.high.is_finite());
        assert!(beat.spectral_flux.is_finite());
        assert!(beat.beat_strength.is_finite());
    }

    #[test]
    fn beat_detector_fires_on_onset_and_respects_cooldown() {
        let sr = 48_000u32;
        let n = 512usize;
        let kick_freq = 93.75f32; // bin 1 (bass band)
        let silence = vec![0.0f32; n];
        let kick: Vec<f32> = (0..n)
            .map(|i| (TAU * kick_freq * i as f32 / sr as f32).sin())
            .collect();

        let mut fft = RealtimeFftAnalyzer::new(sr, n);
        fft.set_beat_cooldown_frames(5);

        // Prime baseline with silence.
        for _ in 0..8 {
            let (_, b) = fft.process(&silence);
            assert!(!b.is_beat);
        }

        // First kick onset should trigger a beat.
        let (_, onset) = fft.process(&kick);
        assert!(onset.is_beat, "expected beat onset on kick impulse");
        assert!(onset.beat_strength >= 0.25 && onset.beat_strength <= 1.0);

        // Immediate follow-up frames must stay suppressed by cooldown.
        for _ in 0..4 {
            let (_, suppressed) = fft.process(&kick);
            assert!(!suppressed.is_beat, "cooldown should suppress double-trigger");
        }
    }

    #[test]
    fn process_into_reuses_output_buffers_without_reallocation() {
        let mut fft = RealtimeFftAnalyzer::new(48_000, 256);
        let mut out = fft.allocate_output_frame();
        let bins_ptr = out.bins.as_ptr();
        let wave_ptr = out.wave.as_ptr();
        let bins_cap = out.bins.capacity();
        let wave_cap = out.wave.capacity();
        let signal: Vec<f32> = (0..256).map(|i| (TAU * 8.0 * i as f32 / 256.0).sin()).collect();

        for _ in 0..10 {
            let _ = fft.process_into(&signal, &mut out);
        }
        assert_eq!(out.bins.as_ptr(), bins_ptr);
        assert_eq!(out.wave.as_ptr(), wave_ptr);
        assert_eq!(out.bins.capacity(), bins_cap);
        assert_eq!(out.wave.capacity(), wave_cap);
    }
}

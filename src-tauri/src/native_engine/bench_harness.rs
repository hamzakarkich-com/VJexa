//! Standalone benchmark and soak-test harness for VJexa's native engine.
//!
//! Deliberately kept out of the live UI. Measures real frame timings,
//! p95/p99 latency, dropped frames against target refresh interval, and
//! estimated GPU VRAM footprint for multi-layer mixes (e.g. 4× 1080p60 +
//! visualizer + multi-slice output mapping).

use serde::{Deserialize, Serialize};

/// Configuration for a headless soak/benchmark run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchmarkConfig {
    pub layer_count: usize,
    pub width: u32,
    pub height: u32,
    pub target_fps: f64,
    pub warmup_frames: usize,
    pub measured_frames: usize,
    pub include_visualizer: bool,
    pub mapping_slices: usize,
}

impl BenchmarkConfig {
    /// Standard Phase 4 soak profile: 4× 1080p60 + visualizer + 2-slice mapping.
    pub fn soak_4x_1080p60() -> Self {
        Self {
            layer_count: 4,
            width: 1920,
            height: 1080,
            target_fps: 60.0,
            warmup_frames: 60,
            measured_frames: 600,
            include_visualizer: true,
            mapping_slices: 2,
        }
    }

    pub fn target_frame_budget_ms(&self) -> f64 {
        let fps = if self.target_fps.is_finite() && self.target_fps > 0.0 {
            self.target_fps
        } else {
            60.0
        };
        1000.0 / fps
    }
}

/// Aggregated timing and VRAM report computed from measured frame samples.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchmarkReport {
    pub config: BenchmarkConfig,
    pub sample_count: usize,
    #[serde(default)]
    pub target_frame_budget_ms: f64,
    #[serde(default)]
    pub min_frame_ms: f64,
    pub avg_frame_ms: f64,
    pub p95_frame_ms: f64,
    pub p99_frame_ms: f64,
    pub max_frame_ms: f64,
    pub dropped_frames: usize,
    pub estimated_vram_bytes: u64,
    #[serde(default)]
    pub estimated_vram_mb: f64,
    #[serde(default)]
    pub soak_mode: String,
    pub passed_frame_budget: bool,
}

/// Estimates uncompressed RGBA8 + double-buffered swapchain VRAM for a scenario.
pub fn estimate_scenario_vram_bytes(cfg: &BenchmarkConfig) -> u64 {
    let pixels = u64::from(cfg.width.max(1)) * u64::from(cfg.height.max(1));
    let rgba_plane = pixels.saturating_mul(4);
    let layer_surfaces = rgba_plane.saturating_mul(cfg.layer_count as u64);
    let swapchain = rgba_plane.saturating_mul(2);
    let mapping_offscreen = if cfg.mapping_slices > 0 { rgba_plane } else { 0 };
    let visualizer_buffer = if cfg.include_visualizer { 256 * 1024 } else { 0 };
    layer_surfaces
        .saturating_add(swapchain)
        .saturating_add(mapping_offscreen)
        .saturating_add(visualizer_buffer)
}

/// Computes a nearest-rank percentile (`p` in `0.0..=1.0`) from non-empty sorted samples.
pub fn compute_percentile_ms(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let clamped = p.clamp(0.0, 1.0);
    let idx = ((sorted.len() - 1) as f64 * clamped).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

/// Builds a `BenchmarkReport` directly from measured frame-time milliseconds.
pub fn summarize_samples(cfg: &BenchmarkConfig, raw_samples_ms: &[f64]) -> BenchmarkReport {
    summarize_samples_with_mode(cfg, raw_samples_ms, "cpu_fft_mapping_only")
}

/// Builds a `BenchmarkReport` with an explicit execution mode label so CPU-only
/// microbenchmarks are never confused with full physical GPU compositor runs.
pub fn summarize_samples_with_mode(
    cfg: &BenchmarkConfig,
    raw_samples_ms: &[f64],
    soak_mode: &str,
) -> BenchmarkReport {
    let mut samples: Vec<f64> = raw_samples_ms
        .iter()
        .copied()
        .filter(|v| v.is_finite() && *v >= 0.0)
        .collect();
    samples.sort_by(|a, b| a.total_cmp(b));

    let budget_ms = cfg.target_frame_budget_ms();
    let count = samples.len();
    let sum: f64 = samples.iter().sum();
    let min = samples.first().copied().unwrap_or(0.0);
    let avg = if count > 0 { sum / count as f64 } else { 0.0 };
    let p95 = compute_percentile_ms(&samples, 0.95);
    let p99 = compute_percentile_ms(&samples, 0.99);
    let max = samples.last().copied().unwrap_or(0.0);
    let dropped = samples.iter().filter(|&&v| v > budget_ms).count();
    let estimated_vram_bytes = estimate_scenario_vram_bytes(cfg);
    let estimated_vram_mb = estimated_vram_bytes as f64 / (1024.0 * 1024.0);

    BenchmarkReport {
        config: cfg.clone(),
        sample_count: count,
        target_frame_budget_ms: budget_ms,
        min_frame_ms: min,
        avg_frame_ms: avg,
        p95_frame_ms: p95,
        p99_frame_ms: p99,
        max_frame_ms: max,
        dropped_frames: dropped,
        estimated_vram_bytes,
        estimated_vram_mb,
        soak_mode: soak_mode.to_string(),
        passed_frame_budget: count > 0 && p95 <= budget_ms,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summarizes_measured_samples_accurately() {
        let cfg = BenchmarkConfig::soak_4x_1080p60();
        let samples = [4.0, 5.0, 6.0, 8.0, 12.0, 18.0];
        let report = summarize_samples(&cfg, &samples);
        assert_eq!(report.sample_count, 6);
        assert_eq!(report.min_frame_ms, 4.0);
        assert_eq!(report.dropped_frames, 1); // 18.0 > 16.667 ms
        assert_eq!(report.max_frame_ms, 18.0);
        assert!((report.target_frame_budget_ms - (1000.0 / 60.0)).abs() < 1e-6);
        assert!(!report.passed_frame_budget);
        assert!(report.estimated_vram_bytes > 50 * 1024 * 1024);
        assert!((report.estimated_vram_mb - (report.estimated_vram_bytes as f64 / (1024.0 * 1024.0))).abs() < 1e-6);
        assert_eq!(report.soak_mode, "cpu_fft_mapping_only");
    }

    #[test]
    fn handles_budget_boundary_and_custom_soak_mode() {
        let cfg = BenchmarkConfig::soak_4x_1080p60();
        let budget = cfg.target_frame_budget_ms();
        let report = summarize_samples_with_mode(&cfg, &[budget, budget, budget], "d3d11_gpu_soak");
        assert_eq!(report.dropped_frames, 0);
        assert!(report.passed_frame_budget);
        assert_eq!(report.soak_mode, "d3d11_gpu_soak");
        assert_eq!(report.min_frame_ms, budget);
        assert_eq!(report.max_frame_ms, budget);
    }

    #[test]
    fn handles_empty_and_non_finite_samples() {
        let cfg = BenchmarkConfig::soak_4x_1080p60();
        let report = summarize_samples(&cfg, &[f64::NAN, -1.0, f64::INFINITY]);
        assert_eq!(report.sample_count, 0);
        assert_eq!(report.min_frame_ms, 0.0);
        assert_eq!(report.max_frame_ms, 0.0);
        assert!(!report.passed_frame_budget);
    }

    /// Run explicitly on Windows hardware:
    /// `cargo test --manifest-path src-tauri/Cargo.toml soak_4x_1080p60_harness -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn soak_4x_1080p60_harness() {
        use super::super::fft::RealtimeFftAnalyzer;
        use super::super::output_mapping::OutputMappingConfig;
        use std::time::Instant;

        let cfg = BenchmarkConfig::soak_4x_1080p60();
        let mut fft = RealtimeFftAnalyzer::new(48_000, 1024);
        let mut out = fft.allocate_output_frame();
        let mono = vec![0.25f32; 1024];
        let mapping = OutputMappingConfig::default();
        let mut samples = Vec::with_capacity(cfg.measured_frames);

        for i in 0..(cfg.warmup_frames + cfg.measured_frames) {
            let t0 = Instant::now();
            let _ = fft.process_into(&mono, &mut out);
            let _ = mapping.resolve_active_slices();
            let dt_ms = t0.elapsed().as_secs_f64() * 1000.0;
            if i >= cfg.warmup_frames {
                samples.push(dt_ms);
            }
        }

        // Note: This harness currently exercises the CPU FFT + output mapping path only;
        // full GPU compositor/D3D11VA timings must be captured on physical Windows GPU hardware.
        let report = summarize_samples_with_mode(&cfg, &samples, "cpu_fft_mapping_only");
        println!(
            "SOAK SUMMARY [{}]: n={} min={:.3}ms avg={:.3}ms p95={:.3}ms p99={:.3}ms max={:.3}ms dropped={}/{} budget={:.3}ms est_vram={:.2}MB passed={}",
            report.soak_mode,
            report.sample_count,
            report.min_frame_ms,
            report.avg_frame_ms,
            report.p95_frame_ms,
            report.p99_frame_ms,
            report.max_frame_ms,
            report.dropped_frames,
            report.sample_count,
            report.target_frame_budget_ms,
            report.estimated_vram_mb,
            report.passed_frame_budget,
        );
        println!(
            "{}",
            serde_json::to_string_pretty(&report).expect("serialize benchmark report")
        );
    }

    /// Run explicitly on physical Windows GPU hardware:
    /// `cargo test --manifest-path src-tauri/Cargo.toml soak_4x_1080p60_d3d11_gpu_harness -- --ignored --nocapture`
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn soak_4x_1080p60_d3d11_gpu_harness() {
        let cfg = BenchmarkConfig::soak_4x_1080p60();
        let report = super::super::d3d11_backend::run_d3d11_soak_benchmark(&cfg)
            .expect("D3D11 offscreen soak benchmark failed");
        println!(
            "SOAK SUMMARY [{}]: n={} min={:.3}ms avg={:.3}ms p95={:.3}ms p99={:.3}ms max={:.3}ms dropped={}/{} budget={:.3}ms est_vram={:.2}MB passed={}",
            report.soak_mode,
            report.sample_count,
            report.min_frame_ms,
            report.avg_frame_ms,
            report.p95_frame_ms,
            report.p99_frame_ms,
            report.max_frame_ms,
            report.dropped_frames,
            report.sample_count,
            report.target_frame_budget_ms,
            report.estimated_vram_mb,
            report.passed_frame_budget,
        );
        println!(
            "{}",
            serde_json::to_string_pretty(&report).expect("serialize benchmark report")
        );
    }
}

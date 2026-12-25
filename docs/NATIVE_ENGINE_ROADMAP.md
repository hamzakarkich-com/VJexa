# VJexa Native Engine Roadmap

Status of the hybrid WebView2 / Rust / Direct3D 11 engine in **VJexa** (`v0.2.2`).

## Implemented & Active (Phases 0–2)

| Area | Status | Notes |
| --- | --- | --- |
| **Native D3D11 Output Window (`HWND`) & Swapchain** | Implemented | Dedicated borderless window, `DXGI_SWAP_EFFECT_FLIP_DISCARD`, parked reuse across open/close cycles, VSync pacing, bounded `DEVICE_REMOVED`/`DEVICE_RESET` recovery, `Auto`/`GPU`/`CPU` (WARP) compute modes. |
| **GPU Compositor & Blend Modes** | Implemented | Premultiplied-alpha HLSL passes for `NV12`, `YUV420p`, `BGRA8`/`RGBA8` with `normal`, `screen`, `add`, `multiply`. |
| **Native Still Image Layers** | Implemented | Pure-Rust `image` crate (`png`/`jpeg`/`webp`/`bmp`) with VRAM budget downscaling, cache eviction, zero disk re-reads, and zero FFmpeg spawns. |
| **Per-Layer Transforms & GPU Effects** | Implemented | Position X/Y, Scale X/Y, Rotation, Brightness, Contrast, Saturation, Hue Shift, Vignette, RGB Split, Invert, Mirror — parity across D3D11 HLSL, WebGL, and Canvas2D. |
| **Instanced D3D11 Audio Visualizer** | Implemented | Structured-buffer `DrawInstanced` HLSL pass (`waveform`, `bars`, `circle`, `mirror-bars`) with premultiplied alpha blending and graceful fallback when shader init fails. |
| **Pure-Rust Audio & FFT Pipeline Seam** | Implemented | `AudioFrameSource` trait, bounded `AudioRingBuffer`, gain/mute math, drift estimator, zero-alloc radix-2 Cooley-Tukey `RealtimeFftAnalyzer` + beat onset detector feeding `VisualizerQuadInstance` draw batches. |
| **Audio-Reactive Modulation Matrix** | Implemented | Backward-compatible `AudioModConfig` (`bass`/`mid`/`high`/`energy`/`beat`) modulating opacity, scale, rotation, hue shift, and RGB split across WebGL, Canvas2D, and D3D11 sync payloads. |
| **Pro Multi-Slice Output Mapping & Test Grid** | Implemented | Up to 8 output slices (`srcRect` crop, 4-corner homography quad, soft-edge gamma curve, brightness, flip X/Y, bypass) plus built-in alignment **Test Grid** pattern in both D3D11 HLSL and WebView2 fallback. Backward-compatible with legacy single-quad `ProjectData v2`. |
| **Declarative Overlay Contract** | Implemented | `requires_webview2_overlay = true` for `camera`, `text`, animated `.gif`, non-local/data/blob URLs, and `!visualizer_shader_ready`. |
| **ProjectData v2 Backward Compatibility** | Implemented | All Phase 2–4 settings (`effects`, `audioMod`, `outputMapping.slices`, `spoutEnabled`, `ndiEnabled`) are optional with exact no-op/disabled defaults. |

## Feature-Gated Native Seams (Phases 3–4, Awaiting Windows CI & Hardware Validation)

All optional crates/COM bindings stay behind Cargo features (`default = []`) so default CI builds remain green until verified on Windows CI + GPU hardware:

| Feature Flag | Module | Status | Notes |
| --- | --- | --- | --- |
| `native-audio` | `native_audio_backend.rs` | Seam Ready | `cpal` + `symphonia` WASAPI decode/output reusing `AudioRingBuffer` and zero-alloc callback path; automatic WebView2 `<audio>` fallback. |
| `native-directwrite` | `text_overlay_dwrite.rs` | Seam Ready | Direct2D/DirectWrite COM text rasterization for `NativeTextOverlaySpec` with deterministic cache keys. |
| `d3d11va-mf` | `d3d11va_decoder.rs` | Seam Ready | Zero-copy D3D11VA hardware decode pool budgets per `GpuClass`, loop/reverse/bounce frame math, BPM trigger quantization, and Media Foundation activation seam (falls back to FFmpeg pipe). |
| `hap` | `hap_decoder.rs` | Parser Ready | Pure-Rust, zero-`unsafe` HAP / HAP Alpha / HAP Q section header parser + bounds-checked Snappy block decompressor for direct `BC1_UNORM`/`BC3_UNORM` D3D11 uploads. |
| `spout` | `video_io.rs` | Seam Ready | DXGI shared-handle Spout2 sender toggle (disabled by default in Output settings). |
| `ndi` | `video_io.rs` | Seam Ready | Dynamic `Processing.NDI.Lib.x64.dll` runtime discovery loader (disabled by default; never bundles proprietary NDI SDK binaries). |

## Release Hardening, Benchmarks & Known Limitations

- **Benchmark Harness (`bench_harness.rs`):** Headless, non-UI soak-test harness (`#[ignore]` test `soak_4x_1080p60_harness`) reporting measured avg/p95/p99/max frame times, dropped frames, and estimated VRAM. Run on Windows hardware via `cargo test --manifest-path src-tauri/Cargo.toml soak_4x_1080p60_harness -- --ignored --nocapture`.
- **Deterministic Cargo Builds (`Cargo.lock`):** `.github/workflows/build.yml` automatically passes `--locked` whenever `src-tauri/Cargo.lock` is present. Commit a verified `src-tauri/Cargo.lock` generated on Windows CI.
- **SignPath Foundation Signing:** `.github/workflows/build.yml` already integrates `signpath/github-action-submit-signing-request@v3`, Authenticode verification (`Get-AuthenticodeSignature`), checksum regeneration, and Tauri updater `.sig` re-signing matching `CODE_SIGNING_POLICY.md`. Signing remains skipped until SignPath Foundation approval and `SIGNPATH_API_TOKEN` / `SIGNPATH_ORGANIZATION_ID` are configured in GitHub Actions.
- **Known Limitations:** Real GPU zero-copy D3D11VA decoding, live Spout2/NDI streaming, `cargo test --locked`, and hardware 4× 1080p60 soak timings require Windows CI and physical Windows GPU hardware to execute and finalize.

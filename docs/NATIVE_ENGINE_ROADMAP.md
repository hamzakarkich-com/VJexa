# VJexa Native Engine Roadmap

Status of the hybrid WebView2 / Rust / Direct3D 11 engine in **VJexa** (`v0.2.2`).

Status legend:
- **Verified** — Tested end-to-end in the target environment.
- **Implemented (Windows CI Pending)** — Code is complete and wired; frontend/contract tests pass, but Rust/Windows compilation and runtime checks await a Windows CI runner and committed `src-tauri/Cargo.lock`.
- **Code Complete (Unverified on Windows CI)** — Feature-gated Phase 3–4 code is complete behind Cargo features (`default = []`); awaiting Windows CI feature matrix execution and physical Windows hardware validation.
- **Pending** — Blocked on external hardware, generated artifact, or signing credentials.

## Core Engine (Phases 0–2)

| Area | Status | Notes |
| --- | --- | --- |
| **Native D3D11 Output Window (`HWND`) & Swapchain** | Implemented (Windows CI Pending) | Dedicated borderless window, `DXGI_SWAP_EFFECT_FLIP_DISCARD`, parked reuse across open/close cycles, VSync pacing, bounded `DEVICE_REMOVED`/`DEVICE_RESET` recovery, `Auto`/`GPU`/`CPU` (WARP) compute modes. |
| **GPU Compositor & Blend Modes** | Implemented (Windows CI Pending) | Premultiplied-alpha HLSL passes for `NV12`, `YUV420p`, `BGRA8`/`RGBA8` with `normal`, `screen`, `add`, `multiply`. |
| **Native Still Image Layers** | Implemented (Windows CI Pending) | Pure-Rust `image` crate (`png`/`jpeg`/`webp`/`bmp`) with VRAM budget downscaling, cache eviction, zero disk re-reads, and zero FFmpeg spawns. |
| **Per-Layer Transforms & GPU Effects** | Implemented (Windows CI Pending) | Position X/Y, Scale X/Y, Rotation, Brightness, Contrast, Saturation, Hue Shift, Vignette, RGB Split, Invert, Mirror — parity across D3D11 HLSL, WebGL, and Canvas2D. |
| **Instanced D3D11 Audio Visualizer** | Implemented (Windows CI Pending) | Structured-buffer `DrawInstanced` HLSL pass (`waveform`, `bars`, `circle`, `mirror-bars`) with premultiplied alpha blending and graceful fallback when shader init fails. |
| **Pure-Rust Audio & FFT Pipeline Seam** | Implemented (Windows CI Pending) | `AudioFrameSource` trait, bounded `AudioRingBuffer`, gain/mute math, drift estimator, zero-alloc radix-2 Cooley-Tukey `RealtimeFftAnalyzer` + beat onset detector feeding `VisualizerQuadInstance` draw batches. |
| **Audio-Reactive Modulation Matrix** | Implemented (Frontend Verified; Windows CI Pending) | Backward-compatible `AudioModConfig` (`bass`/`mid`/`high`/`energy`/`beat`) modulating opacity, scale, rotation, hue shift, and RGB split across WebGL, Canvas2D, and D3D11 sync payloads. |
| **Pro Multi-Slice Output Mapping & Test Grid** | Implemented (Frontend Verified; Windows CI Pending) | Up to 8 output slices (`srcRect` crop, 4-corner homography quad, soft-edge gamma curve, brightness, flip X/Y, bypass) plus built-in alignment **Test Grid** pattern in both D3D11 HLSL and WebView2 fallback. Backward-compatible with legacy single-quad `ProjectData v2`. |
| **Declarative Overlay Contract** | Implemented (Windows CI Pending) | `requires_webview2_overlay = true` for `camera`, `text`, animated `.gif`, non-local/data/blob URLs, and `!visualizer_shader_ready`. |
| **ProjectData v2 Backward Compatibility** | Verified (Frontend Unit Tests) | All Phase 2–4 settings (`effects`, `audioMod`, `outputMapping.slices`, `spoutEnabled`, `ndiEnabled`) are optional with exact no-op/disabled defaults. |

## Feature-Gated Native Subsystems (Phases 3–4)

All optional crates/COM bindings stay behind Cargo features (`default = []`) so default release builds stay green and unaffected until each feature passes Windows CI + physical GPU validation:

| Feature Flag | Module | Status | Notes |
| --- | --- | --- | --- |
| `native-audio` | `native_audio_backend.rs` | Code Complete (Unverified on Windows CI) | `cpal` + `symphonia` WASAPI decode/output reusing lock-free `AudioRingBuffer`, sample-rate resampling, shared `last_error` reporting, and automatic WebView2 `<audio>` fallback. |
| `native-directwrite` | `text_overlay_dwrite.rs` | Code Complete (Unverified on Windows CI) | Direct2D/DirectWrite COM rasterizer with reused factories, LRU GPU texture cache (`MAX_TEXT_CACHE_ENTRIES = 16`), RTL/locale font fallback, transparent background support, and WebView2 fallback. |
| `d3d11va-mf` | `d3d11va_decoder.rs` | Code Complete (Unverified on Windows CI) | `IMFDXGIDeviceManager` + `IMFSourceReader` zero-copy `NV12`/`P010` decode bound to the active D3D11 device, per-`GpuClass` pool limits, `LoopMode` (`Once`/`Forward`/`Reverse`/`Bounce`), device-loss `release_all()`, and transparent FFmpeg pipe fallback. |
| `hap` | `hap_decoder.rs` | Code Complete (Unverified on Windows CI) | Pure-Rust, zero-`unsafe` HAP / HAP Alpha / HAP Q parser, streaming MOV/AVI demuxer (`Hap1`/`Hap5`/`HapY`), bounds-checked Snappy/complex decoder, direct `BC1_UNORM`/`BC3_UNORM` D3D11 uploads, and HLSL YCoCg-to-RGBA pass with FFmpeg fallback. |
| `spout` | `video_io.rs` | Code Complete (Unverified on Windows CI) | DXGI shared-handle Spout2 sender (`D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX` with fallback to `D3D11_RESOURCE_MISC_SHARED`), zero CPU readback (`CopyResource` + `Flush`), Spout2 shared-memory registry, clean release on stop/resize/device reset, disabled by default. |
| `ndi` | `video_io.rs` | Code Complete (Unverified on Windows CI) | Dynamic `LoadLibraryW` + `GetProcAddress` runtime loader for user-installed `Processing.NDI.Lib.x64.dll` (zero bundled proprietary NDI binaries), honest runtime status/errors, disabled by default. |

## Windows CI Feature Matrix

`.github/workflows/build.yml` runs an independent `verify-rust-features` job on `windows-latest` with `fail-fast: false` so every feature reports independently without blocking the default (`default = []`) Windows release build:

| Matrix Entry | Cargo `--features` |
| --- | --- |
| `native-audio` | `native-audio` |
| `native-directwrite` | `native-directwrite` |
| `d3d11va-mf` | `d3d11va-mf` |
| `hap` | `hap` |
| `spout` | `spout` |
| `ndi` | `ndi` |
| `all-phase3-4` | `native-audio,native-directwrite,d3d11va-mf,hap,spout,ndi` |

## Release Hardening Prerequisites

- **Deterministic `src-tauri/Cargo.lock`:** **Pending.** `src-tauri/Cargo.lock` is not yet committed in this repository (and cannot be generated in environments without `cargo`/`rustc`). `.github/workflows/build.yml` automatically uses `--locked` when `src-tauri/Cargo.lock` is up to date, and otherwise uploads a refreshed `Cargo-lock-updated` artifact. Download that artifact from a verified Windows CI run and commit it to `src-tauri/Cargo.lock` to enable deterministic `cargo test --locked` builds.
- **SignPath Foundation Authenticode Signing:** **Pending Credentials.** `.github/workflows/build.yml` already integrates `signpath/github-action-submit-signing-request@v3`, `Get-AuthenticodeSignature` verification for Setup/MSI/Portable artifacts, `SHA256SUMS.txt` regeneration, and Tauri updater `.sig` / `latest.json` re-signing matching `CODE_SIGNING_POLICY.md`. Signing activates automatically once SignPath Foundation approves the project and `SIGNPATH_API_TOKEN` (secret) + `SIGNPATH_ORGANIZATION_ID` (variable) are configured in GitHub Actions.

## GPU Soak Validation Results (`soak_4x_1080p60_harness`)

Run on physical Windows GPU hardware:

```powershell
cargo test --manifest-path src-tauri/Cargo.toml soak_4x_1080p60_harness -- --ignored --nocapture
```

Note: The current `bench_harness.rs` implementation marks its output with `"soak_mode": "cpu_fft_mapping_only"` because it measures the CPU FFT + output-mapping loop rather than live multi-layer D3D11VA decoding. Record real physical GPU compositor metrics below once measured on Windows hardware:

| Hardware / Driver | Soak Mode | Avg (ms) | p95 (ms) | p99 (ms) | Max (ms) | Dropped Frames | Est. / Measured VRAM (MB) | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| *Pending physical Windows GPU run* | *Pending* | *—* | *—* | *—* | *—* | *—* | *—* | Pending |

## Known Limitations

- Real zero-copy D3D11VA decoding, live Spout2/NDI streaming, `src-tauri/Cargo.lock` generation, `cargo test --locked` execution, SignPath signing verification, and physical 4× 1080p60 GPU soak measurements require Windows CI runners, physical Windows GPU hardware, and configured GitHub Actions secrets.


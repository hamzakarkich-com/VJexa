# VJexa Native Engine Roadmap

Status of the hybrid WebView2 / Rust / Direct3D 11 engine in **VJexa** (`v0.2.2`).

Status legend:
- **Verified Active** — Tested end-to-end in the target environment.
- **Implemented (Windows CI Pending)** — Code is complete and wired; frontend/contract tests pass, but Rust/Windows compilation and runtime checks await a Windows CI runner and committed `src-tauri/Cargo.lock`.
- **Partially Wired (Needs Frontend / Runtime Wiring)** — Real backend code and IPC commands exist, but an end-to-end caller is still pending (fallback remains active safely).
- **Blocked / Pending** — Blocked on unwired runtime path, Windows CI verification, external hardware, generated artifact, or signing credentials.

## Default Engine Behavior

- **Windows Desktop:** Native **Direct3D 11** (`outputEngine: 'd3d11'`, `default_preferred_backend() -> EngineBackend::NativeFfmpegD3d11`, `computeMode: 'auto'`) is now the default on Windows. Users can opt out via Settings -> Output (`webview2`) or `VJEXA_MEDIA_ENGINE=webview2`.
- **Automatic Fallback:** Falls back cleanly to WebView2 HTML5 Output on non-Windows/browser builds, D3D11 init/device loss, `!visualizer_shader_ready` with visible audio layers, `!text_rasterizer_ready` with visible text layers, camera layers, animated `.gif`, or non-local/blob/data URLs.
- **External Video I/O:** Spout2 and NDI sender toggles remain **off by default** (`spoutEnabled: false`, `ndiEnabled: false`).

## Core Engine (Phases 0–2)

| Area | Status | Notes |
| --- | --- | --- |
| **Native D3D11 Output Window (`HWND`) & Swapchain** | Implemented (Windows CI Pending) | Dedicated borderless window, `DXGI_SWAP_EFFECT_FLIP_DISCARD`, parked reuse across open/close cycles, VSync pacing, bounded `DEVICE_REMOVED`/`DEVICE_RESET` recovery, `Auto`/`GPU`/`CPU` (WARP) compute modes. Default on Windows. |
| **GPU Compositor & Blend Modes** | Implemented (Windows CI Pending) | Premultiplied-alpha HLSL passes for `NV12`, `YUV420p`, `BGRA8`/`RGBA8` with `normal`, `screen`, `add`, `multiply`. |
| **Native Still Image Layers** | Implemented (Windows CI Pending) | Pure-Rust `image` crate (`png`/`jpeg`/`webp`/`bmp`) with VRAM budget downscaling, cache eviction, zero disk re-reads, and zero FFmpeg spawns. |
| **Per-Layer Transforms & GPU Effects** | Implemented (Windows CI Pending) | Position X/Y, Scale X/Y, Rotation, Brightness, Contrast, Saturation, Hue Shift, Vignette, RGB Split, Invert, Mirror — parity across D3D11 HLSL, WebGL, and Canvas2D. |
| **Instanced D3D11 Audio Visualizer** | Implemented (Windows CI Pending) | Structured-buffer `DrawInstanced` HLSL pass (`waveform`, `bars`, `circle`, `mirror-bars`) with premultiplied alpha blending and graceful fallback when shader init fails. |
| **Pure-Rust Audio & FFT Pipeline Seam** | Implemented (Windows CI Pending) | `AudioFrameSource` trait, bounded `AudioRingBuffer`, gain/mute math, drift estimator, zero-alloc radix-2 Cooley-Tukey `RealtimeFftAnalyzer` + beat onset detector feeding `VisualizerQuadInstance` draw batches. |
| **Audio-Reactive Modulation Matrix** | Implemented (Frontend Verified; Windows CI Pending) | Backward-compatible `AudioModConfig` (`bass`/`mid`/`high`/`energy`/`beat`) modulating opacity, scale, rotation, hue shift, and RGB split across WebGL, Canvas2D, and D3D11 sync payloads. |
| **Pro Multi-Slice Output Mapping & Test Grid** | Implemented (Frontend Verified; Windows CI Pending) | Up to 8 output slices (`srcRect` crop, 4-corner homography quad, soft-edge gamma curve, brightness, flip X/Y, bypass) plus built-in alignment **Test Grid** pattern in both D3D11 HLSL and WebView2 fallback. Backward-compatible with legacy single-quad `ProjectData v2`. |
| **Declarative Overlay Contract** | Implemented (Windows CI Pending) | `requires_webview2_overlay = true` for `camera`, ineligible text, animated `.gif`, non-local/data/blob URLs, and `!visualizer_shader_ready`. |
| **ProjectData v2 Backward Compatibility** | Verified Active (Frontend Unit Tests) | All Phase 2–4 settings (`effects`, `audioMod`, `outputMapping.slices`, `spoutEnabled`, `ndiEnabled`) are optional with exact no-op/disabled defaults. |

## Native Subsystems (Phases 3–4)

`src-tauri/Cargo.toml` enables `default = ["hap", "native-audio", "native-directwrite", "spout", "ndi"]`. `d3d11va-mf` remains opt-in until Windows CI verifies the `PROPVARIANT` fix and live `d3d11_backend.rs` `MfHwReader` integration (no `cargo`/`rustc` in this build environment):

| Feature Flag | Default | Module | Status | Notes |
| --- | --- | --- | --- | --- |
| `hap` | On | `hap_decoder.rs` | Implemented (Windows CI Pending) | Pure-Rust, zero-`unsafe` HAP / HAP Alpha / HAP Q parser, streaming MOV/AVI demuxer (`Hap1`/`Hap5`/`HapY`), bounds-checked Snappy/complex decoder, wired into `decoder.rs` + `d3d11_backend.rs` (`BC1_UNORM`/`BC3_UNORM` + HLSL YCoCg-to-RGBA) with FFmpeg fallback. |
| `spout` | On | `video_io.rs` | Implemented (Windows CI Pending) | DXGI shared-handle Spout2 sender (`SHARED_KEYEDMUTEX` with `SHARED` fallback), zero CPU readback (`CopyResource` + `Flush`), Spout2 shared-memory registry, wired end-to-end. Runtime toggle **off by default**. |
| `ndi` | On | `video_io.rs` | Implemented (Windows CI Pending) | Dynamic `LoadLibraryW` + `GetProcAddress` runtime loader for user-installed `Processing.NDI.Lib.x64.dll` (zero bundled proprietary NDI binaries), wired end-to-end. Runtime toggle **off by default**. |
| `native-directwrite` | On | `text_overlay_dwrite.rs` | Implemented (Frontend Verified; Windows CI Pending) | Real D2D1/DirectWrite COM rasterizer, LRU cache (`MAX_TEXT_CACHE_ENTRIES = 16`), RTL/Arabic locale fallback, `bgOpacity: 0` transparent background, wired end-to-end from `src/App.tsx` -> `buildNativeTextPayloads` -> `nativeRendererSyncTextLayers` -> D3D11 with ordered pre-multi-layer sync, empty `[]` clear on removal/close/fallback, and automatic WebView2 fallback when `!textRasterizerReady`. |
| `native-audio` | On | `native_audio_backend.rs` | Implemented (Frontend Verified; Windows CI Pending) | Real `cpal` + `symphonia` WASAPI runtime, lock-free `AudioRingBuffer`, zero-alloc callback, master mix preservation in `native_audio_control`, `native_audio_visualizer_frame` FFT IPC, wired end-to-end via `src/lib/nativeAudioSync.ts` + `src/App.tsx` + `PlaybackEngine.setNativeAudioSuppressedLayer` (anti-double-playback guard mutes WebView2 `<audio>` only after confirmed native open) with automatic fallback on error/non-Windows/engine toggle. |
| `d3d11va-mf` | Off (opt-in) | `d3d11va_decoder.rs` | Implemented (Windows CI Pending) | Real `IMFDXGIDeviceManager` + `IMFSourceReader` (`NV12` / budget-gated `P010`) wired into `D3d11Pipeline` in `d3d11_backend.rs` using GPU-only `CopySubresourceRegion` into single-slice SRV textures (zero CPU readback), `D3d11vaDecoderPool` limits, `LoopMode` & `clamp_playback_speed`, `release_all()` on `DEVICE_REMOVED`/`DEVICE_RESET`/shutdown/close, and automatic FFmpeg pipe fallback. Remains opt-in until Windows CI confirms compilation. |

## Windows CI Feature Matrix

`.github/workflows/build.yml` runs an independent `verify-rust-features` job on `windows-latest` with `fail-fast: false` for all 6 feature flags plus `all-phase3-4`:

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

- **Deterministic `src-tauri/Cargo.lock`:** **Blocked / Missing.** `src-tauri/Cargo.lock` is not yet committed in this repository (and cannot be generated in environments without `cargo`/`rustc`). `.github/workflows/build.yml` automatically uses `--locked` when `src-tauri/Cargo.lock` is up to date, and otherwise runs unlocked and uploads a refreshed `Cargo-lock-updated` artifact. Download that artifact from a verified Windows CI run and commit it to `src-tauri/Cargo.lock`.
- **SignPath Foundation Authenticode Signing:** **Pending Credentials.** `.github/workflows/build.yml` integrates `signpath/github-action-submit-signing-request@v3`, `Get-AuthenticodeSignature` verification, `SHA256SUMS.txt` regeneration, and Tauri updater `.sig` / `latest.json` re-signing. Activates once SignPath approves the project and `SIGNPATH_API_TOKEN` + `SIGNPATH_ORGANIZATION_ID` are set.

## GPU Soak Validation Results

Run on physical Windows GPU hardware:

```powershell
# CPU FFT + output mapping baseline ("soak_mode": "cpu_fft_mapping_only")
cargo test --manifest-path src-tauri/Cargo.toml soak_4x_1080p60_harness -- --ignored --nocapture

# Real offscreen D3D11 4x 1080p60 compositor + visualizer + DirectWrite soak
# ("soak_mode": "d3d11_gpu_soak" on hardware GPU, "d3d11_warp_soak" on WARP)
cargo test --manifest-path src-tauri/Cargo.toml soak_4x_1080p60_d3d11_gpu_harness -- --ignored --nocapture
```

Record real physical GPU compositor metrics below once measured on Windows hardware (no numbers fabricated):

| Hardware / Driver | Soak Mode | Avg (ms) | p95 (ms) | p99 (ms) | Max (ms) | Dropped Frames | Est. / Measured VRAM (MB) | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| *Pending physical Windows GPU run* | *Pending* | *—* | *—* | *—* | *—* | *—* | *—* | Pending |

## Known Limitations

- `d3d11va-mf` stays opt-in in `src-tauri/Cargo.toml` until Windows CI confirms compilation of `d3d11va_decoder.rs` (`PROPVARIANT`) and the new `d3d11_backend.rs` GPU-only `NV12`/`P010` SRV integration.
- `src-tauri/Cargo.lock` generation, `cargo test --locked`, SignPath Authenticode signing, and physical 4× 1080p60 GPU soak testing require Windows CI runners, physical Windows GPU hardware, and configured GitHub Actions secrets.

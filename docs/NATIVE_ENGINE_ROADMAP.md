# VJexa Native Engine Roadmap

Concise status of the hybrid WebView2 / Rust / Direct3D 11 engine in **VJexa** (`v0.2.2`).

## Implemented in Repository (Zero Extra C-FFI Dependencies)

| Area | Status | Notes |
| --- | --- | --- |
| **Native D3D11 Output Window (`HWND`) & Swapchain** | Implemented | Dedicated borderless window, `DXGI_SWAP_EFFECT_FLIP_DISCARD`, parked reuse across open/close cycles, VSync pacing, bounded `DEVICE_REMOVED`/`DEVICE_RESET` recovery, `Auto`/`GPU`/`CPU` (WARP) compute modes. |
| **GPU Compositor & Blend Modes** | Implemented | Premultiplied-alpha HLSL passes for `NV12`, `YUV420p`, `BGRA8`/`RGBA8` with `normal`, `screen`, `add`, `multiply`. |
| **Native Still Image Layers** | Implemented | Pure-Rust `image` crate (`png`/`jpeg`/`webp`/`bmp`) with VRAM budget downscaling, cache eviction, zero disk re-reads, and zero FFmpeg spawns. |
| **Per-Layer Transforms & GPU Effects** | Implemented | Position X/Y, Scale X/Y, Rotation, Brightness, Contrast, Saturation, Hue Shift, Vignette, RGB Split, Invert, Mirror — parity across D3D11 HLSL, WebGL, and Canvas2D. |
| **Instanced D3D11 Audio Visualizer** | Implemented | Structured-buffer `DrawInstanced` HLSL pass (`waveform`, `bars`, `circle`, `mirror-bars`) with premultiplied alpha blending and graceful fallback when shader init fails. |
| **Pure-Rust Audio & FFT Pipeline Seam** | Implemented | `AudioFrameSource` trait, bounded `AudioRingBuffer`, gain/mute math, drift estimator, zero-alloc radix-2 Cooley-Tukey `RealtimeFftAnalyzer` + beat onset detector feeding `VisualizerQuadInstance` draw batches. |
| **Audio-Reactive Modulation Matrix** | Implemented | Backward-compatible `AudioModConfig` (`bass`/`mid`/`high`/`energy`/`beat`) modulating opacity, scale, rotation, hue shift, and RGB split across WebGL, Canvas2D, and D3D11 sync payloads. |
| **4-Corner Homography Output Mapping** | Implemented | Pure projective 3x3 homography + inverse solver in both TypeScript (`outputMapping.ts`) and Rust (`output_mapping.rs`) with degenerate/collinear/concave/NaN guards. D3D11 offscreen warp pass + soft edges (exact bypass when disabled/identity) and WebView2 CSS `matrix3d(...)` fallback. |
| **Declarative Overlay Contract** | Implemented | `requires_webview2_overlay = true` for `camera`, `text`, animated `.gif`, non-local/data/blob URLs, and `!visualizer_shader_ready`. `NativeTextOverlaySpec` defines the schema for future DirectWrite rendering. |
| **ProjectData v2 Backward Compatibility** | Implemented | All new fields (`effects` extensions, `audioMod`, `outputMapping`) are optional with exact no-op defaults so legacy `.vjexa` projects load unchanged. |

## Future Milestones (Require Windows CI / Native SDK / C-FFI Crates)

These items are intentionally **not** added yet because building/linking them requires Windows CI, the Windows SDK, or external native libraries:

1. **Native Audio Capture & Playback (`cpal` / WASAPI)** — Implement `AudioFrameSource` against WASAPI loopback / microphone capture and drive low-latency native audio output, replacing the WebView2 `<audio>` master clock once validated on Windows hardware.
2. **In-Process Container Demux & Software Decode (`symphonia` / `libav`)** — Replace FFmpeg subprocess pipes with in-process demuxing/decoding to reduce startup latency and eliminate external binary management.
3. **Hardware Video Decode (`D3D11VA` / `MediaFoundation`)** — Zero-copy `NV12` `ID3D11Texture2D` decode straight into the D3D11 compositor SRV.
4. **Live Performance Codecs (`HAP` / `DXV`)** — Direct BC1/BC3/BC7 GPU texture streaming for multi-layer 4K playback.
5. **Native Text Rendering (`DirectWrite` / `Direct2D`)** — Render `NativeTextOverlaySpec` directly onto a D3D11 texture without WebView2 fallback.
6. **External Video I/O (`Spout2` / `NDI`)** — Shared-handle GPU texture send/receive for Resolume, TouchDesigner, OBS, and networked stage rigs.
7. **Code Signing & Release Automation (`SignPath`)** — Automated Windows installer signing and updater verification in release CI.

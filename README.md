<p align="center">
  <img src="./src-tauri/icons/icon.png" width="96" height="96" alt="VJexa logo" />
</p>

<h1 align="center">VJexa</h1>

**Current version:** `0.2.2` (Pre-1.0 development release)

VJexa is a multi-layer live visual performance (VJ) application built with **React 19**, **TypeScript**, **Vite 6**, **Tailwind CSS v4**, and **Tauri v2**.

> **Media Engine Status (Important):** VJexa `0.2.2` composites video and image layers using the **HTML5 / WebView2 2D Canvas engine** (with optional native `ffprobe` / `ffmpeg` helpers on desktop for metadata probing and fast thumbnails). It is **not** yet a native `libmpv` / FFmpeg GPU shader engine, and Windows hardware acceleration has **not** been formally verified. See [Known Limitations](#known-limitations) below.

---

## Features

- **Multi-layer playback engine**: Simultaneous video and image layers with z-order controls, per-layer visibility, opacity, blend modes (`Normal`, `Screen`, `Add`, `Multiply`), loop, mute, and volume.
- **Smooth crossfades**: Configurable transitions (`Cut`, `0.25 s`, `0.5 s`, `1.0 s`, `2.0 s`, `3.0 s`) with smoothstep fade-in and outgoing fade-out synced to the secondary output window.
- **Audio controls**: Per-layer volume & mute plus global **Master Volume** and **Master Mute**.
- **Multiple decks & customizable grids**: Unlimited decks, drag-and-drop clip reordering, library-to-deck drag-and-drop, and `Compact` / `Normal` / `Large` grid sizing.
- **Independent output & secondary monitor support**: Edge-to-edge fullscreen output canvas, target display picker, `Fit` / `Fill` scaling, output resolution presets (720p, 1080p, 1440p, 4K, square, portrait), blackout hold/restore, and emergency **Stop & Blackout**.
- **Project workflow**: Built-in project templates, recent projects list, JSON v2 save/load (with legacy v1 import compatibility), atomic desktop saving, autosave & crash recovery banner, and missing-media relinking.
- **Keyboard shortcuts**: Remappable bindings with conflict detection and reserved `1–9` instant clip triggers.
- **Engine diagnostics**: Settings → **Media Engine** tab displays real runtime mode, `ffmpeg`/`ffprobe` availability, active layer counts, draw timing, and media error counts.
- **Auto-updates & remote announcements**: Settings → **Updates** tab provides an Update Center with version info, automatic check toggle, last checked timestamp, release notes, progress bar, and remotely configurable announcements (powered by Tauri v2 updater + HTTPS JSON policy; requires GitHub signing secrets for live in-app installs).

---

## Technology Stack

- **Frontend:** React 19, TypeScript 5.7, Vite 6, Tailwind CSS 4, Lucide icons
- **Desktop shell:** Tauri v2 (Rust), `tauri-plugin-dialog`, `tauri-plugin-fs`, `walkdir`
- **Optional desktop tools:** `ffmpeg` and `ffprobe` on `PATH` (for fast thumbnail extraction and codec/duration probing; falls back to WebView2 metadata probing when absent)
- **Testing:** Vitest + jsdom (frontend), `cargo test` (Rust backend)

---

## Development Setup

### Prerequisites

- **Node.js 22+** and **npm**
- For desktop builds: **Rust stable**, **Visual Studio Build Tools (C++ workload)**, and **WebView2 Runtime** (preinstalled on Windows 11 and modern Windows 10)
- Optional on Windows: `ffmpeg` and `ffprobe` on `PATH`

### Run web preview

```bash
npm install
npm run dev
```

The app runs at `http://localhost:3000`.

### Verify version, types, tests, and build

```bash
npm run verify
```

Individual commands:

```bash
npm run check:version   # Ensures package.json, Cargo.toml, tauri.conf.json & APP_VERSION match
npm run lint            # TypeScript check (tsc --noEmit)
npm test                # Automated Vitest unit test suite
npm run build           # Production Vite bundle in dist/
```

---

## Windows Desktop Build

Run from Windows PowerShell (not WSL):

```powershell
npm install
npm run tauri:dev     # Live desktop development window
npm run tauri:build   # Produces NSIS installer, MSI installer, and vjexa.exe
```

Build outputs:
- `src-tauri/target/release/bundle/nsis/*.exe` — NSIS installer (current-user mode)
- `src-tauri/target/release/bundle/msi/*.msi` — MSI installer
- `src-tauri/target/release/vjexa.exe` — Standalone executable (requires WebView2 Runtime on target Windows machine)

Rust backend unit tests:

```powershell
cd src-tauri
cargo test
```

---

## Releases & CI/CD

See [RELEASE.md](./RELEASE.md) for semantic versioning and tagged release steps (`v0.2.0`, etc.), [UPDATE_GUIDE.md](./UPDATE_GUIDE.md) for signing secrets, auto-updates, and remote announcements, and [TESTING.md](./TESTING.md) for automated vs. manual Windows QA checklists.

---

## Troubleshooting

- **Black screen or codec failure for `.mov` / `.mkv` / `.avi`:** HTML5/WebView2 supports H.264/AAC MP4 and VP8/VP9/AV1 WebM most reliably. Transcode unsupported clips (e.g. ProRes, HAP, WMV) to H.264 MP4 for reliable playback.
- **No video thumbnail on import:** Install `ffmpeg` and `ffprobe` and add them to `PATH` on Windows, or verify the codec decodes in WebView2.
- **Missing media after moving a project file:** Use the **Relink** badge on any missing clip card or right-click → **Relink missing file**.
- **Output window opens on the wrong monitor:** Select the desired display in **Output Controls**, close output, and click **Open Output** again.

---

## Known Limitations

- Video playback and compositing currently use HTML5/WebView2 Canvas2D rather than a native `libmpv` or FFmpeg GPU shader pipeline.
- Hardware-accelerated video decoding is not guaranteed or verified across GPUs/drivers.
- In browser preview mode, `blob:` object URLs cannot persist across page reloads, so reopening a saved project in the browser requires relinking local media files (native Tauri desktop mode persists absolute paths).
- Rust compilation, Windows installer generation, multi-monitor fullscreen placement, and sustained multi-video stress testing require a Windows environment / GitHub Actions runner.

---

## Code Signing & License

- **License:** [MIT License](./LICENSE) (bundled static `ffmpeg.exe` / `ffprobe.exe` binaries in Windows installers are LGPL v2.1+ from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds)).
- **Code Signing Policy:** See [CODE_SIGNING_POLICY.md](./CODE_SIGNING_POLICY.md).
- Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). *(Status: Pending approval.)*

---

## Support VJexa

VJexa is free and open source. If it helps your live shows, you can support ongoing development on [Ko-fi](https://ko-fi.com/hamzakarkich).


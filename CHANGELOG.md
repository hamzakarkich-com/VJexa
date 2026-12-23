# Changelog

All notable changes to VJexa are documented in this file.
This project follows [Semantic Versioning](https://semver.org/).

## [0.2.1] - 2026-12-23 (Pre-1.0 Development Release)

### Improvements
- **All-release update notifications**: Update checks now query `/releases?per_page=10` to notify users about every published release including stable versions, semver pre-releases, and rolling `nightly` builds (keeping in-app auto-install strictly limited to signed desktop manifests).
- **Complete studio UI/UX polish**: Standardized design tokens from the VJexa logo palette (`#15171b`, `#2fc4d9`, `#f0a43a`), shared `DialogFrame` modal primitive, uniform button/control heights, pinned Preview Monitor, custom dark checkboxes and color pickers, and `color-scheme: dark`.
- **Workspace defaults**: Changed defaults to **Single layer** mode and **Loop unchecked** for newly imported video clips.

### Bug Fixes
- Fixed `Import`, `Folder`, `Text`, and `Camera` buttons to share identical sizing and styling in a uniform 2×2 grid.
- Fixed clip card status text clipping (`Playi`) in **Compact** mode and aligned status labels across all grid sizes.
- Fixed narrow-inspector wrapping on `Blackout` / `Flash` / `Audio`, `Transition style`, `Tap BPM` / `Audio React`, and Layer metadata truncation.
- Fixed `ContextMenu` submenu ellipsis truncation, empty-deck button styles, top-bar project rename button height, and narrow-dialog footer/diagnostics wrapping.

## [0.2.0] - 2026-12-22 (Pre-1.0 Development Release)

### New Features
- Added global **Master Volume** control alongside Master Opacity and Master Mute.
- Added per-layer **Blend Modes** (`Normal`, `Screen`, `Add`, `Multiply`) composited in real time on both preview and secondary output canvases.
- Added customizable clip grid sizes (`Compact`, `Normal`, `Large`) persisted in preferences.
- Added **Project Templates** (`Blank Show`, `Dual-Deck Live Set`, `Club Performance (4 Decks)`, `Single-Layer Switcher`) and **Recent Projects** dialog.
- Added **Autosave & Crash Recovery** banner for restoring unsaved sessions.
- Added **Media Engine** diagnostics tab in Settings reporting runtime environment, live draw timing, error counts, and real `ffmpeg`/`ffprobe` availability.
- Added **Auto-Update & Remote Management System**: official Tauri v2 updater & process plugins (`tauri-plugin-updater`, `tauri-plugin-process`), startup + periodic (6h) checks, Settings → **Updates** Update Center tab, in-app update notification banner with live-session restart confirmation, remote announcements bar, remote policy kill-switch/critical rules (`remote-config/vjexa-config.json`), and `scripts/verify-remote-config.mjs`.
- Added one-click **Relink** badge on missing clip cards plus `Stop active layer` and `Relink missing file` actions in the clip context menu.
- Wired native Tauri v2 desktop file pickers, folder scanning, `ffprobe` probing, `ffmpeg` thumbnailing, atomic JSON saving, and missing-file existence checks into `App.tsx`.
- Added Vitest automated unit test suite (`tests/media.test.ts`, `tests/shortcuts.test.ts`, `tests/playbackEngine.test.ts`, `tests/updater.test.ts`), Rust unit tests in `src-tauri/`, and `scripts/check-version.mjs`.
- Upgraded GitHub Actions workflow with version checks, remote config validation, automated tests, Rust tests, conditional signed Windows x64 updater artifacts (`latest.json` + `.sig` when signing secrets are set), MSI/NSIS/portable staging, SHA256 checksums, and tagged GitHub Releases.
- Added `CHANGELOG.md`, `TESTING.md`, `CONTRIBUTING.md`, `RELEASE.md`, and `UPDATE_GUIDE.md`.

### Bug Fixes
- Unified Tauri/browser scene sync event name (`vjexa-scene-sync`) between `src/lib/tauriBridge.ts` and `src-tauri/src/lib.rs`.
- Fixed crossfade transitions to fade **out** outgoing layers smoothly using smoothstep easing and broadcast throttled snapshots to `RemoteOutputWindow`.
- Fixed `RemoteOutputWindow` seeking `video.currentTime` before `loadedmetadata` fired, and added `Escape` key dismissal.
- Fixed `PlaybackEngine` event listener leaks via per-layer `AbortController` cleanup.
- Fixed unconditional `crossOrigin="anonymous"` breaking local `blob:` / `asset:` media URLs.
- Fixed `SceneCanvas` burning 60 fps `requestAnimationFrame` while idle/paused (now runs rAF only during active video playback or fades).
- Fixed dirty-state tracking to include `parallel`, `masterOpacity`, `masterVolume`, `masterMute`, and `fadeMs`.
- Fixed Windows console window flicker on `ffmpeg`/`ffprobe` invocations via `CREATE_NO_WINDOW`.
- Fixed `generate_thumbnail` failing on videos shorter than 1 second by falling back from `-ss 1` to `-ss 0`.
- Fixed `save_project_file` atomic writes to create parent directories, validate `.json` extensions, and safely overwrite on Windows.
- Fixed `open_output_window` to reuse/reposition an existing output window cleanly instead of racing destroy/create.
- Hardened Tauri CSP in `src-tauri/tauri.conf.json` and added Windows installer metadata.
- Aligned previously mismatched versions (`package.json` `1.0.0`, `Cargo.toml` `2.0.0`, `tauri.conf.json` `2.0.0`) to honest pre-1.0 version `0.2.0`.

### Known Limitations
- Video compositing currently runs on HTML5/WebView2 Canvas2D rather than a native `libmpv` or FFmpeg GPU shader engine.
- Hardware acceleration is not verified across GPUs/drivers.
- Rust compilation, Windows MSI/NSIS/portable packaging, and multi-monitor hardware testing must be executed on Windows or via the GitHub Actions `windows-latest` workflow.

### Build Artifacts (via GitHub Actions on `v0.2.0` tag)
- `VJexa_0.2.0_x64-setup.exe` (NSIS installer)
- `VJexa_0.2.0_x64_en-US.msi` (MSI installer)
- `VJexa_0.2.0_x64_portable.exe` (standalone executable; requires WebView2 Runtime)
- `SHA256SUMS.txt`

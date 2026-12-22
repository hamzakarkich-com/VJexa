# Testing Strategy & QA Checklist

VJexa distinguishes clearly between **automated tests** (run in CI / local dev) and **manual Windows hardware verification** (required before tagging a `1.0.0` production release).

---

## 1. Automated Tests (Verified in Linux / CI)

Run all frontend checks:

```bash
npm run verify
```

| Suite | File | Coverage |
|---|---|---|
| Version consistency | `scripts/check-version.mjs` | Verifies `package.json`, `Cargo.toml`, `tauri.conf.json`, window title, and `APP_VERSION` match identically |
| Type checking | `tsc --noEmit` | Strict TypeScript validation across `src/` |
| Media & projects | `tests/media.test.ts` | Extension detection, Windows/POSIX path helpers, duration/size formatting, asset→clip defaults, preference clamping, v2 & legacy v1 JSON round-trip, dirty-state snapshots, recent projects, autosave/recovery, templates |
| Shortcuts | `tests/shortcuts.test.ts` | Default conflict-free bindings, duplicate & reserved `1–9` conflict detection, persistence, `KeyboardEvent` formatting |
| PlaybackEngine | `tests/playbackEngine.test.ts` | Layer creation/removal, z-order reorder, opacity, blend modes, single vs multi-layer mode, `maxLayers` cap, effective audio gain math (`layer * master * fade * mute * blackout`), blackout pause/restore, emergency stop, `stopByClipId`, sync snapshot |
| Production build | `npm run build` | Vite production bundling |

### Rust Backend Tests (Executed on Windows CI via `cargo test`)

| Module | Coverage |
|---|---|
| `src-tauri/src/playback.rs` | Default `EngineSnapshot`, numeric clamping & blend/fit mode sanitization |
| `src-tauri/src/lib.rs` | Media extension classification, `.json` path validation, atomic save create & overwrite |

> **Note:** Rust tests cannot execute in a Linux environment without `cargo`/`rustc`. They run automatically in `.github/workflows/build.yml` on `windows-latest`.

---

## 2. Manual Windows Hardware Verification Checklist

Complete every item on a real Windows 10/11 x64 PC before promoting a release beyond `0.x`:

### Media Playback
- [ ] Import and play H.264/AAC `.mp4` clip (1080p, 30fps and 60fps).
- [ ] Import and play `.mov` clip (test both supported H.264 and unsupported ProRes — verify graceful error notice, no crash).
- [ ] Import and play `.webm` (VP8/VP9) clip.
- [ ] Import and display `.png` (with transparency), `.jpg`, and `.webp` still images.
- [ ] Trigger a video shorter than 1 second and confirm thumbnail fallback (`-ss 0`) succeeds.
- [ ] Play 4+ simultaneous 1080p video layers; verify smoothness, frame pacing, and acceptable CPU/RAM usage.
- [ ] Verify blend modes (`Normal`, `Screen`, `Add`, `Multiply`) composite identically in Preview Monitor and fullscreen output.
- [ ] Verify crossfades (`0.5 s`, `1.0 s`, `2.0 s`) fade smoothly without popping or double audio.

### Audio
- [ ] Confirm audio plays from main control window ONLY (no echo/double audio when secondary output window is open).
- [ ] Test per-layer Volume slider, per-layer Mute checkbox, global **Master Volume**, and global **Master Mute** (`F6`).
- [ ] Confirm audio mutes immediately during **Blackout** (`B`) and resumes cleanly when restored.

### Multi-Monitor & Output
- [ ] Connect a secondary monitor or projector (including mixed DPI scaling, e.g. 125% + 100%).
- [ ] Select secondary monitor in **Output Controls**, click **Open Output**, confirm borderless fullscreen on the target display.
- [ ] Click **Open Output** again while open (or switch monitors) and confirm window repositions without crashing.
- [ ] Press `Esc` with output window focused and confirm output closes cleanly and main UI updates back to Standby.
- [ ] Confirm no black `ffmpeg`/`ffprobe` console windows flash when importing media.

### Projects, Persistence & Recovery
- [ ] Create project from template, import media, adjust opacity/volume/blend mode, save via native dialog.
- [ ] Restart VJexa, reopen project from **Recent projects**, verify clips and settings restore with files available.
- [ ] Rename/move one source video, reopen project, verify **Missing** badge appears and **Relink** restores playback.
- [ ] Make edits, force-close app after 10+ seconds, reopen VJexa, confirm Crash Recovery banner offers **Restore** / **Discard**.

### Stability & Packaging
- [ ] Run continuous looping playback across 2–4 layers for 60+ minutes; monitor Task Manager RAM/CPU for leaks.
- [ ] Install and launch from both NSIS (`.exe`) and MSI (`.msi`) installers on a clean Windows user account.
- [ ] Launch portable `VJexa_<version>_x64_portable.exe` from a standalone folder.

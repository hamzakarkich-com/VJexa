# VJexa Auto-Update & Remote Management Guide

This guide explains how VJexa's Tauri v2 signed auto-update system, GitHub Releases pipeline, remote announcements, and remote version policy work, and how the maintainer publishes updates safely.

---

## 1. Architecture Overview

| Component | Purpose |
| --- | --- |
| `src-tauri/tauri.conf.json` | Declares updater plugin config (`endpoints`, `windows.installMode: "passive"`, empty `pubkey` placeholder for unconfigured local builds). |
| `src-tauri/capabilities/updater.json` | Grants `updater:default`, `updater:allow-check`, `updater:allow-download-and-install`, and `process:allow-restart` exclusively to the `"main"` window. |
| `src-tauri/src/lib.rs` | Exposes `get_updater_status` and only initializes `tauri-plugin-updater` when a non-empty public key and HTTPS endpoint are present. |
| `src/lib/updater.ts` | Manages startup + periodic (6-hour) checks, download/install progress, relaunch, snooze/reminder persistence, and remote policy enforcement. |
| `src/lib/remoteConfig.ts` | Fetches and strictly validates `remote-config/vjexa-config.json` over HTTPS (no personal data transmitted; offline cache fallback). |
| `src/components/UpdateCenter.tsx` | Renders the announcement bar, in-app update banner, and Settings → **Updates** Update Center tab. |
| `remote-config/vjexa-config.json` | Source of truth for remote announcements, release note overrides, recommended/critical rules, and the disabled-version kill-switch. |
| `scripts/verify-remote-config.mjs` | CI validator enforcing schema v1, valid semver, HTTPS-only URLs, and GitHub host allowlist. |
| `.github/workflows/build.yml` | Builds NSIS, MSI, and portable Windows binaries; enables signing and generates `latest.json` + `.sig` files when signing secrets are configured. |

---

## 2. One-Time GitHub Signing Setup

VJexa uses Tauri v2's **minisign** cryptographic verification. **Never commit the private signing key to Git.**

### Step 1: Generate a signing keypair

On your local machine (PowerShell or terminal):

```bash
npx @tauri-apps/cli@2 signer generate -w ~/.tauri/vjexa.key
```

This creates:
- `~/.tauri/vjexa.key` — **PRIVATE KEY** (keep secret; back up securely offline).
- `~/.tauri/vjexa.key.pub` — **PUBLIC KEY** (safe to store in GitHub Secrets or `tauri.conf.json`).

### Step 2: Add GitHub Repository Secrets

In GitHub → **Settings → Secrets and variables → Actions → New repository secret**, add:

| Secret Name | Value |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | Full contents of `~/.tauri/vjexa.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | The password chosen when generating the key (leave blank only if none was set) |
| `TAURI_UPDATER_PUBKEY` | Full contents of `~/.tauri/vjexa.key.pub` |

> **Behavior without secrets:** When these secrets are absent, GitHub Actions still builds and uploads standard unsigned NSIS, MSI, and portable `.exe` files, logs a warning, and intentionally skips generating `.sig` or `latest.json`. In-app auto-installation remains disabled until valid signing secrets are configured.

---

## 3. Publishing a New Release

1. **Bump the semantic version** (`MAJOR.MINOR.PATCH`) in all four locations:
   - `package.json` → `"version"`
   - `src-tauri/Cargo.toml` → `version`
   - `src-tauri/tauri.conf.json` → `"version"` and `"app.windows[0].title"`
   - `src/lib/media.ts` → `APP_VERSION`
2. **Update `CHANGELOG.md`** with user-facing release notes under the new version heading.
3. **Update `remote-config/vjexa-config.json`** (optional) to set `recommendedVersion`, release note overrides, or announcements.
4. **Verify locally**:
   ```bash
   npm run verify
   ```
   This runs `check:version`, `check:remote-config`, TypeScript `lint`, Vitest `test`, and production `vite build`.
5. **Commit, tag, and push**:
   ```bash
   git add .
   git commit -m "Release v0.3.0"
   git tag v0.3.0
   git push origin main --tags
   ```
6. **GitHub Actions runs automatically**:
   - Validates version alignment, tag match, remote config schema, types, unit tests, Rust `cargo test`, and frontend build.
   - Builds Windows x64 **`VJexa-<version>-Setup.exe`** (NSIS), **`VJexa-<version>.msi`** (MSI), and **`VJexa-<version>-Portable.exe`** (portable), uploaded in separate Actions artifacts (`VJexa-Setup`, `VJexa-MSI`, `VJexa-Portable`, and `VJexa-Updater`).
   - When signing secrets exist: signs installers (`.sig` stored in `VJexa-Updater`), generates `latest.json` pointing to `VJexa-<version>-Setup.exe` with the embedded signature, and publishes the clean installers + `latest.json` + `SHA256SUMS.txt` to the GitHub Release.
   - Pre-1.0 (`v0.*`) and `-alpha`/`-beta`/`-rc` tags are automatically flagged as prereleases.

> **Important:** Verify your GitHub Release `latest` pointer points to the release containing `latest.json` (GitHub's `/releases/latest/download/latest.json` endpoint ignores prereleases, so promote a stable `v1.0.0+` release or test against a non-prerelease tag when validating end-to-end auto-update).

---

## 4. Remote Version Management (`remote-config/vjexa-config.json`)

Edit `remote-config/vjexa-config.json` on the `main` branch and push. CI automatically validates it via `npm run check:remote-config`.

### Mark a release as Recommended
```json
"recommendedVersion": "0.3.0"
```

### Mark a release as Critical (optional or mandatory)
```json
"criticalVersions": [
  {
    "version": "0.3.1",
    "reason": "Fixes a critical crash when opening dual-monitor output.",
    "allowSkip": false
  }
]
```
Setting `allowSkip: false` hides **Remind Me Later** for that release. You can also set `"minimumSafeVersion": "0.3.1"` to force any older client below that version to see a non-skippable critical update banner.

### Disable a problematic update (kill-switch)
```json
"disabledVersions": ["0.3.2"]
```
Any client that detects `0.3.2` will refuse to offer in-app installation and display a maintainer-disabled notice.

### Override Release Notes without re-uploading binaries
```json
"releaseNotesOverrides": {
  "0.3.0": {
    "title": "VJexa 0.3.0",
    "severity": "recommended",
    "notes": "Updated notes shown inside the Update Center."
  }
}
```

### Manage Remote Announcements
Add or toggle entries inside `"announcements"`:
```json
{
  "id": "maint-2027-01",
  "title": "Scheduled Maintenance",
  "message": "Update downloads may be briefly unavailable on Sunday from 02:00–03:00 UTC.",
  "date": "2027-01-10",
  "severity": "maintenance",
  "active": true,
  "linkUrl": "https://github.com/hamzakarkich-com/VJexa/releases",
  "linkLabel": "Status & Releases",
  "minVersion": "0.2.0",
  "maxVersion": "0.9.9"
}
```
- Supported severities: `"info"`, `"feature"`, `"warning"`, `"maintenance"`.
- `"maintenance"` notices remain visible even if previously dismissed.
- Set `"active": false` to deactivate an announcement remotely.
- `linkUrl` **must** use `https://` (non-HTTPS or malformed URLs are rejected by CI and stripped client-side).
- No telemetry or personal information is sent when fetching remote config.

---

## 5. Security Guarantees

- **HTTPS-only endpoints** with strict GitHub host allowlisting (`github.com`, `api.github.com`, `raw.githubusercontent.com`, `objects.githubusercontent.com`) for update manifest overrides.
- **Cryptographic signature verification** performed natively by Tauri v2's updater before any binary is installed.
- **No arbitrary remote code execution** — remote config is strictly validated JSON data controlling announcements and version policy metadata only.
- **Least-privilege capabilities** — updater and restart commands are restricted to the `"main"` window and never granted to the `"output"` projection window.
- **User data preservation** — NSIS/MSI updates preserve user projects, preferences (`preferences.json` / `localStorage`), shortcuts, and media paths.
- **Live-show safety** — clicking **Update Now** while output is open or layers are playing prompts for confirmation before restarting.

---

## 6. Manual Windows Testing Checklist

Automated unit tests cover semver comparison, config validation, URL allowlisting, policy rules, snooze/dismiss behavior, and mocked check/download/signature errors. The following **must** be manually tested on Windows once signing secrets are configured:

1. **Fresh install**: Install the signed `NSIS` and `MSI` builds on a clean Windows 10/11 machine (confirm launch, projects save/load, media playback).
2. **Upgrade path**: Install an older signed version (e.g., `0.2.0`), create a saved project and custom shortcuts, publish a newer signed version (e.g., `0.3.0`), launch VJexa, verify the in-app banner appears with Release Notes.
3. **No-update state**: Click **Check for Updates** when already on the latest version and confirm `up-to-date` status.
4. **Offline handling**: Disconnect network and click **Check for Updates**; verify graceful offline message without crashing.
5. **Invalid signature rejection**: Serve a `latest.json` with a tampered `.sig` or wrong key; verify Tauri rejects the update and does **not** install or restart.
6. **Successful download, install & restart**: Click **Update Now**, observe download progress, verify passive install and automatic restart to the new version, and confirm existing projects/settings/media paths remain intact.
7. **Live session guard**: Trigger **Update Now** while secondary output is open or a video layer is playing; verify confirmation dialog appears before restarting.
8. **Remind Me Later**: Snooze an optional update and verify the banner stays hidden until snooze expires or a newer version appears.

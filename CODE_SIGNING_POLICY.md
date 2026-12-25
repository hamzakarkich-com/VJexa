# Code Signing Policy for VJexa

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

This document describes the code signing policy for **VJexa** (`https://github.com/hamzakarkich-com/VJexa`), an open-source multi-layer live visual performance (VJ) application for Windows licensed under the [MIT License](./LICENSE).

---

## 1. Current Signing Status

- **Status:** Pending approval from SignPath Foundation.
- Until approval is completed and production signing is enabled in GitHub Actions, official releases remain unsigned and users should verify downloaded files against `SHA256SUMS.txt` on the [GitHub Releases](https://github.com/hamzakarkich-com/VJexa/releases) page.
- Once active, every signed Windows release will carry an Authenticode signature issued to **SignPath Foundation**.

### How to Verify a Signed Release on Windows

- **File Explorer:** Right-click the downloaded `.exe` or `.msi` file → **Properties** → **Digital Signatures** → confirm signer is **SignPath Foundation**.
- **PowerShell:**
  ```powershell
  Get-AuthenticodeSignature .\VJexa-*-Setup.exe
  ```
  Confirm `Status` is `Valid` and `SignerCertificate.Subject` references **SignPath Foundation**.

---

## 2. Team and Responsibilities

All project roles use Multi-Factor Authentication (MFA) on GitHub and SignPath:

- **Committers / Authors:** [@hamzakarkich-com](https://github.com/hamzakarkich-com) — Author and maintainer of VJexa source code and releases.
- **Reviewers:** [@hamzakarkich-com](https://github.com/hamzakarkich-com) — Reviews all changes and external pull requests before merging into `main`.
- **Signing Approvers:** [@hamzakarkich-com](https://github.com/hamzakarkich-com) — Authorized to review and approve production signing requests in SignPath.

---

## 3. What Gets Signed

Only official VJexa release binaries compiled directly from this public repository are submitted for signing:

- **Signed Artifacts:**
  - `VJexa-*-Setup.exe` (NSIS Windows x64 installer)
  - `VJexa-*.msi` (MSI Windows x64 installer)
  - `VJexa-*-Portable.exe` (Standalone Windows x64 executable)
- **Explicitly Excluded (Not Signed with SignPath Foundation Certificate):**
  - Bundled third-party `ffmpeg.exe` and `ffprobe.exe` binaries from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) (static LGPL v2.1+ builds verified via SHA-256 checksum during CI).
  - Pull request builds, local developer builds, or unofficial forks.

---

## 4. Build Provenance & Pipeline Integrity

- **CI/CD System:** All signed binaries are built exclusively on GitHub-hosted `windows-latest` runners via the public workflow [`.github/workflows/build.yml`](./.github/workflows/build.yml).
- **Origin Verification:** The SignPath GitHub App verifies that every submitted artifact (`VJexa-Unsigned`) originates directly from an unmodified GitHub Actions run in `hamzakarkich-com/VJexa`.
- **Approval Gate:** Signing requests are submitted only for official release branches/tags (`main` rolling `stable` and `v*.*.*` release tags) when SignPath secrets/variables are configured, and remain subject to SignPath policy approval.
- **Integrity Verification:** After signing completes, CI verifies the Authenticode signature (`Get-AuthenticodeSignature`) and regenerates `SHA256SUMS.txt` from the final signed files. When Tauri updater signing is also enabled, `.sig` files and `latest.json` are generated from the signed installers.

---

## 5. Privacy & Transparency

- VJexa is free, open-source software with no user accounts, no cloud uploads of media/projects, and no personal telemetry.
- Local audio analysis (music clips, microphone, line-in, or stereo mix) and camera feeds are processed strictly on-device and are never recorded or transmitted.
- Network access is limited to explicit optional features: checking for updates / remote config (`github.com` / `vjexa.pages.dev`) and user-triggered SHA-256 verified LGPL FFmpeg runtime downloads in Portable builds.

---

## 6. Security & Incident Reporting

If you discover a suspicious binary claiming to be VJexa, a signature mismatch, or a security issue:

- **GitHub Issues:** [https://github.com/hamzakarkich-com/VJexa/issues](https://github.com/hamzakarkich-com/VJexa/issues)
- **Maintainer Contact:** Hamza Karkich ([https://hamzakarkich.com](https://hamzakarkich.com))
- **SignPath Foundation Policy:** [https://signpath.org/terms/](https://signpath.org/terms/)

# Release Process

VJexa uses [Semantic Versioning](https://semver.org/):
- `0.x.y`: Pre-1.0 development releases (automatically marked as **prerelease** on GitHub Releases).
- `1.0.0+`: Stable releases — tag `1.0.0` **only** after passing every manual Windows checklist item in [TESTING.md](./TESTING.md).

## Steps to Cut a Release

1. Ensure all automated tests pass locally:
   ```bash
   npm run verify
   ```
2. Bump version consistently across:
   - `package.json`
   - `src-tauri/Cargo.toml`
   - `src-tauri/tauri.conf.json` (`version` and main window `title`)
   - `src/lib/media.ts` (`APP_VERSION`)
   - `README.md`
3. Run `npm run check:version` to confirm zero mismatches.
4. Update `CHANGELOG.md` with release date, new features, bug fixes, known limitations, and expected artifacts.
5. Commit and push to `main`.
6. Create and push a matching annotated Git tag:
   ```bash
   git tag -a v0.2.0 -m "VJexa v0.2.0"
   git push origin v0.2.0
   ```
7. GitHub Actions (`.github/workflows/build.yml`) will:
   - Verify tag matches `package.json` version.
   - Run `npm run lint`, `npm test`, `npm run build`.
   - Run `cargo test` on `windows-latest`.
   - Build and stage clean Windows x64 packages in separate Actions artifacts:
     - `VJexa-Setup` (`VJexa-<version>-Setup.exe`)
     - `VJexa-MSI` (`VJexa-<version>.msi`)
     - `VJexa-Portable` (`VJexa-<version>-Portable.exe`)
     - `VJexa-Updater` (`latest.json` and `.sig` when signed, plus `SHA256SUMS.txt`)
   - Publish a GitHub Release with `VJexa-<version>-Setup.exe`, `VJexa-<version>.msi`, `VJexa-<version>-Portable.exe`, `SHA256SUMS.txt`, and `latest.json` when signed (marked prerelease for `0.x`, `-alpha`, `-beta`, `-rc`).

## Automatic Nightly Builds (`main`)

Every push to `main` automatically runs tests, builds Windows x64 packages labeled with the base version and run number (e.g. `VJexa-0.2.0-build.6-Setup.exe`), and updates a single rolling **`nightly`** GitHub Pre-release (replacing the previous build's files so Releases stay clean). Nightly builds do not include `latest.json`, so tagged/stable auto-updates remain unaffected.

## Runtime Dependency Notes

- **WebView2 Runtime**: Preinstalled on Windows 11 and updated Windows 10 systems; required by Tauri v2 installers and portable executable.
- **FFmpeg / ffprobe (Optional)**: Not bundled inside the installer to keep download size small. Users may install FFmpeg on `PATH` for faster native thumbnail extraction and codec probing.

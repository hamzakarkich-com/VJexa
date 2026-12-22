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
   - Build Windows x64 NSIS installer, MSI installer, portable `vjexa.exe`, and `SHA256SUMS.txt`.
   - Publish a GitHub Release with all artifacts attached (marked prerelease for `0.x`, `-alpha`, `-beta`, `-rc`).

## Runtime Dependency Notes

- **WebView2 Runtime**: Preinstalled on Windows 11 and updated Windows 10 systems; required by Tauri v2 installers and portable executable.
- **FFmpeg / ffprobe (Optional)**: Not bundled inside the installer to keep download size small. Users may install FFmpeg on `PATH` for faster native thumbnail extraction and codec probing.

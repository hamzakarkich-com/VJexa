# Contributing to VJexa

Thank you for contributing to VJexa.

## Development Workflow

1. Install dependencies with `npm install` (Node.js 22+).
2. Run `npm run dev` for the web preview, or `npm run tauri:dev` on Windows for the desktop shell.
3. Keep changes modular and strictly typed (no `any` unless unavoidable).
4. Do not add fake/stubbed UI controls — every visible control must execute real logic.
5. Before opening a pull request, run:

```bash
npm run verify
```

On Windows with Rust installed, also run:

```powershell
cd src-tauri
cargo test
```

## Versioning

Follow Semantic Versioning (`MAJOR.MINOR.PATCH`). When changing the version, update all of the following together so `npm run check:version` passes:
- `package.json`
- `src-tauri/Cargo.toml`
- `src-tauri/tauri.conf.json` (`version` and window `title`)
- `src/lib/media.ts` (`APP_VERSION`)
- `CHANGELOG.md` and `README.md`

## Reporting Bugs

Include:
- VJexa version (visible in Settings header and window title)
- Windows version / GPU / display setup (or browser version if in web preview)
- Steps to reproduce and media format/codec details (from Settings → Media Engine / `ffprobe`)

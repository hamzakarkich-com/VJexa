import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const tauriConf = JSON.parse(
  fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')
);
const cargoToml = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
const cargoMatch = cargoToml.match(/^version\s*=\s*"([^"]+)"/m);
const cargoVersion = cargoMatch ? cargoMatch[1] : null;

const mediaTs = fs.readFileSync(path.join(root, 'src', 'lib', 'media.ts'), 'utf8');
const appConstMatch = mediaTs.match(/export const APP_VERSION = '([^']+)';/);
const appVersion = appConstMatch ? appConstMatch[1] : null;

const tauriTitleMatch = tauriConf?.app?.windows?.[0]?.title?.match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
const tauriTitleVersion = tauriTitleMatch ? tauriTitleMatch[1] : null;

const versions = {
  'package.json': pkg.version,
  'src-tauri/tauri.conf.json': tauriConf.version,
  'src-tauri/Cargo.toml': cargoVersion,
  'src/lib/media.ts (APP_VERSION)': appVersion,
  'src-tauri/tauri.conf.json (window title)': tauriTitleVersion,
};

const unique = new Set(Object.values(versions));

if (unique.size !== 1 || unique.has(null) || unique.has(undefined)) {
  console.error('Version mismatch detected:');
  for (const [file, ver] of Object.entries(versions)) {
    console.error(`  - ${file}: ${String(ver)}`);
  }
  process.exit(1);
}

console.log(`Version check passed: ${pkg.version}`);

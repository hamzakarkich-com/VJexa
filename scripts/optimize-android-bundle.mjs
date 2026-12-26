import fs from 'node:fs';
import path from 'node:path';

const publicAssetsDir = path.join('android', 'app', 'src', 'main', 'assets', 'public');

const webOnlyEntries = [
  '_headers',
  '_redirects',
  'llms.txt',
  'robots.txt',
  'sitemap.xml',
  'site.webmanifest',
  'store-screenshots',
  path.join('assets', 'og-banner.jpg'),
  path.join('assets', 'logo.ico'),
  path.join('assets', 'aistudio'),
];

let removedCount = 0;

if (fs.existsSync(publicAssetsDir)) {
  for (const rel of webOnlyEntries) {
    const target = path.join(publicAssetsDir, rel);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      removedCount += 1;
      console.log(`Pruned web-only asset: ${rel}`);
    }
  }
} else {
  console.log('Android public assets directory not found; skipping prune.');
}

// Remove unused night/landscape splash variants if generated
const resDir = path.join('android', 'app', 'src', 'main', 'res');
if (fs.existsSync(resDir)) {
  for (const entry of fs.readdirSync(resDir)) {
    if (entry.startsWith('drawable-land') || entry.startsWith('drawable-night')) {
      fs.rmSync(path.join(resDir, entry), { recursive: true, force: true });
      removedCount += 1;
      console.log(`Pruned unused resource folder: res/${entry}`);
    }
  }
}

console.log(`Android bundle optimization complete (${removedCount} entries pruned).`);

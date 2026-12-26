import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FONT_BOLD = '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf';
const FONT_REG = '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf';
const FONT_MONO_BOLD = '/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Bold.ttf';
const LOGO_PATH = path.resolve('public/assets/logo.png');

const OUT_WEB = path.resolve('public/store-screenshots');
const OUT_PLAY = path.resolve('play-store-assets');
const TMP_DIR = path.resolve('/tmp/vjexa-play-gen');

fs.mkdirSync(OUT_WEB, { recursive: true });
fs.mkdirSync(OUT_PLAY, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const SLIDES = [
  {
    num: '01',
    slug: 'output',
    src: path.resolve('public/assets/aistudio/Screenshot_20261226_205350_VJexa_336adcbf.jpg'),
    badge: 'VJEXA MOBILE',
    headline: 'LIVE OUTPUT CONTROL',
    subtitle: 'Transitions, BPM, audio react & master sliders',
    glowX: 280,
    glowY: 360,
    amberX: 900,
    amberY: 1620,
  },
  {
    num: '02',
    slug: 'layers',
    src: path.resolve('public/assets/aistudio/Screenshot_20261226_205355_VJexa_07cb0c51.jpg'),
    badge: 'VJEXA MOBILE',
    headline: 'STACK & BLEND LAYERS',
    subtitle: 'Real-time visibility, opacity & blend modes',
    glowX: 780,
    glowY: 320,
    amberX: 190,
    amberY: 1560,
  },
  {
    num: '03',
    slug: 'decks',
    src: path.resolve('public/assets/aistudio/Screenshot_20261226_205359_VJexa_c11ab8d6.jpg'),
    badge: 'VJEXA MOBILE',
    headline: 'TRIGGER LIVE DECKS',
    subtitle: 'Import video loops and fire cues instantly',
    glowX: 540,
    glowY: 300,
    amberX: 880,
    amberY: 1480,
  },
  {
    num: '04',
    slug: 'media',
    src: path.resolve('public/assets/aistudio/Screenshot_20261226_205403_VJexa_5900efd6.jpg'),
    badge: 'VJEXA MOBILE',
    headline: 'CAMERA, AUDIO & TEXT',
    subtitle: 'Add live feeds, visualizers & overlays fast',
    glowX: 240,
    glowY: 390,
    amberX: 860,
    amberY: 1580,
  },
  {
    num: '05',
    slug: 'remote',
    src: path.resolve('public/assets/aistudio/Screenshot_20261226_205408_VJexa_099ce17e.jpg'),
    badge: 'VJEXA MOBILE',
    headline: 'WIRELESS QR REMOTE',
    subtitle: 'Pair with VJexa Desktop over local Wi-Fi',
    glowX: 740,
    glowY: 360,
    amberX: 210,
    amberY: 1620,
  },
];

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: 'inherit' });
}

function buildFramedScreenshot(srcPath, targetWidth, radius, outPath) {
  // Resize screenshot preserving exact aspect ratio (1080x2084)
  const scaledTmp = path.join(TMP_DIR, `scaled_${path.basename(outPath)}`);
  run('convert', [
    srcPath,
    '-filter', 'Lanczos',
    '-resize', `${targetWidth}x`,
    '-strip',
    scaledTmp,
  ]);

  const dims = execFileSync('identify', ['-format', '%w %h', scaledTmp], { encoding: 'utf8' })
    .trim()
    .split(/\s+/)
    .map(Number);
  const [w, h] = dims;

  // Create smooth rounded-corner mask
  const maskTmp = path.join(TMP_DIR, `mask_${path.basename(outPath)}`);
  run('convert', [
    '-size', `${w}x${h}`,
    'xc:black',
    '-fill', 'white',
    '-draw', `roundrectangle 0,0 ${w - 1},${h - 1} ${radius},${radius}`,
    maskTmp,
  ]);

  // Apply mask -> transparent rounded screenshot
  const maskedTmp = path.join(TMP_DIR, `masked_${path.basename(outPath)}`);
  run('convert', [
    scaledTmp,
    maskTmp,
    '-alpha', 'off',
    '-compose', 'CopyOpacity',
    '-composite',
    maskedTmp,
  ]);

  // Build thin sleek frame border + subtle outer cyan glow
  const pad = 64;
  const fw = w + pad * 2;
  const fh = h + pad * 2;
  const stroke = 3;

  run('convert', [
    '-size', `${fw}x${fh}`,
    'xc:none',
    // Subtle dark drop shadow
    '(',
      '-size', `${w}x${h}`, 'xc:none',
      '-fill', 'rgba(0,0,0,0.75)',
      '-draw', `roundrectangle 0,0 ${w - 1},${h - 1} ${radius},${radius}`,
      '-blur', '0x18',
    ')',
    '-geometry', `+${pad}+${pad + 10}`,
    '-compose', 'Over', '-composite',
    // Subtle cyan ambient frame glow
    '(',
      '-size', `${w + 6}x${h + 6}`, 'xc:none',
      '-fill', 'none',
      '-stroke', 'rgba(47,196,217,0.42)',
      '-strokewidth', '6',
      '-draw', `roundrectangle 3,3 ${w + 2},${h + 2} ${radius + 3},${radius + 3}`,
      '-blur', '0x11',
    ')',
    '-geometry', `+${pad - 3}+${pad - 3}`,
    '-compose', 'Over', '-composite',
    // Exact rounded screenshot
    maskedTmp,
    '-geometry', `+${pad}+${pad}`,
    '-compose', 'Over', '-composite',
    // Crisp thin outer bezel line
    '-fill', 'none',
    '-stroke', 'rgba(47,196,217,0.52)',
    '-strokewidth', String(stroke),
    '-draw', `roundrectangle ${pad},${pad} ${pad + w - 1},${pad + h - 1} ${radius},${radius}`,
    // Ultra-thin inner dark hairline for separation
    '-stroke', 'rgba(13,15,18,0.85)',
    '-strokewidth', '1.5',
    '-draw', `roundrectangle ${pad + 2},${pad + 2} ${pad + w - 3},${pad + h - 3} ${radius - 2},${radius - 2}`,
    outPath,
  ]);

  return { w, h, fw, fh, pad };
}

function buildBackground(width, height, cyanX, cyanY, amberX, amberY, seed, outPath) {
  // Deterministic subtle spark positions (clean, sparse, ambient)
  const sparks = [];
  let s = seed;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
  for (let i = 0; i < 24; i++) {
    const x = Math.round(rand() * width);
    const y = Math.round(rand() * height);
    const r = (rand() * 2.2 + 0.8).toFixed(1);
    const isAmber = i % 4 === 0;
    const alpha = (rand() * 0.35 + 0.12).toFixed(2);
    const col = isAmber ? `rgba(240,164,58,${alpha})` : `rgba(47,196,217,${alpha})`;
    sparks.push('-fill', col, '-draw', `circle ${x},${y} ${x + Number(r)},${y}`);
  }

  run('convert', [
    '-size', `${width}x${height}`,
    'gradient:#090b0f-#101820',
    // Soft cyan-teal ambient glow
    '(',
      '-size', `${width}x${height}`, 'xc:none',
      '-fill', 'rgba(47,196,217,0.20)',
      '-draw', `circle ${cyanX},${cyanY} ${cyanX + Math.round(width * 0.42)},${cyanY}`,
      '-blur', `0x${Math.round(width * 0.16)}`,
    ')',
    '-compose', 'Screen', '-composite',
    // Soft amber-gold ambient glow
    '(',
      '-size', `${width}x${height}`, 'xc:none',
      '-fill', 'rgba(240,164,58,0.14)',
      '-draw', `circle ${amberX},${amberY} ${amberX + Math.round(width * 0.36)},${amberY}`,
      '-blur', `0x${Math.round(width * 0.16)}`,
    ')',
    '-compose', 'Screen', '-composite',
    // Subtle dark radial vignette at very bottom/edges for high contrast
    '-compose', 'Over',
    ...sparks,
    // Subtle brand accent hairline at top edge
    '-fill', 'rgba(47,196,217,0.65)',
    '-draw', `rectangle 0,0 ${Math.round(width * 0.72)},5`,
    '-fill', 'rgba(240,164,58,0.65)',
    '-draw', `rectangle ${Math.round(width * 0.72)},0 ${width},5`,
    '-alpha', 'off',
    outPath,
  ]);
}

function encodeWebp(pngPath, webpPath, width, height, quality) {
  run('ffmpeg', [
    '-y',
    '-loglevel', 'error',
    '-i', pngPath,
    '-vf', `scale=${width}:${height}:flags=lanczos`,
    '-c:v', 'libwebp',
    '-quality', String(quality),
    '-compression_level', '6',
    '-preset', 'picture',
    webpPath,
  ]);
}

// 1. Generate 5 vertical 9:16 promo screenshots (1080x1920 PNG + 720x1280 WebP)
for (let idx = 0; idx < SLIDES.length; idx++) {
  const slide = SLIDES[idx];
  const baseName = `play_${slide.num}_${slide.slug}`;
  const bgPath = path.join(TMP_DIR, `bg_${baseName}.png`);
  const framePath = path.join(TMP_DIR, `frame_${baseName}.png`);
  const pngOut = path.join(OUT_PLAY, `${baseName}.png`);
  const webpOut = path.join(OUT_WEB, `${baseName}.webp`);

  buildBackground(1080, 1920, slide.glowX, slide.glowY, slide.amberX, slide.amberY, 1001 + idx * 77, bgPath);
  const frame = buildFramedScreenshot(slide.src, 704, 38, framePath);

  // Measure badge width dynamically using fixed generous centered pill (296x50)
  const badgeW = 296;
  const badgeH = 50;
  const badgeX1 = Math.round((1080 - badgeW) / 2);
  const badgeY1 = 88;
  const badgeX2 = badgeX1 + badgeW;
  const badgeY2 = badgeY1 + badgeH;

  // Position phone frame centered cleanly inside bottom ~76% zone with generous bottom margin
  const frameX = Math.round((1080 - frame.fw) / 2);
  const frameY = 392;

  run('convert', [
    bgPath,
    // Small centered app-name badge with cyan border
    '-fill', 'rgba(17,40,45,0.88)',
    '-stroke', '#2fc4d9',
    '-strokewidth', '2.5',
    '-draw', `roundrectangle ${badgeX1},${badgeY1} ${badgeX2},${badgeY2} 25,25`,
    '-stroke', 'none',
    // Badge text
    '-font', FONT_MONO_BOLD,
    '-pointsize', '22',
    '-fill', '#62d7e7',
    '-gravity', 'North',
    '-annotate', `+0+${badgeY1 + 11}`,
    slide.badge,
    // Bold punchy uppercase headline
    '-font', FONT_BOLD,
    '-pointsize', '68',
    '-fill', '#edf0f3',
    '-gravity', 'North',
    '-annotate', '+0+168',
    slide.headline,
    // Crisp subtitle
    '-font', FONT_REG,
    '-pointsize', '30',
    '-fill', '#c0c7d3',
    '-gravity', 'North',
    '-annotate', '+0+264',
    slide.subtitle,
    // Subtle cyan-amber divider bar beneath subtitle
    '-gravity', 'NorthWest',
    '-fill', '#2fc4d9',
    '-draw', 'roundrectangle 470,334 574,339 2,2',
    '-fill', '#f0a43a',
    '-draw', 'roundrectangle 574,334 610,339 2,2',
    // Framed real app screenshot
    framePath,
    '-geometry', `+${frameX}+${frameY}`,
    '-compose', 'Over', '-composite',
    '-alpha', 'off',
    '-depth', '8',
    '-strip',
    pngOut,
  ]);

  // Encode web-optimized 720x1280 WebP (quality 76 yields ~30-55 KB crisp UI)
  encodeWebp(pngOut, webpOut, 720, 1280, 76);

  console.log(`Generated ${baseName}.png (1080x1920) & ${baseName}.webp (720x1280)`);
}

// 2. Generate Google Play Feature Graphic (1024x500 PNG opaque + WebP preview)
{
  const bgPath = path.join(TMP_DIR, 'bg_feature.png');
  buildBackground(1024, 500, 260, 240, 820, 380, 9999, bgPath);

  // Two real screenshots angled slightly inside safe zone on the right half
  const shotBackRaw = path.join(TMP_DIR, 'feat_shot_back.png');
  const shotFrontRaw = path.join(TMP_DIR, 'feat_shot_front.png');
  const shotBackRot = path.join(TMP_DIR, 'feat_shot_back_rot.png');
  const shotFrontRot = path.join(TMP_DIR, 'feat_shot_front_rot.png');

  buildFramedScreenshot(SLIDES[4].src, 174, 15, shotBackRaw);
  buildFramedScreenshot(SLIDES[0].src, 194, 17, shotFrontRaw);

  run('convert', [
    shotBackRaw,
    '-background', 'none',
    '-virtual-pixel', 'transparent',
    '-distort', 'SRT', '9',
    '+repage',
    shotBackRot,
  ]);
  run('convert', [
    shotFrontRaw,
    '-background', 'none',
    '-virtual-pixel', 'transparent',
    '-distort', 'SRT', '-5',
    '+repage',
    shotFrontRot,
  ]);

  // Prepare rounded logo tile with subtle cyan glow
  const logoTile = path.join(TMP_DIR, 'feat_logo.png');
  run('convert', [
    LOGO_PATH,
    '-resize', '92x92',
    '(',
      '-size', '92x92', 'xc:black',
      '-fill', 'white',
      '-draw', 'roundrectangle 0,0 91,91 20,20',
    ')',
    '-alpha', 'off',
    '-compose', 'CopyOpacity', '-composite',
    logoTile,
  ]);

  const featureWebPng = path.join(OUT_WEB, 'feature_graphic.png');
  const featurePlayPng = path.join(OUT_PLAY, 'feature_graphic.png');
  const featureWebp = path.join(OUT_WEB, 'feature_graphic.webp');

  run('convert', [
    bgPath,
    // Back angled phone (Remote) — kept cleanly inside vertical safe zone
    shotBackRot,
    '-gravity', 'NorthWest',
    '-geometry', '+706+2',
    '-compose', 'Over', '-composite',
    // Front angled phone (Output Controls)
    shotFrontRot,
    '-gravity', 'NorthWest',
    '-geometry', '+548+18',
    '-compose', 'Over', '-composite',
    // Logo tile glow
    '(',
      '-size', '128x128', 'xc:none',
      '-fill', 'rgba(47,196,217,0.38)',
      '-draw', 'roundrectangle 18,18 110,110 24,24',
      '-blur', '0x14',
    ')',
    '-gravity', 'NorthWest',
    '-geometry', '+62+110',
    '-compose', 'Over', '-composite',
    // Logo tile
    logoTile,
    '-gravity', 'NorthWest',
    '-geometry', '+80+128',
    '-compose', 'Over', '-composite',
    // Wordmark beside logo
    '-font', FONT_BOLD,
    '-pointsize', '74',
    '-fill', '#edf0f3',
    '-gravity', 'NorthWest',
    '-annotate', '+194+134',
    'VJexa',
    // Clean mobile badge safely inside central zone with centered text
    '-fill', 'rgba(17,40,45,0.9)',
    '-stroke', '#2fc4d9',
    '-strokewidth', '2',
    '-draw', 'roundrectangle 82,250 282,288 19,19',
    '-stroke', 'none',
    '-font', FONT_MONO_BOLD,
    '-pointsize', '17',
    '-fill', '#62d7e7',
    '-annotate', '+110+260',
    'ANDROID MOBILE',
    // Short 4-word tagline
    '-font', FONT_BOLD,
    '-pointsize', '30',
    '-fill', '#edf0f3',
    '-annotate', '+82+314',
    'Live Visuals & Remote',
    // Sub-line
    '-font', FONT_REG,
    '-pointsize', '20',
    '-fill', '#c0c7d3',
    '-annotate', '+82+360',
    'Decks, layers & wireless QR control',
    // Brand accent bar
    '-fill', '#2fc4d9',
    '-draw', 'roundrectangle 82,402 182,407 2,2',
    '-fill', '#f0a43a',
    '-draw', 'roundrectangle 182,402 222,407 2,2',
    '-alpha', 'off',
    '-depth', '8',
    '-strip',
    '-colorspace', 'sRGB',
    featureWebPng,
  ]);

  fs.copyFileSync(featureWebPng, featurePlayPng);
  encodeWebp(featureWebPng, featureWebp, 1024, 500, 82);
  console.log('Generated feature_graphic.png (1024x500) & feature_graphic.webp (1024x500)');
}

// Cleanup temp directory
fs.rmSync(TMP_DIR, { recursive: true, force: true });

import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coffee,
  Cpu,
  Download,
  ExternalLink,
  FolderKanban,
  HardDrive,
  Layers,
  Maximize2,
  Monitor,
  Play,
  RefreshCw,
  Sliders,
  X,
} from 'lucide-react';
import {
  APP_BUILD_NUMBER,
  APP_DISPLAY_VERSION,
  extractReleaseDisplayVersion,
} from '../lib/media';
import heroStageImg from '../assets/images/vjexa_hero_stage_1797975064207.webp';
import multilayerDeskImg from '../assets/images/vjexa_multilayer_visual_1797975064520.webp';
import projectionOutputImg from '../assets/images/vjexa_projection_output_1797975065453.webp';

const RELEASES_URL = 'https://github.com/hamzakarkich/VJexa/releases';
const STABLE_RELEASE_URL = 'https://github.com/hamzakarkich/VJexa/releases/tag/stable';
const REPO_URL = 'https://github.com/hamzakarkich/VJexa';
const ISSUES_URL = 'https://github.com/hamzakarkich/VJexa/issues';
const MS_STORE_URL = 'https://apps.microsoft.com/detail/9NS7X97V882P';
const MS_STORE_ID = '9NS7X97V882P';
const PRIVACY_URL = '/privacy.html';
const LLMS_URL = '/llms.txt';
const AUTHOR_URL = 'https://hamzakarkich.com';
const KOFI_URL = 'https://ko-fi.com/hamzakarkich';

interface LandingPageProps {
  onLaunchStudio: () => void;
}

interface ProductScreenshot {
  index: string;
  src: string;
  title: string;
  caption: string;
  alt: string;
}

const PRODUCT_SCREENSHOTS: ProductScreenshot[] = [
  {
    index: '01',
    src: '/store-screenshots/01-studio-workspace.png',
    title: 'Live Multi-Layer VJ Studio',
    caption:
      'Main deck workspace showing searchable clip grids, active layer stack, blend controls, opacity faders, and live preview monitoring in v0.2.88.',
    alt: 'VJexa v0.2.88 Live Multi-Layer VJ Studio workspace showing clip decks, layer controls, and real-time program preview on Windows',
  },
  {
    index: '02',
    src: '/store-screenshots/02-direct3d11-output.png',
    title: 'Native Direct3D 11 Output',
    caption:
      'Borderless Always-on-Top Screen 2 projector output driven by VJexa’s native Windows x64 Direct3D 11 renderer with automatic WebView2 fallback.',
    alt: 'VJexa v0.2.88 Native Direct3D 11 Output settings and Always-on-Top dual-monitor projector output configuration on Windows',
  },
  {
    index: '03',
    src: '/store-screenshots/03-media-engine-bundled-ffmpeg.png',
    title: 'Bundled FFmpeg & Live Diagnostics',
    caption:
      'Built-in Media Engine status displaying bundled LGPL FFmpeg and ffprobe detection, hardware decode controls, and live output diagnostics.',
    alt: 'VJexa v0.2.88 Media Engine panel confirming bundled LGPL FFmpeg and ffprobe binaries with live diagnostics on Windows',
  },
  {
    index: '04',
    src: '/store-screenshots/04-midi-controller-setup.png',
    title: 'MIDI Controller Mapping',
    caption:
      'Web MIDI Learn interface for binding hardware pads, knobs, and faders to clip triggers, layer opacity, blackout, and transition controls.',
    alt: 'VJexa v0.2.88 MIDI Controller Setup dialog showing Note and CC mappings with MIDI Learn enabled',
  },
];

// Keep verbatim in sync with FAQPage JSON-LD in index.html.
const FAQ_ITEMS: Array<{ question: string; answer: string }> = [
  {
    question: 'Is VJexa a free alternative to Resolume for Windows?',
    answer:
      'Yes. VJexa is completely free, open-source live VJ software for Windows 10 and Windows 11 (x64) with no watermark, subscription, or account required. It focuses on reliable essentials for DJs, churches, clubs, and live events: multi-layer video, image, text, camera, and visualizer decks, blend modes, effects, MIDI Learn, and Always-on-Top dual-monitor output.',
  },
  {
    question: 'What are the Windows Direct3D 11 and GPU requirements?',
    answer:
      'VJexa runs on 64-bit Windows 10 or Windows 11 with Microsoft Edge WebView2 Runtime (preinstalled on Windows 11) and any Direct3D 11 capable GPU, including Intel Integrated Graphics. Native Direct3D 11 Output is the default renderer on Windows x64, and VJexa automatically falls back to WebView2 Output if a layer type or GPU driver requires it. Adaptive Performance Mode (Auto, Low-End, High) keeps older laptops responsive.',
  },
  {
    question: 'Do I need to install FFmpeg separately?',
    answer:
      'No. Windows Setup (.exe), MSI, and Microsoft Store (.msix) packages bundle static LGPL v2.1+ ffmpeg.exe and ffprobe.exe binaries from BtbN/FFmpeg-Builds, so no manual PATH setup is needed. Portable EXE users can also download SHA-256 verified binaries in one click from Settings.',
  },
  {
    question: 'How do dual-monitor projector and LED wall outputs work?',
    answer:
      'Select any connected monitor, projector, or LED processor in Output Controls to open a borderless fullscreen window on Screen 2. With Always on Top enabled by default, Screen 2 stays above the taskbar and notifications without stealing keyboard focus from your controls on Screen 1. Hover Screen 2 to reveal Exit Output (Esc), or press B for instant blackout.',
  },
  {
    question: 'Can I use MIDI controllers with VJexa?',
    answer:
      'Yes. Connect any class-compliant USB MIDI controller and use built-in Web MIDI Learn to map Note pads, knobs, and CC faders to clip triggers, layer opacity, blend controls, master mute, and blackout. Mappings are stored locally inside your setup and require no cloud service.',
  },
  {
    question: 'Does VJexa work offline and respect my privacy?',
    answer:
      'Yes. VJexa works completely offline with no accounts, no ads, and no personal telemetry. All media files, projects, MIDI mappings, and autosaves stay on your PC. Optional camera and microphone inputs are processed strictly on-device for live feeds and audio visualizers and are never recorded or uploaded.',
  },
  {
    question: 'What is the difference between the Microsoft Store version and the Setup installer?',
    answer:
      'Both versions include the full VJexa app and bundled LGPL FFmpeg/ffprobe. The Microsoft Store (MSIX) edition installs and updates automatically through Microsoft Store with no in-app self-updater, while the direct GitHub Setup (.exe) and MSI packages include optional signed HTTPS updates and work great for offline or managed venue PCs.',
  },
  {
    question: 'Which video, image, and audio formats are supported?',
    answer:
      'VJexa supports 19 media formats: video (MP4, MOV, AVI, MKV, WebM, WMV, M4V), images (JPG, JPEG, PNG with transparency, WebP, BMP, GIF), and audio (MP3, WAV, FLAC, OGG, M4A, AAC). For smoothest live playback on Windows, H.264/AAC MP4 and VP8/VP9 WebM are recommended.',
  },
  {
    question: 'How do music clips and live audio visualizers work?',
    answer:
      'Drop any supported audio track onto a deck to drive real-time visualizers (waveform, bars, circle, or mirror-bars) with zero microphone required. For live sound, optionally select a Microphone, Line-In, or Stereo Mix device with sensitivity control, live level meter, and Tap BPM. All audio analysis runs strictly locally.',
  },
];

const SPECS: Array<{ label: string; value: string }> = [
  { label: 'Operating system', value: 'Windows 10 / Windows 11 (x64)' },
  { label: 'Current release', value: `v${APP_DISPLAY_VERSION} (Pre-1.0 development)` },
  { label: 'Default output engine', value: 'Native Direct3D 11 (Windows x64) with automatic WebView2 fallback' },
  { label: 'Video formats', value: 'MP4, MOV, AVI, MKV, WebM, WMV, M4V' },
  { label: 'Image formats', value: 'JPG, JPEG, PNG (alpha), WebP, BMP, GIF' },
  { label: 'Audio formats', value: 'MP3, WAV, FLAC, OGG, M4A, AAC' },
  { label: 'Layer types', value: 'Video, Image, Text overlay, Camera, Audio Visualizer' },
  { label: 'Simultaneous layers', value: 'Up to 8 default (configurable up to 16)' },
  { label: 'Blend & transitions', value: 'Normal, Screen, Add, Multiply · Cut, Crossfade, Dip, Additive, Wipe' },
  { label: 'Effects & playback', value: 'Brightness, contrast, saturation, hue, blur, invert, mirror · 0.25x–2.0x · In/Out loop' },
  { label: 'Audio visualizers', value: 'Waveform, Bars, Circle, Mirror-Bars · Device selector, Meter & Tap BPM' },
  { label: 'MIDI & live safety', value: 'Web MIDI Learn (Note/CC) · Blackout (B), Master Mute (F6), Emergency Stop' },
  { label: 'Distribution', value: `Setup (.exe), MSI (.msi), Portable (.exe), Microsoft Store (MSIX · ${MS_STORE_ID})` },
  { label: 'FFmpeg & ffprobe', value: 'Bundled LGPL v2.1+ in Setup, MSI & MSIX · SHA-256 download in Portable' },
  { label: 'Privacy & offline use', value: 'No accounts, no ads, no telemetry · On-device camera & audio only' },
  { label: 'License & price', value: 'Open source · Free ($0)' },
];

function MicrosoftIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M2 3h9.5v9.5H2V3zm10.5 0H22v9.5h-9.5V3zM2 13.5h9.5V23H2v-9.5zm10.5 0H22V23h-9.5v-9.5z" />
    </svg>
  );
}

interface ResilientImageProps {
  src: string;
  alt: string;
  fallbackTitle: string;
  fallbackMeta?: string;
  className?: string;
  priority?: boolean;
}

function ResilientImage({
  src,
  alt,
  fallbackTitle,
  fallbackMeta,
  className = '',
  priority = false,
}: ResilientImageProps) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`flex items-center justify-center bg-gradient-to-br from-vj-surface via-vj-canvas to-vj-primary-soft p-6 text-center ${className}`}
      >
        <div className="flex flex-col items-center gap-2.5">
          <img src="/assets/logo.png" alt="" className="h-10 w-10 rounded-md object-contain" />
          <span className="text-[14px] font-medium text-vj-text-secondary">{fallbackTitle}</span>
          {fallbackMeta && (
            <span className="font-mono text-[12px] text-vj-text-muted">{fallbackMeta}</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      loading={priority ? 'eager' : 'lazy'}
      decoding={priority ? 'sync' : 'async'}
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

export function LandingPage({ onLaunchStudio }: LandingPageProps) {
  const [displayVersion, setDisplayVersion] = useState(APP_DISPLAY_VERSION);
  const [activeShotIndex, setActiveShotIndex] = useState<number | null>(null);

  useEffect(() => {
    if (APP_BUILD_NUMBER) return;
    const controller = new AbortController();
    fetch('https://api.github.com/repos/hamzakarkich/VJexa/releases/tags/stable', {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { name?: string } | null) => {
        if (!data?.name) return;
        const resolved = extractReleaseDisplayVersion(data.name, APP_DISPLAY_VERSION);
        setDisplayVersion(resolved);
      })
      .catch(() => {
        // Ignore offline/rate-limit errors; keep baked APP_DISPLAY_VERSION.
      });
    return () => controller.abort();
  }, []);

  const closeLightbox = useCallback(() => setActiveShotIndex(null), []);
  const showPrevShot = useCallback(() => {
    setActiveShotIndex((prev) =>
      prev === null ? null : (prev - 1 + PRODUCT_SCREENSHOTS.length) % PRODUCT_SCREENSHOTS.length
    );
  }, []);
  const showNextShot = useCallback(() => {
    setActiveShotIndex((prev) => (prev === null ? null : (prev + 1) % PRODUCT_SCREENSHOTS.length));
  }, []);

  useEffect(() => {
    if (activeShotIndex === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeLightbox();
      else if (event.key === 'ArrowLeft') showPrevShot();
      else if (event.key === 'ArrowRight') showNextShot();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeShotIndex, closeLightbox, showNextShot, showPrevShot]);

  const activeShot = activeShotIndex !== null ? PRODUCT_SCREENSHOTS[activeShotIndex] : null;

  return (
    <div className="min-h-screen w-full bg-vj-canvas text-vj-text antialiased selection:bg-vj-primary/30 selection:text-vj-text">
      {/* Top Bar Contract: Brand — 5 concise nav links — 1 primary action */}
      <header className="sticky top-0 z-40 border-b border-vj-border bg-vj-canvas/95 backdrop-blur-sm">
        <div className="vj-brand-line h-[2px] w-full" />
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          <a
            href="#top"
            className="flex shrink-0 items-center gap-2.5 text-[16px] font-bold tracking-tight text-vj-text whitespace-nowrap"
          >
            <img src="/assets/logo.png" alt="VJexa" className="h-7 w-7 rounded-md object-contain" />
            VJexa
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-6 text-[14px] font-medium text-vj-text-secondary md:flex"
          >
            <a href="#features" className="whitespace-nowrap shrink-0 transition-colors hover:text-vj-text">
              Features
            </a>
            <a href="#screenshots" className="whitespace-nowrap shrink-0 transition-colors hover:text-vj-text">
              Screenshots
            </a>
            <a href="#specs" className="whitespace-nowrap shrink-0 transition-colors hover:text-vj-text">
              Specs
            </a>
            <a href="#download" className="whitespace-nowrap shrink-0 transition-colors hover:text-vj-text">
              Download
            </a>
            <a href="#faq" className="whitespace-nowrap shrink-0 transition-colors hover:text-vj-text">
              FAQ
            </a>
          </nav>

          <div className="flex shrink-0 items-center">
            <a
              href="#download"
              className="vj-btn vj-btn-primary vj-btn-lg text-[13px]"
            >
              <Download className="h-3.5 w-3.5" />
              Download
            </a>
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero Section */}
        <section className="mx-auto max-w-[1200px] px-4 pb-16 pt-12 sm:px-6 md:pt-16 lg:px-8 lg:pb-24 lg:pt-20">
          <div className="grid grid-cols-1 items-stretch gap-10 lg:grid-cols-12 lg:gap-12">
            <div className="flex flex-col justify-center lg:col-span-5">
              <div className="mb-4 flex flex-wrap items-center gap-2 text-[13px] text-vj-text-muted">
                <span>Windows 10 / 11 (x64)</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-vj-primary-text">v{displayVersion}</span>
                <span aria-hidden="true">·</span>
                <span>Native Direct3D 11</span>
                <span aria-hidden="true">·</span>
                <span>Free &amp; open source</span>
              </div>

              <h1 className="text-[clamp(2.15rem,3.9vw,3.35rem)] font-bold leading-[1.08] tracking-tight text-vj-text text-balance">
                Free live VJ software for Windows, built on Direct3D 11.
              </h1>

              <p className="mt-5 max-w-[56ch] text-[16px] leading-[1.65] text-vj-text-secondary">
                Made for DJs, stage operators, churches, clubs, and live events. Run multi-layer
                video, image, text, camera, and audio-visualizer decks with bundled FFmpeg, MIDI
                Learn, and Always-on-Top Screen 2 output—zero setup required.
              </p>

              <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                <a
                  href={STABLE_RELEASE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md bg-vj-primary px-6 py-2.5 text-[14px] font-semibold text-vj-on-brand whitespace-nowrap transition-colors hover:bg-vj-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vj-primary focus-visible:ring-offset-2 focus-visible:ring-offset-vj-canvas"
                >
                  <Download className="h-4 w-4" />
                  Download for Windows
                </a>

                <a
                  href={MS_STORE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-vj-primary-border bg-vj-primary-soft px-5 py-2.5 text-[14px] font-medium text-vj-text whitespace-nowrap transition-colors hover:border-vj-primary hover:bg-vj-primary-soft/80"
                >
                  <MicrosoftIcon className="h-4 w-4 text-vj-primary-text" />
                  Get it from Microsoft Store
                </a>

                <button
                  type="button"
                  onClick={onLaunchStudio}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-vj-border-strong bg-vj-surface px-5 py-2.5 text-[14px] font-medium text-vj-text whitespace-nowrap transition-colors hover:border-vj-primary hover:bg-vj-surface-elevated cursor-pointer"
                >
                  <Play className="h-4 w-4 text-vj-primary" />
                  Open Web Preview
                </button>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-vj-text-muted">
                <a
                  href="#download"
                  className="transition-colors hover:text-vj-primary-text"
                >
                  Setup, MSI, Portable &amp; MSIX
                </a>
                <span aria-hidden="true">·</span>
                <a
                  href={REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:text-vj-text"
                >
                  GitHub
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <span aria-hidden="true">·</span>
                <a
                  href={PRIVACY_URL}
                  className="transition-colors hover:text-vj-text"
                >
                  Privacy Policy
                </a>
              </div>
            </div>

            <div className="lg:col-span-7">
              <div className="relative h-full overflow-hidden rounded-lg border border-vj-border-strong bg-vj-surface">
                <ResilientImage
                  src={heroStageImg}
                  alt="Live concert stage illuminated by layered cyan-teal and warm amber-gold geometric visuals controlled from the front-of-house booth"
                  fallbackTitle="VJexa Live Stage Projection"
                  priority
                  className="aspect-video h-full w-full object-cover"
                />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-5 pb-4 pt-12">
                  <p className="text-[13px] text-vj-text-secondary">
                    Video, image, text, camera &amp; audio-reactive decks routed directly to stage screens.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Grounded factual strip below hero split */}
          <div className="mt-10 grid grid-cols-2 gap-6 border-t border-vj-border pt-8 sm:grid-cols-4">
            <div>
              <p className="font-mono text-[20px] font-semibold tabular-nums text-vj-text">Direct3D 11</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">Native Windows x64 renderer with WebView2 fallback</p>
            </div>
            <div>
              <p className="font-mono text-[20px] font-semibold tabular-nums text-vj-text">8–16 layers</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">Video, image, text, camera &amp; music visualizers</p>
            </div>
            <div>
              <p className="font-mono text-[20px] font-semibold tabular-nums text-vj-text">Bundled</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">LGPL FFmpeg &amp; ffprobe included in installers</p>
            </div>
            <div>
              <p className="font-mono text-[20px] font-semibold tabular-nums text-vj-primary-text">$0 · Local</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">Open source · No accounts, ads, or telemetry</p>
            </div>
          </div>
        </section>

        {/* Product Screenshots Showcase (v0.2.88 1920x1080 captures) */}
        <section id="screenshots" className="border-t border-vj-border bg-vj-surface-dim py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div className="max-w-[65ch]">
                <h2 className="text-[clamp(1.75rem,3vw,2.25rem)] font-bold tracking-tight text-vj-text text-balance">
                  Inside VJexa v0.2.88
                </h2>
                <p className="mt-3 text-[16px] leading-[1.6] text-vj-text-secondary">
                  Real 1920×1080 desktop captures showing the multi-layer studio, native Direct3D 11
                  output, bundled FFmpeg diagnostics, and MIDI mapping panel. Select any frame to
                  inspect full size.
                </p>
              </div>
              <p className="font-mono text-[13px] tabular-nums text-vj-text-muted whitespace-nowrap">
                4 captures · 1920×1080 PNG
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-2">
              {PRODUCT_SCREENSHOTS.map((shot, idx) => (
                <figure
                  key={shot.src}
                  className="overflow-hidden rounded-lg border border-vj-border bg-vj-surface"
                >
                  <button
                    type="button"
                    onClick={() => setActiveShotIndex(idx)}
                    aria-label={`Zoom screenshot: ${shot.title}`}
                    className="group relative block w-full cursor-zoom-in overflow-hidden border-b border-vj-border bg-vj-canvas text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-vj-primary"
                  >
                    <ResilientImage
                      src={shot.src}
                      alt={shot.alt}
                      fallbackTitle={shot.title}
                      fallbackMeta="1920×1080 desktop capture"
                      className="aspect-video w-full object-cover transition-transform duration-200 group-hover:scale-[1.015]"
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-3 bottom-3 inline-flex h-8 w-8 items-center justify-center rounded-md border border-vj-border-strong bg-vj-canvas/85 text-vj-text-secondary opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </span>
                  </button>
                  <figcaption className="p-5 sm:p-6">
                    <div className="flex items-baseline gap-2.5">
                      <span className="font-mono text-[12px] tabular-nums text-vj-primary-text">
                        {shot.index}
                      </span>
                      <h3 className="text-[17px] font-semibold text-vj-text">{shot.title}</h3>
                    </div>
                    <p className="mt-2 text-[14px] leading-[1.6] text-vj-text-secondary">
                      {shot.caption}
                    </p>
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        </section>

        {/* Asymmetric Capabilities Bento Grid */}
        <section id="features" className="border-t border-vj-border py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="max-w-[65ch]">
              <h2 className="text-[clamp(1.75rem,3vw,2.25rem)] font-bold tracking-tight text-vj-text text-balance">
                Everything needed to run a live visual set
              </h2>
              <p className="mt-3 text-[16px] leading-[1.6] text-vj-text-secondary">
                Practical tools built for club booths, church media desks, event projectors, and
                everyday Windows laptops—without expensive licenses or cluttered menus.
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-3">
              {/* 01 - Wide */}
              <article className="overflow-hidden rounded-lg border border-vj-border bg-vj-surface lg:col-span-2">
                <div className="grid h-full grid-cols-1 md:grid-cols-2">
                  <div className="flex flex-col justify-between p-6 sm:p-8">
                    <div>
                      <p className="font-mono text-[12px] tabular-nums text-vj-primary-text">01</p>
                      <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                        Multi-layer live compositing
                      </h3>
                      <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                        Stack video, transparent PNG images, text overlays, live camera feeds, and
                        audio visualizers together. Tune opacity, z-order, blend modes, transitions,
                        per-layer color/blur/mirror effects, playback speed (0.25x–2.0x), and in/out
                        loop points.
                      </p>
                    </div>
                    <p className="mt-6 text-[13px] text-vj-text-muted">
                      Normal · Screen · Add · Multiply · Cut / Crossfade / Dip / Additive / Wipe
                    </p>
                  </div>
                  <div className="min-h-[220px] border-t border-vj-border md:border-l md:border-t-0">
                    <ResilientImage
                      src={multilayerDeskImg}
                      alt="Dark VJ control desk with dual monitors displaying layered cyan-teal and amber-gold waves"
                      fallbackTitle="Dual-Display Compositing Control"
                      className="h-full w-full object-cover"
                    />
                  </div>
                </div>
              </article>

              {/* 02 */}
              <article className="flex flex-col justify-between rounded-lg border border-vj-border bg-vj-surface p-6 sm:p-8">
                <div>
                  <div className="flex items-center justify-between">
                    <p className="font-mono text-[12px] tabular-nums text-vj-primary-text">02</p>
                    <Activity className="h-4 w-4 text-vj-primary" aria-hidden="true" />
                  </div>
                  <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                    Music clips &amp; audio visualizers
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Play MP3, WAV, FLAC, OGG, M4A, or AAC tracks with live built-in visualizers—no
                    microphone required. Optionally react to live Mic, Line-In, or Stereo Mix using
                    the device selector, sensitivity slider, live level meter, and Tap BPM.
                  </p>
                </div>
                <p className="mt-6 text-[13px] text-vj-text-muted">
                  Waveform · Bars · Circle · Mirror-Bars · Local-only analysis
                </p>
              </article>

              {/* 03 */}
              <article className="flex flex-col justify-between rounded-lg border border-vj-border bg-vj-surface p-6 sm:p-8">
                <div>
                  <div className="flex items-center justify-between">
                    <p className="font-mono text-[12px] tabular-nums text-vj-secondary-text">03</p>
                    <Cpu className="h-4 w-4 text-vj-secondary" aria-hidden="true" />
                  </div>
                  <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                    Tuned for older &amp; integrated GPUs
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Adaptive Performance Mode (Auto, Low-End, High) keeps Intel Integrated Graphics
                    and modest laptops steady. Caps Canvas2D output cleanly when needed, enables Eco
                    Preview throttling while Screen 2 is live, and trims heavy UI blur and shadows.
                  </p>
                </div>
                <p className="mt-6 text-[13px] text-vj-text-muted">
                  Zero-copy direct media · Bounded LRU image cache
                </p>
              </article>

              {/* 04 - Wide */}
              <article className="overflow-hidden rounded-lg border border-vj-border bg-vj-surface lg:col-span-2">
                <div className="grid h-full grid-cols-1 md:grid-cols-2">
                  <div className="min-h-[220px] border-b border-vj-border md:border-b-0 md:border-r">
                    <ResilientImage
                      src={projectionOutputImg}
                      alt="Architectural projection mapping installation displaying layered translucent cyan-teal and amber-gold geometric visuals across a dark concrete wall"
                      fallbackTitle="Fullscreen Secondary Monitor Output"
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="flex flex-col justify-between p-6 sm:p-8">
                    <div>
                      <p className="font-mono text-[12px] tabular-nums text-vj-primary-text">04</p>
                      <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                        Always-on-Top Screen 2 output
                      </h3>
                      <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                        Send borderless fullscreen visuals to a projector, TV, or LED wall pinned
                        above the taskbar and notifications without stealing focus from Screen 1.
                        Driven by a{' '}
                        <strong className="font-medium text-vj-text">native Direct3D 11</strong>{' '}
                        Windows x64 renderer with automatic WebView2 fallback.
                      </p>
                    </div>
                    <p className="mt-6 text-[13px] text-vj-text-muted">
                      Hover-only Exit Output (Esc) · Contain or Cover · Mixed-DPI ready
                    </p>
                  </div>
                </div>
              </article>

              {/* 05 */}
              <article className="flex flex-col justify-between rounded-lg border border-vj-border bg-vj-surface p-6 sm:p-8">
                <div>
                  <div className="flex items-center justify-between">
                    <p className="font-mono text-[12px] tabular-nums text-vj-primary-text">05</p>
                    <Sliders className="h-4 w-4 text-vj-text-muted" aria-hidden="true" />
                  </div>
                  <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                    Decks, MIDI Learn &amp; live safety
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Organize clips in searchable decks with number-key triggers (1–9), map hardware
                    pads and faders via Web MIDI Learn (Note/CC), and keep instant Blackout (
                    <span className="font-mono text-[13px]">B</span>), Master Mute (
                    <span className="font-mono text-[13px]">F6</span>), and Emergency Stop ready.
                  </p>
                </div>
                <p className="mt-6 text-[13px] text-vj-text-muted">
                  Custom Accept / Deny mic &amp; camera prompts
                </p>
              </article>

              {/* 06 */}
              <article className="flex flex-col justify-between rounded-lg border border-vj-border bg-vj-surface p-6 sm:p-8">
                <div>
                  <div className="flex items-center justify-between">
                    <p className="font-mono text-[12px] tabular-nums text-vj-secondary-text">06</p>
                    <Layers className="h-4 w-4 text-vj-text-muted" aria-hidden="true" />
                  </div>
                  <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                    Zero-setup bundled FFmpeg
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Setup.exe, MSI, and Microsoft Store MSIX packages bundle static LGPL v2.1+
                    FFmpeg &amp; ffprobe from BtbN/FFmpeg-Builds—no manual PATH setup needed.
                    Portable builds support SHA-256 verified download straight from Settings.
                  </p>
                </div>
                <p className="mt-6 text-[13px] text-vj-text-muted">
                  Fast thumbnails &amp; codec probing out of the box
                </p>
              </article>

              {/* 07 */}
              <article className="flex flex-col justify-between rounded-lg border border-vj-border bg-vj-surface p-6 sm:p-8">
                <div>
                  <div className="flex items-center justify-between">
                    <p className="font-mono text-[12px] tabular-nums text-vj-primary-text">07</p>
                    <FolderKanban className="h-4 w-4 text-vj-text-muted" aria-hidden="true" />
                  </div>
                  <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                    Offline projects &amp; reliable recovery
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Atomic JSON v2 saves, missing-file relinking, autosave recovery, and Error
                    Boundary crash protection keep shows intact. No accounts, no ads, no personal
                    telemetry—full details in our{' '}
                    <a
                      href={PRIVACY_URL}
                      className="text-vj-primary-text underline decoration-vj-primary-border underline-offset-2 hover:text-vj-text"
                    >
                      Privacy Policy
                    </a>
                    .
                  </p>
                </div>
                <p className="mt-6 text-[13px] text-vj-text-muted">
                  Local-first · Preserves shows on upgrade
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* Workflow Steps */}
        <section id="workflow" className="border-t border-vj-border bg-vj-surface-dim py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <h2 className="text-[clamp(1.75rem,3vw,2.25rem)] font-bold tracking-tight text-vj-text text-balance">
              From media folder to stage screen in three steps
            </h2>

            <div className="mt-12 grid grid-cols-1 divide-y divide-vj-border border-y border-vj-border md:grid-cols-3 md:divide-x md:divide-y-0">
              <div className="py-8 md:pr-8">
                <p className="font-mono text-[13px] tabular-nums text-vj-primary-text">01. Import</p>
                <h3 className="mt-2 text-[18px] font-semibold text-vj-text">
                  Bring in videos, images &amp; music
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Select files or scan folders recursively. Bundled FFmpeg &amp; ffprobe generate
                  thumbnails and probe durations immediately without external installs.
                </p>
              </div>
              <div className="py-8 md:px-8">
                <p className="font-mono text-[13px] tabular-nums text-vj-primary-text">02. Mix &amp; React</p>
                <h3 className="mt-2 text-[18px] font-semibold text-vj-text">
                  Layer visuals, effects &amp; audio input
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Trigger clips by click, keys 1–9, or MIDI pads. Stack layers with blend modes,
                  effects, text overlays, camera feeds, and audio visualizers synced to your track
                  or selected mic/Line-In device.
                </p>
              </div>
              <div className="py-8 md:pl-8">
                <p className="font-mono text-[13px] tabular-nums text-vj-secondary-text">03. Output</p>
                <h3 className="mt-2 text-[18px] font-semibold text-vj-text">
                  Go Always-on-Top fullscreen on Screen 2
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Choose your projector or LED processor display and launch borderless Direct3D 11
                  fullscreen output without stealing focus. Press{' '}
                  <span className="font-mono text-[13px]">B</span> for blackout or{' '}
                  <span className="font-mono text-[13px]">Esc</span> to exit.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Technical Specifications Table */}
        <section id="specs" className="border-t border-vj-border py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
              <div className="lg:col-span-4">
                <h2 className="text-[clamp(1.75rem,3vw,2.15rem)] font-bold tracking-tight text-vj-text text-balance">
                  Specifications
                </h2>
                <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Built for predictable live performance on modern rigs and older laptops alike.
                  Honest about what ships today in v{displayVersion}.
                </p>
              </div>

              <div className="lg:col-span-8">
                <div className="overflow-x-auto rounded-lg border border-vj-border bg-vj-surface">
                  <table className="w-full border-collapse text-left text-[14px]">
                    <tbody className="divide-y divide-vj-border">
                      {SPECS.map((row) => (
                        <tr key={row.label} className="transition-colors hover:bg-vj-surface-elevated/60">
                          <th
                            scope="row"
                            className="w-[36%] px-5 py-3.5 align-top font-medium text-vj-text-muted"
                          >
                            {row.label}
                          </th>
                          <td className="px-5 py-3.5 font-mono text-[13px] tabular-nums text-vj-text">
                            {row.label === 'Current release'
                              ? `v${displayVersion} (Pre-1.0 development)`
                              : row.value}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Download Section */}
        <section id="download" className="border-t border-vj-border bg-vj-surface-dim py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="overflow-hidden rounded-lg border border-vj-border-strong bg-vj-surface">
              <div className="vj-brand-line h-[2px] w-full" />
              <div className="p-6 sm:p-10">
                <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
                  <div className="max-w-[62ch]">
                    <div className="mb-2 flex flex-wrap items-center gap-2 text-[13px] text-vj-text-muted">
                      <span>Windows x64</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-vj-primary-text">v{displayVersion}</span>
                      <span aria-hidden="true">·</span>
                      <span>Direct GitHub Releases &amp; Microsoft Store</span>
                    </div>
                    <h2 className="text-[clamp(1.75rem,3vw,2.5rem)] font-bold tracking-tight text-vj-text text-balance">
                      Download VJexa for Windows
                    </h2>
                    <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                      Pick the Setup installer, MSI package, standalone Portable executable, or
                      Microsoft Store MSIX edition. Every direct release package includes SHA-256
                      checksums.
                    </p>
                    <p className="mt-2.5 text-[12px] leading-relaxed text-vj-text-muted">
                      Free code signing provided by{' '}
                      <a
                        href="https://signpath.io/"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-vj-text-secondary underline decoration-vj-border-strong underline-offset-2 transition-colors hover:text-vj-primary-text"
                      >
                        SignPath.io
                      </a>
                      , certificate by{' '}
                      <a
                        href="https://signpath.org/"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-vj-text-secondary underline decoration-vj-border-strong underline-offset-2 transition-colors hover:text-vj-primary-text"
                      >
                        SignPath Foundation
                      </a>{' '}
                      (approval pending). For direct GitHub builds, verify your download against{' '}
                      <span className="font-mono text-vj-text-secondary">SHA256SUMS.txt</span> on the
                      release page if Windows displays &ldquo;Unknown publisher.&rdquo;
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={onLaunchStudio}
                    className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-md border border-vj-border-strong bg-vj-surface-elevated px-5 py-2.5 text-[14px] font-medium text-vj-text whitespace-nowrap transition-colors hover:border-vj-primary hover:bg-vj-primary-soft cursor-pointer"
                  >
                    <Play className="h-4 w-4 text-vj-primary" />
                    Open Web Preview
                  </button>
                </div>

                <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {/* Setup EXE (Primary) */}
                  <a
                    href={STABLE_RELEASE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex flex-col justify-between rounded-lg border border-vj-primary-border bg-vj-primary-soft/50 p-6 transition-colors hover:border-vj-primary hover:bg-vj-primary-soft"
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <Download className="h-5 w-5 text-vj-primary" />
                        <span className="text-[12px] font-medium text-vj-primary-text">Recommended</span>
                      </div>
                      <h3 className="mt-4 text-[17px] font-semibold text-vj-text">
                        Setup Installer
                      </h3>
                      <p className="mt-1 font-mono text-[12px] text-vj-text-muted">
                        VJexa-*-Setup.exe (NSIS)
                      </p>
                      <p className="mt-3 text-[13px] leading-[1.55] text-vj-text-secondary">
                        Bundles LGPL FFmpeg &amp; ffprobe out of the box. Preserves projects and
                        settings on upgrade.
                      </p>
                    </div>
                    <span className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-semibold text-vj-primary-text group-hover:underline">
                      Download Setup.exe
                      <ArrowUpRight className="h-4 w-4" />
                    </span>
                  </a>

                  {/* Microsoft Store (MSIX) */}
                  <a
                    href={MS_STORE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex flex-col justify-between rounded-lg border border-vj-border-strong bg-vj-canvas p-6 transition-colors hover:border-vj-primary"
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <MicrosoftIcon className="h-5 w-5 text-vj-primary-text" />
                        <span className="text-[12px] text-vj-text-muted">Store MSIX</span>
                      </div>
                      <h3 className="mt-4 text-[17px] font-semibold text-vj-text">
                        Microsoft Store
                      </h3>
                      <p className="mt-1 font-mono text-[12px] text-vj-text-muted">
                        ID: {MS_STORE_ID}
                      </p>
                      <p className="mt-3 text-[13px] leading-[1.55] text-vj-text-secondary">
                        Signed MSIX package with bundled FFmpeg and automatic updates handled by
                        Microsoft Store.
                      </p>
                    </div>
                    <span className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-semibold text-vj-text group-hover:text-vj-primary-text">
                      Get it from Store
                      <ArrowUpRight className="h-4 w-4" />
                    </span>
                  </a>

                  {/* MSI */}
                  <a
                    href={STABLE_RELEASE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex flex-col justify-between rounded-lg border border-vj-border-strong bg-vj-canvas p-6 transition-colors hover:border-vj-primary"
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <HardDrive className="h-5 w-5 text-vj-text-secondary" />
                        <span className="text-[12px] text-vj-text-muted">Standard</span>
                      </div>
                      <h3 className="mt-4 text-[17px] font-semibold text-vj-text">
                        MSI Package
                      </h3>
                      <p className="mt-1 font-mono text-[12px] text-vj-text-muted">
                        VJexa-*.msi
                      </p>
                      <p className="mt-3 text-[13px] leading-[1.55] text-vj-text-secondary">
                        Native Windows Installer with bundled FFmpeg &amp; ffprobe for managed venue
                        or church PCs.
                      </p>
                    </div>
                    <span className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-semibold text-vj-text group-hover:text-vj-primary-text">
                      Download MSI
                      <ArrowUpRight className="h-4 w-4" />
                    </span>
                  </a>

                  {/* Portable */}
                  <a
                    href={STABLE_RELEASE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex flex-col justify-between rounded-lg border border-vj-border-strong bg-vj-canvas p-6 transition-colors hover:border-vj-secondary"
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <Monitor className="h-5 w-5 text-vj-secondary" />
                        <span className="text-[12px] text-vj-secondary-text">No install</span>
                      </div>
                      <h3 className="mt-4 text-[17px] font-semibold text-vj-text">
                        Portable App
                      </h3>
                      <p className="mt-1 font-mono text-[12px] text-vj-text-muted">
                        VJexa-*-Portable.exe
                      </p>
                      <p className="mt-3 text-[13px] leading-[1.55] text-vj-text-secondary">
                        Run straight from a USB drive or show folder. Optional one-click SHA-256
                        FFmpeg setup inside Settings.
                      </p>
                    </div>
                    <span className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-semibold text-vj-secondary-text group-hover:underline">
                      Download Portable
                      <ArrowUpRight className="h-4 w-4" />
                    </span>
                  </a>
                </div>

                <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-vj-border pt-5 text-[13px] text-vj-text-muted">
                  <span className="inline-flex items-center gap-2">
                    <RefreshCw className="h-3.5 w-3.5 text-vj-primary" />
                    Rolling stable releases on GitHub with SHA-256 checksums and signed updater metadata.
                  </span>
                  <div className="flex flex-wrap items-center gap-4">
                    <a
                      href={KOFI_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-medium text-vj-text-secondary transition-colors hover:text-vj-primary-text"
                    >
                      <Coffee className="h-3.5 w-3.5 text-vj-primary" />
                      Support on Ko-fi
                    </a>
                    <a
                      href={RELEASES_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-vj-text-secondary transition-colors hover:text-vj-primary-text"
                    >
                      All releases &amp; SHA-256 checksums
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* FAQ Section (matches FAQPage JSON-LD schema verbatim) */}
        <section id="faq" className="border-t border-vj-border py-20 lg:py-24">
          <div className="mx-auto max-w-[900px] px-4 sm:px-6 lg:px-8">
            <h2 className="text-[clamp(1.75rem,3vw,2.25rem)] font-bold tracking-tight text-vj-text text-balance">
              Frequently asked questions
            </h2>
            <p className="mt-3 text-[15px] text-vj-text-secondary">
              Direct answers on Direct3D 11 requirements, bundled FFmpeg, dual-monitor output, MIDI
              controllers, privacy, and Microsoft Store availability.
            </p>

            <div className="mt-10 divide-y divide-vj-border border-y border-vj-border">
              {FAQ_ITEMS.map((item) => (
                <details key={item.question} className="group py-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[16px] font-medium text-vj-text transition-colors hover:text-vj-primary-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vj-primary rounded">
                    <span>{item.question}</span>
                    <ChevronDown className="h-4 w-4 shrink-0 text-vj-text-muted transition-transform duration-200 group-open:rotate-180" />
                  </summary>
                  <p className="mt-3 max-w-[72ch] text-[15px] leading-[1.65] text-vj-text-secondary">
                    {item.answer}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-vj-border bg-vj-surface-dim py-10">
        <div className="mx-auto flex max-w-[1200px] flex-col items-start justify-between gap-6 px-4 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div className="flex flex-col gap-1.5">
            <a href="#top" className="inline-flex items-center gap-2 text-[15px] font-bold text-vj-text">
              <img src="/assets/logo.png" alt="VJexa" className="h-6 w-6 rounded object-contain" />
              VJexa
            </a>
            <a
              href={AUTHOR_URL}
              target="_blank"
              rel="noopener noreferrer"
              title="hamzakarkich.com"
              className="text-[13px] text-vj-text-muted transition-colors hover:text-vj-primary-text"
            >
              VJexa powered by <span className="font-medium text-vj-text-secondary">Hamza.</span>
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 text-[13px] text-vj-text-secondary">
            <a href="#features" className="transition-colors hover:text-vj-text">
              Features
            </a>
            <a href="#screenshots" className="transition-colors hover:text-vj-text">
              Screenshots
            </a>
            <a href="#specs" className="transition-colors hover:text-vj-text">
              Specs
            </a>
            <a href="#download" className="transition-colors hover:text-vj-text">
              Download
            </a>
            <a href="#faq" className="transition-colors hover:text-vj-text">
              FAQ
            </a>
            <a href={PRIVACY_URL} className="transition-colors hover:text-vj-primary-text">
              Privacy Policy
            </a>
            <a href={LLMS_URL} className="transition-colors hover:text-vj-primary-text">
              llms.txt
            </a>
            <a
              href={`${REPO_URL}/blob/main/CODE_SIGNING_POLICY.md`}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-vj-primary-text"
            >
              Code Signing
            </a>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-vj-primary-text"
            >
              GitHub
            </a>
            <a
              href={ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-vj-primary-text"
            >
              Issues
            </a>
            <a
              href={KOFI_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 transition-colors hover:text-vj-primary-text"
            >
              <Coffee className="h-3.5 w-3.5 text-vj-primary" />
              Ko-fi
            </a>
          </div>
        </div>
      </footer>

      {/* Lightweight Screenshot Lightbox */}
      {activeShot && activeShotIndex !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeShot.title}
          onClick={closeLightbox}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/88 p-4 backdrop-blur-sm sm:p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[92vh] w-full max-w-[1200px] flex-col overflow-hidden rounded-lg border border-vj-border-strong bg-vj-surface"
          >
            <div className="flex items-center justify-between gap-4 border-b border-vj-border px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <p className="truncate text-[14px] font-semibold text-vj-text">
                  <span className="mr-2 font-mono text-[12px] tabular-nums text-vj-primary-text">
                    {activeShot.index} / 0{PRODUCT_SCREENSHOTS.length}
                  </span>
                  {activeShot.title}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={showPrevShot}
                  aria-label="Previous screenshot"
                  className="vj-icon-btn"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={showNextShot}
                  aria-label="Next screenshot"
                  className="vj-icon-btn"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={closeLightbox}
                  aria-label="Close screenshot preview"
                  className="vj-icon-btn"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-vj-canvas">
              <ResilientImage
                src={activeShot.src}
                alt={activeShot.alt}
                fallbackTitle={activeShot.title}
                fallbackMeta="1920×1080 desktop capture"
                priority
                className="aspect-video max-h-[72vh] w-full object-contain"
              />
            </div>

            <p className="border-t border-vj-border px-4 py-3 text-[13px] text-vj-text-secondary sm:px-5">
              {activeShot.caption}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

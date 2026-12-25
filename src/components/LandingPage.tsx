import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  Coffee,
  Cpu,
  Download,
  ExternalLink,
  FolderKanban,
  HardDrive,
  Layers,
  Monitor,
  Play,
  RefreshCw,
  Sliders,
} from 'lucide-react';
import {
  APP_BUILD_NUMBER,
  APP_DISPLAY_VERSION,
  extractReleaseDisplayVersion,
} from '../lib/media';
import heroStageImg from '../assets/images/vjexa_hero_stage_1797975064207.webp';
import multilayerDeskImg from '../assets/images/vjexa_multilayer_visual_1797975064520.webp';
import projectionOutputImg from '../assets/images/vjexa_projection_output_1797975065453.webp';

const RELEASES_URL = 'https://github.com/hamzakarkich-com/VJexa/releases';
const STABLE_RELEASE_URL = 'https://github.com/hamzakarkich-com/VJexa/releases/tag/stable';
const REPO_URL = 'https://github.com/hamzakarkich-com/VJexa';
const AUTHOR_URL = 'https://hamzakarkich.com';
const KOFI_URL = 'https://ko-fi.com/hamzakarkich';

interface LandingPageProps {
  onLaunchStudio: () => void;
}

const FAQ_ITEMS: Array<{ question: string; answer: string }> = [
  {
    question: 'What is VJexa?',
    answer:
      'VJexa is a free, open-source multi-layer live VJ application for Windows. It lets you trigger video, image, text, live camera, and audio visualizer layers across decks, apply blend modes and effects, map MIDI controllers, and send borderless Always-on-Top fullscreen output to a secondary monitor or projector.',
  },
  {
    question: 'Is VJexa free to download and use?',
    answer:
      'Yes. VJexa is completely free and open source. Download the Windows Setup installer, MSI package, or portable executable directly from the GitHub stable release channel, or try the browser preview right away without installing anything.',
  },
  {
    question: 'Which video, image, and audio formats are supported?',
    answer:
      'VJexa supports 19 media formats: video (MP4, MOV, AVI, MKV, WebM, WMV, M4V), images (JPG, JPEG, PNG with transparency, WebP, BMP, GIF), and audio/music (MP3, WAV, FLAC, OGG, M4A, AAC). For smoothest playback on Windows, H.264/AAC MP4 and VP8/VP9 WebM are recommended.',
  },
  {
    question: 'How do music clips and live audio visualizers work?',
    answer:
      'Drop any supported audio track onto a deck to play it with built-in real-time visualizers (waveform, bars, circle, or mirror-bars) with zero microphone required. For live shows, optionally enable Microphone, Line-In, or Stereo Mix input using the built-in device selector, sensitivity slider, live level meter, and Tap BPM. All audio is analysed locally and is never recorded or uploaded.',
  },
  {
    question: 'Can I output visuals fullscreen to a projector or second monitor?',
    answer:
      'Yes. Pick any connected monitor or projector in Output Controls to open a borderless fullscreen output window on Screen 2. With Output Always on Top enabled by default, Screen 2 stays reliably above the taskbar and notifications without stealing keyboard focus from your controls on Screen 1. Hover Screen 2 to reveal Exit Output (Esc), or close it directly from Screen 1.',
  },
  {
    question: 'Do I need to install FFmpeg separately?',
    answer:
      'No. Windows installers (Setup.exe and .msi) bundle static LGPL v2.1+ ffmpeg.exe and ffprobe.exe builds from BtbN/FFmpeg-Builds, so no manual PATH setup is required. Portable EXE users or builds missing FFmpeg can also download verified static binaries with SHA-256 checking in one click from Settings.',
  },
  {
    question: 'Will VJexa run smoothly on weak or older laptops?',
    answer:
      'Yes. VJexa includes an adaptive Performance Mode (Auto, Low-End, High) tuned for Intel Integrated Graphics and low-RAM dual-core laptops. In Low-End mode it caps Canvas2D output resolution to 720p while scaling cleanly to fullscreen, throttles preview FPS while Output is open (Eco Preview), disables heavy UI blur/shadows, and bounds the pre-scaled image cache.',
  },
  {
    question: 'What is the difference between WebView2 Output and Direct3D 11 Output?',
    answer:
      'WebView2 Output is the default, stable multi-layer compositor supporting video, image, text, camera, audio visualizers, blend modes, and transitions—including a zero-copy direct media fast-path for single clean video or image layers. Direct3D 11 Output is an experimental native Windows x64 renderer for single active video layers with effects; if an unsupported layer type is shown or initialization fails, VJexa automatically falls back to WebView2 Output.',
  },
  {
    question: 'How do software updates work?',
    answer:
      'VJexa includes a built-in desktop updater with minisign cryptographic signature verification. Releases are published under the rolling stable channel on GitHub, with signed update manifests over HTTPS when release signing is enabled.',
  },
];

const SPECS: Array<{ label: string; value: string }> = [
  { label: 'Operating system', value: 'Windows 10 / Windows 11 (x64)' },
  { label: 'Current release', value: `v${APP_DISPLAY_VERSION} (Pre-1.0 development)` },
  { label: 'Video formats', value: 'MP4, MOV, AVI, MKV, WebM, WMV, M4V' },
  { label: 'Image formats', value: 'JPG, JPEG, PNG (alpha), WebP, BMP, GIF' },
  { label: 'Audio formats', value: 'MP3, WAV, FLAC, OGG, M4A, AAC' },
  { label: 'Layer types', value: 'Video, Image, Text overlay, Camera, Audio Visualizer' },
  { label: 'Simultaneous layers', value: 'Up to 8 default (configurable up to 16)' },
  { label: 'Blend & transitions', value: 'Normal, Screen, Add, Multiply · Cut, Crossfade, Dip, Additive, Wipe' },
  { label: 'Layer effects & speed', value: 'Brightness, contrast, saturation, hue, blur, invert, mirror · 0.25x–2.0x · In/Out loop' },
  { label: 'Audio visualizers', value: 'Waveform, Bars, Circle, Mirror-Bars · Device selector, Meter & Tap BPM' },
  { label: 'MIDI & safety', value: 'Web MIDI Learn (Note/CC) · Blackout (B), Master Mute (F6), Emergency Stop' },
  { label: 'Output engines', value: 'WebView2 (default, Always-on-Top) + Experimental Direct3D 11 (single video)' },
  { label: 'Performance tuning', value: 'Auto / Low-End / High modes · Eco Preview · Pre-scaled LRU image cache' },
  { label: 'FFmpeg & ffprobe', value: 'Bundled LGPL v2.1+ in Setup/MSI · SHA-256 in-app install for Portable' },
  { label: 'Runtime dependency', value: 'Microsoft Edge WebView2 (preinstalled on Windows 11)' },
  { label: 'License & price', value: 'Open source · Free ($0)' },
];

interface ResilientImageProps {
  src: string;
  alt: string;
  fallbackTitle: string;
  className?: string;
  priority?: boolean;
}

function ResilientImage({
  src,
  alt,
  fallbackTitle,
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
        <div className="flex flex-col items-center gap-2">
          <img src="/assets/logo.png" alt="VJexa" className="h-10 w-10 rounded-md object-contain" />
          <span className="text-[13px] font-medium text-vj-text-secondary">{fallbackTitle}</span>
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

  useEffect(() => {
    if (APP_BUILD_NUMBER) return;
    const controller = new AbortController();
    fetch('https://api.github.com/repos/hamzakarkich-com/VJexa/releases/tags/stable', {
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

  return (
    <div className="min-h-screen w-full bg-vj-canvas text-vj-text antialiased selection:bg-vj-primary/30 selection:text-vj-text">
      {/* Top Bar Contract: Brand — 4-5 nav links — 1 primary CTA */}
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
            <a href="#workflow" className="whitespace-nowrap shrink-0 transition-colors hover:text-vj-text">
              Workflow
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
        <section className="mx-auto max-w-[1200px] px-4 pb-20 pt-14 sm:px-6 md:pt-20 lg:px-8 lg:pb-24">
          <div className="grid grid-cols-1 items-stretch gap-10 lg:grid-cols-12 lg:gap-12">
            <div className="flex flex-col justify-center lg:col-span-5">
              <div className="mb-4 flex flex-wrap items-center gap-2 text-[13px] text-vj-text-muted">
                <span>Windows 10 / 11 x64</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-vj-primary-text">v{displayVersion}</span>
                <span aria-hidden="true">·</span>
                <span>Free &amp; open source</span>
              </div>

              <h1 className="text-[clamp(2.25rem,4vw,3.5rem)] font-bold leading-[1.08] tracking-tight text-vj-text text-balance">
                Live multi-layer VJ control built for real shows.
              </h1>

              <p className="mt-5 max-w-[56ch] text-[16px] leading-[1.65] text-vj-text-secondary">
                Trigger videos, images, text, camera feeds, and music visualizers across decks.
                Blend layers with effects and MIDI control, run smoothly on older laptops, and
                output Always-on-Top fullscreen visuals with bundled FFmpeg—no setup required.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <a
                  href="#download"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-vj-primary px-6 py-2.5 text-[14px] font-semibold text-vj-on-brand whitespace-nowrap transition-colors hover:bg-vj-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vj-primary focus-visible:ring-offset-2 focus-visible:ring-offset-vj-canvas"
                >
                  <Download className="h-4 w-4" />
                  Download for Windows
                </a>

                <button
                  type="button"
                  onClick={onLaunchStudio}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-vj-border-strong bg-vj-surface px-5 py-2.5 text-[14px] font-medium text-vj-text whitespace-nowrap transition-colors hover:border-vj-primary hover:bg-vj-surface-elevated cursor-pointer"
                >
                  <Play className="h-4 w-4 text-vj-primary" />
                  Try Web Preview
                </button>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-4 text-[13px] text-vj-text-muted">
                <a
                  href={STABLE_RELEASE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:text-vj-primary-text"
                >
                  Latest stable release
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
                <span aria-hidden="true">·</span>
                <a
                  href={REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:text-vj-text"
                >
                  Source on GitHub
                  <ExternalLink className="h-3.5 w-3.5" />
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
                    Video, image, text, camera &amp; audio-reactive visuals routed directly to stage screens.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Grounded factual strip below hero split */}
          <div className="mt-10 grid grid-cols-2 gap-6 border-t border-vj-border pt-8 sm:grid-cols-4">
            <div>
              <p className="font-mono text-[22px] font-semibold tabular-nums text-vj-text">8–16</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">Video, image, text, camera &amp; audio layers</p>
            </div>
            <div>
              <p className="font-mono text-[22px] font-semibold tabular-nums text-vj-text">19 formats</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">MP4, MKV, WebM, PNG, MP3, WAV, FLAC &amp; more</p>
            </div>
            <div>
              <p className="font-mono text-[22px] font-semibold tabular-nums text-vj-text">Bundled</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">LGPL FFmpeg &amp; ffprobe included in installers</p>
            </div>
            <div>
              <p className="font-mono text-[22px] font-semibold tabular-nums text-vj-primary-text">$0</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">Free Setup, MSI &amp; Portable downloads</p>
            </div>
          </div>
        </section>

        {/* Asymmetric Capabilities Bento Grid */}
        <section id="features" className="border-t border-vj-border bg-vj-surface-dim py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="max-w-[65ch]">
              <h2 className="text-[clamp(1.75rem,3vw,2.25rem)] font-bold tracking-tight text-vj-text text-balance">
                Everything you need for live visual sets
              </h2>
              <p className="mt-3 text-[16px] leading-[1.6] text-vj-text-secondary">
                Zero-setup media tools, responsive clip decks, real-time audio visualizers, and
                reliable dual-monitor output built to run smoothly on real venue laptops.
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
                      alt="Minimalist dark VJ control desk with dual monitors displaying layered cyan-teal and amber-gold waves"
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
                    Built for weak &amp; older PCs
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Adaptive Performance Mode (Auto, Low-End, High) tunes VJexa for Intel Integrated
                    Graphics and low-RAM laptops. Caps Canvas2D output cleanly when needed, enables
                    Eco Preview throttling when Output is open, and trims heavy UI blur and shadows.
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
                        Always-on-Top dual-monitor output
                      </h3>
                      <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                        Route borderless fullscreen output to Screen 2 or a projector, reliably
                        pinned above the taskbar and notifications without stealing focus from
                        Screen 1. Includes zero-copy direct video/image display plus an{' '}
                        <strong className="font-medium text-vj-text">experimental Direct3D 11</strong>{' '}
                        Windows renderer with automatic WebView2 fallback.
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
                    pads and faders via Web MIDI Learn (Note/CC), and rely on instant Blackout (
                    <span className="font-mono text-[13px]">B</span>), Master Mute (
                    <span className="font-mono text-[13px]">F6</span>), and Emergency Stop.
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
                    Setup.exe and MSI installers bundle static LGPL v2.1+ FFmpeg &amp; ffprobe from
                    BtbN/FFmpeg-Builds—no manual PATH setup needed. Portable builds support
                    SHA-256 verified one-click download straight from Settings.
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
                    Projects, recovery &amp; signed updates
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Atomic JSON v2 saves, missing-file relinking, autosave recovery, and Error
                    Boundary crash protection keep shows safe. No accounts, no telemetry, and
                    signed HTTPS updates via the GitHub stable channel.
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
        <section id="workflow" className="border-t border-vj-border py-20 lg:py-24">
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
                  thumbnails and probe durations immediately—or fall back cleanly to WebView2 if
                  running Portable without tools.
                </p>
              </div>
              <div className="py-8 md:px-8">
                <p className="font-mono text-[13px] tabular-nums text-vj-primary-text">02. Mix &amp; React</p>
                <h3 className="mt-2 text-[18px] font-semibold text-vj-text">
                  Layer visuals, effects &amp; audio input
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Trigger clips by click, keys 1–9, or MIDI pads. Stack layers with blend modes,
                  effects, text overlays, camera feeds, and real-time audio visualizers synced to
                  your track or selected mic/Line-In device.
                </p>
              </div>
              <div className="py-8 md:pl-8">
                <p className="font-mono text-[13px] tabular-nums text-vj-secondary-text">03. Output</p>
                <h3 className="mt-2 text-[18px] font-semibold text-vj-text">
                  Go Always-on-Top fullscreen on Screen 2
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Choose your projector or LED processor display and launch borderless fullscreen
                  output that stays above the taskbar without stealing focus. Press{' '}
                  <span className="font-mono text-[13px]">B</span> for blackout or{' '}
                  <span className="font-mono text-[13px]">Esc</span> to exit.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Technical Specifications Table */}
        <section id="specs" className="border-t border-vj-border bg-vj-surface-dim py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
              <div className="lg:col-span-4">
                <h2 className="text-[clamp(1.75rem,3vw,2.15rem)] font-bold tracking-tight text-vj-text text-balance">
                  Specifications
                </h2>
                <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Built for smooth, predictable live performance on modern rigs and older laptops
                  alike. Honest about what ships today in v{displayVersion}.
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
                            className="w-[36%] px-5 py-3.5 font-medium text-vj-text-muted align-top"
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
        <section id="download" className="border-t border-vj-border py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="overflow-hidden rounded-lg border border-vj-border-strong bg-vj-surface">
              <div className="vj-brand-line h-[2px] w-full" />
              <div className="p-6 sm:p-10">
                <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
                  <div className="max-w-[60ch]">
                    <div className="mb-2 flex items-center gap-2 text-[13px] text-vj-text-muted">
                      <span>Windows x64</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-vj-primary-text">v{displayVersion}</span>
                      <span aria-hidden="true">·</span>
                      <span>Direct GitHub Releases</span>
                    </div>
                    <h2 className="text-[clamp(1.75rem,3vw,2.5rem)] font-bold tracking-tight text-vj-text text-balance">
                      Download VJexa for Windows
                    </h2>
                    <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                      Choose the Setup installer (FFmpeg bundled), enterprise MSI (FFmpeg bundled),
                      or standalone portable executable. Every package ships with SHA-256 checksums.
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
                      (approval pending). Until production signing is active, Windows may display
                      &ldquo;Unknown publisher&rdquo; &mdash; verify your download against{' '}
                      <span className="font-mono text-vj-text-secondary">SHA256SUMS.txt</span> on the
                      release page, then click <strong>More info &rarr; Run anyway</strong>.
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

                <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-3">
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
                        Windows Installer
                      </h3>
                      <p className="mt-1 font-mono text-[12px] text-vj-text-muted">
                        VJexa-*-Setup.exe (NSIS)
                      </p>
                      <p className="mt-3 text-[13px] leading-[1.55] text-vj-text-secondary">
                        Bundles LGPL FFmpeg &amp; ffprobe out of the box. Adds Start Menu shortcut
                        and preserves projects and settings on upgrade.
                      </p>
                    </div>
                    <span className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-semibold text-vj-primary-text group-hover:underline">
                      Download Setup.exe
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
                        Windows MSI Package
                      </h3>
                      <p className="mt-1 font-mono text-[12px] text-vj-text-muted">
                        VJexa-*.msi
                      </p>
                      <p className="mt-3 text-[13px] leading-[1.55] text-vj-text-secondary">
                        Native Windows Installer package with bundled FFmpeg &amp; ffprobe—suited
                        for managed venue PCs and clean uninstall management.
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
                        Portable Executable
                      </h3>
                      <p className="mt-1 font-mono text-[12px] text-vj-text-muted">
                        VJexa-*-Portable.exe
                      </p>
                      <p className="mt-3 text-[13px] leading-[1.55] text-vj-text-secondary">
                        Run directly from a USB drive or show folder. Download verified FFmpeg
                        binaries in one click from Settings if needed.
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
                    Rolling stable releases on GitHub with signed HTTPS auto-updates when configured.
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
        <section id="faq" className="border-t border-vj-border bg-vj-surface-dim py-20 lg:py-24">
          <div className="mx-auto max-w-[900px] px-4 sm:px-6 lg:px-8">
            <h2 className="text-[clamp(1.75rem,3vw,2.25rem)] font-bold tracking-tight text-vj-text text-balance">
              Frequently asked questions
            </h2>
            <p className="mt-3 text-[15px] text-vj-text-secondary">
              Answers covering formats, audio visualizers, bundled FFmpeg, low-end laptop tuning,
              and dual-monitor output.
            </p>

            <div className="mt-10 divide-y divide-vj-border border-y border-vj-border">
              {FAQ_ITEMS.map((item) => (
                <details key={item.question} className="group py-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[16px] font-medium text-vj-text transition-colors hover:text-vj-primary-text">
                    <span>{item.question}</span>
                    <ChevronDown className="h-4 w-4 shrink-0 text-vj-text-muted transition-transform duration-200 group-open:rotate-180" />
                  </summary>
                  <p className="mt-3 max-w-[70ch] text-[15px] leading-[1.65] text-vj-text-secondary">
                    {item.answer}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-vj-border bg-vj-canvas py-10">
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

          <div className="flex flex-wrap items-center gap-5 text-[13px] text-vj-text-secondary">
            <a href="#features" className="transition-colors hover:text-vj-text">
              Features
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
    </div>
  );
}

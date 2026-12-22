import { useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  Download,
  ExternalLink,
  FolderKanban,
  HardDrive,
  Layers,
  Monitor,
  Play,
  RefreshCw,
  ShieldCheck,
  Volume2,
} from 'lucide-react';
import { APP_VERSION } from '../lib/media';
import heroStageImg from '../assets/images/vjexa_hero_stage_1797975064207.jpg';
import multilayerDeskImg from '../assets/images/vjexa_multilayer_visual_1797975064520.jpg';
import projectionOutputImg from '../assets/images/vjexa_projection_output_1797975065453.jpg';

const RELEASES_URL = 'https://github.com/hamzakarkich-com/VJexa/releases';
const NIGHTLY_RELEASE_URL = 'https://github.com/hamzakarkich-com/VJexa/releases/tag/nightly';
const REPO_URL = 'https://github.com/hamzakarkich-com/VJexa';
const AUTHOR_URL = 'https://hamzakarkich.com';

interface LandingPageProps {
  onLaunchStudio: () => void;
}

const FAQ_ITEMS: Array<{ question: string; answer: string }> = [
  {
    question: 'What is VJexa?',
    answer:
      'VJexa is a free, open-source multi-layer live VJ video and image performance application for Windows. It lets you organize clips into decks, trigger visuals live, blend multiple layers together, mix audio levels, and send borderless fullscreen output to a secondary monitor or projector.',
  },
  {
    question: 'Is VJexa free to download and use?',
    answer:
      'Yes. VJexa is completely free and open source. You can download the Windows installer, MSI package, or portable executable directly from GitHub Releases, or try the browser preview right away without installing anything.',
  },
  {
    question: 'Which video and image formats are supported?',
    answer:
      'VJexa supports MP4, MOV, AVI, MKV, WebM, WMV, and M4V video files alongside JPG, PNG (with transparency), WebP, BMP, and GIF images. For the smoothest playback across Windows systems, H.264/AAC MP4 and VP8/VP9 WebM files are recommended.',
  },
  {
    question: 'Can I output visuals fullscreen to a projector or second monitor?',
    answer:
      'Yes. Inside Output Controls you can select any connected monitor or projector and launch a dedicated borderless fullscreen output window while keeping decks, layers, and the preview monitor on your laptop screen. Audio stays on the main window only to prevent echo.',
  },
  {
    question: 'Do I need to install FFmpeg separately?',
    answer:
      'No. FFmpeg and ffprobe are optional. When installed on your system PATH, VJexa uses them for faster native thumbnail extraction and codec probing; without them, VJexa automatically falls back to WebView2 metadata and thumbnails.',
  },
  {
    question: 'How do software updates work?',
    answer:
      'VJexa integrates the Tauri v2 updater with minisign cryptographic signature verification. Stable tagged releases publish signed update manifests over HTTPS, while ongoing development builds are published under the rolling nightly pre-release on GitHub.',
  },
];

const SPECS: Array<{ label: string; value: string }> = [
  { label: 'Operating system', value: 'Windows 10 / Windows 11 (x64)' },
  { label: 'Current release', value: `v${APP_VERSION} (Pre-1.0 development)` },
  { label: 'Video formats', value: 'MP4, MOV, AVI, MKV, WebM, WMV, M4V' },
  { label: 'Image formats', value: 'JPG, PNG (alpha), WebP, BMP, GIF' },
  { label: 'Simultaneous layers', value: 'Up to 8 default (configurable up to 16)' },
  { label: 'Blend modes', value: 'Normal, Screen, Add, Multiply' },
  { label: 'Transitions', value: 'Cut, 0.5 s, 1.0 s, 2.0 s crossfades' },
  { label: 'Audio mixing', value: 'Per-layer volume & mute, master volume & mute (F6)' },
  { label: 'Runtime dependency', value: 'Microsoft Edge WebView2 (preinstalled on Windows 11)' },
  { label: 'Optional tools', value: 'FFmpeg & ffprobe on PATH for faster native thumbnails' },
  { label: 'Compositor engine', value: 'WebView2 HTML5 Canvas2D (native GPU engine planned)' },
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
  return (
    <div className="min-h-screen w-full bg-vj-canvas text-vj-text antialiased selection:bg-vj-primary/30 selection:text-vj-text">
      {/* Top Bar Contract: Brand — 4-5 nav links — 1 primary CTA */}
      <header className="sticky top-0 z-40 border-b border-vj-border bg-vj-canvas/95 backdrop-blur-sm">
        <div className="vj-brand-line h-[2px] w-full" />
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          {/* Zone 1: Single-line brand mark */}
          <a
            href="#top"
            className="flex shrink-0 items-center gap-2.5 text-[16px] font-bold tracking-tight text-vj-text whitespace-nowrap"
          >
            <img src="/assets/logo.png" alt="VJexa" className="h-7 w-7 rounded-md object-contain" />
            VJexa
          </a>

          {/* Zone 2: Clean typographic nav links */}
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

          {/* Zone 3: Single primary action */}
          <div className="flex shrink-0 items-center">
            <a
              href="#download"
              className="inline-flex items-center gap-2 rounded-md bg-vj-primary px-4 py-2 text-[13px] font-semibold text-vj-on-brand whitespace-nowrap shrink-0 transition-colors hover:bg-vj-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vj-primary focus-visible:ring-offset-2 focus-visible:ring-offset-vj-canvas"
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
                <span className="font-mono tabular-nums text-vj-primary-text">v{APP_VERSION}</span>
                <span aria-hidden="true">·</span>
                <span>Free &amp; open source</span>
              </div>

              <h1
                className="text-[clamp(2.25rem,4vw,3.5rem)] font-bold leading-[1.08] tracking-tight text-vj-text"
                style={{ textWrap: 'balance' }}
              >
                Live multi-layer VJ control built for real shows.
              </h1>

              <p className="mt-5 max-w-[56ch] text-[16px] leading-[1.65] text-vj-text-secondary">
                VJexa is a lightweight desktop performance tool for triggering videos and still
                images across decks, blending layers with smooth crossfades, mixing audio levels,
                and outputting clean fullscreen visuals to a second monitor or projector.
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
                  href={NIGHTLY_RELEASE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:text-vj-primary-text"
                >
                  Latest nightly build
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
                    Multi-layer video &amp; image compositing routed directly to stage LED walls or projectors.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Grounded factual strip below hero split */}
          <div className="mt-10 grid grid-cols-2 gap-6 border-t border-vj-border pt-8 sm:grid-cols-4">
            <div>
              <p className="font-mono text-[22px] font-semibold tabular-nums text-vj-text">8–16</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">Simultaneous video &amp; image layers</p>
            </div>
            <div>
              <p className="font-mono text-[22px] font-semibold tabular-nums text-vj-text">4 modes</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">Normal, Screen, Add &amp; Multiply blend</p>
            </div>
            <div>
              <p className="font-mono text-[22px] font-semibold tabular-nums text-vj-text">13 formats</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">MP4, MOV, MKV, WebM, PNG, WebP &amp; more</p>
            </div>
            <div>
              <p className="font-mono text-[22px] font-semibold tabular-nums text-vj-primary-text">$0</p>
              <p className="mt-1 text-[13px] text-vj-text-muted">Free Windows installer, MSI &amp; portable</p>
            </div>
          </div>
        </section>

        {/* Asymmetric Capabilities Bento Grid */}
        <section id="features" className="border-t border-vj-border bg-vj-surface-dim py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="max-w-[65ch]">
              <h2
                className="text-[clamp(1.75rem,3vw,2.25rem)] font-bold tracking-tight text-vj-text"
                style={{ textWrap: 'balance' }}
              >
                Practical tools for live visual sets
              </h2>
              <p className="mt-3 text-[16px] leading-[1.6] text-vj-text-secondary">
                Focused on predictable clip triggering, clear layer control, and fast recovery when
                running a show from a single laptop and an external screen.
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
                        Multi-layer compositing
                      </h3>
                      <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                        Stack live videos and transparent PNG overlays together in real time. Adjust
                        opacity, reorder z-index layers, switch blend modes, and run timed
                        crossfades from the same synchronized source feeding preview and output.
                      </p>
                    </div>
                    <p className="mt-6 text-[13px] text-vj-text-muted">
                      Normal · Screen · Add · Multiply · Cut / 0.5 s / 1 s / 2 s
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
                    <Layers className="h-4 w-4 text-vj-text-muted" aria-hidden="true" />
                  </div>
                  <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                    Decks &amp; keyboard triggers
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Organize folders into multiple decks with instant search, favorites, grid size
                    presets, drag-and-drop ordering, and direct number-key clip launching.
                  </p>
                </div>
                <p className="mt-6 text-[13px] text-vj-text-muted">
                  Keys 1–9 · Compact / Normal / Large grids
                </p>
              </article>

              {/* 03 */}
              <article className="flex flex-col justify-between rounded-lg border border-vj-border bg-vj-surface p-6 sm:p-8">
                <div>
                  <div className="flex items-center justify-between">
                    <p className="font-mono text-[12px] tabular-nums text-vj-secondary-text">03</p>
                    <Volume2 className="h-4 w-4 text-vj-text-muted" aria-hidden="true" />
                  </div>
                  <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                    Audio mixing &amp; blackout safety
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Balance volume and mute per video layer alongside master volume, master mute
                    (<span className="font-mono text-[13px]">F6</span>), instant Blackout (
                    <span className="font-mono text-[13px]">B</span>), and a one-click Emergency
                    Stop.
                  </p>
                </div>
                <p className="mt-6 text-[13px] text-vj-text-muted">
                  Single-window audio prevents echo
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
                        Dual-monitor fullscreen output
                      </h3>
                      <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                        Detect connected projectors and external displays, handle mixed DPI scaling,
                        and open a borderless fullscreen output window with one click while keeping
                        full control on your primary screen.
                      </p>
                    </div>
                    <p className="mt-6 text-[13px] text-vj-text-muted">
                      Esc exits output cleanly · Contain or Cover fit
                    </p>
                  </div>
                </div>
              </article>

              {/* 05 */}
              <article className="flex flex-col justify-between rounded-lg border border-vj-border bg-vj-surface p-6 sm:p-8 lg:col-span-2">
                <div>
                  <div className="flex items-center justify-between">
                    <p className="font-mono text-[12px] tabular-nums text-vj-primary-text">05</p>
                    <FolderKanban className="h-4 w-4 text-vj-text-muted" aria-hidden="true" />
                  </div>
                  <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                    Project save, missing-file relink &amp; crash recovery
                  </h3>
                  <p className="mt-3 max-w-[68ch] text-[15px] leading-[1.6] text-vj-text-secondary">
                    Save complete show files as atomic JSON projects with built-in templates and
                    recent project history. When media moves between drives, missing clips are
                    flagged so you can relink them immediately. Periodic autosave lets you restore
                    unsaved sessions after an unexpected close.
                  </p>
                </div>
                <p className="mt-6 text-[13px] text-vj-text-muted">
                  v2 project format · Legacy v1 compatible · Atomic writes on Windows
                </p>
              </article>

              {/* 06 */}
              <article className="flex flex-col justify-between rounded-lg border border-vj-border bg-vj-surface p-6 sm:p-8">
                <div>
                  <div className="flex items-center justify-between">
                    <p className="font-mono text-[12px] tabular-nums text-vj-secondary-text">06</p>
                    <ShieldCheck className="h-4 w-4 text-vj-text-muted" aria-hidden="true" />
                  </div>
                  <h3 className="mt-2 text-[20px] font-semibold text-vj-text">
                    Signed updates &amp; privacy
                  </h3>
                  <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                    Uses Tauri v2 minisign-verified HTTPS updates and optional remote notices. No
                    accounts, no cloud lock-in, and no personal telemetry collected.
                  </p>
                </div>
                <p className="mt-6 text-[13px] text-vj-text-muted">
                  Local-first · Preserves projects on update
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* Workflow Steps */}
        <section id="workflow" className="border-t border-vj-border py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <h2
              className="text-[clamp(1.75rem,3vw,2.25rem)] font-bold tracking-tight text-vj-text"
              style={{ textWrap: 'balance' }}
            >
              From media folder to stage screen in three steps
            </h2>

            <div className="mt-12 grid grid-cols-1 divide-y divide-vj-border border-y border-vj-border md:grid-cols-3 md:divide-x md:divide-y-0">
              <div className="py-8 md:pr-8">
                <p className="font-mono text-[13px] tabular-nums text-vj-primary-text">01. Import</p>
                <h3 className="mt-2 text-[18px] font-semibold text-vj-text">
                  Bring in videos and images
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Select individual files or scan entire folders recursively. VJexa generates
                  thumbnails and reads durations automatically, using FFmpeg when present or
                  WebView2 as fallback.
                </p>
              </div>
              <div className="py-8 md:px-8">
                <p className="font-mono text-[13px] tabular-nums text-vj-primary-text">02. Mix</p>
                <h3 className="mt-2 text-[18px] font-semibold text-vj-text">
                  Trigger and blend across layers
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Launch clips by click or number key, switch between single-layer and multi-layer
                  mode, fine-tune opacity, audio volume, blend mode, and crossfade duration.
                </p>
              </div>
              <div className="py-8 md:pl-8">
                <p className="font-mono text-[13px] tabular-nums text-vj-secondary-text">03. Output</p>
                <h3 className="mt-2 text-[18px] font-semibold text-vj-text">
                  Send fullscreen to your venue display
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Pick your projector or LED processor output display and launch borderless
                  fullscreen output. Press <span className="font-mono text-[13px]">B</span> for
                  instant blackout or <span className="font-mono text-[13px]">Esc</span> to close.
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
                <h2
                  className="text-[clamp(1.75rem,3vw,2.15rem)] font-bold tracking-tight text-vj-text"
                  style={{ textWrap: 'balance' }}
                >
                  Specifications
                </h2>
                <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                  Built with Tauri v2, React, TypeScript, and Rust. Transparent about what the
                  current pre-1.0 build supports on Windows today.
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
                            className="w-[38%] px-5 py-3.5 font-medium text-vj-text-muted align-top"
                          >
                            {row.label}
                          </th>
                          <td className="px-5 py-3.5 font-mono text-[13px] tabular-nums text-vj-text">
                            {row.value}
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
                      <span className="font-mono tabular-nums text-vj-primary-text">v{APP_VERSION}</span>
                      <span aria-hidden="true">·</span>
                      <span>Direct GitHub Releases</span>
                    </div>
                    <h2
                      className="text-[clamp(1.75rem,3vw,2.5rem)] font-bold tracking-tight text-vj-text"
                      style={{ textWrap: 'balance' }}
                    >
                      Download VJexa for Windows
                    </h2>
                    <p className="mt-3 text-[15px] leading-[1.6] text-vj-text-secondary">
                      Choose the standard installer, enterprise MSI package, or standalone portable
                      executable. Every package uses clean <span className="font-mono text-[13px]">VJexa-*</span> naming
                      and SHA-256 verification checksums.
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
                    href={NIGHTLY_RELEASE_URL}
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
                        Installs cleanly for the current user with Start Menu shortcut and VJexa
                        icon. Preserves projects and settings on upgrade.
                      </p>
                    </div>
                    <span className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-semibold text-vj-primary-text group-hover:underline">
                      Download Setup.exe
                      <ArrowUpRight className="h-4 w-4" />
                    </span>
                  </a>

                  {/* MSI */}
                  <a
                    href={RELEASES_URL}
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
                        Native Windows Installer package suitable for managed venue PCs, IT
                        deployments, and clean uninstall management.
                      </p>
                    </div>
                    <span className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-semibold text-vj-text group-hover:text-vj-primary-text">
                      Browse MSI Releases
                      <ArrowUpRight className="h-4 w-4" />
                    </span>
                  </a>

                  {/* Portable */}
                  <a
                    href={NIGHTLY_RELEASE_URL}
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
                        Run directly from a USB drive or show folder. Requires WebView2 Runtime on
                        Windows 10/11.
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
                    Automated builds update continuously on the GitHub nightly pre-release channel.
                  </span>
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
        </section>

        {/* FAQ Section (matches FAQPage JSON-LD schema verbatim) */}
        <section id="faq" className="border-t border-vj-border bg-vj-surface-dim py-20 lg:py-24">
          <div className="mx-auto max-w-[900px] px-4 sm:px-6 lg:px-8">
            <h2
              className="text-[clamp(1.75rem,3vw,2.25rem)] font-bold tracking-tight text-vj-text"
              style={{ textWrap: 'balance' }}
            >
              Frequently asked questions
            </h2>
            <p className="mt-3 text-[15px] text-vj-text-secondary">
              Quick answers about compatibility, formats, dual-monitor setup, and updates.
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
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-vj-primary-text"
            >
              GitHub
            </a>
            <a
              href="/llms.txt"
              className="font-mono text-[12px] text-vj-text-muted transition-colors hover:text-vj-text"
            >
              llms.txt
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}

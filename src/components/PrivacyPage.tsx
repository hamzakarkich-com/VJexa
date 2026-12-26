import { useEffect, type MouseEvent } from 'react';
import {
  ArrowLeft,
  Camera,
  Clock,
  Coffee,
  Download,
  ExternalLink,
  HardDrive,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Trash2,
  Users,
} from 'lucide-react';

const REPO_URL = 'https://github.com/hamzakarkich/VJexa';
const ISSUES_URL = 'https://github.com/hamzakarkich/VJexa/issues';
const STABLE_RELEASE_URL = 'https://github.com/hamzakarkich/VJexa/releases/tag/stable';
const LLMS_URL = '/llms.txt';
const AUTHOR_URL = 'https://hamzakarkich.com';
const KOFI_URL = 'https://ko-fi.com/hamzakarkich';
const SITE_URL = 'https://vjexa.pages.dev';
const CONTACT_EMAIL = 'hamza.karkich@gmail.com';
const EFFECTIVE_DATE = 'December 26, 2026';

interface PrivacyPageProps {
  onBackHome: () => void;
}

interface PolicySection {
  index: string;
  id: string;
  title: string;
  icon: typeof ShieldCheck;
  summary: string;
  bullets?: string[];
  accent?: 'primary' | 'secondary';
}

const POLICY_SECTIONS: PolicySection[] = [
  {
    index: '01',
    id: 'overview',
    title: 'Overview',
    icon: ShieldCheck,
    accent: 'primary',
    summary:
      'VJexa is a free, open-source live VJ desktop application for Windows 10 and Windows 11 (x64). It is built to run offline on stage: there are no user accounts, no sign-in walls, no advertising SDKs, and no personal telemetry or analytics tracking.',
    bullets: [
      'No personal data collection, profiling, or tracking cookies.',
      'No cloud storage of your videos, audio tracks, images, or show projects.',
      'Full source code is publicly auditable on GitHub.',
    ],
  },
  {
    index: '02',
    id: 'camera-audio',
    title: 'Camera & Microphone / Audio Input',
    icon: Camera,
    accent: 'secondary',
    summary:
      'Camera, Microphone, Line-In, and Stereo Mix access are completely optional. You can run VJexa with video clips, images, text overlays, and audio-track visualizers without ever granting hardware permissions.',
    bullets: [
      'Requested only when you explicitly add a camera layer or enable live audio-reactive input, through an explicit Allow / Deny permission prompt.',
      'Processed strictly in real time on your device for live compositing or FFT audio-reactive visualization.',
      'Never recorded, cached to disk, transmitted, or uploaded anywhere.',
      'You can revoke access at any time in VJexa settings or Windows Settings → Privacy & security → Camera / Microphone.',
    ],
  },
  {
    index: '03',
    id: 'midi',
    title: 'MIDI Controllers',
    icon: Sliders,
    summary:
      'USB MIDI controller support is optional and used strictly for local live performance control (mapping hardware pads, knobs, and faders to clip triggers, opacity, effects, and blackout).',
    bullets: [
      'All MIDI Note and CC signals remain local on your computer.',
      'VJexa does not request SysEx reprogramming access to rewrite controller firmware.',
      'Saved MIDI mappings are stored locally inside your app settings and project files.',
    ],
  },
  {
    index: '04',
    id: 'local-files',
    title: 'Local Files, Projects & Settings',
    icon: HardDrive,
    summary:
      'Your media library, JSON show projects, autosave recovery snapshots, preferences, and MIDI mappings stay on your device under your local user profile.',
    bullets: [
      'Media files are read from the paths you choose and are never uploaded.',
      'Project saves use atomic local JSON files so shows remain intact across upgrades.',
      'In the browser-based Web Preview, selected files stay strictly inside your browser session memory.',
    ],
  },
  {
    index: '05',
    id: 'network-updates',
    title: 'Network Access & Updates',
    icon: RefreshCw,
    summary:
      'Core VJ playback and dual-monitor Direct3D 11 output require zero internet connection. Network requests only occur in a few narrow, transparent cases:',
    bullets: [
      'Microsoft Store (MSIX) edition: updates are delivered automatically by the Microsoft Store with no in-app self-updater.',
      'GitHub Setup (.exe) & MSI builds: optional signed HTTPS update checks against GitHub Releases.',
      'Optional non-personal remote configuration fetch from vjexa.pages.dev or github.com (for release notices or compatibility notes). No personal identifiers are sent.',
      'Portable (.exe) edition: opt-in, SHA-256 verified FFmpeg & ffprobe runtime download triggered only when you click Download in Settings.',
      'External links you click (GitHub, Microsoft Store, Ko-fi) open in your default browser, and this website is hosted on Cloudflare Pages which processes standard HTTP request metadata to serve static files.',
    ],
  },
  {
    index: '06',
    id: 'third-party-sharing',
    title: 'Third-Party Sharing',
    icon: Lock,
    accent: 'primary',
    summary:
      'VJexa does not sell, rent, trade, or share personal data with third parties, advertisers, or data brokers because no personal data is collected in the first place.',
  },
  {
    index: '07',
    id: 'retention-deletion',
    title: 'Data Retention & Deletion',
    icon: Trash2,
    summary:
      'Because VJexa stores no user data on remote servers, you have full control over retention and removal directly on your Windows PC.',
    bullets: [
      'Uninstall VJexa through Windows Settings → Apps (or delete the Portable executable).',
      'Delete any local JSON project files, exported backups, and app settings stored in your user profile directory to remove all local data permanently.',
    ],
  },
  {
    index: '08',
    id: 'childrens-privacy',
    title: "Children's Privacy",
    icon: Users,
    summary:
      'VJexa does not knowingly collect personal information from anyone, including children under the age of 13. The app is designed to function completely offline with local media files.',
  },
];

export function PrivacyPage({ onBackHome }: PrivacyPageProps) {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Privacy Policy – VJexa';
    window.scrollTo({ top: 0 });
    return () => {
      document.title = previousTitle;
    };
  }, []);

  const handleHomeClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    onBackHome();
  };

  return (
    <div className="min-h-screen w-full bg-vj-canvas text-vj-text antialiased selection:bg-vj-primary/30 selection:text-vj-text">
      {/* Sticky Top Bar matching LandingPage */}
      <header className="sticky top-0 z-40 border-b border-vj-border bg-vj-canvas/95 backdrop-blur-sm">
        <div className="vj-brand-line h-[2px] w-full" />
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <a
            href="/"
            onClick={handleHomeClick}
            className="flex shrink-0 items-center gap-2.5 text-[16px] font-bold tracking-tight text-vj-text whitespace-nowrap transition-opacity hover:opacity-90"
          >
            <img src="/assets/logo.png" alt="VJexa" className="h-7 w-7 rounded-md object-contain" />
            VJexa
          </a>

          <div className="flex shrink-0 items-center gap-3">
            <a
              href="/"
              onClick={handleHomeClick}
              className="inline-flex min-h-[38px] items-center justify-center gap-2 rounded-md border border-vj-border-strong bg-vj-surface px-3.5 py-1.5 text-[13px] font-medium text-vj-text whitespace-nowrap transition-colors hover:border-vj-primary hover:bg-vj-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vj-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5 text-vj-primary" aria-hidden="true" />
              Back to Home
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[960px] px-4 pb-20 pt-12 sm:px-6 md:pt-16 lg:px-8 lg:pb-24">
        {/* Page Header */}
        <header className="border-b border-vj-border pb-10">
          <div className="mb-4 flex flex-wrap items-center gap-2 text-[13px] text-vj-text-muted">
            <span className="font-mono uppercase tracking-wider text-vj-primary-text">
              Privacy Policy
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              Effective {EFFECTIVE_DATE}
            </span>
          </div>

          <h1 className="text-[clamp(2rem,3.6vw,3rem)] font-bold leading-[1.1] tracking-tight text-vj-text text-balance">
            Built offline-first. Your media and devices stay yours.
          </h1>

          <p className="mt-4 max-w-[66ch] text-[16px] leading-[1.65] text-vj-text-secondary">
            VJexa does not require an account, show ads, or collect personal telemetry. This policy
            explains exactly how the Windows desktop app (including Microsoft Store, Setup, MSI, and
            Portable editions) and this website handle data and device permissions.
          </p>

          {/* Compact Summary Strip */}
          <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-lg border border-vj-border bg-vj-surface p-4">
              <p className="font-mono text-[13px] font-semibold text-vj-primary-text">
                100% Local-First
              </p>
              <p className="mt-1 text-[13px] leading-[1.5] text-vj-text-muted">
                Clips, projects, autosaves, and MIDI mappings remain on your PC.
              </p>
            </div>
            <div className="rounded-lg border border-vj-border bg-vj-surface p-4">
              <p className="font-mono text-[13px] font-semibold text-vj-text">
                Zero Accounts or Ads
              </p>
              <p className="mt-1 text-[13px] leading-[1.5] text-vj-text-muted">
                No sign-in, no tracking cookies, and no personal telemetry.
              </p>
            </div>
            <div className="rounded-lg border border-vj-border bg-vj-surface p-4">
              <p className="font-mono text-[13px] font-semibold text-vj-secondary-text">
                Optional Permissions
              </p>
              <p className="mt-1 text-[13px] leading-[1.5] text-vj-text-muted">
                Camera, mic, and MIDI require explicit consent and never leave your device.
              </p>
            </div>
          </div>
        </header>

        {/* Numbered Policy Sections */}
        <div className="mt-10 space-y-5">
          {POLICY_SECTIONS.map((section) => {
            const Icon = section.icon;
            const indexColor =
              section.accent === 'secondary' ? 'text-vj-secondary-text' : 'text-vj-primary-text';
            const iconColor =
              section.accent === 'secondary' ? 'text-vj-secondary' : 'text-vj-primary';
            return (
              <section
                key={section.id}
                id={section.id}
                className="rounded-lg border border-vj-border bg-vj-surface p-6 sm:p-7"
              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className={`font-mono text-[12px] tabular-nums ${indexColor}`}>
                      {section.index}
                    </p>
                    <h2 className="mt-1 text-[20px] font-semibold tracking-tight text-vj-text">
                      {section.title}
                    </h2>
                  </div>
                  <Icon className={`mt-1 h-4 w-4 shrink-0 ${iconColor}`} aria-hidden="true" />
                </div>

                <p className="mt-3 max-w-[70ch] text-[15px] leading-[1.65] text-vj-text-secondary">
                  {section.summary}
                </p>

                {section.bullets && (
                  <ul className="mt-4 space-y-2 border-t border-vj-border pt-4 text-[14px] leading-[1.6] text-vj-text-secondary">
                    {section.bullets.map((item) => (
                      <li key={item} className="flex items-start gap-2.5">
                        <span
                          aria-hidden="true"
                          className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-vj-primary/80"
                        />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}

          {/* Section 09: Changes & Contact */}
          <section
            id="contact"
            className="rounded-lg border border-vj-primary-border bg-vj-primary-soft p-6 sm:p-7"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-mono text-[12px] tabular-nums text-vj-primary-text">09</p>
                <h2 className="mt-1 text-[20px] font-semibold tracking-tight text-vj-text">
                  Changes &amp; Contact
                </h2>
              </div>
              <Mail className="mt-1 h-4 w-4 shrink-0 text-vj-primary" aria-hidden="true" />
            </div>

            <p className="mt-3 max-w-[70ch] text-[15px] leading-[1.65] text-vj-text-secondary">
              If this policy is updated as VJexa evolves, the revised version and effective date
              will be published at this page and reflected in the open-source repository. For
              privacy questions or feedback, reach out directly:
            </p>

            <dl className="mt-5 grid grid-cols-1 gap-4 border-t border-vj-border pt-5 text-[14px] sm:grid-cols-2">
              <div>
                <dt className="text-[12px] font-medium uppercase tracking-wider text-vj-text-muted">
                  Maintainer
                </dt>
                <dd className="mt-1 font-medium text-vj-text">
                  <a
                    href={AUTHOR_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 transition-colors hover:text-vj-primary-text"
                  >
                    Hamza Karkich
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </dd>
              </div>
              <div>
                <dt className="text-[12px] font-medium uppercase tracking-wider text-vj-text-muted">
                  Email
                </dt>
                <dd className="mt-1 font-medium text-vj-text">
                  <a
                    href={`mailto:${CONTACT_EMAIL}`}
                    className="text-vj-primary-text underline decoration-vj-primary-border underline-offset-2 transition-colors hover:text-vj-text"
                  >
                    {CONTACT_EMAIL}
                  </a>
                </dd>
              </div>
              <div>
                <dt className="text-[12px] font-medium uppercase tracking-wider text-vj-text-muted">
                  Website
                </dt>
                <dd className="mt-1 font-medium text-vj-text">
                  <a
                    href="/"
                    onClick={handleHomeClick}
                    className="transition-colors hover:text-vj-primary-text"
                  >
                    {SITE_URL}
                  </a>
                </dd>
              </div>
              <div>
                <dt className="text-[12px] font-medium uppercase tracking-wider text-vj-text-muted">
                  Issue Tracker
                </dt>
                <dd className="mt-1 font-medium text-vj-text">
                  <a
                    href={ISSUES_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 transition-colors hover:text-vj-primary-text"
                  >
                    github.com/hamzakarkich/VJexa/issues
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </dd>
              </div>
            </dl>
          </section>
        </div>

        {/* Bottom Return Strip */}
        <div className="mt-10 flex flex-wrap items-center justify-between gap-4 border-t border-vj-border pt-8">
          <a
            href="/"
            onClick={handleHomeClick}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-md border border-vj-border-strong bg-vj-surface px-4 py-2 text-[14px] font-medium text-vj-text transition-colors hover:border-vj-primary hover:bg-vj-surface-elevated"
          >
            <ArrowLeft className="h-4 w-4 text-vj-primary" aria-hidden="true" />
            Back to VJexa Home
          </a>

          <a
            href={STABLE_RELEASE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-md bg-vj-primary px-5 py-2 text-[14px] font-semibold text-vj-on-brand transition-colors hover:bg-vj-primary-hover"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Download for Windows
          </a>
        </div>
      </main>

      {/* Quiet Footer matching LandingPage */}
      <footer className="border-t border-vj-border bg-vj-surface-dim py-10">
        <div className="mx-auto flex max-w-[1200px] flex-col items-start justify-between gap-6 px-4 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div className="flex flex-col gap-1.5">
            <a
              href="/"
              onClick={handleHomeClick}
              className="inline-flex items-center gap-2 text-[15px] font-bold text-vj-text"
            >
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
            <a
              href="/"
              onClick={handleHomeClick}
              className="transition-colors hover:text-vj-text"
            >
              Back to Home
            </a>
            <a href={LLMS_URL} className="transition-colors hover:text-vj-primary-text">
              llms.txt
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
              <Coffee className="h-3.5 w-3.5 text-vj-primary" aria-hidden="true" />
              Ko-fi
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}

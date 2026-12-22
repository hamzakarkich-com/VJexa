import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Info,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AnnouncementSeverity,
  AvailableUpdateInfo,
  RemoteAnnouncement,
  UpdatePreferences,
  UpdateStatus,
  UpdaterStatusInfo,
} from '../types';
import type { DownloadProgress } from '../lib/updater';
import { APP_VERSION, formatBytes } from '../lib/media';
import { isSafeHttpsUrl } from '../lib/remoteConfig';

const SEVERITY_META: Record<
  AnnouncementSeverity,
  { icon: typeof Info; wrap: string; iconColor: string; label: string }
> = {
  info: {
    icon: Info,
    wrap: 'border-[#2b3d63] bg-[#141c2e] text-[#c8d8f8]',
    iconColor: 'text-[#60a5fa]',
    label: 'Info',
  },
  feature: {
    icon: Sparkles,
    wrap: 'border-[#3a3673] bg-[#1a1833] text-[#dcd9ff]',
    iconColor: 'text-[#a5a3ff]',
    label: 'New',
  },
  warning: {
    icon: AlertTriangle,
    wrap: 'border-[#614b1c] bg-[#241d10] text-[#f4dfb0]',
    iconColor: 'text-[#fbbf24]',
    label: 'Warning',
  },
  maintenance: {
    icon: Wrench,
    wrap: 'border-[#6b2a31] bg-[#291418] text-[#fcc6cc]',
    iconColor: 'text-[#f87171]',
    label: 'Maintenance',
  },
};

interface AnnouncementBarProps {
  announcements: RemoteAnnouncement[];
  onDismiss: (id: string) => void;
}

export function AnnouncementBar({ announcements, onDismiss }: AnnouncementBarProps) {
  if (announcements.length === 0) return null;
  const top = announcements[0];
  const meta = SEVERITY_META[top.severity] ?? SEVERITY_META.info;
  const Icon = meta.icon;
  const safeLink = top.linkUrl && isSafeHttpsUrl(top.linkUrl) ? top.linkUrl : null;

  return (
    <div
      role="status"
      className={`flex shrink-0 items-center justify-between gap-3 border-b px-4 py-1.5 text-[12px] ${meta.wrap}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon className={`h-3.5 w-3.5 shrink-0 ${meta.iconColor}`} />
        <span className="truncate">
          <strong className="font-semibold">{top.title}:</strong> {top.message}
        </span>
        <span className="hidden shrink-0 font-mono text-[10px] opacity-70 sm:inline">
          ({top.date})
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {safeLink && (
          <a
            href={safeLink}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 whitespace-nowrap font-medium underline underline-offset-2 hover:opacity-80"
          >
            {top.linkLabel || 'Learn more'}
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
        {top.severity !== 'maintenance' && (
          <button
            type="button"
            onClick={() => onDismiss(top.id)}
            aria-label={`Dismiss announcement ${top.title}`}
            className="rounded p-0.5 opacity-75 hover:opacity-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

interface UpdateNotificationBannerProps {
  status: UpdateStatus;
  updateInfo: AvailableUpdateInfo;
  progress: DownloadProgress | null;
  errorMessage: string | null;
  onUpdateNow: () => void;
  onRemindLater: () => void;
  onOpenUpdateCenter: () => void;
}

export function UpdateNotificationBanner({
  status,
  updateInfo,
  progress,
  errorMessage,
  onUpdateNow,
  onRemindLater,
  onOpenUpdateCenter,
}: UpdateNotificationBannerProps) {
  const isBusy = status === 'downloading' || status === 'installing' || status === 'restarting';
  const isCritical = updateInfo.severity === 'critical';
  const safeReleaseUrl =
    updateInfo.releaseUrl && isSafeHttpsUrl(updateInfo.releaseUrl)
      ? updateInfo.releaseUrl
      : null;

  return (
    <div
      role="alert"
      className={`shrink-0 border-b px-4 py-2 text-[12px] ${
        isCritical
          ? 'border-[#7a2a33] bg-[#2a1418] text-[#fdd4d8]'
          : 'border-[#3d3a78] bg-[#191a32] text-[#e6e9f2]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {isCritical ? (
            <ShieldAlert className="h-4 w-4 shrink-0 text-[#f87171]" />
          ) : (
            <Download className="h-4 w-4 shrink-0 text-[#8380ff]" />
          )}
          <span className="truncate">
            <strong>
              {isCritical ? 'Critical Update' : 'Update Available'}:
            </strong>{' '}
            v{updateInfo.currentVersion} → <strong>v{updateInfo.version}</strong>
            {updateInfo.criticalReason ? ` — ${updateInfo.criticalReason}` : ''}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onOpenUpdateCenter}
            className="text-[11px] font-medium underline underline-offset-2 opacity-90 hover:opacity-100 cursor-pointer"
          >
            What&apos;s New
          </button>

          {!isBusy && updateInfo.canInstallInApp && (
            <button
              type="button"
              onClick={onUpdateNow}
              className={`rounded px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer ${
                isCritical
                  ? 'bg-[#dc424f] hover:bg-[#e8505d]'
                  : 'bg-[#6e6bf5] hover:bg-[#8380ff]'
              }`}
            >
              Update Now
            </button>
          )}

          {!isBusy && !updateInfo.canInstallInApp && safeReleaseUrl && (
            <a
              href={safeReleaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 rounded bg-[#6e6bf5] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#8380ff]"
            >
              Download
              <ExternalLink className="h-3 w-3" />
            </a>
          )}

          {!isBusy && updateInfo.allowSkip && (
            <button
              type="button"
              onClick={onRemindLater}
              className="rounded border border-white/20 px-2.5 py-1 text-[11px] hover:bg-white/10 cursor-pointer"
            >
              Remind Me Later
            </button>
          )}
        </div>
      </div>

      {isBusy && progress && (
        <div className="mt-2">
          <div className="mb-1 flex items-center justify-between font-mono text-[10px] opacity-85">
            <span>
              {progress.stage === 'downloading'
                ? 'Downloading signed update...'
                : progress.stage === 'installing'
                ? 'Verifying signature & installing...'
                : 'Restarting VJexa...'}
            </span>
            <span>
              {formatBytes(progress.downloadedBytes)}
              {progress.totalBytes ? ` / ${formatBytes(progress.totalBytes)}` : ''}
              {progress.percent !== null ? ` (${progress.percent}%)` : ''}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/40">
            <div
              className="h-full rounded-full bg-[#8380ff] transition-all duration-150"
              style={{ width: `${progress.percent ?? 35}%` }}
            />
          </div>
        </div>
      )}

      {status === 'error' && errorMessage && (
        <div className="mt-1.5 font-mono text-[11px] text-[#fca5a5]">{errorMessage}</div>
      )}
    </div>
  );
}

interface UpdateCenterTabProps {
  status: UpdateStatus;
  statusMessage: string;
  availableUpdate: AvailableUpdateInfo | null;
  progress: DownloadProgress | null;
  updatePrefs: UpdatePreferences;
  updaterStatus: UpdaterStatusInfo | null;
  announcements: RemoteAnnouncement[];
  onCheckNow: () => void;
  onToggleAutoCheck: (enabled: boolean) => void;
  onUpdateNow: () => void;
  onRemindLater: () => void;
}

export function UpdateCenterTab({
  status,
  statusMessage,
  availableUpdate,
  progress,
  updatePrefs,
  updaterStatus,
  announcements,
  onCheckNow,
  onToggleAutoCheck,
  onUpdateNow,
  onRemindLater,
}: UpdateCenterTabProps) {
  const isChecking = status === 'checking';
  const isBusy = status === 'downloading' || status === 'installing' || status === 'restarting';
  const safeReleaseUrl =
    availableUpdate?.releaseUrl && isSafeHttpsUrl(availableUpdate.releaseUrl)
      ? availableUpdate.releaseUrl
      : null;

  const lastCheckedText = updatePrefs.lastCheckedAt
    ? new Date(updatePrefs.lastCheckedAt).toLocaleString()
    : 'Never';

  return (
    <div className="space-y-4">
      {/* Version & Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#262b38] bg-[#0e1015] p-3.5">
        <div>
          <div className="text-[11px] uppercase tracking-wider text-[#7c8499]">
            Installed Version
          </div>
          <div className="mt-0.5 flex items-center gap-2">
            <span className="font-mono text-[16px] font-semibold text-[#e6e9f2]">
              v{updaterStatus?.currentVersion || APP_VERSION}
            </span>
            {status === 'up-to-date' && (
              <span className="flex items-center gap-1 rounded bg-[#14291d] px-2 py-0.5 text-[11px] text-[#4ade80]">
                <CheckCircle2 className="h-3 w-3" />
                Up to date
              </span>
            )}
            {status === 'available' && availableUpdate && (
              <span className="rounded bg-[#222342] px-2 py-0.5 text-[11px] font-medium text-[#a5a3ff]">
                v{availableUpdate.version} available
              </span>
            )}
            {status === 'disabled-by-policy' && (
              <span className="rounded bg-[#3a1a1f] px-2 py-0.5 text-[11px] text-[#f87171]">
                Paused by maintainer
              </span>
            )}
            {status === 'offline' && (
              <span className="rounded bg-[#2c2512] px-2 py-0.5 text-[11px] text-[#fbbf24]">
                Offline
              </span>
            )}
          </div>
          <div className="mt-1 font-mono text-[11px] text-[#7c8499]">
            Last checked: {lastCheckedText}
          </div>
        </div>

        <button
          type="button"
          disabled={isChecking || isBusy}
          onClick={onCheckNow}
          className="flex items-center gap-1.5 rounded-md bg-[#6e6bf5] px-3.5 py-2 text-[12px] font-semibold text-white hover:bg-[#8380ff] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isChecking ? 'animate-spin' : ''}`} />
          {isChecking ? 'Checking...' : 'Check for Updates'}
        </button>
      </div>

      {/* Status & Progress */}
      <div className="rounded-md border border-[#262b38] bg-[#0e1015] p-3">
        <div className="text-[12px] text-[#cbd1df]">
          {statusMessage || 'Ready to check for updates.'}
        </div>
        {isBusy && progress && (
          <div className="mt-2.5">
            <div className="mb-1 flex items-center justify-between font-mono text-[11px] text-[#939bb0]">
              <span>
                {progress.stage === 'downloading'
                  ? 'Downloading update package...'
                  : progress.stage === 'installing'
                  ? 'Verifying signature & installing...'
                  : 'Restarting application...'}
              </span>
              <span>
                {formatBytes(progress.downloadedBytes)}
                {progress.totalBytes ? ` / ${formatBytes(progress.totalBytes)}` : ''}
                {progress.percent !== null ? ` (${progress.percent}%)` : ''}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#1c202c]">
              <div
                className="h-full rounded-full bg-[#6e6bf5] transition-all duration-150"
                style={{ width: `${progress.percent ?? 35}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Available Update Details & Release Notes */}
      {availableUpdate && (
        <div
          className={`rounded-md border p-3.5 ${
            availableUpdate.severity === 'critical'
              ? 'border-[#7a2a33] bg-[#241418]'
              : 'border-[#3d3a78] bg-[#17192c]'
          }`}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold text-[#e6e9f2]">
                What&apos;s New in v{availableUpdate.version}
              </div>
              {availableUpdate.date && (
                <div className="font-mono text-[10px] text-[#939bb0]">
                  Published {new Date(availableUpdate.date).toLocaleDateString()}
                </div>
              )}
            </div>
            <span
              className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                availableUpdate.severity === 'critical'
                  ? 'bg-[#dc424f] text-white'
                  : availableUpdate.severity === 'recommended'
                  ? 'bg-[#6e6bf5] text-white'
                  : 'bg-[#262b38] text-[#cbd1df]'
              }`}
            >
              {availableUpdate.severity}
            </span>
          </div>

          {availableUpdate.criticalReason && (
            <div className="mb-2 rounded border border-[#dc424f]/40 bg-[#3a1a1f] px-2.5 py-1.5 text-[11px] text-[#fca5a5]">
              {availableUpdate.criticalReason}
            </div>
          )}

          <div className="max-h-[140px] overflow-y-auto whitespace-pre-wrap rounded bg-black/30 p-2.5 text-[12px] leading-relaxed text-[#d7dce8]">
            {availableUpdate.notes}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {availableUpdate.canInstallInApp && (
              <button
                type="button"
                disabled={isBusy}
                onClick={onUpdateNow}
                className={`rounded-md px-3.5 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50 cursor-pointer ${
                  availableUpdate.severity === 'critical'
                    ? 'bg-[#dc424f] hover:bg-[#e8505d]'
                    : 'bg-[#6e6bf5] hover:bg-[#8380ff]'
                }`}
              >
                Update Now
              </button>
            )}
            {!availableUpdate.canInstallInApp && safeReleaseUrl && (
              <a
                href={safeReleaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 rounded-md bg-[#6e6bf5] px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-[#8380ff]"
              >
                Download from GitHub
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            {availableUpdate.allowSkip && !isBusy && (
              <button
                type="button"
                onClick={onRemindLater}
                className="rounded-md border border-[#2d3345] bg-[#1c202c] px-3 py-1.5 text-[12px] text-[#cbd1df] hover:border-[#4b536b] cursor-pointer"
              >
                Remind Me Later
              </button>
            )}
          </div>
        </div>
      )}

      {/* Automatic Updates Toggle */}
      <label className="flex items-start gap-2.5 rounded-md border border-[#262b38] bg-[#0e1015] p-3 cursor-pointer">
        <input
          type="checkbox"
          checked={updatePrefs.autoCheckUpdates}
          onChange={(e) => onToggleAutoCheck(e.target.checked)}
          className="vj-check mt-0.5"
        />
        <div>
          <div className="text-[12px] font-medium text-[#e6e9f2]">
            Automatic update checks
          </div>
          <div className="text-[11px] text-[#7c8499]">
            Checks HTTPS GitHub Releases on startup and every 6 hours. Updates are never installed without your confirmation.
          </div>
        </div>
      </label>

      {/* Active Remote Announcements */}
      {announcements.length > 0 && (
        <div className="space-y-2">
          <div className="text-[12px] font-medium text-[#cbd1df]">Announcements</div>
          {announcements.map((a) => {
            const meta = SEVERITY_META[a.severity] ?? SEVERITY_META.info;
            const Icon = meta.icon;
            const safeLink = a.linkUrl && isSafeHttpsUrl(a.linkUrl) ? a.linkUrl : null;
            return (
              <div
                key={a.id}
                className={`rounded-md border p-3 text-[12px] ${meta.wrap}`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <Icon className={`h-3.5 w-3.5 ${meta.iconColor}`} />
                    {a.title}
                  </span>
                  <span className="font-mono text-[10px] opacity-75">{a.date}</span>
                </div>
                <p className="text-[11px] leading-relaxed opacity-90">{a.message}</p>
                {safeLink && (
                  <a
                    href={safeLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium underline underline-offset-2"
                  >
                    {a.linkLabel || 'Learn more'}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Security & Data Preservation Notice */}
      <div className="rounded-md border border-[#262b38] bg-[#0e1015] p-3 text-[11px] leading-relaxed text-[#8e97ad]">
        <div className="mb-1 font-medium text-[#cbd1df]">Security &amp; data preservation</div>
        <p>
          Desktop updates are cryptographically verified against the embedded Tauri minisign public key before installation and downloaded strictly over HTTPS. Your projects, media paths, shortcuts, and preferences remain untouched outside the application binary directory.
        </p>
        {updaterStatus && !updaterStatus.configured && (
          <p className="mt-1.5 text-[#fbbf24]">
            Status: {updaterStatus.reason}
          </p>
        )}
      </div>
    </div>
  );
}

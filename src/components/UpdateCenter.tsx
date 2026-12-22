import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Info,
  Megaphone,
  RefreshCw,
  ShieldAlert,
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
    wrap: 'border-vj-primary-border bg-vj-primary-soft text-vj-text',
    iconColor: 'text-vj-primary',
    label: 'Info',
  },
  feature: {
    icon: Megaphone,
    wrap: 'border-vj-secondary-border bg-vj-secondary-soft text-vj-text',
    iconColor: 'text-vj-secondary',
    label: 'New',
  },
  warning: {
    icon: AlertTriangle,
    wrap: 'border-vj-warning-border bg-vj-warning-soft text-[#f6d9a6]',
    iconColor: 'text-vj-warning',
    label: 'Warning',
  },
  maintenance: {
    icon: Wrench,
    wrap: 'border-vj-danger-border bg-vj-danger-soft text-[#f9c6cb]',
    iconColor: 'text-vj-danger-text',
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
          <strong className="font-semibold">{top.title}:</strong>{' '}
          <span className="opacity-90">{top.message}</span>
        </span>
        <span className="hidden shrink-0 font-mono text-[10px] tabular-nums opacity-65 sm:inline">
          · {top.date}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        {safeLink && (
          <a
            href={safeLink}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 whitespace-nowrap font-medium text-vj-primary-text underline underline-offset-2 transition-opacity hover:opacity-80"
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
            className="rounded p-0.5 opacity-70 transition-opacity hover:opacity-100 cursor-pointer"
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
          ? 'border-vj-danger-border bg-vj-danger-soft text-[#fbd2d6]'
          : 'border-vj-primary-border bg-vj-primary-soft text-vj-text'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {isCritical ? (
            <ShieldAlert className="h-4 w-4 shrink-0 text-vj-danger-text" />
          ) : (
            <Download className="h-4 w-4 shrink-0 text-vj-primary" />
          )}
          <span className="truncate">
            <strong className="font-semibold">
              {isCritical ? 'Critical Update' : 'Update Available'}:
            </strong>{' '}
            <span className="font-mono tabular-nums">
              v{updateInfo.currentVersion} → <strong>v{updateInfo.version}</strong>
            </span>
            {updateInfo.criticalReason ? ` — ${updateInfo.criticalReason}` : ''}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onOpenUpdateCenter}
            className="text-[11px] font-medium text-vj-primary-text underline underline-offset-2 transition-opacity hover:opacity-80 cursor-pointer"
          >
            What&apos;s New
          </button>

          {!isBusy && updateInfo.canInstallInApp && (
            <button
              type="button"
              onClick={onUpdateNow}
              className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                isCritical
                  ? 'bg-vj-danger text-white hover:bg-vj-danger-hover'
                  : 'bg-vj-primary text-vj-on-brand hover:bg-vj-primary-hover'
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
              className="flex items-center gap-1 rounded bg-vj-primary px-2.5 py-1 text-[11px] font-semibold text-vj-on-brand transition-colors hover:bg-vj-primary-hover"
            >
              Download
              <ExternalLink className="h-3 w-3" />
            </a>
          )}

          {!isBusy && updateInfo.allowSkip && (
            <button
              type="button"
              onClick={onRemindLater}
              className="rounded border border-vj-border-strong bg-vj-surface/60 px-2.5 py-1 text-[11px] text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
            >
              Remind Me Later
            </button>
          )}
        </div>
      </div>

      {isBusy && progress && (
        <div className="mt-2">
          <div className="mb-1 flex items-center justify-between font-mono text-[10px] tabular-nums opacity-85">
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
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/45">
            <div
              className="vj-brand-line h-full rounded-full transition-all duration-150"
              style={{ width: `${progress.percent ?? 35}%` }}
            />
          </div>
        </div>
      )}

      {status === 'error' && errorMessage && (
        <div className="mt-1.5 font-mono text-[11px] text-vj-danger-text">{errorMessage}</div>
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
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-vj-border bg-vj-canvas p-4">
        <div className="flex items-center gap-3">
          <img
            src="/assets/logo.png"
            alt="VJexa"
            className="h-10 w-10 shrink-0 rounded-md border border-vj-border object-contain"
          />
          <div>
            <div className="text-[11px] font-medium text-vj-text-muted">Installed version</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              <span className="font-mono text-[16px] font-semibold tabular-nums text-vj-text">
                v{updaterStatus?.currentVersion || APP_VERSION}
              </span>
              {status === 'up-to-date' && (
                <span className="flex items-center gap-1 text-[11px] font-medium text-vj-success-text">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Up to date
                </span>
              )}
              {status === 'available' && availableUpdate && (
                <span className="font-mono text-[11px] font-medium tabular-nums text-vj-primary-text">
                  · v{availableUpdate.version} available
                </span>
              )}
              {status === 'disabled-by-policy' && (
                <span className="text-[11px] font-medium text-vj-danger-text">
                  · Paused by maintainer
                </span>
              )}
              {status === 'offline' && (
                <span className="text-[11px] font-medium text-vj-warning-text">
                  · Offline
                </span>
              )}
            </div>
            <div className="mt-0.5 font-mono text-[11px] tabular-nums text-vj-text-muted">
              Last checked: {lastCheckedText}
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={isChecking || isBusy}
          onClick={onCheckNow}
          className="flex items-center gap-1.5 rounded-md bg-vj-primary px-3.5 py-2 text-[12px] font-semibold text-vj-on-brand transition-colors hover:bg-vj-primary-hover disabled:opacity-50 whitespace-nowrap cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isChecking ? 'animate-spin' : ''}`} />
          {isChecking ? 'Checking...' : 'Check for Updates'}
        </button>
      </div>

      {/* Status & Progress */}
      <div className="rounded-md border border-vj-border bg-vj-canvas p-3">
        <div className="text-[12px] text-vj-text-secondary">
          {statusMessage || 'Ready to check for updates.'}
        </div>
        {isBusy && progress && (
          <div className="mt-2.5">
            <div className="mb-1 flex items-center justify-between font-mono text-[11px] tabular-nums text-vj-text-muted">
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
            <div className="h-2 w-full overflow-hidden rounded-full bg-vj-surface-elevated">
              <div
                className="vj-brand-line h-full rounded-full transition-all duration-150"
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
              ? 'border-vj-danger-border bg-vj-danger-soft'
              : 'border-vj-primary-border bg-vj-primary-soft'
          }`}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold text-vj-text">
                What&apos;s New in v{availableUpdate.version}
              </div>
              {availableUpdate.date && (
                <div className="font-mono text-[10px] tabular-nums text-vj-text-muted">
                  Published {new Date(availableUpdate.date).toLocaleDateString()}
                </div>
              )}
            </div>
            <span
              className={`font-mono text-[11px] font-semibold capitalize ${
                availableUpdate.severity === 'critical'
                  ? 'text-vj-danger-text'
                  : availableUpdate.severity === 'recommended'
                  ? 'text-vj-primary-text'
                  : 'text-vj-text-secondary'
              }`}
            >
              {availableUpdate.severity}
            </span>
          </div>

          {availableUpdate.criticalReason && (
            <div className="mb-2 rounded border border-vj-danger-border bg-black/25 px-2.5 py-1.5 text-[11px] text-vj-danger-text">
              {availableUpdate.criticalReason}
            </div>
          )}

          <div className="max-h-[140px] overflow-y-auto whitespace-pre-wrap rounded border border-vj-border bg-black/30 p-2.5 text-[12px] leading-relaxed text-vj-text-secondary">
            {availableUpdate.notes}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {availableUpdate.canInstallInApp && (
              <button
                type="button"
                disabled={isBusy}
                onClick={onUpdateNow}
                className={`rounded-md px-3.5 py-1.5 text-[12px] font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                  availableUpdate.severity === 'critical'
                    ? 'bg-vj-danger text-white hover:bg-vj-danger-hover'
                    : 'bg-vj-primary text-vj-on-brand hover:bg-vj-primary-hover'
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
                className="flex items-center gap-1.5 rounded-md bg-vj-primary px-3.5 py-1.5 text-[12px] font-semibold text-vj-on-brand transition-colors hover:bg-vj-primary-hover"
              >
                Download from GitHub
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            {availableUpdate.allowSkip && !isBusy && (
              <button
                type="button"
                onClick={onRemindLater}
                className="rounded-md border border-vj-border-strong bg-vj-surface px-3 py-1.5 text-[12px] text-vj-text-secondary transition-colors hover:bg-vj-surface-elevated hover:text-vj-text cursor-pointer"
              >
                Remind Me Later
              </button>
            )}
          </div>
        </div>
      )}

      {/* Automatic Updates Toggle */}
      <label className="flex items-start gap-2.5 rounded-md border border-vj-border bg-vj-canvas p-3 transition-colors hover:border-vj-border-strong cursor-pointer">
        <input
          type="checkbox"
          checked={updatePrefs.autoCheckUpdates}
          onChange={(e) => onToggleAutoCheck(e.target.checked)}
          className="vj-check mt-0.5"
        />
        <div>
          <div className="text-[12px] font-medium text-vj-text">
            Automatic update checks
          </div>
          <div className="text-[11px] text-vj-text-muted">
            Checks HTTPS GitHub Releases on startup and every 6 hours. Updates are never installed without your confirmation.
          </div>
        </div>
      </label>

      {/* Active Remote Announcements */}
      {announcements.length > 0 && (
        <div className="space-y-2">
          <div className="text-[12px] font-medium text-vj-text-secondary">Announcements</div>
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
                  <span className="font-mono text-[10px] tabular-nums opacity-70">{a.date}</span>
                </div>
                <p className="text-[11px] leading-relaxed opacity-90">{a.message}</p>
                {safeLink && (
                  <a
                    href={safeLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-vj-primary-text underline underline-offset-2 hover:opacity-80"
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
      <div className="rounded-md border border-vj-border bg-vj-canvas p-3 text-[11px] leading-relaxed text-vj-text-muted">
        <div className="mb-1 font-medium text-vj-text-secondary">Security &amp; data preservation</div>
        <p>
          Desktop updates are cryptographically verified against the embedded Tauri minisign public key before installation and downloaded strictly over HTTPS. Your projects, media paths, shortcuts, and preferences remain untouched outside the application binary directory.
        </p>
        {updaterStatus && !updaterStatus.configured && (
          <p className="mt-1.5 text-vj-warning-text">
            Status: {updaterStatus.reason}
          </p>
        )}
      </div>
    </div>
  );
}

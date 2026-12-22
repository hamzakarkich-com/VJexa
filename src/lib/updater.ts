import { check as tauriCheck, type Update } from '@tauri-apps/plugin-updater';
import { relaunch as tauriRelaunch } from '@tauri-apps/plugin-process';
import type {
  AvailableUpdateInfo,
  ReleaseSeverity,
  RemoteConfig,
  UpdatePreferences,
  UpdateStatus,
  UpdaterStatusInfo,
} from '../types';
import { APP_VERSION } from './media';
import {
  DEFAULT_GITHUB_RELEASES_API,
  DEFAULT_GITHUB_RELEASES_PAGE,
  compareSemver,
  fetchRemoteConfig,
  isSafeHttpsUrl,
} from './remoteConfig';
import { isTauriRuntime } from './tauriBridge';

const UPDATE_PREFS_KEY = 'vjexa_update_prefs_v1';
const DEFAULT_SNOOZE_HOURS = 24;
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

export const DEFAULT_UPDATE_PREFERENCES: UpdatePreferences = {
  autoCheckUpdates: true,
  lastCheckedAt: null,
  snoozedVersion: null,
  snoozeUntil: null,
};

export interface UpdateCheckResult {
  status: UpdateStatus;
  availableUpdate: AvailableUpdateInfo | null;
  remoteConfig: RemoteConfig | null;
  message: string;
  updaterStatus: UpdaterStatusInfo;
  checkedAt: string;
  rawUpdate?: Update | null;
}

export function loadUpdatePreferences(): UpdatePreferences {
  try {
    const raw = localStorage.getItem(UPDATE_PREFS_KEY);
    if (!raw) return { ...DEFAULT_UPDATE_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<UpdatePreferences>;
    return {
      autoCheckUpdates:
        typeof parsed.autoCheckUpdates === 'boolean' ? parsed.autoCheckUpdates : true,
      lastCheckedAt: typeof parsed.lastCheckedAt === 'string' ? parsed.lastCheckedAt : null,
      snoozedVersion: typeof parsed.snoozedVersion === 'string' ? parsed.snoozedVersion : null,
      snoozeUntil: typeof parsed.snoozeUntil === 'string' ? parsed.snoozeUntil : null,
    };
  } catch {
    return { ...DEFAULT_UPDATE_PREFERENCES };
  }
}

export function saveUpdatePreferences(prefs: UpdatePreferences): void {
  try {
    localStorage.setItem(UPDATE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function isUpdateSnoozed(
  version: string,
  prefs: UpdatePreferences,
  nowMs: number = Date.now()
): boolean {
  if (!prefs.snoozedVersion || !prefs.snoozeUntil) return false;
  if (prefs.snoozedVersion !== version) return false;
  const untilMs = Date.parse(prefs.snoozeUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

export function snoozeUpdateVersion(
  version: string,
  hours = DEFAULT_SNOOZE_HOURS
): UpdatePreferences {
  const next: UpdatePreferences = {
    ...loadUpdatePreferences(),
    snoozedVersion: version,
    snoozeUntil: new Date(Date.now() + hours * 60 * 60 * 1000).toISOString(),
  };
  saveUpdatePreferences(next);
  return next;
}

export async function getNativeUpdaterStatus(): Promise<UpdaterStatusInfo> {
  if (!isTauriRuntime()) {
    return {
      configured: false,
      endpoint: null,
      currentVersion: APP_VERSION,
      reason: 'In-app binary updates are available only in the signed Tauri v2 Windows desktop app.',
    };
  }
  try {
    const w = window as unknown as {
      __TAURI_INTERNALS__?: {
        invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
      };
    };
    const res = await w.__TAURI_INTERNALS__!.invoke<{
      configured: boolean;
      endpoint: string | null;
      current_version: string;
      reason: string | null;
    }>('get_updater_status');
    return {
      configured: res.configured,
      endpoint: res.endpoint,
      currentVersion: res.current_version || APP_VERSION,
      reason: res.reason,
    };
  } catch {
    return {
      configured: false,
      endpoint: null,
      currentVersion: APP_VERSION,
      reason: 'Could not read updater status from desktop shell.',
    };
  }
}

/**
 * Resolves update policy metadata (severity, disabled state, critical enforcement, release notes)
 * from the validated remote configuration.
 */
export function applyUpdatePolicy(
  version: string,
  currentVersion: string,
  baseNotes: string,
  config: RemoteConfig | null,
  date?: string,
  canInstallInApp = true,
  releaseUrl?: string
): { blocked: boolean; info: AvailableUpdateInfo } {
  const cleanVer = version.replace(/^v/, '');
  const override = config?.updatePolicy.releaseNotesOverrides[cleanVer];
  const criticalRule = config?.updatePolicy.criticalVersions.find(
    (c) => c.version === cleanVer
  );
  const belowMinimum =
    config?.updatePolicy.minimumSafeVersion != null &&
    compareSemver(currentVersion, config.updatePolicy.minimumSafeVersion) < 0;
  const blocked = Boolean(config?.updatePolicy.disabledVersions.includes(cleanVer));

  let severity: ReleaseSeverity = override?.severity ?? 'optional';
  let allowSkip = true;
  let criticalReason: string | undefined;

  if (criticalRule) {
    severity = 'critical';
    allowSkip = criticalRule.allowSkip;
    criticalReason = criticalRule.reason;
  } else if (belowMinimum) {
    severity = 'critical';
    allowSkip = false;
    criticalReason = `Current version ${currentVersion} is below minimum safe version ${config!.updatePolicy.minimumSafeVersion}.`;
  } else if (
    config?.updatePolicy.recommendedVersion &&
    compareSemver(cleanVer, config.updatePolicy.recommendedVersion) === 0
  ) {
    severity = 'recommended';
  }

  return {
    blocked,
    info: {
      version: cleanVer,
      currentVersion,
      date,
      notes: override?.notes || baseNotes || 'No release notes provided.',
      severity,
      allowSkip,
      criticalReason,
      canInstallInApp: canInstallInApp && !blocked,
      releaseUrl: isSafeHttpsUrl(releaseUrl) ? releaseUrl : DEFAULT_GITHUB_RELEASES_PAGE,
    },
  };
}

function isLikelyOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('dns') ||
    msg.includes('offline') ||
    msg.includes('timed out') ||
    msg.includes('aborted') ||
    msg.includes('connection refused')
  );
}

/**
 * Checks for updates via the official Tauri v2 updater plugin in desktop builds,
 * or read-only GitHub Releases API in browser preview mode.
 * Always validates against remote policy (disabledVersions, criticalVersions, announcements).
 */
export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const checkedAt = new Date().toISOString();
  saveUpdatePreferences({
    ...loadUpdatePreferences(),
    lastCheckedAt: checkedAt,
  });

  const updaterStatus = await getNativeUpdaterStatus();
  const remoteResult = await fetchRemoteConfig();
  const remoteConfig = remoteResult.config;

  // Desktop signed Tauri v2 updater path
  if (isTauriRuntime() && updaterStatus.configured) {
    try {
      const update = await tauriCheck({ timeout: 15000 });
      if (!update) {
        return {
          status: 'up-to-date',
          availableUpdate: null,
          remoteConfig,
          updaterStatus,
          checkedAt,
          message: `You are running the latest version (v${updaterStatus.currentVersion}).`,
          rawUpdate: null,
        };
      }

      const { blocked, info } = applyUpdatePolicy(
        update.version,
        update.currentVersion || updaterStatus.currentVersion,
        update.body || '',
        remoteConfig,
        update.date,
        true
      );

      if (blocked) {
        return {
          status: 'disabled-by-policy',
          availableUpdate: info,
          remoteConfig,
          updaterStatus,
          checkedAt,
          message: `Version ${info.version} has been temporarily disabled by the maintainer.`,
          rawUpdate: null,
        };
      }

      return {
        status: 'available',
        availableUpdate: info,
        remoteConfig,
        updaterStatus,
        checkedAt,
        message: `Version ${info.version} is available.`,
        rawUpdate: update,
      };
    } catch (err) {
      const offline = isLikelyOfflineError(err);
      const detail = err instanceof Error ? err.message : String(err);
      return {
        status: offline ? 'offline' : 'error',
        availableUpdate: null,
        remoteConfig,
        updaterStatus,
        checkedAt,
        message: offline
          ? 'Unable to reach update server. Check your internet connection and try again.'
          : `Update check failed: ${detail}`,
        rawUpdate: null,
      };
    }
  }

  // Honest fallback when running in browser preview OR unconfigured desktop signing key:
  // perform a read-only HTTPS check against GitHub Releases latest metadata (no auto-install).
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(DEFAULT_GITHUB_RELEASES_API, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
    }).finally(() => clearTimeout(timer));

    if (res.status === 404) {
      return {
        status: isTauriRuntime() ? 'not-configured' : 'up-to-date',
        availableUpdate: null,
        remoteConfig,
        updaterStatus,
        checkedAt,
        message: isTauriRuntime()
          ? updaterStatus.reason || 'Signed updater is not configured for this build.'
          : 'No published GitHub release found yet.',
        rawUpdate: null,
      };
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const release = (await res.json()) as {
      tag_name?: string;
      body?: string;
      published_at?: string;
      html_url?: string;
    };
    const latestTag = (release.tag_name || '').replace(/^v/, '');
    if (latestTag && compareSemver(latestTag, APP_VERSION) > 0) {
      const { blocked, info } = applyUpdatePolicy(
        latestTag,
        APP_VERSION,
        release.body || '',
        remoteConfig,
        release.published_at,
        false,
        release.html_url
      );
      return {
        status: blocked ? 'disabled-by-policy' : 'available',
        availableUpdate: info,
        remoteConfig,
        updaterStatus,
        checkedAt,
        message: blocked
          ? `Version ${info.version} has been disabled by the maintainer.`
          : `Version ${info.version} is published on GitHub Releases (manual download — signed in-app updater not active in this build).`,
        rawUpdate: null,
      };
    }

    return {
      status: isTauriRuntime() && !updaterStatus.configured ? 'not-configured' : 'up-to-date',
      availableUpdate: null,
      remoteConfig,
      updaterStatus,
      checkedAt,
      message:
        isTauriRuntime() && !updaterStatus.configured
          ? updaterStatus.reason || 'Update signing key not configured.'
          : `VJexa v${APP_VERSION} is up to date.`,
      rawUpdate: null,
    };
  } catch (err) {
    const offline = isLikelyOfflineError(err);
    if (!updaterStatus.configured && !offline && isTauriRuntime()) {
      return {
        status: 'not-configured',
        availableUpdate: null,
        remoteConfig,
        updaterStatus,
        checkedAt,
        message: updaterStatus.reason || 'Update signing key is not configured for this build.',
        rawUpdate: null,
      };
    }
    return {
      status: offline ? 'offline' : 'error',
      availableUpdate: null,
      remoteConfig,
      updaterStatus,
      checkedAt,
      message: offline
        ? 'Offline — could not check for updates.'
        : err instanceof Error
        ? `Update check failed: ${err.message}`
        : 'Could not check for updates.',
      rawUpdate: null,
    };
  }
}

export interface DownloadProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  stage: 'downloading' | 'installing' | 'restarting';
}

/**
 * Downloads, cryptographically verifies (via Tauri v2 minisign pubkey),
 * installs the update, and relaunches the application.
 */
export async function downloadAndInstallUpdate(
  rawUpdate: Update,
  onProgress: (progress: DownloadProgress) => void
): Promise<void> {
  let downloaded = 0;
  let total: number | null = null;

  await rawUpdate.downloadAndInstall((event) => {
    switch (event.event) {
      case 'Started':
        total = event.data.contentLength ?? null;
        downloaded = 0;
        onProgress({ downloadedBytes: 0, totalBytes: total, percent: total ? 0 : null, stage: 'downloading' });
        break;
      case 'Progress':
        downloaded += event.data.chunkLength;
        onProgress({
          downloadedBytes: downloaded,
          totalBytes: total,
          percent: total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null,
          stage: 'downloading',
        });
        break;
      case 'Finished':
        onProgress({ downloadedBytes: downloaded, totalBytes: total, percent: 100, stage: 'installing' });
        break;
    }
  });

  onProgress({ downloadedBytes: downloaded, totalBytes: total, percent: 100, stage: 'restarting' });
  await tauriRelaunch();
}

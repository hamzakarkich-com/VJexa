import type {
  AnnouncementSeverity,
  CriticalVersionRule,
  ReleaseNoteOverride,
  ReleaseSeverity,
  RemoteAnnouncement,
  RemoteConfig,
} from '../types';

export const DEFAULT_REMOTE_CONFIG_URL =
  'https://raw.githubusercontent.com/hamzakarkich-com/VJexa/main/remote-config/vjexa-config.json';

export const DEFAULT_GITHUB_RELEASES_API =
  'https://api.github.com/repos/hamzakarkich-com/VJexa/releases/latest';

export const DEFAULT_GITHUB_RELEASES_LIST_API =
  'https://api.github.com/repos/hamzakarkich-com/VJexa/releases?per_page=10';

export const DEFAULT_GITHUB_RELEASES_PAGE =
  'https://github.com/hamzakarkich-com/VJexa/releases';

const ALLOWED_MANIFEST_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
]);

const DISMISSED_ANNOUNCEMENTS_KEY = 'vjexa_dismissed_announcements_v1';
const REMOTE_CONFIG_CACHE_KEY = 'vjexa_remote_config_cache_v1';

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function parseSemver(input: string): {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
} | null {
  const m = input.trim().match(SEMVER_RE);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

/**
 * Compares two semantic version strings.
 * Returns -1 if a < b, 0 if a === b, 1 if a > b.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  // Release version > prerelease version (e.g. 1.0.0 > 1.0.0-beta.1)
  if (pa.prerelease.length === 0 && pb.prerelease.length > 0) return 1;
  if (pa.prerelease.length > 0 && pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa.prerelease[i];
    const y = pb.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x) ? Number(x) : null;
    const yn = /^\d+$/.test(y) ? Number(y) : null;
    if (xn !== null && yn !== null && xn !== yn) return xn < yn ? -1 : 1;
    if (xn !== null && yn === null) return -1;
    if (xn === null && yn !== null) return 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function isSafeHttpsUrl(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

export function isAllowedUpdateManifestUrl(raw?: string | null): boolean {
  if (!isSafeHttpsUrl(raw)) return false;
  try {
    const parsed = new URL(raw!);
    return ALLOWED_MANIFEST_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function normalizeAnnouncementSeverity(value: unknown): AnnouncementSeverity {
  if (value === 'feature' || value === 'warning' || value === 'maintenance') return value;
  return 'info';
}

function normalizeReleaseSeverity(value: unknown): ReleaseSeverity {
  if (value === 'recommended' || value === 'critical') return value;
  return 'optional';
}

/**
 * Validates and sanitizes an untrusted remote configuration JSON payload.
 * Rejects malformed schemas and drops unsafe links or non-allowlisted endpoints.
 */
export function validateRemoteConfig(input: unknown): RemoteConfig | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;
  if (obj.schemaVersion !== 1) return null;
  if (typeof obj.updatedAt !== 'string' || Number.isNaN(Date.parse(obj.updatedAt))) return null;

  const rawPolicy = obj.updatePolicy as Record<string, unknown> | undefined;
  if (!rawPolicy || typeof rawPolicy !== 'object') return null;

  const disabledVersions = Array.isArray(rawPolicy.disabledVersions)
    ? rawPolicy.disabledVersions
        .filter((v): v is string => typeof v === 'string' && parseSemver(v) !== null)
        .map((v) => v.replace(/^v/, ''))
    : [];

  const criticalVersions: CriticalVersionRule[] = Array.isArray(rawPolicy.criticalVersions)
    ? rawPolicy.criticalVersions
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .filter(
          (item) =>
            typeof item.version === 'string' &&
            parseSemver(item.version) !== null &&
            typeof item.reason === 'string' &&
            item.reason.trim().length > 0
        )
        .map((item) => ({
          version: (item.version as string).replace(/^v/, ''),
          reason: (item.reason as string).trim(),
          allowSkip: item.allowSkip !== false,
        }))
    : [];

  const releaseNotesOverrides: Record<string, ReleaseNoteOverride> = {};
  if (rawPolicy.releaseNotesOverrides && typeof rawPolicy.releaseNotesOverrides === 'object') {
    for (const [ver, rawEntry] of Object.entries(rawPolicy.releaseNotesOverrides as Record<string, unknown>)) {
      if (parseSemver(ver) === null || !rawEntry || typeof rawEntry !== 'object') continue;
      const entry = rawEntry as Record<string, unknown>;
      if (typeof entry.notes !== 'string') continue;
      releaseNotesOverrides[ver.replace(/^v/, '')] = {
        title: typeof entry.title === 'string' ? entry.title.trim() : undefined,
        notes: entry.notes,
        severity: entry.severity !== undefined ? normalizeReleaseSeverity(entry.severity) : undefined,
      };
    }
  }

  const manifestCandidate =
    typeof rawPolicy.updateManifestUrl === 'string' ? rawPolicy.updateManifestUrl : undefined;
  const updateManifestUrl = isAllowedUpdateManifestUrl(manifestCandidate)
    ? manifestCandidate
    : undefined;

  const announcements: RemoteAnnouncement[] = Array.isArray(obj.announcements)
    ? obj.announcements
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .filter(
          (item) =>
            typeof item.id === 'string' &&
            item.id.trim().length > 0 &&
            typeof item.title === 'string' &&
            item.title.trim().length > 0 &&
            typeof item.message === 'string' &&
            item.message.trim().length > 0 &&
            typeof item.date === 'string' &&
            item.date.trim().length > 0
        )
        .map((item) => {
          const linkUrl =
            typeof item.linkUrl === 'string' && isSafeHttpsUrl(item.linkUrl)
              ? item.linkUrl
              : undefined;
          return {
            id: (item.id as string).trim(),
            title: (item.title as string).trim(),
            message: (item.message as string).trim(),
            date: (item.date as string).trim(),
            severity: normalizeAnnouncementSeverity(item.severity),
            active: item.active === true,
            linkUrl,
            linkLabel:
              linkUrl && typeof item.linkLabel === 'string' && item.linkLabel.trim()
                ? item.linkLabel.trim()
                : undefined,
            minVersion:
              typeof item.minVersion === 'string' && parseSemver(item.minVersion) !== null
                ? item.minVersion.replace(/^v/, '')
                : undefined,
            maxVersion:
              typeof item.maxVersion === 'string' && parseSemver(item.maxVersion) !== null
                ? item.maxVersion.replace(/^v/, '')
                : undefined,
          };
        })
    : [];

  return {
    schemaVersion: 1,
    updatedAt: obj.updatedAt,
    updatePolicy: {
      recommendedVersion:
        typeof rawPolicy.recommendedVersion === 'string' &&
        parseSemver(rawPolicy.recommendedVersion) !== null
          ? rawPolicy.recommendedVersion.replace(/^v/, '')
          : null,
      minimumSafeVersion:
        typeof rawPolicy.minimumSafeVersion === 'string' &&
        parseSemver(rawPolicy.minimumSafeVersion) !== null
          ? rawPolicy.minimumSafeVersion.replace(/^v/, '')
          : null,
      disabledVersions,
      criticalVersions,
      releaseNotesOverrides,
      updateManifestUrl,
    },
    announcements,
  };
}

export function filterActiveAnnouncements(
  config: RemoteConfig | null,
  currentVersion: string,
  dismissedIds: string[] = []
): RemoteAnnouncement[] {
  if (!config) return [];
  const dismissed = new Set(dismissedIds);
  return config.announcements.filter((a) => {
    if (!a.active) return false;
    if (dismissed.has(a.id) && a.severity !== 'maintenance') return false;
    if (a.minVersion && compareSemver(currentVersion, a.minVersion) < 0) return false;
    if (a.maxVersion && compareSemver(currentVersion, a.maxVersion) > 0) return false;
    return true;
  });
}

export function loadDismissedAnnouncements(): string[] {
  try {
    const raw = localStorage.getItem(DISMISSED_ANNOUNCEMENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function dismissAnnouncementId(id: string): string[] {
  const next = Array.from(new Set([...loadDismissedAnnouncements(), id])).slice(-100);
  try {
    localStorage.setItem(DISMISSED_ANNOUNCEMENTS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function loadCachedRemoteConfig(): RemoteConfig | null {
  try {
    const raw = localStorage.getItem(REMOTE_CONFIG_CACHE_KEY);
    if (!raw) return null;
    return validateRemoteConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

function saveCachedRemoteConfig(config: RemoteConfig): void {
  try {
    localStorage.setItem(REMOTE_CONFIG_CACHE_KEY, JSON.stringify(config));
  } catch {
    // ignore storage errors
  }
}

/**
 * Fetches remote configuration over HTTPS without sending personal information.
 * Falls back cleanly to cached config when offline.
 */
export async function fetchRemoteConfig(
  url: string = DEFAULT_REMOTE_CONFIG_URL,
  timeoutMs = 7000
): Promise<{ config: RemoteConfig | null; fromCache: boolean; error?: string }> {
  if (!isSafeHttpsUrl(url)) {
    return {
      config: loadCachedRemoteConfig(),
      fromCache: true,
      error: 'Remote configuration URL must use HTTPS.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json: unknown = await res.json();
    const validated = validateRemoteConfig(json);
    if (!validated) {
      throw new Error('Remote configuration failed schema validation.');
    }
    saveCachedRemoteConfig(validated);
    return { config: validated, fromCache: false };
  } catch (err) {
    const cached = loadCachedRemoteConfig();
    return {
      config: cached,
      fromCache: Boolean(cached),
      error: err instanceof Error ? err.message : 'Network error',
    };
  } finally {
    clearTimeout(timer);
  }
}

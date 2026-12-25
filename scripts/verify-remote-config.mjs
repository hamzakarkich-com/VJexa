import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
]);
const ALLOWED_ANNOUNCEMENT_SEVERITIES = new Set(['info', 'feature', 'warning', 'maintenance']);
const ALLOWED_RELEASE_SEVERITIES = new Set(['optional', 'recommended', 'critical']);
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const configPath = path.join(process.cwd(), 'remote-config', 'vjexa-config.json');
const raw = fs.readFileSync(configPath, 'utf8');
const data = JSON.parse(raw);

const errors = [];

if (data.schemaVersion !== 1) errors.push('schemaVersion must be 1');
if (typeof data.updatedAt !== 'string' || Number.isNaN(Date.parse(data.updatedAt))) {
  errors.push('updatedAt must be a valid ISO timestamp string');
}

const policy = data.updatePolicy;
if (!policy || typeof policy !== 'object') {
  errors.push('updatePolicy object is required');
} else {
  if (policy.recommendedVersion !== null && !SEMVER_RE.test(String(policy.recommendedVersion))) {
    errors.push('updatePolicy.recommendedVersion must be null or valid semver');
  }
  if (policy.minimumSafeVersion !== null && !SEMVER_RE.test(String(policy.minimumSafeVersion))) {
    errors.push('updatePolicy.minimumSafeVersion must be null or valid semver');
  }
  if (!Array.isArray(policy.disabledVersions) || policy.disabledVersions.some((v) => !SEMVER_RE.test(String(v)))) {
    errors.push('updatePolicy.disabledVersions must be an array of valid semver strings');
  }
  if (!Array.isArray(policy.criticalVersions)) {
    errors.push('updatePolicy.criticalVersions must be an array');
  } else {
    for (const c of policy.criticalVersions) {
      if (!c || !SEMVER_RE.test(String(c.version))) errors.push('criticalVersions[].version must be valid semver');
      if (typeof c.reason !== 'string' || !c.reason.trim()) errors.push('criticalVersions[].reason is required');
      if (typeof c.allowSkip !== 'boolean') errors.push('criticalVersions[].allowSkip must be boolean');
    }
  }
  if (policy.updateManifestUrl !== undefined && policy.updateManifestUrl !== null) {
    try {
      const u = new URL(policy.updateManifestUrl);
      if (u.username || u.password) {
        errors.push(`updateManifestUrl must not include embedded credentials: ${policy.updateManifestUrl}`);
      } else if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname.toLowerCase())) {
        errors.push(`updateManifestUrl must use HTTPS and an allowed GitHub host: ${policy.updateManifestUrl}`);
      }
    } catch {
      errors.push('updateManifestUrl is not a valid URL');
    }
  }
  if (policy.releaseNotesOverrides && typeof policy.releaseNotesOverrides === 'object') {
    for (const [ver, entry] of Object.entries(policy.releaseNotesOverrides)) {
      if (!SEMVER_RE.test(ver)) errors.push(`releaseNotesOverrides key is not valid semver: ${ver}`);
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        errors.push(`releaseNotesOverrides[${ver}] must be an object`);
        continue;
      }
      if (typeof entry.notes !== 'string') {
        errors.push(`releaseNotesOverrides[${ver}].notes must be a string`);
      }
      if (entry.severity !== undefined && !ALLOWED_RELEASE_SEVERITIES.has(entry.severity)) {
        errors.push(`releaseNotesOverrides[${ver}].severity is invalid: ${entry.severity}`);
      }
    }
  }
}

if (!Array.isArray(data.announcements)) {
  errors.push('announcements must be an array');
} else {
  const seen = new Set();
  for (const a of data.announcements) {
    if (!a || typeof a.id !== 'string' || !a.id.trim()) errors.push('announcement.id is required');
    else if (seen.has(a.id)) errors.push(`duplicate announcement id: ${a.id}`);
    else seen.add(a.id);

    if (typeof a.title !== 'string' || !a.title.trim()) errors.push(`announcement[${a?.id}].title is required`);
    if (typeof a.message !== 'string' || !a.message.trim()) errors.push(`announcement[${a?.id}].message is required`);
    if (typeof a.date !== 'string' || !a.date.trim()) errors.push(`announcement[${a?.id}].date is required`);
    if (!ALLOWED_ANNOUNCEMENT_SEVERITIES.has(a.severity)) {
      errors.push(`announcement[${a?.id}].severity is invalid: ${a.severity}`);
    }
    if (typeof a.active !== 'boolean') errors.push(`announcement[${a?.id}].active must be boolean`);
    if (a.linkUrl !== undefined && a.linkUrl !== null && a.linkUrl !== '') {
      try {
        const u = new URL(a.linkUrl);
        if (u.username || u.password) {
          errors.push(`announcement[${a.id}].linkUrl must not include embedded credentials`);
        } else if (u.protocol !== 'https:') {
          errors.push(`announcement[${a.id}].linkUrl must use HTTPS`);
        }
      } catch {
        errors.push(`announcement[${a.id}].linkUrl is invalid`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error('Remote config validation failed:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log('Remote config validation passed:', configPath);

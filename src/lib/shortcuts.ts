import type { ShortcutActionName } from '../types';

export const DEFAULT_SHORTCUTS: Record<ShortcutActionName, string> = {
  'Play / pause layer': 'Space',
  'Import media': 'Ctrl+I',
  'Save project': 'Ctrl+S',
  'Save project as': 'Ctrl+Shift+S',
  'Open project': 'Ctrl+O',
  'New project': 'Ctrl+N',
  'Remove clip': 'Del',
  'Exit fullscreen output': 'Esc',
  'Toggle fullscreen output': 'F11',
  'Blackout output': 'B',
  'New deck': 'Ctrl+D',
  'Stop all layers': 'F3',
  'Pause all': 'F4',
  'Resume all': 'F5',
  'Master mute': 'F6',
};

export const SHORTCUT_NAMES = Object.keys(DEFAULT_SHORTCUTS) as ShortcutActionName[];
export const RESERVED_KEYS = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
const STORAGE_KEY = 'vjexa_shortcuts_v2';

export function loadShortcuts(): Record<ShortcutActionName, string> {
  const result = { ...DEFAULT_SHORTCUTS };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<ShortcutActionName, string>>;
      for (const name of SHORTCUT_NAMES) {
        if (typeof parsed[name] === 'string') {
          result[name] = parsed[name]!;
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return result;
}

export function saveShortcuts(map: Record<ShortcutActionName, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function normalizeKeyString(str: string): string {
  return str.trim().toLowerCase();
}

const LATIN_KEY_RE = /^[\u0020-\u00FF]+$/;

function codeToFallbackKey(code: string | undefined): string | null {
  if (!code) return null;
  if (code === 'Space') return 'Space';
  if (code === 'Escape') return 'Esc';
  if (code === 'Delete') return 'Del';
  const keyMatch = /^Key([A-Z])$/.exec(code);
  if (keyMatch) return keyMatch[1];
  const digitMatch = /^Digit([0-9])$/.exec(code);
  if (digitMatch) return digitMatch[1];
  return null;
}

/**
 * Resolves the effective shortcut key token from a KeyboardEvent.
 * Keeps e.key for Latin/Latin-1 characters and named DOM keys (preserving AZERTY/QWERTZ),
 * and falls back to physical e.code only when e.key contains non-Latin characters (e.g. Arabic).
 */
export function resolveEventKey(e: Pick<KeyboardEvent, 'key' | 'code'>): string {
  const key = e.key;
  if (key === ' ') return 'Space';
  if (key === 'Escape') return 'Esc';
  if (key === 'Delete') return 'Del';
  if (!LATIN_KEY_RE.test(key)) {
    const fallback = codeToFallbackKey(e.code);
    if (fallback) return fallback;
  }
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function eventToKeyString(e: KeyboardEvent): string {
  const key = e.key;
  if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta') {
    return '';
  }

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  parts.push(resolveEventKey(e));
  return parts.join('+');
}

export function findShortcutConflict(
  draft: Record<ShortcutActionName, string>
): string | null {
  const used = new Map<string, string>();
  for (const r of RESERVED_KEYS) {
    used.set(r.toLowerCase(), `Trigger clip ${r}`);
  }
  for (const name of SHORTCUT_NAMES) {
    const key = draft[name];
    if (!key) continue;
    const norm = normalizeKeyString(key);
    if (used.has(norm)) {
      return `${key} is used by both "${used.get(norm)}" and "${name}".`;
    }
    used.set(norm, name);
  }
  return null;
}

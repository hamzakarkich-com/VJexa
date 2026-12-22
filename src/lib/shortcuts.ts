import type { ShortcutActionName } from '../types';

export const DEFAULT_SHORTCUTS: Record<ShortcutActionName, string> = {
  'Play / pause layer': 'Space',
  'Close output': 'Esc',
  'Toggle fullscreen output': 'F11',
  Blackout: 'F1',
  'Resume from blackout': 'F2',
  'Stop all': 'F3',
  'Pause all': 'F4',
  'Resume all': 'F5',
  'Master mute': 'F6',
  'Show / hide output': 'F7',
  'Remove clip': 'Del',
  Save: 'Ctrl+S',
  Open: 'Ctrl+O',
  New: 'Ctrl+N',
  'Save as': 'Ctrl+Shift+S',
  'Import videos': 'Ctrl+I',
  'New deck': 'Ctrl+D',
};

export const SHORTCUT_NAMES = Object.keys(DEFAULT_SHORTCUTS) as ShortcutActionName[];
export const RESERVED_KEYS = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
const STORAGE_KEY = 'vjexa_shortcuts';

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

export function eventToKeyString(e: KeyboardEvent): string {
  const key = e.key;
  if (
    key === 'Control' ||
    key === 'Shift' ||
    key === 'Alt' ||
    key === 'Meta'
  ) {
    return '';
  }

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  let main = key;
  if (key === ' ') main = 'Space';
  else if (key === 'Escape') main = 'Esc';
  else if (key === 'Delete') main = 'Del';
  else if (key.length === 1) main = key.toUpperCase();

  parts.push(main);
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

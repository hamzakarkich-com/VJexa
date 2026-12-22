import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SHORTCUTS,
  eventToKeyString,
  findShortcutConflict,
  loadShortcuts,
  normalizeKeyString,
  saveShortcuts,
} from '../src/lib/shortcuts';

describe('keyboard shortcuts', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('has no conflicts in default bindings', () => {
    expect(findShortcutConflict(DEFAULT_SHORTCUTS)).toBeNull();
  });

  it('detects duplicate bindings and reserved clip trigger keys (1-9)', () => {
    const dup = { ...DEFAULT_SHORTCUTS, 'New deck': DEFAULT_SHORTCUTS['Save project'] };
    expect(findShortcutConflict(dup)).toContain('Ctrl+S');

    const reserved = { ...DEFAULT_SHORTCUTS, 'Blackout output': '1' };
    expect(findShortcutConflict(reserved)).toContain('Trigger clip 1');
  });

  it('persists and loads custom bindings cleanly', () => {
    const custom = { ...DEFAULT_SHORTCUTS, 'Blackout output': 'Shift+B' };
    saveShortcuts(custom);
    const loaded = loadShortcuts();
    expect(loaded['Blackout output']).toBe('Shift+B');
    expect(loaded['Save project']).toBe(DEFAULT_SHORTCUTS['Save project']);
  });

  it('formats KeyboardEvent objects into readable shortcut strings', () => {
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'Control' }))).toBe('');
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: ' ' }))).toBe('Space');
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe('Esc');
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'Delete' }))).toBe('Del');
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, shiftKey: true }))).toBe(
      'Ctrl+Shift+S'
    );
    expect(normalizeKeyString('  Ctrl+S ')).toBe('ctrl+s');
  });
});

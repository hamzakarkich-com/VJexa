import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SHORTCUTS,
  eventToKeyString,
  findShortcutConflict,
  loadShortcuts,
  normalizeKeyString,
  resolveEventKey,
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

  it('falls back to e.code only when e.key is not Latin (fixes Arabic without breaking AZERTY)', () => {
    // Arabic layout physical keys produce non-Latin characters (including 2-char ligature 'لا' on B)
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'لا', code: 'KeyB' }))).toBe('B');
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'ئ', code: 'KeyZ', ctrlKey: true }))).toBe(
      'Ctrl+Z'
    );
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'غ', code: 'KeyY', ctrlKey: true }))).toBe(
      'Ctrl+Y'
    );
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'س', code: 'KeyS', ctrlKey: true }))).toBe(
      'Ctrl+S'
    );
    expect(resolveEventKey({ key: '١', code: 'Digit1' })).toBe('1');
    expect(resolveEventKey({ key: 'ئ', code: 'KeyZ' })).toBe('Z');
    expect(resolveEventKey({ key: 'غ', code: 'KeyY' })).toBe('Y');

    // AZERTY Latin characters must continue using e.key, NOT physical e.code
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'z', code: 'KeyW', ctrlKey: true }))).toBe(
      'Ctrl+Z'
    );
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'w', code: 'KeyZ', ctrlKey: true }))).toBe(
      'Ctrl+W'
    );
    expect(eventToKeyString(new KeyboardEvent('keydown', { key: 'a', code: 'KeyQ', ctrlKey: true }))).toBe(
      'Ctrl+A'
    );
    expect(resolveEventKey({ key: 'é', code: 'Digit2' })).toBe('É');
    expect(resolveEventKey({ key: '&', code: 'Digit1' })).toBe('&');

    // Named DOM keys keep e.key
    expect(resolveEventKey({ key: 'F5', code: 'F5' })).toBe('F5');
  });
});

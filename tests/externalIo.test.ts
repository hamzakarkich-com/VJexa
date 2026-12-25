import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTPUT_SETTINGS, sanitizeOutputSettings } from '../src/lib/media';

describe('external video I/O settings (Spout2 / NDI)', () => {
  it('defaults Spout2 and NDI senders to disabled with safe stream names', () => {
    expect(DEFAULT_OUTPUT_SETTINGS.spoutEnabled).toBe(false);
    expect(DEFAULT_OUTPUT_SETTINGS.ndiEnabled).toBe(false);
    expect(DEFAULT_OUTPUT_SETTINGS.spoutSenderName).toBe('VJexa Output');
    expect(DEFAULT_OUTPUT_SETTINGS.ndiSenderName).toBe('VJexa Output');
  });

  it('preserves backward compatibility for legacy OutputSettings objects', () => {
    const legacy = sanitizeOutputSettings({
      width: 1920,
      height: 1080,
      fitMode: 'contain',
    });
    expect(legacy.spoutEnabled).toBe(false);
    expect(legacy.ndiEnabled).toBe(false);
    expect(legacy.spoutSenderName).toBe('VJexa Output');
    expect(legacy.ndiSenderName).toBe('VJexa Output');
  });

  it('sanitizes sender names by trimming whitespace and capping length at 64 chars', () => {
    const sanitized = sanitizeOutputSettings({
      ...DEFAULT_OUTPUT_SETTINGS,
      spoutEnabled: true,
      spoutSenderName: '  ' + 'S'.repeat(90) + '  ',
      ndiEnabled: true,
      ndiSenderName: '   ',
    });
    expect(sanitized.spoutEnabled).toBe(true);
    expect(sanitized.spoutSenderName).toHaveLength(64);
    expect(sanitized.ndiEnabled).toBe(true);
    expect(sanitized.ndiSenderName).toBe('VJexa Output');
  });
});

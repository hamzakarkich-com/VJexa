import { describe, expect, it } from 'vitest';
import {
  buildRemoteWsUrl,
  isValidRemotePreviewDataUrl,
  parseRemoteConnectionString,
  sanitizeRemoteCommand,
} from '../src/lib/remoteProtocol';

describe('remoteProtocol', () => {
  it('clamps numeric commands and rejects invalid payloads', () => {
    expect(sanitizeRemoteCommand({ type: 'SET_MASTER_OPACITY', value: 140 })).toEqual({
      type: 'SET_MASTER_OPACITY',
      value: 100,
    });
    expect(sanitizeRemoteCommand({ type: 'SET_MASTER_VOLUME', value: -20 })).toEqual({
      type: 'SET_MASTER_VOLUME',
      value: 0,
    });
    expect(sanitizeRemoteCommand({ type: 'SET_BLACKOUT', value: 'yes' })).toBeNull();
    expect(sanitizeRemoteCommand({ type: 'SET_TRANSITION_TYPE', value: 'glitch' })).toBeNull();
    expect(sanitizeRemoteCommand({ type: 'UNKNOWN_CMD' })).toBeNull();
    expect(sanitizeRemoteCommand(null)).toBeNull();
  });

  it('builds and parses remote WebSocket connection strings cleanly', () => {
    const url = buildRemoteWsUrl('192.168.1.15', 8787, '482913');
    expect(url).toBe('ws://192.168.1.15:8787/ws?token=482913');

    const parsed = parseRemoteConnectionString(url);
    expect(parsed).toEqual({
      host: '192.168.1.15',
      port: 8787,
      pin: '482913',
    });

    expect(parseRemoteConnectionString('')).toBeNull();
  });

  it('validates preview frame image data URLs strictly', () => {
    expect(isValidRemotePreviewDataUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true);
    expect(isValidRemotePreviewDataUrl('javascript:alert(1)')).toBe(false);
    expect(isValidRemotePreviewDataUrl('https://evil.example.com/a.jpg')).toBe(false);
    expect(isValidRemotePreviewDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
  });
});

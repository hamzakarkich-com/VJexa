import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { D3d11IpcQueue, classifyD3d11HealthStatus } from '../src/lib/d3d11Sync';
import {
  DEFAULT_OUTPUT_SETTINGS,
  DEFAULT_TEXT_CONFIG,
  computeModePreferHw,
  normalizeComputeMode,
  normalizeLayerEffects,
  normalizeTextConfig,
  parseProjectJson,
  safeFiniteNumber,
  sanitizeOutputSettings,
} from '../src/lib/media';

describe('remote-config metadata sync', () => {
  it('points recommendedVersion at 0.2.2 and rolling stable channel without Nightly copy', () => {
    const raw = readFileSync(resolve(process.cwd(), 'remote-config/vjexa-config.json'), 'utf8');
    const cfg = JSON.parse(raw) as {
      updatePolicy: {
        recommendedVersion: string;
        releaseNotesOverrides?: Record<string, { title: string; notes: string }>;
      };
      announcements?: Array<{ id: string; title: string; message: string; linkUrl?: string }>;
    };

    expect(cfg.updatePolicy.recommendedVersion).toBe('0.2.2');
    expect(cfg.updatePolicy.releaseNotesOverrides?.['0.2.2']?.title).toContain('0.2.2');
    expect(raw.toLowerCase()).not.toContain('nightly');

    const activeAnnouncement = cfg.announcements?.find((a) => a.id === 'vjexa-0-2-2-release');
    expect(activeAnnouncement).toBeTruthy();
    expect(activeAnnouncement?.linkUrl).toContain('/releases/tag/stable');
  });
});

describe('D3d11IpcQueue', () => {
  it('executes queued commands in strict FIFO order even when earlier IPC is slower', async () => {
    const queue = new D3d11IpcQueue();
    const log: string[] = [];

    const p1 = queue.enqueue(async () => {
      log.push('open:start');
      await new Promise((r) => setTimeout(r, 25));
      log.push('open:end');
    });
    const p2 = queue.enqueue(async () => {
      log.push('set_speed');
    });
    const p3 = queue.enqueue(async () => {
      log.push('seek');
    });

    await Promise.all([p1, p2, p3]);
    expect(log).toEqual(['open:start', 'open:end', 'set_speed', 'seek']);
  });

  it('drops stale queued commands after invalidate() while keeping enqueueForce() cleanup active', async () => {
    const queue = new D3d11IpcQueue();
    const log: string[] = [];
    const oldEpoch = queue.currentEpoch();

    const p1 = queue.enqueue(async () => {
      log.push('first');
      await new Promise((r) => setTimeout(r, 15));
      queue.invalidate();
    }, oldEpoch);
    const p2 = queue.enqueue(async () => {
      log.push('stale-command');
    }, oldEpoch);
    const p3 = queue.enqueueForce(async () => {
      log.push('force-close');
    });

    await Promise.all([p1, p2, p3]);
    expect(log).toEqual(['first', 'force-close']);
  });

  it('continues running subsequent commands after a task rejects', async () => {
    const queue = new D3d11IpcQueue();
    const log: string[] = [];

    await queue.enqueue(async () => {
      log.push('fail');
      throw new Error('ipc boom');
    });
    await queue.enqueue(async () => {
      log.push('after-fail');
    });

    expect(log).toEqual(['fail', 'after-fail']);
  });
});

describe('classifyD3d11HealthStatus', () => {
  it('distinguishes healthy, external window close, and fatal device loss', () => {
    expect(classifyD3d11HealthStatus(null)).toBe('healthy');
    expect(
      classifyD3d11HealthStatus({ swapchainActive: true, outputHwndActive: true, lastError: null })
    ).toBe('healthy');
    expect(
      classifyD3d11HealthStatus({
        swapchainActive: false,
        outputHwndActive: false,
        lastError: null,
      })
    ).toBe('closed-externally');
    expect(
      classifyD3d11HealthStatus({
        swapchainActive: false,
        outputHwndActive: true,
        lastError: 'DXGI_ERROR_DEVICE_REMOVED',
      })
    ).toBe('fatal-device-loss');
  });
});

describe('numeric and project persistence hardening', () => {
  it('falls back to defaults instead of min when given NaN or invalid strings', () => {
    expect(safeFiniteNumber('bad', 42)).toBe(42);
    expect(safeFiniteNumber('  ', 42)).toBe(42);
    expect(safeFiniteNumber(Number.NaN, 42)).toBe(42);
    expect(safeFiniteNumber(Number.POSITIVE_INFINITY, 42)).toBe(42);
    expect(safeFiniteNumber('1280', 42)).toBe(1280);

    const settings = sanitizeOutputSettings({
      width: 'bad' as unknown as number,
      height: Number.NaN,
      defaultTransitionMs: '' as unknown as number,
      maxLayers: 'nope' as unknown as number,
    });
    expect(settings.width).toBe(DEFAULT_OUTPUT_SETTINGS.width);
    expect(settings.height).toBe(DEFAULT_OUTPUT_SETTINGS.height);
    expect(settings.defaultTransitionMs).toBe(DEFAULT_OUTPUT_SETTINGS.defaultTransitionMs);
    expect(settings.maxLayers).toBe(DEFAULT_OUTPUT_SETTINGS.maxLayers);

    const fx = normalizeLayerEffects({
      brightness: 'bad' as unknown as number,
      contrast: Number.NaN,
      saturation: null as unknown as number,
      hue: 'oops' as unknown as number,
      blur: Number.NEGATIVE_INFINITY,
    });
    expect(fx.brightness).toBe(100);
    expect(fx.contrast).toBe(100);
    expect(fx.saturation).toBe(100);
    expect(fx.hue).toBe(0);
    expect(fx.blur).toBe(0);

    const text = normalizeTextConfig({
      fontSize: 'bad' as unknown as number,
      bgOpacity: Number.NaN,
    });
    expect(text.fontSize).toBe(DEFAULT_TEXT_CONFIG.fontSize);
    expect(text.bgOpacity).toBe(DEFAULT_TEXT_CONFIG.bgOpacity);
  });

  it('skips null and non-object entries in decks, clips, media, and layers safely', () => {
    const json = JSON.stringify({
      name: 'Corrupt Set',
      masterOpacity: 'bad',
      masterVolume: null,
      fadeMs: 'oops',
      decks: [
        null,
        'invalid',
        {
          id: 'd1',
          name: 'Deck A',
          clips: [
            null,
            42,
            {
              id: 'c1',
              path: 'C:\\clips\\intro.mp4',
              name: 'Intro',
              mediaType: 'video',
              volume: 'bad',
              opacity: 'bad',
            },
          ],
        },
      ],
      media: [null, 'bad', { id: 'm1', path: 'C:\\clips\\intro.mp4', name: 'Intro' }],
      layers: [
        null,
        {
          id: 'l1',
          path: 'C:\\clips\\track.mp3',
          mediaType: 'invalid-type',
          opacity: 'bad',
          volume: 'bad',
          zIndex: 'bad',
        },
      ],
    });

    const parsed = parseProjectJson(json);
    expect(parsed.masterOpacity).toBe(100);
    expect(parsed.masterVolume).toBe(100);
    expect(parsed.fadeMs).toBe(DEFAULT_OUTPUT_SETTINGS.defaultTransitionMs);
    expect(parsed.decks).toHaveLength(1);
    expect(parsed.decks[0].clips).toHaveLength(1);
    expect(parsed.decks[0].clips[0].volume).toBe(100);
    expect(parsed.decks[0].clips[0].opacity).toBe(100);
    expect(parsed.media).toHaveLength(1);
    expect(parsed.layers).toHaveLength(1);
    expect(parsed.layers[0].mediaType).toBe('audio');
    expect(parsed.layers[0].opacity).toBe(100);
    expect(parsed.layers[0].volume).toBe(100);
    expect(parsed.layers[0].zIndex).toBe(0);
    expect(parsed.layers[0].visualizerConfig).toBeTruthy();
  });

  it('normalizes computeMode and preferHw mapping accurately', () => {
    expect(normalizeComputeMode('gpu')).toBe('gpu');
    expect(normalizeComputeMode('cpu')).toBe('cpu');
    expect(normalizeComputeMode('auto')).toBe('auto');
    expect(normalizeComputeMode('weird')).toBe('auto');
    expect(computeModePreferHw('auto')).toBe(true);
    expect(computeModePreferHw('gpu')).toBe(true);
    expect(computeModePreferHw('cpu')).toBe(false);
  });
});

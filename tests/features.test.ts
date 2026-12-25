import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_AUDIO_MOD,
  DEFAULT_LAYER_EFFECTS,
  DEFAULT_TEXT_CONFIG,
  buildCanvasFilter,
  computeAudioModulatedParams,
  hasActiveAudioMod,
  hasActiveColorEffects,
  hasActiveEffects,
  hasActiveTransform,
  loadAutosave,
  normalizeAudioMod,
  normalizeColorTag,
  normalizeLayerEffects,
  normalizeSpeed,
  normalizeTextConfig,
  normalizeTransitionType,
  parseProjectJson,
  serializeProject,
} from '../src/lib/media';
import { AudioReactiveEngine, TapBpmTracker } from '../src/lib/audioReactive';
import { loadMidiMappings } from '../src/lib/midi';
import {
  DEFAULT_MAX_ZIP_BYTES,
  ZIP_WARN_TOTAL_BYTES,
  crc32,
  createZipBlob,
  estimateZipArchiveSize,
  preflightZipExport,
  sanitizeArchiveFilename,
} from '../src/lib/zipExport';
import { OutputTransitionController } from '../src/lib/outputController';
import { PlaybackEngine } from '../src/engine/PlaybackEngine';

describe('effects, transitions, tags, and speed helpers', () => {
  it('normalizes speed within safe bounds', () => {
    expect(normalizeSpeed(undefined)).toBe(1);
    expect(normalizeSpeed(Number.NaN)).toBe(1);
    expect(normalizeSpeed(0.1)).toBe(0.25);
    expect(normalizeSpeed(4)).toBe(2);
    expect(normalizeSpeed(1.5)).toBe(1.5);
  });

  it('normalizes transition types and color tags', () => {
    expect(normalizeTransitionType('wipe')).toBe('wipe');
    expect(normalizeTransitionType('dip-to-black')).toBe('dip-to-black');
    expect(normalizeTransitionType('additive')).toBe('additive');
    expect(normalizeTransitionType('invalid')).toBe('crossfade');

    expect(normalizeColorTag('cyan')).toBe('cyan');
    expect(normalizeColorTag('rose')).toBe('rose');
    expect(normalizeColorTag('unknown')).toBe('none');
  });

  it('normalizes layer effects and builds CSS/canvas filter strings', () => {
    const clean = normalizeLayerEffects(undefined);
    expect(clean).toEqual(DEFAULT_LAYER_EFFECTS);
    expect(hasActiveEffects(clean)).toBe(false);
    expect(buildCanvasFilter(clean, 0)).toBe('none');

    const fx = normalizeLayerEffects({
      brightness: 300,
      contrast: 120,
      saturation: 0,
      hue: 90,
      blur: 40,
      invert: true,
      mirror: true,
    });
    expect(fx.brightness).toBe(200);
    expect(fx.blur).toBe(20);
    expect(hasActiveEffects(fx)).toBe(true);

    const filter = buildCanvasFilter(fx, 0.5);
    expect(filter).toContain('brightness(');
    expect(filter).toContain('contrast(120%)');
    expect(filter).toContain('saturate(0%)');
    expect(filter).toContain('hue-rotate(90deg)');
    expect(filter).toContain('blur(20px)');
    expect(filter).toContain('invert(100%)');
  });

  it('normalizes, clamps, and detects transform and extended effect fields safely', () => {
    expect(hasActiveTransform(DEFAULT_LAYER_EFFECTS)).toBe(false);
    expect(hasActiveColorEffects(DEFAULT_LAYER_EFFECTS)).toBe(false);

    const sanitized = normalizeLayerEffects({
      offsetX: Number.NaN,
      offsetY: Number.POSITIVE_INFINITY,
      scaleX: 99,
      scaleY: 0.001,
      rotationDeg: -720,
      hueShiftDeg: 360,
      vignette: 250,
      rgbSplit: -25,
    });
    expect(sanitized.offsetX).toBe(0);
    expect(sanitized.offsetY).toBe(0);
    expect(sanitized.scaleX).toBe(4);
    expect(sanitized.scaleY).toBe(0.1);
    expect(sanitized.rotationDeg).toBe(-360);
    expect(sanitized.hueShiftDeg).toBe(180);
    expect(sanitized.vignette).toBe(100);
    expect(sanitized.rgbSplit).toBe(0);

    expect(hasActiveTransform({ offsetX: 10 })).toBe(true);
    expect(hasActiveColorEffects({ offsetX: 10 })).toBe(false);
    expect(hasActiveEffects({ offsetX: 10 })).toBe(true);

    expect(hasActiveColorEffects({ hueShiftDeg: -45 })).toBe(true);
    expect(hasActiveTransform({ hueShiftDeg: -45 })).toBe(false);
    expect(hasActiveColorEffects({ vignette: 40 })).toBe(true);
    expect(hasActiveColorEffects({ rgbSplit: 25 })).toBe(true);
    expect(hasActiveEffects({ rgbSplit: 25 })).toBe(true);

    expect(buildCanvasFilter({ hue: 30, hueShiftDeg: -10 }, 0)).toBe('hue-rotate(20deg)');
  });

  it('parses legacy ProjectData v2 effects with no-op defaults and round-trips new fields', () => {
    const legacyJson = JSON.stringify({
      version: 2,
      name: 'Legacy Set',
      decks: [
        {
          id: 'd1',
          name: 'Deck 1',
          clips: [
            {
              id: 'c1',
              assetId: 'a1',
              path: 'C:\\media\\clip.mp4',
              name: 'Clip',
              mediaType: 'video',
              effects: {
                brightness: 110,
                contrast: 95,
                saturation: 100,
                hue: 15,
                blur: 0,
                invert: false,
                mirror: true,
              },
            },
          ],
        },
      ],
      layers: [],
    });

    const parsed = parseProjectJson(legacyJson);
    expect(parsed.decks[0].clips[0].effects).toEqual({
      brightness: 110,
      contrast: 95,
      saturation: 100,
      hue: 15,
      blur: 0,
      invert: false,
      mirror: true,
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      hueShiftDeg: 0,
      vignette: 0,
      rgbSplit: 0,
    });

    const updatedFx = normalizeLayerEffects({
      ...parsed.decks[0].clips[0].effects,
      offsetX: -12.5,
      offsetY: 20,
      scaleX: 1.5,
      scaleY: 0.8,
      rotationDeg: 45,
      hueShiftDeg: -60,
      vignette: 35,
      rgbSplit: 18,
    });
    const roundTripped = parseProjectJson(
      JSON.stringify(
        serializeProject(
          'RoundTrip',
          parsed.media,
          [
            {
              ...parsed.decks[0],
              clips: [{ ...parsed.decks[0].clips[0], effects: updatedFx }],
            },
          ],
          [],
          false,
          100,
          100,
          false,
          300,
          parsed.settings
        )
      )
    );
    expect(roundTripped.decks[0].clips[0].effects).toEqual(updatedFx);
  });

  it('computes audio-reactive modulation safely and round-trips through ProjectData v2', () => {
    const base = {
      opacity: 80,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 10,
      hueShiftDeg: 0,
      rgbSplit: 0,
    };

    expect(hasActiveAudioMod(undefined)).toBe(false);
    expect(hasActiveAudioMod(DEFAULT_AUDIO_MOD)).toBe(false);
    expect(computeAudioModulatedParams(base, DEFAULT_AUDIO_MOD, { bass: 1 })).toEqual(base);
    expect(
      computeAudioModulatedParams(base, { enabled: true, source: 'bass', scaleAmount: 1 }, null)
    ).toEqual(base);

    const nanFrame = { bass: Number.NaN, mid: Number.POSITIVE_INFINITY, high: -5 };
    expect(
      computeAudioModulatedParams(
        base,
        { enabled: true, source: 'bass', opacityAmount: 0.5, scaleAmount: 1 },
        nanFrame
      )
    ).toEqual(base);

    // Bass, mid, high, energy, and beat sources
    const frame = { bass: 0.8, mid: 0.5, high: 0.2, energy: 0.6, beat: 1.0 };
    const modBass = computeAudioModulatedParams(
      base,
      {
        enabled: true,
        source: 'bass',
        opacityAmount: 0.5,
        scaleAmount: 1,
        rotationDegAmount: 30,
        hueShiftDegAmount: 90,
        rgbSplitAmount: 0.5,
      },
      frame
    );
    expect(modBass.opacity).toBeCloseTo(80 * (1 - 0.5 * 0.2), 4);
    expect(modBass.scaleX).toBeCloseTo(1.4, 4);
    expect(modBass.rotationDeg).toBeCloseTo(34, 4);
    expect(modBass.hueShiftDeg).toBeCloseTo(72, 4);
    expect(modBass.rgbSplit).toBeCloseTo(40, 4);

    expect(
      computeAudioModulatedParams(
        base,
        { enabled: true, source: 'mid', rotationDegAmount: 40 },
        frame
      ).rotationDeg
    ).toBeCloseTo(30, 4);
    expect(
      computeAudioModulatedParams(
        base,
        { enabled: true, source: 'high', hueShiftDegAmount: 100 },
        frame
      ).hueShiftDeg
    ).toBeCloseTo(20, 4);
    expect(
      computeAudioModulatedParams(
        base,
        { enabled: true, source: 'energy', scaleAmount: 1 },
        frame
      ).scaleX
    ).toBeCloseTo(1.3, 4);
    expect(
      computeAudioModulatedParams(
        base,
        { enabled: true, source: 'beat', rgbSplitAmount: 1 },
        frame
      ).rgbSplit
    ).toBe(100);

    // Bounds clamping
    const clampedMod = normalizeAudioMod({
      enabled: true,
      source: 'bass',
      opacityAmount: 99,
      scaleAmount: -5,
      rotationDegAmount: 999,
      hueShiftDegAmount: -999,
      rgbSplitAmount: 5,
    });
    expect(clampedMod).toEqual({
      enabled: true,
      source: 'bass',
      opacityAmount: 1,
      scaleAmount: 0,
      rotationDegAmount: 90,
      hueShiftDegAmount: -180,
      rgbSplitAmount: 1,
    });

    const parsed = parseProjectJson(
      JSON.stringify(
        serializeProject(
          'AudioModTest',
          [{ id: 'm1', name: 'A.mp4', path: '/a.mp4', folder: '/', mediaType: 'video', url: '', sizeBytes: 1, width: 1920, height: 1080, durationSec: 5 }],
          [
            {
              id: 'd1',
              name: 'Deck 1',
              clips: [
                {
                  id: 'c1',
                  assetId: 'm1',
                  name: 'A',
                  path: '/a.mp4',
                  mediaType: 'video',
                  durationSec: 5,
                  opacity: 100,
                  volume: 100,
                  blendMode: 'normal',
                  loop: true,
                  mute: false,
                  audioMod: clampedMod,
                },
              ],
            },
          ],
          [],
          false,
          100,
          100,
          false,
          0
        )
      )
    );
    expect(parsed.decks[0].clips[0].audioMod).toEqual(clampedMod);
  });

  it('normalizes text overlay configuration safely', () => {
    const def = normalizeTextConfig(undefined);
    expect(def).toEqual(DEFAULT_TEXT_CONFIG);

    const custom = normalizeTextConfig({
      text: 'LIVE SET',
      fontSize: 999,
      bgOpacity: 150,
      align: 'left',
      position: 'top',
    });
    expect(custom.text).toBe('LIVE SET');
    expect(custom.fontSize).toBe(220);
    expect(custom.bgOpacity).toBe(100);
    expect(custom.align).toBe('left');
    expect(custom.position).toBe('top');
  });
});

describe('TapBpmTracker', () => {
  it('computes accurate BPM and resets after long gaps', () => {
    const tracker = new TapBpmTracker();
    expect(tracker.tap(0)).toBe(0);
    expect(tracker.tap(500)).toBe(120);
    expect(tracker.tap(1000)).toBe(120);
    expect(tracker.tap(1500)).toBe(120);

    // Gap > 2600ms resets sequence cleanly
    expect(tracker.tap(5000)).toBe(0);
    expect(tracker.tap(5600)).toBe(100);

    tracker.reset();
    expect(tracker.getBpm()).toBe(0);
  });

  it('ignores out-of-range rapid double taps', () => {
    const tracker = new TapBpmTracker();
    tracker.tap(0);
    expect(tracker.tap(50)).toBe(0); // < 200ms ignored
    expect(tracker.tap(650)).toBe(100); // 650 - 50 = 600ms => 100 BPM
  });
});

describe('zipExport', () => {
  it('computes standard IEEE CRC32', () => {
    const data = new TextEncoder().encode('123456789');
    expect(crc32(data)).toBe(0xcbf43926);
  });

  it('sanitizes archive filenames across OSes', () => {
    expect(sanitizeArchiveFilename('live:show/2026*?.mp4')).toBe('live_show_2026__.mp4');
    expect(sanitizeArchiveFilename('')).toBe('file');
  });

  it('produces valid ZIP binary headers (local, central directory, EOCD)', async () => {
    const enc = new TextEncoder();
    const blob = createZipBlob([
      { name: 'show.json', data: enc.encode('{"version":2}') },
      { name: 'media/note.txt', data: enc.encode('hello vjexa') },
    ]);
    expect(blob.type).toBe('application/zip');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);

    // Local file header signature at byte 0
    expect(view.getUint32(0, true)).toBe(0x04034b50);

    // End of central directory signature at last 22 bytes
    const eocdOffset = bytes.length - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
    expect(view.getUint16(eocdOffset + 10, true)).toBe(2); // 2 entries total

    // Central directory signature at recorded offset
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    expect(view.getUint32(cdOffset, true)).toBe(0x02014b50);
  });
});

describe('PlaybackEngine studio features', () => {
  let engine: PlaybackEngine;
  let host: HTMLDivElement;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    engine = new PlaybackEngine();
    engine.setHostContainer(host);
    engine.setFadeMs(0);
  });

  it('adds text overlays, tracks flash/transition/audioPulse, and exposes them in snapshot', () => {
    engine.setTransitionType('wipe');
    engine.setFlash(true);
    engine.setAudioPulse(0.6);

    const textLayer = engine.addTextLayer('Lower Third', {
      text: 'DJ NIGHT',
      fontSize: 64,
      position: 'bottom',
    });
    expect(textLayer.name).toBe('Lower Third');
    expect(textLayer.mediaType).toBe('text');
    expect(textLayer.textConfig?.text).toBe('DJ NIGHT');

    engine.updateLayer(textLayer.id, {
      speed: 1.5,
      effects: { ...DEFAULT_LAYER_EFFECTS, contrast: 135, mirror: true },
    });

    const snap = engine.getSnapshot();
    expect(snap.transitionType).toBe('wipe');
    expect(snap.flashActive).toBe(true);
    expect(snap.audioPulse).toBeCloseTo(0.6, 3);
    expect(snap.layers).toHaveLength(1);
    expect(snap.layers[0].mediaType).toBe('text');
    expect(snap.layers[0].speed).toBe(1.5);
    expect(snap.layers[0].effects?.contrast).toBe(135);
    expect(snap.layers[0].effects?.mirror).toBe(true);
    expect(snap.layers[0].textConfig?.text).toBe('DJ NIGHT');
    expect(engine.hasActiveMotion()).toBe(true);

    engine.dispose();
    host.remove();
  });
});

describe('audit regression tests', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('filters corrupt entries from stored MIDI mappings', () => {
    localStorage.setItem(
      'vjexa_midi_mappings_v1',
      JSON.stringify([
        { id: 'ok-1', target: 'blackout', label: 'Toggle Blackout', type: 'note', channel: 1, number: 36 },
        { id: 'ok-2', target: 'clip:1', label: 'Trigger Clip 1', type: 'note', channel: 10, number: 60 },
        { id: '', target: 'blackout', label: 'Missing ID', type: 'note', channel: 1, number: 36 },
        { id: 'bad-ch', target: 'blackout', label: 'Bad Channel', type: 'note', channel: 17, number: 36 },
        { id: 'bad-num', target: 'blackout', label: 'Bad Number', type: 'cc', channel: 1, number: 200 },
        { id: 'bad-target', target: 'exec:shell', label: 'Bad Target', type: 'note', channel: 1, number: 1 },
        null,
        'corrupt',
      ])
    );

    const loaded = loadMidiMappings();
    expect(loaded).toHaveLength(2);
    expect(loaded.map((m) => m.id)).toEqual(['ok-1', 'ok-2']);
  });

  it('rejects malformed autosave metadata and filters null layers in parseProjectJson', () => {
    localStorage.setItem(
      'vjexa_autosave_v1',
      JSON.stringify({
        savedAt: 12345,
        projectName: ['invalid'],
        data: { version: 2, decks: [], media: [] },
      })
    );
    expect(loadAutosave()).toBeNull();

    const parsed = parseProjectJson(
      JSON.stringify({
        version: 2,
        name: 'Safe Show.json',
        media: [],
        decks: [{ id: 'd1', name: 'Deck 1', clips: [] }],
        layers: [null, 'bad', { id: 'l1', volume: 250, opacity: -10, blendMode: 'weird' }],
      })
    );
    expect(parsed.layers).toHaveLength(1);
    expect(parsed.layers[0].volume).toBe(100);
    expect(parsed.layers[0].opacity).toBe(0);
    expect(parsed.layers[0].blendMode).toBe('normal');
  });

  it('rejects ZIP archives exceeding the 65535 entry count limit', () => {
    const empty = new Uint8Array(0);
    const tooMany = Array.from({ length: 65536 }, (_, i) => ({
      name: `f${i}`,
      data: empty,
    }));
    expect(() => createZipBlob(tooMany)).toThrow(RangeError);
  });

  it('stops microphone tracks if AudioReactiveEngine.stop() is called during start()', async () => {
    const stopSpy = () => {
      stopped = true;
    };
    let stopped = false;
    let resolveMedia: ((stream: MediaStream) => void) | null = null;
    const origMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () =>
          new Promise<MediaStream>((resolve) => {
            resolveMedia = resolve;
          }),
      },
    });

    try {
      const audio = new AudioReactiveEngine();
      const pending = audio.start();
      audio.stop();
      resolveMedia!({
        getTracks: () => [{ stop: stopSpy }],
      } as unknown as MediaStream);
      await pending;
      expect(stopped).toBe(true);
      expect(audio.isRunning()).toBe(false);
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices,
      });
    }
  });
});

describe('ZIP export preflight and safety limits', () => {
  it('estimates exact STORE-mode ZIP32 archive byte size', () => {
    const data = new Uint8Array([1, 2, 3, 4, 5]);
    const estimate = estimateZipArchiveSize([{ name: 'media/a.bin', sizeBytes: data.byteLength }]);
    const blob = createZipBlob([{ name: 'media/a.bin', data }]);
    expect(estimate.payloadBytes).toBe(5);
    expect(estimate.estimatedTotalBytes).toBe(blob.size);
  });

  it('warns on large bundles and unknown sizes while blocking over-limit archives', () => {
    const ok = preflightZipExport([{ name: 'a.mp4', sizeBytes: 1024 }]);
    expect(ok.ok).toBe(true);
    expect(ok.warning).toBeUndefined();

    const warnLarge = preflightZipExport([
      { name: 'big.mp4', sizeBytes: ZIP_WARN_TOTAL_BYTES + 1024 },
    ]);
    expect(warnLarge.ok).toBe(true);
    expect(warnLarge.warning).toMatch(/Large bundle/i);

    const warnUnknown = preflightZipExport([{ name: 'mystery.mp4' }]);
    expect(warnUnknown.ok).toBe(true);
    expect(warnUnknown.unknownSizeCount).toBe(1);
    expect(warnUnknown.warning).toMatch(/unknown size/i);

    const overCap = preflightZipExport([
      { name: 'huge.mp4', sizeBytes: DEFAULT_MAX_ZIP_BYTES + 1024 },
    ]);
    expect(overCap.ok).toBe(false);
    expect(overCap.error).toMatch(/safety limit/i);

    const overZip32 = preflightZipExport(
      [{ name: 'massive.mp4', sizeBytes: 0xffffffff + 1 }],
      { maxBytes: 0xffffffff }
    );
    expect(overZip32.ok).toBe(false);
    expect(overZip32.error).toMatch(/4 GiB ZIP32/i);

    const tooMany = preflightZipExport(
      Array.from({ length: 65534 }, (_, i) => ({ name: `c${i}.png`, sizeBytes: 1 }))
    );
    expect(tooMany.ok).toBe(false);
    expect(tooMany.error).toMatch(/entry count/i);
  });

  it('enforces configurable maxBytes inside createZipBlob', () => {
    const payload = new Uint8Array(2048);
    expect(() => createZipBlob([{ name: 'clip.bin', data: payload }], { maxBytes: 1024 })).toThrow(
      RangeError
    );
  });
});

describe('OutputTransitionController', () => {
  it('coalesces duplicate open clicks and never drops a close requested mid-open', async () => {
    const ctrl = new OutputTransitionController();
    const log: string[] = [];
    let isOpen = false;
    let resolveOpen: ((v: boolean) => void) | null = null;

    const handlers = {
      open: () => {
        log.push('open:start');
        return new Promise<boolean>((resolve) => {
          resolveOpen = (ok) => {
            if (ok) isOpen = true;
            log.push('open:end');
            resolve(ok);
          };
        });
      },
      close: async () => {
        log.push('close');
        isOpen = false;
        return true;
      },
      isCurrentlyOpen: () => isOpen,
    };

    const first = ctrl.request('open', handlers);
    expect(ctrl.isBusy()).toBe(true);

    // Duplicate open should not trigger a second open call
    await ctrl.request('open', handlers);
    expect(ctrl.getPendingAction()).toBe('open');

    // Close requested while open is still running must overwrite pending and execute after open finishes
    await ctrl.request('close', handlers);
    expect(ctrl.getPendingAction()).toBe('close');

    resolveOpen!(true);
    await first;

    expect(log).toEqual(['open:start', 'open:end', 'close']);
    expect(isOpen).toBe(false);
    expect(ctrl.isBusy()).toBe(false);
    expect(ctrl.getPendingAction()).toBeNull();
  });

  it('ignores redundant duplicate open once the first open succeeds', async () => {
    const ctrl = new OutputTransitionController();
    let openCalls = 0;
    let isOpen = false;
    let resolveOpen: ((v: boolean) => void) | null = null;

    const handlers = {
      open: () => {
        openCalls += 1;
        return new Promise<boolean>((resolve) => {
          resolveOpen = (ok) => {
            if (ok) isOpen = true;
            resolve(ok);
          };
        });
      },
      close: async () => {
        isOpen = false;
        return true;
      },
      isCurrentlyOpen: () => isOpen,
    };

    const first = ctrl.request('open', handlers);
    await ctrl.request('open', handlers);
    resolveOpen!(true);
    await first;

    expect(openCalls).toBe(1);
    expect(isOpen).toBe(true);
  });

  it('clears pending action on external OUTPUT_CLOSED and allows retry after error', async () => {
    const ctrl = new OutputTransitionController();
    let attempts = 0;
    let isOpen = false;
    let resolveOpen: ((v: boolean) => void) | null = null;

    const handlers = {
      open: () => {
        attempts += 1;
        if (attempts === 1) {
          return new Promise<boolean>((resolve) => {
            resolveOpen = resolve;
          });
        }
        isOpen = true;
        return Promise.resolve(true);
      },
      close: async () => {
        isOpen = false;
        return true;
      },
      isCurrentlyOpen: () => isOpen,
    };

    const failed = ctrl.request('open', handlers);
    await ctrl.request('close', handlers);
    // External destruction happens mid-transition
    ctrl.clearPending();
    resolveOpen!(false);
    await failed;

    expect(ctrl.isBusy()).toBe(false);
    expect(isOpen).toBe(false);

    // Retry succeeds cleanly
    await ctrl.request('open', handlers);
    expect(attempts).toBe(2);
    expect(isOpen).toBe(true);
  });
});

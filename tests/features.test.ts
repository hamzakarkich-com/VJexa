import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYER_EFFECTS,
  DEFAULT_TEXT_CONFIG,
  buildCanvasFilter,
  hasActiveEffects,
  loadAutosave,
  normalizeColorTag,
  normalizeLayerEffects,
  normalizeSpeed,
  normalizeTextConfig,
  normalizeTransitionType,
  parseProjectJson,
} from '../src/lib/media';
import { AudioReactiveEngine, TapBpmTracker } from '../src/lib/audioReactive';
import { loadMidiMappings } from '../src/lib/midi';
import { crc32, createZipBlob, sanitizeArchiveFilename } from '../src/lib/zipExport';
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

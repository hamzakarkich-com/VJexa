import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  ACCEPT_MEDIA_ATTR,
  AUDIO_EXTS,
  DEFAULT_OUTPUT_SETTINGS,
  DEFAULT_PERMISSIONS,
  DEFAULT_VISUALIZER_CONFIG,
  assetToClip,
  detectMediaType,
  normalizePermissions,
  normalizeVisualizerConfig,
  parseProjectJson,
  sanitizeOutputSettings,
  serializeProject,
} from '../src/lib/media';
import {
  AudioReactiveEngine,
  VISUALIZER_SYNC_BINS,
  buildAudioInputConstraintsList,
  buildVisualizerSyncFrame,
  classifyAudioInputLabel,
  computeFrequencyBands,
  downsampleByteArray,
  getAudioInputKindTag,
  listAudioInputDevices,
} from '../src/lib/audioReactive';
import {
  computeVisualizerFrameSignature,
  drawAudioVisualizer,
} from '../src/lib/visualizerRenderer';
import {
  evaluateStoredPermission,
  resolvePermissionAction,
} from '../src/components/PermissionDialog';
import {
  hasVisibleAudioLayer,
  isStaticScene,
  computeSceneVisualSignature,
} from '../src/lib/imageOutput';
import type { SceneSyncMessage, VisualizerConfig } from '../src/types';

function makeMockCanvasCtx() {
  const calls: string[] = [];
  const gradient = { addColorStop: vi.fn() };
  const ctx = {
    save: vi.fn(() => calls.push('save')),
    restore: vi.fn(() => calls.push('restore')),
    beginPath: vi.fn(() => calls.push('beginPath')),
    moveTo: vi.fn(() => calls.push('moveTo')),
    lineTo: vi.fn(() => calls.push('lineTo')),
    closePath: vi.fn(() => calls.push('closePath')),
    stroke: vi.fn(() => calls.push('stroke')),
    fill: vi.fn(() => calls.push('fill')),
    arc: vi.fn(() => calls.push('arc')),
    fillRect: vi.fn(() => calls.push('fillRect')),
    roundRect: vi.fn(() => calls.push('roundRect')),
    createLinearGradient: vi.fn(() => gradient),
    shadowBlur: 0,
    shadowColor: '',
    strokeStyle: '' as string | CanvasGradient,
    fillStyle: '' as string | CanvasGradient,
    lineWidth: 1,
    lineCap: 'butt' as CanvasLineCap,
    lineJoin: 'miter' as CanvasLineJoin,
    globalAlpha: 1,
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, raw: ctx, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('audio media classification & project persistence', () => {
  it('recognizes all supported audio extensions case-insensitively', () => {
    expect([...AUDIO_EXTS]).toEqual(['.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac']);
    expect(ACCEPT_MEDIA_ATTR).toContain('audio/*');

    for (const file of [
      'track.mp3',
      'LOOP.WAV',
      'master.FLAC',
      'intro.ogg',
      'beat.M4A',
      'stems.aac',
      'C:\\Music\\set\\opener.Mp3',
    ]) {
      expect(detectMediaType(file)).toBe('audio');
    }

    expect(detectMediaType('visual.mp4')).toBe('video');
    expect(detectMediaType('logo.png')).toBe('image');
    expect(detectMediaType('notes.txt')).toBeNull();
  });

  it('creates audio clips with volume 100 and clip-synced visualizerConfig', () => {
    const clip = assetToClip({
      id: 'a1',
      path: 'C:\\Music\\drop.mp3',
      name: 'drop',
      folder: 'Music',
      mediaType: 'audio',
      extension: '.mp3',
      duration: '03:12',
      durationSec: 192,
      available: true,
      fav: false,
    });
    expect(clip.mediaType).toBe('audio');
    expect(clip.volume).toBe(100);
    expect(clip.visualizerConfig?.source).toBe('clip');
  });

  it('loads legacy v2 projects without audio or permissions cleanly', () => {
    const legacyJson = JSON.stringify({
      version: 2,
      name: 'Legacy Set',
      savedAt: '2025-01-01T00:00:00.000Z',
      settings: {
        width: 1920,
        height: 1080,
        fitMode: 'contain',
        defaultTransitionMs: 600,
        maxLayers: 6,
      },
      media: [
        {
          id: 'm1',
          path: '/clips/bg.mp4',
          name: 'bg',
          folder: 'clips',
          mediaType: 'video',
          extension: '.mp4',
          duration: '00:10',
          durationSec: 10,
          fav: false,
        },
      ],
      decks: [
        {
          id: 'd1',
          name: 'Deck 1',
          clips: [
            {
              id: 'c1',
              mediaId: 'm1',
              path: '/clips/bg.mp4',
              name: 'bg',
              mediaType: 'video',
              duration: '00:10',
              durationSec: 10,
              opacity: 100,
              volume: 50,
              mute: false,
              loop: true,
            },
          ],
        },
      ],
      layers: [],
    });

    const parsed = parseProjectJson(legacyJson);
    expect(parsed.media).toHaveLength(1);
    expect(parsed.media[0].mediaType).toBe('video');
    expect(parsed.settings.permissions).toEqual(DEFAULT_PERMISSIONS);
  });

  it('round-trips audio assets, visualizerConfig, and permissions in ProjectData v2', () => {
    const viz: VisualizerConfig = {
      mode: 'circle',
      source: 'clip',
      primaryColor: '#12abef',
      secondaryColor: '#ff0088',
      sensitivity: 1.75,
      smoothing: 0.65,
      thickness: 5,
      glow: false,
    };

    const project = serializeProject(
      'Audio Show',
      [
        {
          id: 'm-audio',
          path: '/music/set.flac',
          name: 'set',
          folder: 'music',
          mediaType: 'audio',
          extension: '.flac',
          duration: '04:00',
          durationSec: 240,
          hasAudio: true,
          available: true,
          fav: true,
        },
      ],
      [
        {
          id: 'd1',
          name: 'Main',
          clips: [
            {
              id: 'c-audio',
              mediaId: 'm-audio',
              path: '/music/set.flac',
              name: 'set',
              mediaType: 'audio',
              duration: '04:00',
              durationSec: 240,
              opacity: 90,
              blendMode: 'screen',
              volume: 85,
              mute: false,
              loop: true,
              visualizerConfig: viz,
            },
          ],
        },
      ],
      [
        {
          id: 'l-audio',
          clipId: 'c-audio',
          path: '/music/set.flac',
          name: 'set',
          mediaType: 'audio',
          sourceUrl: 'blob:audio',
          opacity: 90,
          blendMode: 'screen',
          volume: 85,
          mute: false,
          loop: true,
          enabled: true,
          zIndex: 1,
          playing: true,
          ended: false,
          positionMs: 5000,
          durationMs: 240000,
          fadeFactor: 1,
          fadingOut: false,
          visualizerConfig: viz,
        },
      ],
      true,
      100,
      90,
      false,
      400,
      {
        ...DEFAULT_OUTPUT_SETTINGS,
        permissions: { mic: 'allow', camera: 'deny', midi: 'allow' },
      }
    );

    const parsed = parseProjectJson(JSON.stringify(project));
    expect(parsed.media[0].mediaType).toBe('audio');
    expect(parsed.media[0].hasAudio).toBe(true);
    expect(parsed.decks[0].clips[0].volume).toBe(85);
    expect(parsed.decks[0].clips[0].visualizerConfig).toEqual({
      ...viz,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
    });
    expect(parsed.layers?.[0].mediaType).toBe('audio');
    expect(parsed.layers?.[0].visualizerConfig).toEqual({
      ...viz,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
    });
    expect(parsed.settings.permissions).toEqual({ mic: 'allow', camera: 'deny', midi: 'allow' });
  });
});

describe('visualizer config & Canvas2D renderer', () => {
  it('clamps out-of-range values and falls back on invalid colors/modes', () => {
    const normalized = normalizeVisualizerConfig({
      mode: 'unknown' as VisualizerConfig['mode'],
      source: 'invalid' as VisualizerConfig['source'],
      primaryColor: 'not-a-color',
      secondaryColor: '#xyz',
      sensitivity: 99,
      smoothing: -5,
      thickness: 42,
      glow: true,
    });
    expect(normalized.mode).toBe(DEFAULT_VISUALIZER_CONFIG.mode);
    expect(normalized.source).toBe(DEFAULT_VISUALIZER_CONFIG.source);
    expect(normalized.primaryColor).toBe(DEFAULT_VISUALIZER_CONFIG.primaryColor);
    expect(normalized.secondaryColor).toBe(DEFAULT_VISUALIZER_CONFIG.secondaryColor);
    expect(normalized.sensitivity).toBe(3.0);
    expect(normalized.smoothing).toBe(0.1);
    expect(normalized.thickness).toBe(8);
    expect(normalized.glow).toBe(true);

    const low = normalizeVisualizerConfig({ sensitivity: 0.01, smoothing: 2, thickness: 0 });
    expect(low.sensitivity).toBe(0.2);
    expect(low.smoothing).toBe(0.95);
    expect(low.thickness).toBe(1);
  });

  it('renders all 4 visualizer modes safely on silent/empty data and resets shadowBlur', () => {
    const modes: VisualizerConfig['mode'][] = ['waveform', 'bars', 'circle', 'mirror-bars'];
    for (const mode of modes) {
      const { ctx, raw } = makeMockCanvasCtx();
      expect(() =>
        drawAudioVisualizer(
          ctx,
          1280,
          720,
          { ...DEFAULT_VISUALIZER_CONFIG, mode, glow: true },
          null
        )
      ).not.toThrow();
      expect(raw.shadowBlur).toBe(0);
      expect(raw.save).toHaveBeenCalledTimes(1);
      expect(raw.restore).toHaveBeenCalledTimes(1);
    }

    // Also test with populated data
    const bins = Array.from({ length: 32 }, (_, i) => (i * 8) % 256);
    const wave = Array.from({ length: 32 }, (_, i) => 128 + Math.round(Math.sin(i) * 80));
    for (const mode of modes) {
      const { ctx, raw } = makeMockCanvasCtx();
      drawAudioVisualizer(
        ctx,
        640,
        360,
        { ...DEFAULT_VISUALIZER_CONFIG, mode, glow: true },
        { bins, wave, bass: 0.8, mid: 0.5, high: 0.3 }
      );
      expect(raw.shadowBlur).toBe(0);
    }
  });
});

describe('audio analysis utilities & mic feedback safety', () => {
  it('computes bass/mid/high bands and downsamples byte arrays cleanly', () => {
    const freq = new Uint8Array(100);
    freq.fill(255, 0, 12); // bass = 1
    freq.fill(128, 12, 48); // mid ≈ 0.502
    freq.fill(0, 48, 100); // high = 0
    const bands = computeFrequencyBands(freq);
    expect(bands.bass).toBeCloseTo(1, 2);
    expect(bands.mid).toBeCloseTo(128 / 255, 2);
    expect(bands.high).toBe(0);

    const ds = downsampleByteArray(freq, VISUALIZER_SYNC_BINS, 0);
    expect(ds).toHaveLength(VISUALIZER_SYNC_BINS);
    expect(ds[0]).toBe(255);
    expect(ds[ds.length - 1]).toBe(0);

    const emptyDs = downsampleByteArray([], 16, 128);
    expect(emptyDs).toEqual(new Array(16).fill(128));

    const frame = buildVisualizerSyncFrame({
      bins: freq,
      waveform: new Uint8Array(256).fill(128),
      bass: bands.bass,
      mid: bands.mid,
      high: bands.high,
      energy: 0.7,
    });
    expect(frame.bins).toHaveLength(VISUALIZER_SYNC_BINS);
    expect(frame.wave).toHaveLength(VISUALIZER_SYNC_BINS);
    expect(frame.wave.every((v) => v === 128)).toBe(true);
  });

  it('never connects microphone AudioReactiveEngine to ctx.destination', async () => {
    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    const analyserConnect = vi.fn();
    const sourceConnect = vi.fn();
    const fakeDestination = { __isDestination: true };
    const fakeAnalyser = {
      fftSize: 256,
      frequencyBinCount: 128,
      smoothingTimeConstant: 0.72,
      connect: analyserConnect,
      disconnect: vi.fn(),
      getByteFrequencyData: vi.fn((arr: Uint8Array) => arr.fill(64)),
      getByteTimeDomainData: vi.fn((arr: Uint8Array) => arr.fill(128)),
    };
    const fakeSource = {
      connect: sourceConnect,
      disconnect: vi.fn(),
    };
    const fakeClose = vi.fn(async () => {});
    class FakeAudioContext {
      state = 'running';
      destination = fakeDestination;
      resume = vi.fn(async () => {});
      close = fakeClose;
      createAnalyser = vi.fn(() => fakeAnalyser);
      createMediaStreamSource = vi.fn(() => fakeSource);
    }

    const getUserMedia = vi.fn(async () => fakeStream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('window', { AudioContext: FakeAudioContext });

    const engine = new AudioReactiveEngine();
    await engine.start();

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(sourceConnect).toHaveBeenCalledTimes(1);
    expect(sourceConnect).toHaveBeenCalledWith(fakeAnalyser);
    expect(sourceConnect).not.toHaveBeenCalledWith(fakeDestination);
    expect(analyserConnect).not.toHaveBeenCalled();

    const sample = engine.sampleSpectrum();
    expect(sample.bass).toBeGreaterThan(0);

    engine.stop();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(fakeClose).toHaveBeenCalledTimes(1);
  });
});

describe('permission dialog helpers & persistence', () => {
  it('resolves accept/deny/remember decisions and sanitizes stored preferences', () => {
    expect(resolvePermissionAction('accept', false, 'ask')).toBe('ask');
    expect(resolvePermissionAction('deny', false, 'ask')).toBe('ask');
    expect(resolvePermissionAction('accept', true, 'ask')).toBe('allow');
    expect(resolvePermissionAction('deny', true, 'ask')).toBe('deny');

    expect(evaluateStoredPermission('allow')).toBe('allow');
    expect(evaluateStoredPermission('deny')).toBe('deny');
    expect(evaluateStoredPermission('ask')).toBe('ask');

    expect(normalizePermissions(undefined)).toEqual({ mic: 'ask', camera: 'ask', midi: 'ask' });
    expect(normalizePermissions({ mic: 'allow', camera: 'invalid' as 'ask' })).toEqual({
      mic: 'allow',
      camera: 'ask',
      midi: 'ask',
    });

    const sanitized = sanitizeOutputSettings({
      ...DEFAULT_OUTPUT_SETTINGS,
      permissions: { mic: 'deny', camera: 'allow', midi: 'allow' },
    });
    expect(sanitized.permissions).toEqual({ mic: 'deny', camera: 'allow', midi: 'allow' });

    const sanitizedLegacy = sanitizeOutputSettings({
      width: 1280,
      height: 720,
      fitMode: 'cover',
      defaultTransitionMs: 500,
      maxLayers: 4,
    });
    expect(sanitizedLegacy.permissions).toEqual({ mic: 'ask', camera: 'ask', midi: 'ask' });
  });
});

describe('imageOutput helpers with audio visualizer layers', () => {
  it('detects visible audio layers and marks active audio visualizers non-static', () => {
    const audioLayer = {
      id: 'a1',
      name: 'Track',
      mediaType: 'audio' as const,
      sourceUrl: 'blob:audio',
      opacity: 100,
      blendMode: 'normal' as const,
      enabled: true,
      zIndex: 1,
      playing: true,
      ended: false,
      positionMs: 1000,
      durationMs: 60000,
      fadeFactor: 1,
      fadingOut: false,
      loop: true,
      visualizerConfig: { ...DEFAULT_VISUALIZER_CONFIG, source: 'clip' as const },
    };

    expect(hasVisibleAudioLayer([audioLayer])).toBe(true);
    expect(hasVisibleAudioLayer([{ ...audioLayer, enabled: false }])).toBe(false);
    expect(hasVisibleAudioLayer([{ ...audioLayer, opacity: 0 }])).toBe(false);

    const snapshot: SceneSyncMessage = {
      type: 'STATE_SNAPSHOT',
      blackout: false,
      flashActive: false,
      masterOpacity: 100,
      fitMode: 'contain',
      layers: [audioLayer],
    };
    expect(isStaticScene(snapshot)).toBe(false);

    const pausedClipSnapshot: SceneSyncMessage = {
      ...snapshot,
      layers: [{ ...audioLayer, playing: false }],
    };
    expect(isStaticScene(pausedClipSnapshot)).toBe(true);

    const micSnapshot: SceneSyncMessage = {
      ...snapshot,
      layers: [
        {
          ...audioLayer,
          playing: false,
          visualizerConfig: { ...DEFAULT_VISUALIZER_CONFIG, source: 'mic' },
        },
      ],
    };
    expect(isStaticScene(micSnapshot)).toBe(false);

    const sig1 = computeSceneVisualSignature(snapshot);
    const sig2 = computeSceneVisualSignature({
      ...snapshot,
      layers: [
        {
          ...audioLayer,
          visualizerConfig: { ...DEFAULT_VISUALIZER_CONFIG, mode: 'circle' },
        },
      ],
    });
    expect(sig1).not.toBe(sig2);
  });
});

describe('audio input device selection, fallback, and preferences', () => {
  it('classifies external mics, Stereo Mix / PC internal, virtual cables, and default labels', () => {
    expect(classifyAudioInputLabel('Stereo Mix (Realtek(R) Audio)')).toBe('pc-internal');
    expect(classifyAudioInputLabel('What U Hear')).toBe('pc-internal');
    expect(classifyAudioInputLabel('Speakers Loopback')).toBe('pc-internal');
    expect(classifyAudioInputLabel('CABLE Output (VB-Audio Virtual Cable)')).toBe('virtual');
    expect(classifyAudioInputLabel('VB-Cable Input')).toBe('virtual');
    expect(classifyAudioInputLabel('Voicemeeter Out B1')).toBe('virtual');
    expect(classifyAudioInputLabel('Realtek Microphone')).toBe('external');
    expect(classifyAudioInputLabel('USB Audio Codec')).toBe('external');
    expect(classifyAudioInputLabel('System Default')).toBe('default');
    expect(classifyAudioInputLabel('')).toBe('default');

    expect(getAudioInputKindTag('external')).toBe('Mic / External');
    expect(getAudioInputKindTag('pc-internal')).toBe('PC Sound');
    expect(getAudioInputKindTag('virtual')).toBe('Virtual');
    expect(getAudioInputKindTag('default')).toBe('System Default');
  });

  it('builds exact -> ideal -> default constraints keeping voice processing disabled', () => {
    const def = buildAudioInputConstraintsList('default');
    expect(def).toHaveLength(1);
    expect(def[0].audio).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
    expect(def[0].video).toBe(false);

    const specific = buildAudioInputConstraintsList('usb-mixer-123');
    expect(specific).toHaveLength(3);
    expect(specific[0].audio).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      deviceId: { exact: 'usb-mixer-123' },
    });
    expect(specific[1].audio).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      deviceId: { ideal: 'usb-mixer-123' },
    });
    expect(specific[2].audio).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
  });

  it('enumerates audioinput devices with clean empty-label fallbacks', async () => {
    vi.stubGlobal('navigator', {
      mediaDevices: {
        enumerateDevices: vi.fn(async () => [
          { kind: 'videoinput', deviceId: 'cam-1', label: 'Webcam' },
          { kind: 'audioinput', deviceId: 'default', label: '' },
          { kind: 'audioinput', deviceId: 'mic-1', label: '' },
          { kind: 'audioinput', deviceId: 'mix-1', label: 'Stereo Mix (Realtek)' },
          { kind: 'audioinput', deviceId: 'vb-1', label: 'VB-Cable Output' },
          { kind: 'audioinput', deviceId: 'usb-1', label: 'USB Audio Codec' },
        ]),
      },
    });

    const list = await listAudioInputDevices();
    expect(list).toEqual([
      { deviceId: 'default', label: 'System Default', kindHint: 'default' },
      { deviceId: 'mic-1', label: 'Microphone 1', kindHint: 'external' },
      { deviceId: 'mix-1', label: 'Stereo Mix (Realtek)', kindHint: 'pc-internal' },
      { deviceId: 'vb-1', label: 'VB-Cable Output', kindHint: 'virtual' },
      { deviceId: 'usb-1', label: 'USB Audio Codec', kindHint: 'external' },
    ]);
  });

  it('falls back exact -> ideal -> default when saved device is unplugged and never connects to ctx.destination', async () => {
    const stopTrack = vi.fn();
    const fakeTrack = {
      stop: stopTrack,
      label: 'Realtek Microphone',
      getSettings: () => ({ deviceId: 'built-in-mic' }),
    };
    const fakeStream = {
      getTracks: () => [fakeTrack],
      getAudioTracks: () => [fakeTrack],
    } as unknown as MediaStream;

    const analyserConnect = vi.fn();
    const sourceConnect = vi.fn();
    const fakeDestination = { __isDestination: true };
    const waveFillValue = { val: 128 };
    const fakeAnalyser = {
      fftSize: 256,
      frequencyBinCount: 128,
      smoothingTimeConstant: 0.72,
      connect: analyserConnect,
      disconnect: vi.fn(),
      getByteFrequencyData: vi.fn((arr: Uint8Array) => arr.fill(80)),
      getByteTimeDomainData: vi.fn((arr: Uint8Array) => {
        for (let i = 0; i < arr.length; i += 1) {
          arr[i] = i % 2 === 0 ? 128 + waveFillValue.val : 128 - waveFillValue.val;
        }
      }),
    };
    const fakeSource = {
      connect: sourceConnect,
      disconnect: vi.fn(),
    };
    const fakeClose = vi.fn(async () => {});
    class FakeAudioContext {
      state = 'running';
      destination = fakeDestination;
      resume = vi.fn(async () => {});
      close = fakeClose;
      createAnalyser = vi.fn(() => fakeAnalyser);
      createMediaStreamSource = vi.fn(() => fakeSource);
    }

    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('missing'), { name: 'OverconstrainedError' }))
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { name: 'NotFoundError' }))
      .mockResolvedValueOnce(fakeStream);

    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia, addEventListener, removeEventListener },
    });
    vi.stubGlobal('window', { AudioContext: FakeAudioContext });

    const engine = new AudioReactiveEngine();
    const res = await engine.start({ deviceId: 'unplugged-usb-mic', sensitivity: 1.5 });

    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(getUserMedia).toHaveBeenNthCalledWith(1, {
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        deviceId: { exact: 'unplugged-usb-mic' },
      },
      video: false,
    });
    expect(res.usedFallback).toBe(true);
    expect(res.label).toBe('Realtek Microphone');
    expect(engine.getActiveDeviceId()).toBe('built-in-mic');
    expect(engine.getActiveDeviceLabel()).toBe('Realtek Microphone');
    expect(engine.getSensitivity()).toBe(1.5);

    // CRITICAL: zero speaker feedback / echo
    expect(sourceConnect).toHaveBeenCalledTimes(1);
    expect(sourceConnect).toHaveBeenCalledWith(fakeAnalyser);
    expect(sourceConnect).not.toHaveBeenCalledWith(fakeDestination);
    expect(analyserConnect).not.toHaveBeenCalled();

    // Live raw level meter responds to amplitude and silence
    waveFillValue.val = 0;
    expect(engine.getRawLevel()).toBe(0);
    waveFillValue.val = 40;
    expect(engine.getRawLevel()).toBeGreaterThan(0.5);

    // devicechange listener attached and cleanly removed on stop()
    expect(addEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function));
    engine.stop();
    expect(removeEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function));
    expect(engine.getRawLevel()).toBe(0);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(fakeClose).toHaveBeenCalledTimes(1);
  });

  it('does not retry fallback constraints on NotAllowedError permission denial', async () => {
    const getUserMedia = vi.fn().mockRejectedValueOnce(
      Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    );
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    const engine = new AudioReactiveEngine();
    await expect(engine.start({ deviceId: 'usb-1' })).rejects.toThrow('Permission denied');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('sanitizes audioInputDeviceId, audioInputSensitivity, and askAudioDeviceOnStart preferences', () => {
    const defaults = sanitizeOutputSettings({});
    expect(defaults.audioInputDeviceId).toBe('default');
    expect(defaults.audioInputSensitivity).toBe(1.0);
    expect(defaults.askAudioDeviceOnStart).toBe(true);

    const custom = sanitizeOutputSettings({
      audioInputDeviceId: '  usb-mixer-42  ',
      audioInputSensitivity: 2.25,
      askAudioDeviceOnStart: false,
    });
    expect(custom.audioInputDeviceId).toBe('usb-mixer-42');
    expect(custom.audioInputSensitivity).toBe(2.25);
    expect(custom.askAudioDeviceOnStart).toBe(false);

    const clamped = sanitizeOutputSettings({
      audioInputDeviceId: '   ',
      audioInputSensitivity: 9.9,
      askAudioDeviceOnStart: 'yes' as unknown as boolean,
    });
    expect(clamped.audioInputDeviceId).toBe('default');
    expect(clamped.audioInputSensitivity).toBe(3.0);
    expect(clamped.askAudioDeviceOnStart).toBe(true);

    const lowClamped = sanitizeOutputSettings({
      audioInputSensitivity: 0.01,
    });
    expect(lowClamped.audioInputSensitivity).toBe(0.2);
  });
});

describe('visualizer position (X/Y) and scale controls', () => {
  it('defaults, rounds, and clamps offsetX, offsetY, and scale safely', () => {
    const defaults = normalizeVisualizerConfig({});
    expect(defaults.offsetX).toBe(0);
    expect(defaults.offsetY).toBe(0);
    expect(defaults.scale).toBe(1);

    const custom = normalizeVisualizerConfig({
      offsetX: 25.4,
      offsetY: -18.6,
      scale: 0.654,
    });
    expect(custom.offsetX).toBe(25);
    expect(custom.offsetY).toBe(-19);
    expect(custom.scale).toBe(0.65);

    const clamped = normalizeVisualizerConfig({
      offsetX: 250,
      offsetY: -180,
      scale: 9.5,
    });
    expect(clamped.offsetX).toBe(100);
    expect(clamped.offsetY).toBe(-100);
    expect(clamped.scale).toBe(2.5);

    const invalid = normalizeVisualizerConfig({
      offsetX: Number.NaN,
      offsetY: Number.POSITIVE_INFINITY,
      scale: 0.01,
    });
    expect(invalid.offsetX).toBe(0);
    expect(invalid.offsetY).toBe(0);
    expect(invalid.scale).toBe(0.2);
  });

  it('applies translate and scale transforms only when non-default using mode-specific pivot', () => {
    const makeTransformCtx = () => {
      const { ctx, raw } = makeMockCanvasCtx();
      const translate = vi.fn();
      const scale = vi.fn();
      Object.assign(raw, { translate, scale });
      return { ctx, translate, scale };
    };

    const neutral = makeTransformCtx();
    drawAudioVisualizer(neutral.ctx, 1920, 1080, {
      ...DEFAULT_VISUALIZER_CONFIG,
      mode: 'bars',
      offsetX: 0,
      offsetY: 0,
      scale: 1,
    });
    expect(neutral.translate).not.toHaveBeenCalled();
    expect(neutral.scale).not.toHaveBeenCalled();

    const bars = makeTransformCtx();
    drawAudioVisualizer(bars.ctx, 1920, 1080, {
      ...DEFAULT_VISUALIZER_CONFIG,
      mode: 'bars',
      offsetX: 10,
      offsetY: -20,
      scale: 0.5,
    });
    const barsPivotY = 1080 * 0.88;
    expect(bars.translate).toHaveBeenNthCalledWith(1, 960 + 192, barsPivotY - 216);
    expect(bars.scale).toHaveBeenCalledWith(0.5, 0.5);
    expect(bars.translate).toHaveBeenNthCalledWith(2, -960, -barsPivotY);

    const circle = makeTransformCtx();
    drawAudioVisualizer(circle.ctx, 1920, 1080, {
      ...DEFAULT_VISUALIZER_CONFIG,
      mode: 'circle',
      offsetX: -25,
      offsetY: 15,
      scale: 1.5,
    });
    expect(circle.translate).toHaveBeenNthCalledWith(1, 960 - 480, 540 + 162);
    expect(circle.scale).toHaveBeenCalledWith(1.5, 1.5);
    expect(circle.translate).toHaveBeenNthCalledWith(2, -960, -540);
  });

  it('invalidates frame and scene signatures when offsetX, offsetY, or scale change', () => {
    const baseCfg = normalizeVisualizerConfig({ ...DEFAULT_VISUALIZER_CONFIG });
    const baseSig = computeVisualizerFrameSignature(baseCfg, null);
    expect(computeVisualizerFrameSignature({ ...baseCfg, offsetX: 12 }, null)).not.toBe(baseSig);
    expect(computeVisualizerFrameSignature({ ...baseCfg, offsetY: -15 }, null)).not.toBe(baseSig);
    expect(computeVisualizerFrameSignature({ ...baseCfg, scale: 0.7 }, null)).not.toBe(baseSig);

    const baseSnap: SceneSyncMessage = {
      type: 'STATE_SNAPSHOT',
      blackout: false,
      flashActive: false,
      audioPulse: 0,
      transitionType: 'crossfade',
      masterOpacity: 100,
      outputWidth: 1920,
      outputHeight: 1080,
      fitMode: 'contain',
      layers: [
        {
          id: 'viz-1',
          name: 'Live Mic',
          mediaType: 'audio',
          sourceUrl: '',
          zIndex: 1,
          enabled: true,
          playing: false,
          ended: false,
          opacity: 100,
          blendMode: 'normal',
          fadeFactor: 1,
          fadingOut: false,
          loop: false,
          speed: 1,
          effects: {
            brightness: 100,
            contrast: 100,
            saturation: 100,
            hueRotate: 0,
            blur: 0,
            invert: false,
            mirror: false,
          },
          visualizerConfig: baseCfg,
          positionMs: 0,
          seekSeq: 0,
        },
      ],
    };
    const sceneSig = computeSceneVisualSignature(baseSnap);
    const movedSnap: SceneSyncMessage = {
      ...baseSnap,
      layers: [
        {
          ...baseSnap.layers![0],
          visualizerConfig: { ...baseCfg, offsetX: 20, offsetY: -30, scale: 0.6 },
        },
      ],
    };
    expect(computeSceneVisualSignature(movedSnap)).not.toBe(sceneSig);
  });

  it('persists offsetX, offsetY, and scale through serializeProject / parseProjectJson', () => {
    const project = serializeProject(
      'Visualizer Transform Test',
      [],
      [
        {
          id: 'd1',
          name: 'Deck 1',
          clips: [
            {
              id: 'c1',
              mediaId: 'm1',
              path: 'C:\\Music\\track.mp3',
              name: 'track',
              mediaType: 'audio',
              duration: '03:00',
              durationSec: 180,
              opacity: 100,
              volume: 100,
              loop: false,
              speed: 1,
              blendMode: 'normal',
              effects: {
                brightness: 100,
                contrast: 100,
                saturation: 100,
                hueRotate: 0,
                blur: 0,
                invert: false,
                mirror: false,
              },
              visualizerConfig: {
                ...DEFAULT_VISUALIZER_CONFIG,
                mode: 'bars',
                source: 'clip',
                offsetX: -12,
                offsetY: -24,
                scale: 0.75,
              },
            },
          ],
        },
      ],
      [],
      true,
      100,
      100,
      false,
      400,
      { ...DEFAULT_OUTPUT_SETTINGS, permissions: { ...DEFAULT_PERMISSIONS } }
    );
    const parsed = parseProjectJson(JSON.stringify(project));
    const saved = parsed.decks[0]?.clips[0]?.visualizerConfig;
    expect(saved?.offsetX).toBe(-12);
    expect(saved?.offsetY).toBe(-24);
    expect(saved?.scale).toBe(0.75);
  });
});

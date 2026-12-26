import { describe, expect, it } from 'vitest';
import {
  D3D11_CLOCK_SYNC_INTERVAL_MS,
  D3D11_DRIFT_SEEK_COOLDOWN_MS,
  D3D11_DRIFT_SEEK_THRESHOLD_MS,
  D3D11_DRIFT_SUSTAINED_MS,
  VISUALIZER_SYNC_INTERVAL_LOW_END_MS,
  VISUALIZER_SYNC_INTERVAL_MS,
  buildD3d11EffectsPayload,
  buildNativeMultiLayerState,
  buildNativeTextPayloads,
  buildNativeTextSyncSignature,
  buildNativeVisualizerPayloads,
  createD3d11SyncCache,
  effectsEqual,
  evaluateSustainedDriftSeek,
  hasVisibleTextLayer,
  parseCssHexToRgba01,
  planD3d11Sync,
  shouldSendVisualizerSync,
  shouldUseNativeMultiLayer,
  type D3d11EffectsPayload,
  type D3d11MediaSnapshot,
} from '../src/lib/d3d11Sync';

const BASE_EFFECTS: D3d11EffectsPayload = {
  opacity: 1,
  brightness: 1,
  contrast: 1,
  saturation: 1,
  invert: false,
  mirrorX: false,
  blendMode: 'normal',
};

const BASE_VIDEO: D3d11MediaSnapshot = {
  path: 'C:\\media\\clip.mp4',
  playing: true,
  loop: true,
  speed: 1,
  positionMs: 15000,
  seekSeq: 0,
};

describe('planD3d11Sync', () => {
  it('opens media at the current mid-video positionMs', () => {
    const cache = createD3d11SyncCache();
    const plan = planD3d11Sync(
      cache,
      {
        blackout: false,
        fitCover: false,
        effects: BASE_EFFECTS,
        topVideo: BASE_VIDEO,
      },
      1000
    );

    expect(plan.setBlackout).toBe(false);
    expect(plan.setFitCover).toBe(false);
    expect(plan.setEffects).toEqual(BASE_EFFECTS);
    expect(plan.openMedia).toEqual({
      path: BASE_VIDEO.path,
      autoplay: true,
      loopEnabled: true,
      startMs: 15000,
      speed: 1,
    });
    expect(plan.seekMs).toBeNull();
    expect(plan.syncClock).toBeNull();
  });

  it('deduplicates IPC calls across 100 positionMs heartbeat ticks and throttles syncClock', () => {
    let cache = createD3d11SyncCache();
    const first = planD3d11Sync(
      cache,
      {
        blackout: false,
        fitCover: true,
        effects: BASE_EFFECTS,
        topVideo: BASE_VIDEO,
      },
      1000
    );
    cache = first.nextCache;

    let syncClockCalls = 0;
    for (let i = 1; i <= 100; i++) {
      const nowMs = 1000 + i * 50; // 50ms ticks across 5 seconds
      const plan = planD3d11Sync(
        cache,
        {
          blackout: false,
          fitCover: true,
          effects: BASE_EFFECTS,
          topVideo: {
            ...BASE_VIDEO,
            positionMs: BASE_VIDEO.positionMs + i * 50,
          },
        },
        nowMs
      );
      cache = plan.nextCache;

      expect(plan.setBlackout).toBeNull();
      expect(plan.setFitCover).toBeNull();
      expect(plan.setEffects).toBeNull();
      expect(plan.openMedia).toBeNull();
      expect(plan.stopMedia).toBe(false);
      expect(plan.setLoop).toBeNull();
      expect(plan.setSpeed).toBeNull();
      expect(plan.setPlaying).toBeNull();
      expect(plan.seekMs).toBeNull();

      if (plan.syncClock) {
        syncClockCalls++;
      }
    }

    // 5000ms / 500ms interval = 10 syncClock updates max.
    expect(syncClockCalls).toBe(Math.floor(5000 / D3D11_CLOCK_SYNC_INTERVAL_MS));
  });

  it('emits immediate seekMs when seekSeq changes and only changed fields on updates', () => {
    let cache = planD3d11Sync(
      createD3d11SyncCache(),
      {
        blackout: false,
        fitCover: false,
        effects: BASE_EFFECTS,
        topVideo: BASE_VIDEO,
      },
      1000
    ).nextCache;

    const seekPlan = planD3d11Sync(
      cache,
      {
        blackout: false,
        fitCover: false,
        effects: BASE_EFFECTS,
        topVideo: {
          ...BASE_VIDEO,
          positionMs: 42123.4,
          seekSeq: 1,
        },
      },
      1100
    );
    expect(seekPlan.seekMs).toBe(42123);
    expect(seekPlan.openMedia).toBeNull();
    expect(seekPlan.setBlackout).toBeNull();
    expect(seekPlan.setFitCover).toBeNull();
    expect(seekPlan.setEffects).toBeNull();
    cache = seekPlan.nextCache;

    const blackoutPlan = planD3d11Sync(
      cache,
      {
        blackout: true,
        fitCover: false,
        effects: { ...BASE_EFFECTS, opacity: 0.5 },
        topVideo: {
          ...BASE_VIDEO,
          positionMs: 42200,
          seekSeq: 1,
          speed: 1.5,
        },
      },
      1150
    );
    expect(blackoutPlan.setBlackout).toBe(true);
    expect(blackoutPlan.setFitCover).toBeNull();
    expect(blackoutPlan.setEffects).toEqual({ ...BASE_EFFECTS, opacity: 0.5 });
    expect(blackoutPlan.setSpeed).toBe(1.5);
    expect(blackoutPlan.seekMs).toBeNull();
  });

  it('emits stopMedia and clears cache when topVideo becomes null', () => {
    const cache = planD3d11Sync(
      createD3d11SyncCache(),
      {
        blackout: false,
        fitCover: false,
        effects: BASE_EFFECTS,
        topVideo: BASE_VIDEO,
      },
      1000
    ).nextCache;

    const stopped = planD3d11Sync(
      cache,
      {
        blackout: false,
        fitCover: false,
        effects: BASE_EFFECTS,
        topVideo: null,
      },
      1200
    );
    expect(stopped.stopMedia).toBe(true);
    expect(stopped.nextCache.media).toBeNull();
  });
});

describe('evaluateSustainedDriftSeek', () => {
  it('never seeks on small drift or non-finite values', () => {
    const cache = createD3d11SyncCache();
    expect(evaluateSustainedDriftSeek(cache, D3D11_DRIFT_SEEK_THRESHOLD_MS, 5000).shouldSeek).toBe(
      false
    );
    expect(evaluateSustainedDriftSeek(cache, -200, 5000).shouldSeek).toBe(false);
    expect(evaluateSustainedDriftSeek(cache, Number.NaN, 5000).shouldSeek).toBe(false);
  });

  it('requires sustained drift and respects cooldown before seeking', () => {
    let cache = { ...createD3d11SyncCache(), lastSeekAtMs: 1000 };

    // First sample above threshold starts timer but does not seek.
    const s1 = evaluateSustainedDriftSeek(cache, 520, 2000);
    expect(s1.shouldSeek).toBe(false);
    expect(s1.nextSustainedSinceMs).toBe(2000);
    cache = { ...cache, sustainedDriftSinceMs: s1.nextSustainedSinceMs };

    // Sustained, but cooldown not yet elapsed (2000 + 600 = 2600, wait: lastSeekAtMs=1000, diff=1600 >= 1500).
    // Verify cooldown blocks when lastSeekAtMs is recent:
    cache = { ...cache, lastSeekAtMs: 2000 };
    const s2 = evaluateSustainedDriftSeek(cache, 520, 2000 + D3D11_DRIFT_SUSTAINED_MS);
    expect(s2.shouldSeek).toBe(false);
    cache = { ...cache, sustainedDriftSinceMs: s2.nextSustainedSinceMs };

    // After both sustained and cooldown pass, triggers seek once and resets timer.
    const s3 = evaluateSustainedDriftSeek(cache, 520, 2000 + D3D11_DRIFT_SEEK_COOLDOWN_MS);
    expect(s3.shouldSeek).toBe(true);
    expect(s3.nextSustainedSinceMs).toBeNull();
    expect(s3.nextLastSeekAtMs).toBe(2000 + D3D11_DRIFT_SEEK_COOLDOWN_MS);
  });
});

describe('native visualizer sync contract', () => {
  it('throttles sends to 33 ms standard and 40 ms on low-end GPUs', () => {
    expect(shouldSendVisualizerSync(0, 100, false)).toBe(true);
    expect(shouldSendVisualizerSync(1000, 1000 + VISUALIZER_SYNC_INTERVAL_MS - 1, false)).toBe(false);
    expect(shouldSendVisualizerSync(1000, 1000 + VISUALIZER_SYNC_INTERVAL_MS, false)).toBe(true);
    expect(
      shouldSendVisualizerSync(1000, 1000 + VISUALIZER_SYNC_INTERVAL_LOW_END_MS - 1, true)
    ).toBe(false);
    expect(shouldSendVisualizerSync(1000, 1000 + VISUALIZER_SYNC_INTERVAL_LOW_END_MS, true)).toBe(
      true
    );
  });

  it('emits snake_case Rust payloads sorted by z_index with accurate opacity and fallback frames', () => {
    const payloads = buildNativeVisualizerPayloads(
      [
        {
          id: 'vid-1',
          mediaType: 'video',
          enabled: true,
          zIndex: 0,
          opacity: 100,
          fadeFactor: 1,
          blendMode: 'normal',
        },
        {
          id: 'aud-disabled',
          mediaType: 'audio',
          enabled: false,
          zIndex: 1,
          opacity: 100,
          fadeFactor: 1,
          blendMode: 'normal',
        },
        {
          id: 'aud-top',
          mediaType: 'audio',
          enabled: true,
          zIndex: 3,
          opacity: 50,
          fadeFactor: 0.5,
          blendMode: 'screen',
          visualizerConfig: {
            mode: 'mirror-bars',
            source: 'layer',
            primaryColor: '#11aaee',
            secondaryColor: '#ffaa00',
            sensitivity: 1.5,
            smoothing: 0.65,
            thickness: 4,
            glow: true,
            offsetX: 10,
            offsetY: -5,
            scale: 1.25,
          },
        },
        {
          id: 'aud-low',
          mediaType: 'audio',
          enabled: true,
          zIndex: 1,
          opacity: 100,
          fadeFactor: 1,
          blendMode: 'add',
        },
      ],
      {
        'aud-top': {
          bins: [10, 120, 255],
          wave: [128, 180, 76],
          bass: 0.8,
          mid: 0.5,
          high: 0.25,
        },
      },
      { blackout: false, masterOpacity: 80 }
    );

    expect(payloads).toHaveLength(2);
    expect(payloads[0].layer_id).toBe('aud-low');
    expect(payloads[0].z_index).toBe(1);
    expect(payloads[0].opacity).toBeCloseTo(0.8, 5);
    expect(payloads[0].frame).toEqual({ bins: [], wave: [], bass: 0, mid: 0, high: 0 });

    expect(payloads[1]).toEqual({
      layer_id: 'aud-top',
      z_index: 3,
      opacity: 0.2,
      blend_mode: 'screen',
      config: {
        mode: 'mirror-bars',
        primary_color: '#11aaee',
        secondary_color: '#ffaa00',
        sensitivity: 1.5,
        smoothing: 0.65,
        thickness: 4,
        glow: true,
        offset_x: 10,
        offset_y: -5,
        scale: 1.25,
      },
      frame: {
        bins: [10, 120, 255],
        wave: [128, 180, 76],
        bass: 0.8,
        mid: 0.5,
        high: 0.25,
      },
    });
  });

  it('returns an empty list during blackout or zero master opacity', () => {
    const layers = [
      {
        id: 'aud-1',
        mediaType: 'audio' as const,
        enabled: true,
        zIndex: 1,
        opacity: 100,
        fadeFactor: 1,
        blendMode: 'normal' as const,
      },
    ];
    expect(buildNativeVisualizerPayloads(layers, undefined, { blackout: true, masterOpacity: 100 })).toEqual(
      []
    );
    expect(buildNativeVisualizerPayloads(layers, undefined, { blackout: false, masterOpacity: 0 })).toEqual(
      []
    );
  });
});

describe('D3D11 transform and extended effect payload mapping', () => {
  it('converts UI degrees, percentages, and ranges into D3D11 shader units with exact NDC signs', () => {
    const payload = buildD3d11EffectsPayload(
      {
        blendMode: 'screen',
        effects: {
          brightness: 150,
          contrast: 80,
          saturation: 120,
          hue: 30,
          hueShiftDeg: -120,
          blur: 0,
          invert: true,
          mirror: true,
          offsetX: 25,
          offsetY: 50,
          scaleX: 1.5,
          scaleY: 0.75,
          rotationDeg: 90,
          vignette: 60,
          rgbSplit: 50,
        },
      },
      0.7
    );

    expect(payload.opacity).toBeCloseTo(0.7, 5);
    expect(payload.brightness).toBeCloseTo(1.5, 5);
    expect(payload.contrast).toBeCloseTo(0.8, 5);
    expect(payload.saturation).toBeCloseTo(1.2, 5);
    expect(payload.invert).toBe(true);
    expect(payload.mirrorX).toBe(true);
    expect(payload.blendMode).toBe('screen');
    expect(payload.offsetX).toBeCloseTo(0.5, 5);
    expect(payload.offsetY).toBeCloseTo(-1.0, 5);
    expect(payload.scaleX).toBeCloseTo(1.5, 5);
    expect(payload.scaleY).toBeCloseTo(0.75, 5);
    expect(payload.rotationRad).toBeCloseTo(-Math.PI / 2, 5);
    expect(payload.hueShiftRad).toBeCloseTo(-Math.PI / 2, 5);
    expect(payload.vignette).toBeCloseTo(0.6, 5);
    expect(payload.rgbSplit).toBeCloseTo(0.025, 5);
  });

  it('detects changes to transform and extended effect fields in effectsEqual and planD3d11Sync', () => {
    expect(effectsEqual(BASE_EFFECTS, { ...BASE_EFFECTS, hueShiftRad: 0, vignette: 0, rgbSplit: 0, offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, rotationRad: 0 })).toBe(true);
    expect(effectsEqual(BASE_EFFECTS, { ...BASE_EFFECTS, offsetX: 0.2 })).toBe(false);
    expect(effectsEqual(BASE_EFFECTS, { ...BASE_EFFECTS, vignette: 0.5 })).toBe(false);
    expect(effectsEqual(BASE_EFFECTS, { ...BASE_EFFECTS, rgbSplit: 0.01 })).toBe(false);

    const cache = planD3d11Sync(
      createD3d11SyncCache(),
      { blackout: false, fitCover: false, effects: BASE_EFFECTS, topVideo: BASE_VIDEO },
      1000
    ).nextCache;

    const updated = planD3d11Sync(
      cache,
      {
        blackout: false,
        fitCover: false,
        effects: { ...BASE_EFFECTS, rotationRad: -0.5 },
        topVideo: BASE_VIDEO,
      },
      1050
    );
    expect(updated.setEffects?.rotationRad).toBeCloseTo(-0.5, 5);
  });

  it('maps LayerState into NativeMultiLayerState preserving combined hue shift and defaults', () => {
    const mapped = buildNativeMultiLayerState({
      id: 'vid-1',
      name: 'Main',
      clipId: null,
      assetId: null,
      path: 'C:\\media\\main.mp4',
      mediaType: 'video',
      sourceUrl: '',
      zIndex: 2,
      enabled: true,
      playing: true,
      fadeFactor: 1,
      loop: true,
      mute: false,
      speed: 1,
      volume: 80,
      opacity: 90,
      blendMode: 'add',
      positionMs: 0,
      durationMs: 10000,
      effects: {
        brightness: 120,
        contrast: 100,
        saturation: 110,
        hue: 15,
        hueShiftDeg: 30,
        blur: 0,
        invert: false,
        mirror: true,
        offsetX: -10,
        offsetY: 15,
        scaleX: 1.25,
        scaleY: 0.9,
        rotationDeg: -45,
        vignette: 40,
        rgbSplit: 20,
      },
    });

    expect(mapped.hue_shift_deg).toBe(45);
    expect(mapped.offset_x).toBe(-10);
    expect(mapped.offset_y).toBe(15);
    expect(mapped.scale_x).toBe(1.25);
    expect(mapped.scale_y).toBe(0.9);
    expect(mapped.rotation_deg).toBe(-45);
    expect(mapped.vignette).toBe(40);
    expect(mapped.rgb_split).toBe(20);
    expect(mapped.invert).toBe(false);
    expect(mapped.mirror_x).toBe(true);
  });

  it('applies live audioMod frames in D3D11 single- and multi-layer payloads', () => {
    const baseLayer = {
      id: 'layer-mod',
      name: 'Reactive Video',
      clipId: null,
      assetId: null,
      path: 'C:\\media\\main.mp4',
      mediaType: 'video' as const,
      sourceUrl: '',
      zIndex: 1,
      enabled: true,
      playing: true,
      fadeFactor: 1,
      loop: true,
      mute: false,
      speed: 1,
      volume: 100,
      opacity: 100,
      blendMode: 'normal' as const,
      positionMs: 0,
      durationMs: 10000,
      effects: {
        brightness: 100,
        contrast: 100,
        saturation: 100,
        hue: 0,
        hueShiftDeg: 0,
        blur: 0,
        invert: false,
        mirror: false,
        offsetX: 0,
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        rotationDeg: 0,
        vignette: 0,
        rgbSplit: 0,
      },
      audioMod: {
        enabled: true,
        source: 'bass' as const,
        opacityAmount: 0,
        scaleAmount: 1,
        rotationDegAmount: 30,
        hueShiftDegAmount: 60,
        rgbSplitAmount: 0.5,
      },
    };

    const unmodulated = buildD3d11EffectsPayload(baseLayer, 1);
    expect(unmodulated.scaleX).toBe(1);
    expect(unmodulated.rgbSplit).toBe(0);

    const frame = { bins: [], wave: [], bass: 1.0, mid: 0, high: 0 };
    const single = buildD3d11EffectsPayload(baseLayer, 1, frame);
    expect(single.scaleX).toBeCloseTo(1.5, 4);
    expect(single.rotationRad).toBeCloseTo(-(30 * Math.PI) / 180, 4);
    expect(single.hueShiftRad).toBeCloseTo((60 * Math.PI) / 180, 4);
    expect(single.rgbSplit).toBeCloseTo(0.025, 4);

    const multi = buildNativeMultiLayerState(baseLayer, frame);
    expect(multi.scale_x).toBeCloseTo(1.5, 4);
    expect(multi.rotation_deg).toBeCloseTo(30, 4);
    expect(multi.hue_shift_deg).toBeCloseTo(60, 4);
    expect(multi.rgb_split).toBeCloseTo(50, 4);
  });

  it('modulates static image opacity, scale, rotation, hue, and rgbSplit from live beat frames', () => {
    const imageLayer = {
      id: 'img-mod',
      name: 'Reactive Poster',
      clipId: null,
      assetId: null,
      path: 'C:\\media\\poster.png',
      mediaType: 'image' as const,
      sourceUrl: '',
      zIndex: 0,
      enabled: true,
      playing: false,
      fadeFactor: 1,
      loop: false,
      mute: true,
      speed: 1,
      volume: 0,
      opacity: 100,
      blendMode: 'normal' as const,
      positionMs: 0,
      durationMs: 0,
      effects: {
        brightness: 100,
        contrast: 100,
        saturation: 100,
        hue: 0,
        hueShiftDeg: 0,
        blur: 0,
        invert: false,
        mirror: false,
        offsetX: 0,
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        rotationDeg: 0,
        vignette: 0,
        rgbSplit: 0,
      },
      audioMod: {
        enabled: true,
        source: 'beat' as const,
        opacityAmount: 0.4,
        scaleAmount: 0.6,
        rotationDegAmount: -20,
        hueShiftDegAmount: 90,
        rgbSplitAmount: 0.25,
      },
    };

    const beatFrame = { bass: 0.9, mid: 0.4, high: 0.2, energy: 0.6, beat: 0.5 };
    const multi = buildNativeMultiLayerState(imageLayer, beatFrame);
    expect(multi.opacity).toBeCloseTo(80, 4);
    expect(multi.scale_x).toBeCloseTo(1.15, 4);
    expect(multi.scale_y).toBeCloseTo(1.15, 4);
    expect(multi.rotation_deg).toBeCloseTo(-10, 4);
    expect(multi.hue_shift_deg).toBeCloseTo(45, 4);
    expect(multi.rgb_split).toBeCloseTo(12.5, 4);

    const single = buildD3d11EffectsPayload(imageLayer, 1, beatFrame);
    expect(single.opacity).toBeCloseTo(0.8, 4);
    expect(single.scaleX).toBeCloseTo(1.15, 4);
    expect(single.scaleY).toBeCloseTo(1.15, 4);
    expect(single.rotationRad).toBeCloseTo((10 * Math.PI) / 180, 4);
    expect(single.hueShiftRad).toBeCloseTo((45 * Math.PI) / 180, 4);
    expect(single.rgbSplit).toBeCloseTo(0.00625, 4);
  });
});

describe('native DirectWrite text sync contract', () => {
  it('parses CSS #RGB, #RRGGBB, and #RRGGBBAA hex colors accurately', () => {
    expect(parseCssHexToRgba01('#fff')).toEqual([1, 1, 1, 1]);
    expect(parseCssHexToRgba01('#00ff80')).toEqual([0, 1, 128 / 255, 1]);
    expect(parseCssHexToRgba01('#11223300')[3]).toBe(0);
    expect(parseCssHexToRgba01('invalid', [0.2, 0.3, 0.4, 1])).toEqual([0.2, 0.3, 0.4, 1]);
  });

  it('maps bgOpacity=0 to transparent alpha, preserves Unicode/Arabic RTL and offsets, and sorts by zIndex', () => {
    const base = {
      id: 'txt-rtl',
      name: 'Title',
      path: 'text:rtl',
      sourceUrl: '',
      mediaType: 'text' as const,
      enabled: true,
      playing: true,
      loop: false,
      speed: 1,
      opacity: 80,
      fadeFactor: 0.5,
      zIndex: 5,
      blendMode: 'screen' as const,
      volume: 100,
      mute: true,
      positionMs: 0,
      durationMs: 0,
      effects: {
        brightness: 100,
        contrast: 100,
        saturation: 100,
        hue: 0,
        hueShiftDeg: 0,
        invert: false,
        mirror: false,
        offsetX: 0,
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        rotationDeg: 0,
        vignette: 0,
        rgbSplit: 0,
      },
      textConfig: {
        text: 'مرحبا بالعالم — Live 2026',
        fontSize: 64,
        color: '#ffcc00',
        bgColor: '#000000',
        bgOpacity: 0,
        align: 'right' as const,
        position: 'top' as const,
        offsetX: -12,
        offsetY: 8,
      },
    };
    const second = {
      ...base,
      id: 'txt-lower',
      zIndex: 2,
      opacity: 100,
      fadeFactor: 1,
      textConfig: {
        ...base.textConfig,
        text: 'Lower Third',
        bgOpacity: 60,
        align: 'left' as const,
        position: 'bottom' as const,
        offsetX: 0,
        offsetY: 0,
      },
    };

    expect(hasVisibleTextLayer([base, second])).toBe(true);
    const payloads = buildNativeTextPayloads([base, second], { blackout: false, masterOpacity: 100 });
    expect(payloads).toHaveLength(2);
    expect(payloads.map((p) => p.layerId)).toEqual(['txt-lower', 'txt-rtl']);
    expect(payloads[0].spec.bgColorRgba[3]).toBeCloseTo(0.6, 5);
    expect(payloads[1].spec.bgColorRgba[3]).toBe(0);
    expect(payloads[1].spec.text).toBe('مرحبا بالعالم — Live 2026');
    expect(payloads[1].spec.offsetX).toBe(-12);
    expect(payloads[1].spec.offsetY).toBe(8);
    expect(payloads[1].spec.align).toBe('right');
    expect(payloads[1].spec.position).toBe('top');
    expect(payloads[1].spec.opacity).toBeCloseTo(0.4, 5);
    expect(buildNativeTextSyncSignature(payloads)).not.toBe('');

    // Blackout, masterOpacity=0, or empty/disabled text layers clear to [].
    expect(buildNativeTextPayloads([base, second], { blackout: true, masterOpacity: 100 })).toEqual([]);
    expect(buildNativeTextPayloads([base, second], { blackout: false, masterOpacity: 0 })).toEqual([]);
    const cleared = buildNativeTextPayloads(
      [{ ...base, enabled: false }, { ...second, textConfig: { ...second.textConfig, text: '   ' } }],
      { blackout: false, masterOpacity: 100 }
    );
    expect(cleared).toEqual([]);
    expect(buildNativeTextSyncSignature(cleared)).toBe('');
    expect(
      hasVisibleTextLayer([{ ...base, textConfig: { ...base.textConfig, text: '   ' } }])
    ).toBe(false);
  });
});

describe('shouldUseNativeMultiLayer and visualizer stacking parity', () => {
  it('routes single video with overlay at or below its zIndex through D3D11 multi-layer merge', () => {
    const vid = { zIndex: 2 };
    const vizBehind = {
      enabled: true,
      mediaType: 'audio' as const,
      opacity: 100,
      fadeFactor: 1,
      zIndex: 1,
    };
    const vizAbove = { ...vizBehind, zIndex: 3 };
    const textBehind = {
      enabled: true,
      mediaType: 'text' as const,
      opacity: 100,
      fadeFactor: 1,
      zIndex: 2,
      textConfig: {
        text: 'LIVE',
        fontSize: 48,
        color: '#ffffff',
        bgColor: '#000000',
        bgOpacity: 0,
        align: 'center' as const,
        position: 'bottom' as const,
      },
    };
    const emptyTextBehind = {
      ...textBehind,
      textConfig: { ...textBehind.textConfig, text: '   ' },
    };

    expect(shouldUseNativeMultiLayer([vid], [], [vizAbove])).toBe(false);
    expect(shouldUseNativeMultiLayer([vid], [], [vizBehind])).toBe(true);
    expect(shouldUseNativeMultiLayer([vid], [], [textBehind])).toBe(true);
    expect(shouldUseNativeMultiLayer([vid], [], [emptyTextBehind])).toBe(false);
    expect(shouldUseNativeMultiLayer([vid], [], [{ ...vizBehind, enabled: false }])).toBe(false);
    expect(shouldUseNativeMultiLayer([vid], [], [{ ...vizBehind, opacity: 0 }])).toBe(false);
    // Solo visualizer (no video/image) does not need decoder pool.
    expect(shouldUseNativeMultiLayer([], [], [vizBehind])).toBe(false);
    // 2+ videos or any native static image always uses multi-layer.
    expect(shouldUseNativeMultiLayer([{ zIndex: 1 }, { zIndex: 2 }], [], [])).toBe(true);
    expect(shouldUseNativeMultiLayer([], [{}], [])).toBe(true);
  });

  it('builds solo and z-ordered multi-layer visualizer payloads with safe silent fallbacks', () => {
    const micViz = {
      id: 'viz-mic',
      mediaType: 'audio' as const,
      enabled: true,
      zIndex: 4,
      opacity: 90,
      fadeFactor: 1,
      blendMode: 'screen' as const,
      visualizerConfig: {
        mode: 'bars' as const,
        source: 'mic' as const,
        primaryColor: '#2fc4d9',
        secondaryColor: '#e8a547',
        sensitivity: 1.2,
        smoothing: 0.72,
        thickness: 3,
        glow: true,
      },
    };
    const musicViz = {
      ...micViz,
      id: 'viz-music',
      zIndex: 1,
      opacity: 100,
      blendMode: 'add' as const,
      visualizerConfig: { ...micViz.visualizerConfig, mode: 'circle' as const, source: 'track' as const },
    };

    const solo = buildNativeVisualizerPayloads(
      [micViz],
      { 'viz-mic': { bins: [10, 20], wave: [128, 160], bass: 0.5, mid: 0.3, high: 0.2 } },
      { blackout: false, masterOpacity: 100 }
    );
    expect(solo).toHaveLength(1);
    expect(solo[0].layer_id).toBe('viz-mic');
    expect(solo[0].opacity).toBeCloseTo(0.9, 5);
    expect(solo[0].frame.bins).toEqual([10, 20]);

    const stacked = buildNativeVisualizerPayloads(
      [micViz, musicViz],
      undefined,
      { blackout: false, masterOpacity: 50 }
    );
    expect(stacked.map((p) => p.layer_id)).toEqual(['viz-music', 'viz-mic']);
    expect(stacked[0].opacity).toBeCloseTo(0.5, 5);
    expect(stacked[1].opacity).toBeCloseTo(0.45, 5);
    expect(stacked[0].frame).toEqual({ bins: [], wave: [], bass: 0, mid: 0, high: 0 });
  });
});

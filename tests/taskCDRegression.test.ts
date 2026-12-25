import { describe, expect, it, vi } from 'vitest';
import {
  computeVisualizerFrameSignature,
  drawAudioVisualizer,
} from '../src/lib/visualizerRenderer';
import { resolvePerformanceProfile, resolvePreviewConfig } from '../src/lib/performance';
import { PlaybackEngine } from '../src/engine/PlaybackEngine';
import type { MediaAsset, ProjectData } from '../src/types';

function makeMockCtx() {
  const gradient = { addColorStop: vi.fn() };
  const raw = {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
    lineCap: '',
    lineJoin: '',
    lineWidth: 1,
    strokeStyle: '' as string | CanvasGradient,
    fillStyle: '' as string | CanvasGradient,
    shadowBlur: 0,
    shadowColor: '',
    globalAlpha: 1,
  };
  return { ctx: raw as unknown as CanvasRenderingContext2D, raw, gradient };
}

describe('Task C — visualizer rendering optimizations', () => {
  it('batches all 48 circle spokes into a single beginPath + stroke pass', () => {
    const { ctx, raw } = makeMockCtx();
    const bins = new Uint8Array(64).fill(180);

    drawAudioVisualizer(
      ctx,
      1280,
      720,
      { mode: 'circle', glow: false, thickness: 3 },
      { bins, wave: [], bass: 0.5, mid: 0.3, high: 0.2 }
    );

    expect(raw.save).toHaveBeenCalledTimes(1);
    expect(raw.restore).toHaveBeenCalledTimes(1);
    expect(raw.beginPath).toHaveBeenCalledTimes(2); // 1 ring + 1 batched spoke path
    expect(raw.stroke).toHaveBeenCalledTimes(2);
    expect(raw.moveTo).toHaveBeenCalledTimes(48);
    expect(raw.lineTo).toHaveBeenCalledTimes(48);
    expect(raw.shadowBlur).toBe(0);
  });

  it('uses a 2-pass glow without shadowBlur across all visualizer modes', () => {
    const modes = ['waveform', 'bars', 'mirror-bars', 'circle'] as const;
    const bins = new Uint8Array(64).fill(140);
    const wave = new Uint8Array(64).fill(160);

    for (const mode of modes) {
      const { ctx, raw } = makeMockCtx();
      let maxShadowBlur = 0;
      const origShadowDesc = Object.getOwnPropertyDescriptor(raw, 'shadowBlur');
      let currentBlur = 0;
      Object.defineProperty(raw, 'shadowBlur', {
        get: () => currentBlur,
        set: (v: number) => {
          currentBlur = v;
          if (v > maxShadowBlur) maxShadowBlur = v;
        },
        configurable: true,
      });

      drawAudioVisualizer(
        ctx,
        1280,
        720,
        { mode, glow: true, thickness: 3 },
        { bins, wave, bass: 0.6, mid: 0.4, high: 0.2 }
      );

      if (origShadowDesc) Object.defineProperty(raw, 'shadowBlur', origShadowDesc);
      expect(maxShadowBlur).toBe(0);
      expect(raw.save).toHaveBeenCalledTimes(1);
      expect(raw.restore).toHaveBeenCalledTimes(1);
      if (mode === 'circle') {
        expect(raw.stroke).toHaveBeenCalledTimes(4); // glow + crisp for ring and batched spokes
      } else if (mode === 'waveform') {
        expect(raw.stroke).toHaveBeenCalledTimes(2);
      } else {
        expect(raw.fillRect).toHaveBeenCalledTimes(64); // 32 glow + 32 crisp
      }
    }
  });

  it('caches linear gradients per context and invalidates on color or size change', () => {
    const { ctx, raw } = makeMockCtx();
    const other = makeMockCtx();
    const bins = new Uint8Array(64).fill(120);

    drawAudioVisualizer(
      ctx,
      1280,
      720,
      { mode: 'bars', primaryColor: '#2fc4d9', secondaryColor: '#f0a43a' },
      { bins, wave: [] }
    );
    drawAudioVisualizer(
      ctx,
      1280,
      720,
      { mode: 'bars', primaryColor: '#2fc4d9', secondaryColor: '#f0a43a' },
      { bins: new Uint8Array(64).fill(200), wave: [] }
    );
    expect(raw.createLinearGradient).toHaveBeenCalledTimes(1);

    // Changing color creates a new cached gradient.
    drawAudioVisualizer(
      ctx,
      1280,
      720,
      { mode: 'bars', primaryColor: '#ffffff', secondaryColor: '#f0a43a' },
      { bins, wave: [] }
    );
    expect(raw.createLinearGradient).toHaveBeenCalledTimes(2);

    // Changing canvas size creates a new cached gradient.
    drawAudioVisualizer(
      ctx,
      960,
      540,
      { mode: 'bars', primaryColor: '#ffffff', secondaryColor: '#f0a43a' },
      { bins, wave: [] }
    );
    expect(raw.createLinearGradient).toHaveBeenCalledTimes(3);

    // Separate contexts keep independent WeakMap caches.
    drawAudioVisualizer(
      other.ctx,
      960,
      540,
      { mode: 'bars', primaryColor: '#ffffff', secondaryColor: '#f0a43a' },
      { bins, wave: [] }
    );
    expect(other.raw.createLinearGradient).toHaveBeenCalledTimes(1);
  });

  it('updates visualizer frame signatures when bins, wave, bands, or config change', () => {
    const baseCfg = {
      mode: 'bars' as const,
      source: 'clip' as const,
      primaryColor: '#2fc4d9',
      secondaryColor: '#f0a43a',
      sensitivity: 1,
      smoothing: 0.72,
      thickness: 3,
      glow: true,
    };
    const binsA = new Uint8Array(32).fill(100);
    const waveA = new Uint8Array(32).fill(128);
    const sig1 = computeVisualizerFrameSignature(baseCfg, {
      bins: binsA,
      wave: waveA,
      bass: 0.2,
      mid: 0.3,
      high: 0.1,
    });
    const sig1Repeat = computeVisualizerFrameSignature(baseCfg, {
      bins: new Uint8Array(binsA),
      wave: new Uint8Array(waveA),
      bass: 0.2,
      mid: 0.3,
      high: 0.1,
    });
    expect(sig1Repeat).toBe(sig1);

    const binsB = new Uint8Array(binsA);
    binsB[12] = 101;
    expect(
      computeVisualizerFrameSignature(baseCfg, { bins: binsB, wave: waveA, bass: 0.2, mid: 0.3, high: 0.1 })
    ).not.toBe(sig1);

    const waveB = new Uint8Array(waveA);
    waveB[5] = 150;
    expect(
      computeVisualizerFrameSignature(baseCfg, { bins: binsA, wave: waveB, bass: 0.2, mid: 0.3, high: 0.1 })
    ).not.toBe(sig1);

    expect(
      computeVisualizerFrameSignature(baseCfg, { bins: binsA, wave: waveA, bass: 0.2, mid: 0.5, high: 0.1 })
    ).not.toBe(sig1);

    expect(
      computeVisualizerFrameSignature({ ...baseCfg, glow: false }, { bins: binsA, wave: waveA, bass: 0.2, mid: 0.3, high: 0.1 })
    ).not.toBe(sig1);

    expect(computeVisualizerFrameSignature(baseCfg, null).endsWith('|idle')).toBe(true);
  });
});

describe('Task C — Screen 2 eco preview throttling', () => {
  it('caps preview FPS and backing resolution when Screen 2 output is open with eco preview enabled', () => {
    const highProfile = resolvePerformanceProfile('high');
    const activeEco = resolvePreviewConfig({
      outputOpen: true,
      ecoPreviewWhileOutputOpen: true,
      width: 1920,
      height: 1080,
      profile: highProfile,
    });
    expect(activeEco).toEqual({ width: 960, height: 540, fpsCap: 15 });

    // Default (undefined) ecoPreviewWhileOutputOpen behaves as enabled.
    const defaultEco = resolvePreviewConfig({
      outputOpen: true,
      width: 3840,
      height: 2160,
      profile: highProfile,
    });
    expect(defaultEco).toEqual({ width: 960, height: 540, fpsCap: 15 });

    // Never upscales smaller configured output resolutions.
    const small = resolvePreviewConfig({
      outputOpen: true,
      ecoPreviewWhileOutputOpen: true,
      width: 640,
      height: 360,
      profile: highProfile,
    });
    expect(small).toEqual({ width: 640, height: 360, fpsCap: 15 });
  });

  it('restores full preview resolution and profile FPS cap when eco preview is off or output is closed', () => {
    const highProfile = resolvePerformanceProfile('high');
    const lowProfile = resolvePerformanceProfile('low-end');

    expect(
      resolvePreviewConfig({
        outputOpen: false,
        ecoPreviewWhileOutputOpen: true,
        width: 1920,
        height: 1080,
        profile: highProfile,
      })
    ).toEqual({ width: 1280, height: 720, fpsCap: undefined });

    expect(
      resolvePreviewConfig({
        outputOpen: true,
        ecoPreviewWhileOutputOpen: false,
        width: 1920,
        height: 1080,
        profile: lowProfile,
      })
    ).toEqual({ width: 1280, height: 720, fpsCap: 15 });
  });
});

describe('Task D1 — restoreLayersPaused', () => {
  const makeAsset = (overrides: Partial<MediaAsset>): MediaAsset => ({
    id: 'a1',
    path: 'D:\\shows\\loop.mp4',
    name: 'loop',
    folder: 'shows',
    mediaType: 'video',
    extension: '.mp4',
    duration: '00:10',
    durationSec: 10,
    url: 'http://asset.localhost/D%3A%5Cshows%5Cloop.mp4',
    available: true,
    ...overrides,
  });

  it('restores saved layers sorted by zIndex in a paused state while skipping missing media, camera, and mic layers', () => {
    const engine = new PlaybackEngine();
    const assets: MediaAsset[] = [
      makeAsset({ id: 'a-vid', path: 'D:\\shows\\bg.mp4', mediaType: 'video', durationSec: 12 }),
      makeAsset({
        id: 'a-img',
        path: 'D:\\shows\\logo.png',
        mediaType: 'image',
        extension: '.png',
        url: 'http://asset.localhost/logo.png',
      }),
      makeAsset({
        id: 'a-missing',
        path: 'D:\\shows\\offline.mp4',
        mediaType: 'video',
        available: false,
        url: undefined,
      }),
    ];

    const savedLayers: ProjectData['layers'] = [
      {
        id: 'layer-txt',
        name: 'Title',
        clipId: null,
        path: 'text://layer-txt',
        mediaType: 'text',
        zIndex: 10,
        enabled: true,
        volume: 0,
        opacity: 85,
        blendMode: 'screen',
        loop: false,
        mute: true,
        effects: {
          brightness: 110,
          contrast: 105,
          saturation: 100,
          hue: 0,
          blur: 0,
          invert: false,
          mirror: false,
        },
        textConfig: {
          text: 'VJEXA LIVE',
          fontSize: 72,
          color: '#ffffff',
          bgColor: '#000000',
          bgOpacity: 40,
          align: 'center',
          position: 'bottom',
        },
      },
      {
        id: 'layer-cam',
        name: 'Webcam',
        clipId: null,
        path: 'camera://layer-cam',
        mediaType: 'camera',
        zIndex: 2,
        enabled: true,
        volume: 0,
        opacity: 100,
        loop: false,
        mute: true,
      },
      {
        id: 'layer-mic',
        name: 'Mic Viz',
        clipId: null,
        path: 'visualizer://layer-mic',
        mediaType: 'audio',
        zIndex: 3,
        enabled: true,
        volume: 0,
        opacity: 100,
        loop: false,
        mute: true,
        visualizerConfig: {
          mode: 'bars',
          source: 'mic',
          primaryColor: '#2fc4d9',
          secondaryColor: '#f0a43a',
          sensitivity: 1.2,
          smoothing: 0.72,
          thickness: 3,
          glow: true,
        },
      },
      {
        id: 'layer-viz-clip',
        name: 'Spectrum',
        clipId: null,
        path: 'visualizer://layer-viz-clip',
        mediaType: 'audio',
        zIndex: 4,
        enabled: false,
        volume: 0,
        opacity: 70,
        blendMode: 'add',
        loop: false,
        mute: true,
        visualizerConfig: {
          mode: 'circle',
          source: 'clip',
          primaryColor: '#2fc4d9',
          secondaryColor: '#f0a43a',
          sensitivity: 1.5,
          smoothing: 0.65,
          thickness: 4,
          glow: true,
        },
      },
      {
        id: 'layer-missing',
        name: 'Offline',
        clipId: 'c-off',
        path: 'D:\\shows\\offline.mp4',
        mediaType: 'video',
        zIndex: 5,
        enabled: true,
        volume: 100,
        opacity: 100,
        loop: true,
        mute: false,
      },
      {
        id: 'layer-img',
        name: 'Logo',
        clipId: 'c-img',
        path: 'D:\\shows\\logo.png',
        mediaType: 'image',
        zIndex: 6,
        enabled: true,
        volume: 0,
        opacity: 60,
        blendMode: 'multiply',
        loop: false,
        mute: true,
      },
      {
        id: 'layer-vid',
        name: 'BG Loop',
        clipId: 'c-vid',
        path: 'D:\\shows\\bg.mp4',
        mediaType: 'video',
        zIndex: 1,
        enabled: true,
        volume: 80,
        opacity: 90,
        blendMode: 'normal',
        loop: true,
        mute: false,
        speed: 1.25,
      },
    ];

    const restored = engine.restoreLayersPaused(savedLayers, assets);
    expect(restored.map((l) => l.id)).toEqual([
      'layer-vid',
      'layer-viz-clip',
      'layer-img',
      'layer-txt',
    ]);

    for (const l of restored) {
      expect(l.playing).toBe(false);
      expect(l.ended).toBe(false);
      expect(l.fadeFactor).toBe(1);
      expect(l.positionMs).toBe(0);
    }

    expect(restored[0]).toMatchObject({
      assetId: 'a-vid',
      sourceUrl: 'http://asset.localhost/D%3A%5Cshows%5Cloop.mp4',
      opacity: 90,
      volume: 80,
      loop: true,
      speed: 1.25,
      durationMs: 12000,
    });
    expect(restored[1]).toMatchObject({
      enabled: false,
      opacity: 70,
      blendMode: 'add',
      visualizerConfig: { mode: 'circle', source: 'clip' },
    });
    expect(restored[2]).toMatchObject({
      assetId: 'a-img',
      blendMode: 'multiply',
      opacity: 60,
    });
    expect(restored[3]).toMatchObject({
      blendMode: 'screen',
      opacity: 85,
      textConfig: { text: 'VJEXA LIVE' },
      effects: { brightness: 110, contrast: 105 },
    });

    // Newly added layers must stack cleanly above the highest restored zIndex (10).
    const added = engine.addTextLayer('Top');
    expect(added.zIndex).toBeGreaterThan(10);
    engine.dispose();
  });

  it('mounts restored video and audio elements with preload=metadata, autoplay=false, and never calls play()', () => {
    const host = document.createElement('div');
    const created: Array<{
      el: HTMLMediaElement;
      playSpy: ReturnType<typeof vi.spyOn>;
    }> = [];
    const origCreateElement = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === 'video' || tag === 'audio') {
        const mediaEl = el as HTMLMediaElement;
        const playSpy = vi.spyOn(mediaEl, 'play').mockResolvedValue(undefined);
        vi.spyOn(mediaEl, 'pause').mockImplementation(() => {});
        vi.spyOn(mediaEl, 'load').mockImplementation(() => {});
        created.push({ el: mediaEl, playSpy });
      }
      return el;
    }) as typeof document.createElement);

    try {
      const engine = new PlaybackEngine();
      engine.setHostContainer(host);
      const assets: MediaAsset[] = [
        makeAsset({ id: 'v1', path: 'D:\\shows\\v.mp4', mediaType: 'video' }),
        makeAsset({
          id: 'au1',
          path: 'D:\\shows\\track.mp3',
          mediaType: 'audio',
          extension: '.mp3',
          url: 'http://asset.localhost/track.mp3',
        }),
      ];
      engine.restoreLayersPaused(
        [
          {
            id: 'l-v',
            name: 'V',
            clipId: 'c1',
            path: 'D:\\shows\\v.mp4',
            mediaType: 'video',
            zIndex: 1,
            enabled: true,
            volume: 100,
            opacity: 100,
            loop: true,
            mute: false,
          },
          {
            id: 'l-a',
            name: 'A',
            clipId: 'c2',
            path: 'D:\\shows\\track.mp3',
            mediaType: 'audio',
            zIndex: 2,
            enabled: true,
            volume: 90,
            opacity: 100,
            loop: false,
            mute: false,
          },
        ],
        assets
      );

      expect(created).toHaveLength(2);
      expect(host.children).toHaveLength(2);
      for (const { el, playSpy } of created) {
        expect(el.preload).toBe('metadata');
        expect(el.autoplay).toBe(false);
        expect(playSpy).not.toHaveBeenCalled();
      }
      engine.dispose();
    } finally {
      createSpy.mockRestore();
    }
  });
});

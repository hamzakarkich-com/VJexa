import { describe, expect, it, vi } from 'vitest';
import type { SceneSyncMessage } from '../src/types';
import { DEFAULT_LAYER_EFFECTS } from '../src/lib/media';
import {
  PreScaledImageCache,
  computeImageCacheKey,
  computePreScaleDimensions,
  computeSceneVisualSignature,
  computeVisibleLayers,
  getDirectMediaLayerId,
  hasNonNativeD3d11ImageLayer,
  hasVisibleImageLayer,
  isNativeD3d11StaticImageLayer,
  isStaticScene,
} from '../src/lib/imageOutput';

function makeImageLayer(
  overrides: Partial<NonNullable<SceneSyncMessage['layers']>[number]> = {}
): NonNullable<SceneSyncMessage['layers']>[number] {
  return {
    id: 'img-1',
    name: 'Photo 4K',
    mediaType: 'image',
    sourceUrl: 'asset://localhost/photo.jpg',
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
    effects: { ...DEFAULT_LAYER_EFFECTS },
    positionMs: 0,
    seekSeq: 0,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SceneSyncMessage> = {}): SceneSyncMessage {
  return {
    type: 'STATE_SNAPSHOT',
    blackout: false,
    flashActive: false,
    audioPulse: 0,
    transitionType: 'crossfade',
    masterOpacity: 100,
    outputWidth: 1920,
    outputHeight: 1080,
    fitMode: 'contain',
    layers: [makeImageLayer()],
    ...overrides,
  };
}

describe('getDirectMediaLayerId', () => {
  it('selects a single clean image or video layer for zero-copy fast path', () => {
    expect(getDirectMediaLayerId(makeSnapshot())).toBe('img-1');
    expect(
      getDirectMediaLayerId(makeSnapshot({ layers: [makeImageLayer({ id: 'vid-1', mediaType: 'video' })] }))
    ).toBe('vid-1');
  });

  it('rejects images when effects, blend modes, fades, blackout, or multiple layers are active', () => {
    expect(getDirectMediaLayerId(makeSnapshot({ blackout: true }))).toBeNull();
    expect(getDirectMediaLayerId(makeSnapshot({ flashActive: true }))).toBeNull();
    expect(getDirectMediaLayerId(makeSnapshot({ audioPulse: 0.2 }))).toBeNull();
    expect(getDirectMediaLayerId(makeSnapshot({ masterOpacity: 80 }))).toBeNull();

    expect(
      getDirectMediaLayerId(makeSnapshot({ layers: [makeImageLayer({ opacity: 90 })] }))
    ).toBeNull();
    expect(
      getDirectMediaLayerId(makeSnapshot({ layers: [makeImageLayer({ fadeFactor: 0.5 })] }))
    ).toBeNull();
    expect(
      getDirectMediaLayerId(makeSnapshot({ layers: [makeImageLayer({ fadingOut: true })] }))
    ).toBeNull();
    expect(
      getDirectMediaLayerId(makeSnapshot({ layers: [makeImageLayer({ blendMode: 'screen' })] }))
    ).toBeNull();
    expect(
      getDirectMediaLayerId(
        makeSnapshot({
          layers: [makeImageLayer({ effects: { ...DEFAULT_LAYER_EFFECTS, brightness: 120 } })],
        })
      )
    ).toBeNull();
    expect(
      getDirectMediaLayerId(
        makeSnapshot({
          layers: [makeImageLayer({ id: 'text-1', mediaType: 'text' })],
        })
      )
    ).toBeNull();
    expect(
      getDirectMediaLayerId(
        makeSnapshot({
          layers: [
            makeImageLayer({ id: 'vid-1', mediaType: 'video', zIndex: 1 }),
            makeImageLayer({ id: 'img-1', mediaType: 'image', zIndex: 2 }),
          ],
        })
      )
    ).toBeNull();
    const activeMod = {
      enabled: true,
      source: 'bass' as const,
      opacityAmount: 0,
      scaleAmount: 0.4,
      rotationDegAmount: 0,
      hueShiftDegAmount: 0,
      rgbSplitAmount: 0,
    };
    expect(
      getDirectMediaLayerId(
        makeSnapshot({
          layers: [makeImageLayer({ id: 'img-mod', mediaType: 'image', audioMod: activeMod })],
        })
      )
    ).toBeNull();
    expect(
      getDirectMediaLayerId(
        makeSnapshot({
          layers: [makeImageLayer({ id: 'vid-mod', mediaType: 'video', audioMod: activeMod })],
        })
      )
    ).toBeNull();
  });
});

describe('hasVisibleImageLayer', () => {
  it('detects visible image layers alone or layered with video', () => {
    expect(hasVisibleImageLayer([makeImageLayer()])).toBe(true);
    expect(
      hasVisibleImageLayer([
        makeImageLayer({ id: 'v', mediaType: 'video' }),
        makeImageLayer({ id: 'i', mediaType: 'image' }),
      ])
    ).toBe(true);
    expect(hasVisibleImageLayer([makeImageLayer({ enabled: false })])).toBe(false);
    expect(hasVisibleImageLayer([makeImageLayer({ opacity: 0 })])).toBe(false);
    expect(hasVisibleImageLayer([makeImageLayer({ fadeFactor: 0 })])).toBe(false);
    expect(hasVisibleImageLayer([makeImageLayer({ mediaType: 'video' })])).toBe(false);
  });
});

describe('isNativeD3d11StaticImageLayer & hasNonNativeD3d11ImageLayer', () => {
  it('accepts local static image extensions and rejects animated GIFs or remote/data URIs', () => {
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: 'C:\\visuals\\logo.png' })).toBe(true);
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: '/media/bg.JPEG' })).toBe(true);
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: '/media/overlay.webp' })).toBe(true);
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: '/media/card.bmp' })).toBe(true);

    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: '/media/loop.gif' })).toBe(false);
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: 'asset://localhost/photo.png' })).toBe(false);
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: 'data:image/png;base64,abc' })).toBe(false);
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: 'blob:http://localhost/1' })).toBe(false);
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: 'https://example.com/a.png' })).toBe(false);
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'image', path: '' })).toBe(false);
    expect(isNativeD3d11StaticImageLayer({ mediaType: 'video', path: '/media/clip.png' })).toBe(false);
  });

  it('flags only enabled visible non-native image layers for WebView2 fallback', () => {
    expect(
      hasNonNativeD3d11ImageLayer([makeImageLayer({ path: 'C:\\visuals\\logo.png' })] as never)
    ).toBe(false);
    expect(
      hasNonNativeD3d11ImageLayer([makeImageLayer({ path: 'C:\\visuals\\anim.gif' })] as never)
    ).toBe(true);
    expect(
      hasNonNativeD3d11ImageLayer([
        makeImageLayer({ path: 'C:\\visuals\\anim.gif', enabled: false }),
      ] as never)
    ).toBe(false);
    expect(
      hasNonNativeD3d11ImageLayer([
        makeImageLayer({ path: 'C:\\visuals\\anim.gif', opacity: 0 }),
      ] as never)
    ).toBe(false);
  });
});

describe('computeSceneVisualSignature & isStaticScene', () => {
  it('produces identical signatures on non-visual heartbeat ticks and changes on visual updates', () => {
    const base = computeSceneVisualSignature(makeSnapshot());
    const heartbeat = computeSceneVisualSignature(
      makeSnapshot({
        layers: [
          makeImageLayer({
            positionMs: 12500,
            seekSeq: 7,
            speed: 1.5,
            loop: true,
            name: 'Renamed',
          }),
        ],
      })
    );
    expect(heartbeat).toBe(base);

    expect(computeSceneVisualSignature(makeSnapshot({ fitMode: 'cover' }))).not.toBe(base);
    expect(computeSceneVisualSignature(makeSnapshot({ outputWidth: 1280 }))).not.toBe(base);
    expect(computeSceneVisualSignature(makeSnapshot({ blackout: true }))).not.toBe(base);
    expect(
      computeSceneVisualSignature(makeSnapshot({ layers: [makeImageLayer({ opacity: 50 })] }))
    ).not.toBe(base);
    expect(
      computeSceneVisualSignature(
        makeSnapshot({ layers: [makeImageLayer({ blendMode: 'multiply' })] })
      )
    ).not.toBe(base);
    expect(
      computeSceneVisualSignature(
        makeSnapshot({
          layers: [makeImageLayer({ effects: { ...DEFAULT_LAYER_EFFECTS, blur: 4 } })],
        })
      )
    ).not.toBe(base);
  });

  it('classifies static vs active scenes accurately', () => {
    expect(isStaticScene(makeSnapshot())).toBe(true);
    expect(isStaticScene(makeSnapshot({ layers: [makeImageLayer({ mediaType: 'video', playing: false })] }))).toBe(true);
    expect(isStaticScene(makeSnapshot({ layers: [makeImageLayer({ mediaType: 'video', playing: true, ended: true })] }))).toBe(true);
    expect(isStaticScene(makeSnapshot({ blackout: true, layers: [makeImageLayer({ mediaType: 'video', playing: true })] }))).toBe(true);
    expect(isStaticScene(makeSnapshot({ layers: [makeImageLayer({ mediaType: 'video', playing: true })] }))).toBe(false);
    expect(isStaticScene(makeSnapshot({ layers: [makeImageLayer({ mediaType: 'camera' })] }))).toBe(false);
    expect(isStaticScene(makeSnapshot({ layers: [makeImageLayer({ fadeFactor: 0.4 })] }))).toBe(false);
    expect(isStaticScene(makeSnapshot({ flashActive: true }))).toBe(false);
    expect(
      isStaticScene(
        makeSnapshot({
          layers: [
            makeImageLayer({
              audioMod: {
                enabled: true,
                source: 'beat',
                opacityAmount: 0.2,
                scaleAmount: 0.3,
                rotationDegAmount: 0,
                hueShiftDegAmount: 0,
                rgbSplitAmount: 0,
              },
            }),
          ],
        })
      )
    ).toBe(false);
  });

  it('tracks live audioModFrame changes in signature and disables occlusion culling for audioMod layers', () => {
    const activeMod = {
      enabled: true,
      source: 'energy' as const,
      opacityAmount: 0.3,
      scaleAmount: 0.5,
      rotationDegAmount: 0,
      hueShiftDegAmount: 0,
      rgbSplitAmount: 0,
    };
    const silentSnap = makeSnapshot({
      layers: [makeImageLayer({ audioMod: activeMod })],
      audioModFrame: { bass: 0, mid: 0, high: 0, energy: 0, beat: 0 },
    });
    const loudSnap = makeSnapshot({
      layers: [makeImageLayer({ audioMod: activeMod })],
      audioModFrame: { bass: 0.8, mid: 0.5, high: 0.2, energy: 0.7, beat: 0.4 },
    });
    expect(computeSceneVisualSignature(loudSnap)).not.toBe(
      computeSceneVisualSignature(silentSnap)
    );

    const cull = computeVisibleLayers(
      [
        makeImageLayer({ id: 'bg', zIndex: 0 }),
        makeImageLayer({ id: 'top-mod', zIndex: 1, audioMod: activeMod }),
      ],
      1920,
      1080,
      'cover',
      { masterOpacity: 100 }
    );
    expect(cull.visible.map((l) => l.id)).toEqual(['bg', 'top-mod']);
    expect(cull.culledCount).toBe(0);
  });
});

describe('PreScaledImageCache', () => {
  it('skips pre-scaling for images near or below output size and computes exact dimensions for 4K/8K', () => {
    expect(computePreScaleDimensions(1920, 1080, 1920, 1080, 'contain')).toBeNull();
    expect(computePreScaleDimensions(1280, 720, 1920, 1080, 'contain')).toBeNull();
    expect(computePreScaleDimensions(3840, 2160, 1920, 1080, 'contain')).toEqual({
      w: 1920,
      h: 1080,
    });
    expect(computePreScaleDimensions(7680, 4320, 1920, 1080, 'cover')).toEqual({
      w: 1920,
      h: 1080,
    });
    // Non-matching aspect ratio: 4000x4000 into 1920x1080
    expect(computePreScaleDimensions(4000, 4000, 1920, 1080, 'contain')).toEqual({
      w: 1080,
      h: 1080,
    });
    expect(computePreScaleDimensions(4000, 4000, 1920, 1080, 'cover')).toEqual({
      w: 1920,
      h: 1920,
    });
  });

  it('reuses cached surfaces, invalidates on URL/resize/fitMode changes, and disposes cleanly', () => {
    const createdCanvases: Array<{ width: number; height: number; getContext: () => { drawImage: ReturnType<typeof vi.fn>; imageSmoothingEnabled: boolean; imageSmoothingQuality: string } }> = [];
    const cache = new PreScaledImageCache({
      createCanvas: (w, h) => {
        const fakeCtx = {
          imageSmoothingEnabled: false,
          imageSmoothingQuality: 'low',
          drawImage: vi.fn(),
        };
        const fakeCanvas = {
          width: w,
          height: h,
          getContext: () => fakeCtx,
        };
        createdCanvases.push(fakeCanvas);
        return fakeCanvas as unknown as HTMLCanvasElement;
      },
    });

    const fakeImg = { complete: true, naturalWidth: 3840, naturalHeight: 2160 } as HTMLImageElement;

    // First draw creates one pre-scaled canvas
    const s1 = cache.getDrawSource('img-1', 'file://a.jpg', fakeImg, 1920, 1080, 'contain');
    const s2 = cache.getDrawSource('img-1', 'file://a.jpg', fakeImg, 1920, 1080, 'contain');
    expect(s1).toBe(s2);
    expect(createdCanvases).toHaveLength(1);
    expect(cache.hasKey('img-1', computeImageCacheKey('img-1', 'file://a.jpg', 1920, 1080, 'contain'))).toBe(true);

    // URL change invalidates and zeroes out previous canvas
    const s3 = cache.getDrawSource('img-1', 'file://b.jpg', fakeImg, 1920, 1080, 'contain');
    expect(s3).not.toBe(s1);
    expect(createdCanvases[0].width).toBe(0);
    expect(createdCanvases[0].height).toBe(0);

    // Output resize invalidates and zeroes out previous canvas
    const s4 = cache.getDrawSource('img-1', 'file://b.jpg', fakeImg, 1280, 720, 'contain');
    expect(s4).not.toBe(s3);
    expect(createdCanvases[1].width).toBe(0);

    // fitMode change invalidates and zeroes out previous canvas
    const s5 = cache.getDrawSource('img-1', 'file://b.jpg', fakeImg, 1280, 720, 'cover');
    expect(s5).not.toBe(s4);
    expect(createdCanvases[2].width).toBe(0);

    // prune removes missing layers and disposes canvas
    cache.prune(new Set(['other-layer']));
    expect(cache.size).toBe(0);
    expect(createdCanvases[3].width).toBe(0);
    expect(createdCanvases[3].height).toBe(0);
  });

  it('closes stale in-flight ImageBitmaps if layer is cleared before decode completes', async () => {
    let resolveBitmap!: (bmp: ImageBitmap) => void;
    const closeSpy = vi.fn();
    const cache = new PreScaledImageCache({
      createCanvas: (w, h) =>
        ({
          width: w,
          height: h,
          getContext: () => ({ drawImage: vi.fn(), imageSmoothingEnabled: true, imageSmoothingQuality: 'high' }),
        }) as unknown as HTMLCanvasElement,
      createBitmap: () =>
        new Promise<ImageBitmap>((resolve) => {
          resolveBitmap = resolve;
        }),
    });

    const fakeImg = { complete: true, naturalWidth: 3840, naturalHeight: 2160 } as HTMLImageElement;
    cache.getDrawSource('img-1', 'file://4k.png', fakeImg, 1920, 1080, 'contain');
    cache.clear();

    resolveBitmap({ width: 1920, height: 1080, close: closeSpy } as unknown as ImageBitmap);
    await Promise.resolve();
    await Promise.resolve();

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(cache.size).toBe(0);
  });

  it('keeps solo and stacked Live Visualizer scenes live in WebView2 compositor helpers', () => {
    const vizPausedWithExternalFrame = {
      id: 'viz-ext',
      name: 'Track Viz',
      mediaType: 'audio' as const,
      sourceUrl: '',
      zIndex: 2,
      enabled: true,
      playing: false,
      ended: false,
      opacity: 100,
      blendMode: 'screen' as const,
      fadeFactor: 1,
      loop: false,
      positionMs: 0,
      visualizerConfig: {
        mode: 'waveform' as const,
        source: 'track' as const,
        primaryColor: '#2fc4d9',
        secondaryColor: '#e8a547',
        sensitivity: 1.2,
        smoothing: 0.72,
        thickness: 3,
        glow: true,
      },
    };
    const imgLayer = {
      id: 'img-bg',
      name: 'bg.jpg',
      mediaType: 'image' as const,
      sourceUrl: 'file://bg.jpg',
      zIndex: 1,
      enabled: true,
      playing: false,
      ended: false,
      opacity: 100,
      blendMode: 'normal' as const,
      fadeFactor: 1,
      loop: false,
      positionMs: 0,
    };

    const soloSnap = {
      type: 'STATE_SNAPSHOT' as const,
      layers: [vizPausedWithExternalFrame],
      blackout: false,
      flashActive: false,
      audioPulse: 0,
      masterOpacity: 100,
      fitMode: 'contain' as const,
      visualizerFrames: {
        'viz-ext': { bins: [40, 80], wave: [128, 192], bass: 0.4, mid: 0.2, high: 0.1 },
      },
    };
    expect(getDirectMediaLayerId(soloSnap)).toBeNull();
    expect(isStaticScene(soloSnap)).toBe(false);
    expect(isStaticScene({ ...soloSnap, visualizerFrames: undefined })).toBe(true);

    const stackedSnap = {
      ...soloSnap,
      layers: [
        vizPausedWithExternalFrame,
        imgLayer,
        {
          id: 'txt-top',
          name: 'Label',
          mediaType: 'text' as const,
          sourceUrl: '',
          zIndex: 3,
          enabled: true,
          playing: false,
          ended: false,
          opacity: 100,
          blendMode: 'normal' as const,
          fadeFactor: 1,
          loop: false,
          positionMs: 0,
        },
      ],
    };
    expect(getDirectMediaLayerId(stackedSnap)).toBeNull();
    const culled = computeVisibleLayers(stackedSnap.layers, 1920, 1080, 'cover', {
      masterOpacity: 100,
    });
    expect(culled.visible.map((l) => l.id)).toEqual(['img-bg', 'viz-ext', 'txt-top']);
    expect(culled.culledCount).toBe(0);
  });
});

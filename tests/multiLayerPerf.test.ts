import { describe, expect, it, vi } from 'vitest';
import {
  computeVisibleLayers,
  createVsyncRenderScheduler,
  isOpaqueImageSource,
  type CullableLayer,
  type VideoFrameCallbackTarget,
} from '../src/lib/imageOutput';
import { WebGLCompositor } from '../src/lib/webglCompositor';
import { PlaybackEngine } from '../src/engine/PlaybackEngine';
import type { Clip } from '../src/types';

function makeLayer(overrides: Partial<CullableLayer> & { id: string; zIndex: number }): CullableLayer {
  return {
    mediaType: 'video',
    sourceUrl: `asset://${overrides.id}.mp4`,
    enabled: true,
    opacity: 100,
    blendMode: 'normal',
    fadeFactor: 1,
    fadingOut: false,
    ...overrides,
  };
}

function makeClip(id: string, mediaType: 'video' | 'image' = 'video'): Clip {
  return {
    id,
    assetId: `asset-${id}`,
    path: `C:/media/${id}.${mediaType === 'video' ? 'mp4' : 'jpg'}`,
    name: id,
    folder: 'Test',
    mediaType,
    extension: mediaType === 'video' ? '.mp4' : '.jpg',
    duration: '0:10',
    durationSec: 10,
    volume: 100,
    opacity: 100,
    blendMode: 'normal',
    loop: true,
    mute: true,
  };
}

describe('computeVisibleLayers occlusion culling', () => {
  it('hides all layers beneath an opaque full-frame normal video layer', () => {
    const layers = [
      makeLayer({ id: 'bg', zIndex: 1 }),
      makeLayer({ id: 'mid', zIndex: 2 }),
      makeLayer({ id: 'top-opaque', zIndex: 3 }),
      makeLayer({ id: 'hud-text', zIndex: 4, mediaType: 'text' }),
    ];

    const res = computeVisibleLayers(layers, 1920, 1080, 'cover');
    expect(res.occluderId).toBe('top-opaque');
    expect(res.culledCount).toBe(2);
    expect(res.visible.map((l) => l.id)).toEqual(['top-opaque', 'hud-text']);
  });

  it('keeps lower layers visible for screen/add/multiply, opacity < 100, fadeFactor < 1, fadingOut, or blur', () => {
    const base = [makeLayer({ id: 'bg', zIndex: 1 })];

    for (const blendMode of ['screen', 'add', 'multiply'] as const) {
      const res = computeVisibleLayers(
        [...base, makeLayer({ id: 'top', zIndex: 2, blendMode })],
        1920,
        1080,
        'cover'
      );
      expect(res.visible.map((l) => l.id)).toEqual(['bg', 'top']);
      expect(res.culledCount).toBe(0);
    }

    expect(
      computeVisibleLayers(
        [...base, makeLayer({ id: 'top', zIndex: 2, opacity: 90 })],
        1920,
        1080,
        'cover'
      ).visible.map((l) => l.id)
    ).toEqual(['bg', 'top']);

    expect(
      computeVisibleLayers(
        [...base, makeLayer({ id: 'top', zIndex: 2, fadeFactor: 0.7 })],
        1920,
        1080,
        'cover'
      ).visible.map((l) => l.id)
    ).toEqual(['bg', 'top']);

    expect(
      computeVisibleLayers(
        [...base, makeLayer({ id: 'top', zIndex: 2, fadingOut: true })],
        1920,
        1080,
        'cover'
      ).visible.map((l) => l.id)
    ).toEqual(['bg', 'top']);

    expect(
      computeVisibleLayers(
        [...base, makeLayer({ id: 'top', zIndex: 2, effects: { blur: 4 } })],
        1920,
        1080,
        'cover'
      ).visible.map((l) => l.id)
    ).toEqual(['bg', 'top']);

    // Lower masterOpacity makes even 100% normal layers translucent
    expect(
      computeVisibleLayers(
        [...base, makeLayer({ id: 'top', zIndex: 2 })],
        1920,
        1080,
        'cover',
        { masterOpacity: 80 }
      ).visible.map((l) => l.id)
    ).toEqual(['bg', 'top']);
  });

  it('keeps lower layers visible for letterboxed contain video, and culls only when full-frame aspect matches', () => {
    const layers = [
      makeLayer({ id: 'bg', zIndex: 1 }),
      makeLayer({ id: 'top', zIndex: 2 }),
    ];

    // 4:3 video in 16:9 canvas with contain mode leaves pillarbox bars -> must NOT cull
    const pillarboxed = computeVisibleLayers(layers, 1920, 1080, 'contain', {
      mediaDimensions: new Map([['top', { w: 1280, h: 960 }]]),
    });
    expect(pillarboxed.visible.map((l) => l.id)).toEqual(['bg', 'top']);
    expect(pillarboxed.culledCount).toBe(0);

    // Unknown dimensions in contain mode -> conservative, do NOT cull
    const unknown = computeVisibleLayers(layers, 1920, 1080, 'contain');
    expect(unknown.visible.map((l) => l.id)).toEqual(['bg', 'top']);
    expect(unknown.culledCount).toBe(0);

    // Matching 16:9 video in 16:9 canvas with contain mode covers 100% -> culls bg
    const exactFit = computeVisibleLayers(layers, 1920, 1080, 'contain', {
      mediaDimensions: new Map([['top', { w: 1280, h: 720 }]]),
    });
    expect(exactFit.visible.map((l) => l.id)).toEqual(['top']);
    expect(exactFit.culledCount).toBe(1);
  });

  it('distinguishes opaque JPEG/BMP images from alpha-capable PNG/WebP/GIF images', () => {
    expect(isOpaqueImageSource('asset://wall.jpg')).toBe(true);
    expect(isOpaqueImageSource('asset://wall.BMP?v=2')).toBe(true);
    expect(isOpaqueImageSource('data:image/jpeg;base64,abc')).toBe(true);
    expect(isOpaqueImageSource('asset://logo.png')).toBe(false);
    expect(isOpaqueImageSource('asset://sticker.webp')).toBe(false);
    expect(isOpaqueImageSource('asset://anim.gif')).toBe(false);
    expect(isOpaqueImageSource('asset://unknown-hash')).toBe(false);

    const pngOverlay = computeVisibleLayers(
      [
        makeLayer({ id: 'bg', zIndex: 1 }),
        makeLayer({ id: 'logo', zIndex: 2, mediaType: 'image', sourceUrl: 'asset://logo.png' }),
      ],
      1920,
      1080,
      'cover'
    );
    expect(pngOverlay.visible.map((l) => l.id)).toEqual(['bg', 'logo']);

    const jpgCover = computeVisibleLayers(
      [
        makeLayer({ id: 'bg', zIndex: 1 }),
        makeLayer({ id: 'photo', zIndex: 2, mediaType: 'image', sourceUrl: 'asset://photo.jpg' }),
      ],
      1920,
      1080,
      'cover'
    );
    expect(jpgCover.visible.map((l) => l.id)).toEqual(['photo']);
    expect(jpgCover.culledCount).toBe(1);
  });

  it('skips disabled and zero-opacity layers without counting them as occluded', () => {
    const res = computeVisibleLayers(
      [
        makeLayer({ id: 'disabled', zIndex: 1, enabled: false }),
        makeLayer({ id: 'zero-op', zIndex: 2, opacity: 0 }),
        makeLayer({ id: 'zero-fade', zIndex: 3, fadeFactor: 0 }),
        makeLayer({ id: 'active', zIndex: 4 }),
      ],
      1920,
      1080,
      'cover'
    );
    expect(res.visible.map((l) => l.id)).toEqual(['active']);
    expect(res.culledCount).toBe(0);
  });

  it('keeps lower layers visible when an opaque top layer has an active 2D transform', () => {
    const bg = makeLayer({ id: 'bg', zIndex: 1 });
    const transforms = [
      { offsetX: 20 },
      { offsetY: -15 },
      { scaleX: 0.5 },
      { scaleY: 0.8 },
      { rotationDeg: 15 },
    ];
    for (const fx of transforms) {
      const res = computeVisibleLayers(
        [bg, makeLayer({ id: 'top', zIndex: 2, effects: fx })],
        1920,
        1080,
        'cover'
      );
      expect(res.occluderId).toBe('bg');
      expect(res.culledCount).toBe(0);
      expect(res.visible.map((l) => l.id)).toEqual(['bg', 'top']);
    }
  });
});

describe('createVsyncRenderScheduler single-VSync coalescing', () => {
  it('coalesces 5 rapid video frame callbacks inside 1 frame into exactly 1 render', () => {
    let nowMs = 0;
    let nextRafId = 1;
    const rafQueue = new Map<number, () => void>();
    const onRender = vi.fn();

    const scheduler = createVsyncRenderScheduler({
      onRender,
      now: () => nowMs,
      requestAnimationFrame: (cb) => {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id) => {
        rafQueue.delete(id);
      },
    });

    const videoCallbacks: Array<() => void> = [];
    const fakeVideos: VideoFrameCallbackTarget[] = Array.from({ length: 5 }, (_, idx) => ({
      requestVideoFrameCallback: (cb) => {
        videoCallbacks.push(cb);
        return idx + 1;
      },
      cancelVideoFrameCallback: vi.fn(),
    }));

    scheduler.attachVideos(fakeVideos);
    expect(videoCallbacks).toHaveLength(5);

    // All 5 videos report new frames inside the same 16.6ms display interval
    for (const cb of videoCallbacks) {
      nowMs += 1;
      cb();
    }

    expect(onRender).not.toHaveBeenCalled();
    expect(rafQueue.size).toBe(1);

    // Flush the single VSync frame
    const [pendingCb] = [...rafQueue.values()];
    rafQueue.clear();
    pendingCb();
    expect(onRender).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('respects minIntervalMs FPS cap (e.g. 30 FPS on low-end mode)', () => {
    let nowMs = 0;
    let nextRafId = 1;
    let nextTimerId = 1;
    const rafQueue = new Map<number, () => void>();
    const timerQueue = new Map<number, { cb: () => void; delay: number }>();
    const onRender = vi.fn();

    const scheduler = createVsyncRenderScheduler({
      onRender,
      minIntervalMs: 33,
      now: () => nowMs,
      requestAnimationFrame: (cb) => {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id) => {
        rafQueue.delete(id);
      },
      setTimeout: (cb, ms) => {
        const id = nextTimerId++;
        timerQueue.set(id, { cb, delay: ms });
        return id;
      },
      clearTimeout: (id) => {
        timerQueue.delete(id);
      },
    });

    // Frame 1 renders immediately on next rAF
    scheduler.markDirty();
    expect(rafQueue.size).toBe(1);
    const f1 = [...rafQueue.values()][0];
    rafQueue.clear();
    f1();
    expect(onRender).toHaveBeenCalledTimes(1);

    // 10ms later, another dirty mark must wait via throttle timer instead of firing immediately
    nowMs = 10;
    scheduler.markDirty();
    expect(rafQueue.size).toBe(0);
    expect(timerQueue.size).toBe(1);
    const timerEntry = [...timerQueue.values()][0];
    expect(timerEntry.delay).toBe(23);

    // Advancing clock and firing timer queues the single rAF
    nowMs = 33;
    timerQueue.clear();
    timerEntry.cb();
    expect(rafQueue.size).toBe(1);
    const f2 = [...rafQueue.values()][0];
    rafQueue.clear();
    f2();
    expect(onRender).toHaveBeenCalledTimes(2);
    scheduler.dispose();
  });
});

describe('WebGLCompositor graceful Canvas2D fallback', () => {
  it('reports unavailable and returns false from render when WebGL context creation fails', () => {
    const fakeCanvas = {
      width: 640,
      height: 360,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const comp = new WebGLCompositor(fakeCanvas, {
      getContext: () => null,
    });
    expect(comp.isAvailable()).toBe(false);
    expect(comp.render([], 640, 360, 'contain', false)).toBe(false);
    comp.dispose();
  });

  it('handles webglcontextlost and webglcontextrestored cleanly', () => {
    const listeners = new Map<string, (e: Event) => void>();
    const fakeCanvas = {
      width: 640,
      height: 360,
      addEventListener: (type: string, fn: (e: Event) => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as HTMLCanvasElement;

    const makeMockGl = () => ({
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      COMPILE_STATUS: 3,
      LINK_STATUS: 4,
      ARRAY_BUFFER: 5,
      STATIC_DRAW: 6,
      FLOAT: 7,
      DEPTH_TEST: 8,
      CULL_FACE: 9,
      BLEND: 10,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 11,
      TEXTURE0: 12,
      COLOR_BUFFER_BIT: 13,
      createShader: () => ({}),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: () => true,
      deleteShader: vi.fn(),
      createProgram: () => ({}),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: () => true,
      deleteProgram: vi.fn(),
      createBuffer: () => ({}),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      getAttribLocation: () => 0,
      useProgram: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      disable: vi.fn(),
      enable: vi.fn(),
      pixelStorei: vi.fn(),
      getUniformLocation: () => ({}),
      uniform1i: vi.fn(),
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      activeTexture: vi.fn(),
      deleteTexture: vi.fn(),
    });

    const onContextLost = vi.fn();
    const onContextRestored = vi.fn();
    const comp = new WebGLCompositor(fakeCanvas, {
      getContext: () => makeMockGl() as unknown as WebGLRenderingContext,
      onContextLost,
      onContextRestored,
    });

    expect(comp.isAvailable()).toBe(true);

    // Simulate GPU driver reset / context lost
    const preventDefault = vi.fn();
    listeners.get('webglcontextlost')?.({ preventDefault } as unknown as Event);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(comp.isContextLost()).toBe(true);
    expect(comp.isAvailable()).toBe(false);
    expect(onContextLost).toHaveBeenCalledTimes(1);
    expect(comp.render([], 640, 360, 'contain', false)).toBe(false);

    // Simulate driver recovery / context restored
    listeners.get('webglcontextrestored')?.({} as Event);
    expect(comp.isContextLost()).toBe(false);
    expect(comp.isAvailable()).toBe(true);
    expect(onContextRestored).toHaveBeenCalledTimes(1);
    expect(comp.render([], 640, 360, 'contain', false)).toBe(true);
    comp.dispose();
  });
});

describe('PlaybackEngine low-end decoder warning & diagnostics', () => {
  it('warns gently when more than 4 video layers play simultaneously on low-end tier', () => {
    const engine = new PlaybackEngine();
    engine.setParallel(true);
    engine.setMaxLayers(8);
    engine.setPerformanceMode('low-end');

    for (let i = 1; i <= 4; i += 1) {
      engine.triggerClip(makeClip(`v${i}`, 'video'), `asset://v${i}.mp4`, true);
    }
    expect(engine.getDecoderWarning()).toBeNull();

    engine.triggerClip(makeClip('v5', 'video'), 'asset://v5.mp4', true);
    expect(engine.getDecoderWarning()).toContain('5 video layers active');

    // No warning in high mode
    engine.setPerformanceMode('high');
    expect(engine.getDecoderWarning()).toBeNull();

    engine.dispose();
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LAYER_EFFECTS,
  DEFAULT_OUTPUT_SETTINGS,
  buildCanvasFilter,
  sanitizeOutputSettings,
} from '../src/lib/media';
import { PreScaledImageCache } from '../src/lib/imageOutput';
import {
  computeOutputCanvasDimensions,
  detectHardwarePerformanceTier,
  normalizePerformanceMode,
  resolvePerformanceProfile,
  resolveWindowTopmostFlags,
} from '../src/lib/performance';

function makeFakeImage(w: number, h: number): HTMLImageElement {
  return {
    complete: true,
    naturalWidth: w,
    naturalHeight: h,
  } as unknown as HTMLImageElement;
}

function makeFakeCanvasFactory() {
  const created: Array<{
    width: number;
    height: number;
    smoothingQualities: string[];
    getContext: (type: string) => {
      imageSmoothingEnabled: boolean;
      imageSmoothingQuality: string;
      drawImage: ReturnType<typeof vi.fn>;
    };
  }> = [];

  const createCanvas = (w: number, h: number) => {
    const smoothingQualities: string[] = [];
    const ctx = {
      imageSmoothingEnabled: false,
      _quality: 'low',
      get imageSmoothingQuality() {
        return this._quality;
      },
      set imageSmoothingQuality(q: string) {
        this._quality = q;
        smoothingQualities.push(q);
      },
      drawImage: vi.fn(),
    };
    const canvas = {
      width: w,
      height: h,
      smoothingQualities,
      getContext: () => ctx,
    };
    created.push(canvas);
    return canvas as unknown as HTMLCanvasElement;
  };

  return { createCanvas, created };
}

describe('performance mode detection & profiles', () => {
  it('sanitizes unknown performance modes to auto', () => {
    expect(normalizePerformanceMode('low-end')).toBe('low-end');
    expect(normalizePerformanceMode('high')).toBe('high');
    expect(normalizePerformanceMode('auto')).toBe('auto');
    expect(normalizePerformanceMode('ultra')).toBe('auto');
    expect(normalizePerformanceMode(undefined)).toBe('auto');
  });

  it('auto-detects low-end hardware for weak CPU, low RAM, Intel HD/UHD, or software renderer', () => {
    expect(
      detectHardwarePerformanceTier({ hardwareConcurrency: 2, deviceMemory: 8 }).tier
    ).toBe('low-end');
    expect(
      detectHardwarePerformanceTier({ hardwareConcurrency: 4, deviceMemory: 16 }).tier
    ).toBe('low-end');
    expect(
      detectHardwarePerformanceTier({ hardwareConcurrency: 8, deviceMemory: 4 }).tier
    ).toBe('low-end');
    expect(
      detectHardwarePerformanceTier({
        hardwareConcurrency: 8,
        deviceMemory: 16,
        gpuRenderer: 'Intel(R) HD Graphics 4000',
      }).tier
    ).toBe('low-end');
    expect(
      detectHardwarePerformanceTier({
        hardwareConcurrency: 12,
        deviceMemory: 32,
        gpuClass: 'Software',
      }).tier
    ).toBe('low-end');
    expect(
      detectHardwarePerformanceTier({
        hardwareConcurrency: 12,
        deviceMemory: 32,
        gpuRenderer: 'NVIDIA GeForce RTX 4070',
      }).tier
    ).toBe('high');
  });

  it('resolves profile caps, smoothing, blur cap, and CSS flags for low-end vs high', () => {
    const low = resolvePerformanceProfile('low-end');
    expect(low.tier).toBe('low-end');
    expect(low.maxOutputCanvasWidth).toBe(1280);
    expect(low.maxOutputCanvasHeight).toBe(720);
    expect(low.smoothingQuality).toBe('low');
    expect(low.previewFpsCap).toBe(15);
    expect(low.outputFpsCap).toBe(30);
    expect(low.maxBlurPx).toBe(4);
    expect(low.disableHeavyCss).toBe(true);
    expect(low.imageCacheMaxBytes).toBe(32 * 1024 * 1024);

    const high = resolvePerformanceProfile('high');
    expect(high.tier).toBe('high');
    expect(high.maxOutputCanvasWidth).toBe(3840);
    expect(high.maxOutputCanvasHeight).toBe(2160);
    expect(high.smoothingQuality).toBe('high');
    expect(high.previewFpsCap).toBeUndefined();
    expect(high.outputFpsCap).toBe(60);
    expect(high.maxBlurPx).toBe(20);
    expect(high.disableHeavyCss).toBe(false);
  });

  it('caps Canvas2D output dimensions to 720p in low-end mode while preserving aspect ratio and never upscaling', () => {
    const low = resolvePerformanceProfile('low-end');
    expect(computeOutputCanvasDimensions(1920, 1080, low)).toEqual({
      width: 1280,
      height: 720,
    });
    expect(computeOutputCanvasDimensions(3840, 2160, low)).toEqual({
      width: 1280,
      height: 720,
    });
    expect(computeOutputCanvasDimensions(854, 480, low)).toEqual({
      width: 854,
      height: 480,
    });
    expect(computeOutputCanvasDimensions(1920, 1200, low)).toEqual({
      width: 1152,
      height: 720,
    });
  });

  it('caps blur > 4px in buildCanvasFilter when maxBlurPx is passed and stays none at defaults', () => {
    expect(buildCanvasFilter(DEFAULT_LAYER_EFFECTS, 0, 4)).toBe('none');
    expect(buildCanvasFilter({ blur: 18 }, 0, 4)).toBe('blur(4px)');
    expect(buildCanvasFilter({ blur: 3 }, 0, 4)).toBe('blur(3px)');
    expect(buildCanvasFilter({ blur: 18 }, 0)).toBe('blur(18px)');
  });
});

describe('PreScaledImageCache LRU eviction & memory budget', () => {
  it('evicts least-recently-used entry when exceeding maxEntries and disposes canvases', () => {
    const { createCanvas, created } = makeFakeCanvasFactory();
    const cache = new PreScaledImageCache({
      createCanvas,
      createBitmap: undefined,
      maxEntries: 2,
      maxMemoryBytes: 64 * 1024 * 1024,
      smoothingQuality: 'low',
    });

    const img = makeFakeImage(4000, 2000);
    cache.getDrawSource('layer-a', 'a.png', img, 1000, 500, 'contain');
    cache.getDrawSource('layer-b', 'b.png', img, 1000, 500, 'contain');
    expect(cache.size).toBe(2);
    expect(created[0].smoothingQualities).toEqual(['low']);

    // Touch layer-a so layer-b becomes least-recently-used
    cache.getDrawSource('layer-a', 'a.png', img, 1000, 500, 'contain');

    // Insert layer-c -> should evict layer-b (zeroing its canvas dimensions)
    cache.getDrawSource('layer-c', 'c.png', img, 1000, 500, 'contain');
    expect(cache.size).toBe(2);
    expect(created[0].width).toBe(1000); // layer-a kept
    expect(created[1].width).toBe(0); // layer-b evicted & disposed
    expect(created[1].height).toBe(0);
    expect(created[2].width).toBe(1000); // layer-c kept
  });

  it('enforces maxMemoryBytes budget and calls ImageBitmap.close() on eviction/clear', async () => {
    const { createCanvas } = makeFakeCanvasFactory();
    const closeSpyA = vi.fn();
    const closeSpyB = vi.fn();
    const resizeQualities: string[] = [];
    let nextClose = closeSpyA;

    const cache = new PreScaledImageCache({
      createCanvas,
      maxEntries: 10,
      // Each 500x250 RGBA entry is 500 * 250 * 4 = 500,000 bytes.
      // Cap allows 1 entry (700,000 bytes) so inserting the 2nd evicts the 1st.
      maxMemoryBytes: 700_000,
      smoothingQuality: 'medium',
      createBitmap: async (_img, opts) => {
        resizeQualities.push(opts.resizeQuality);
        const close = nextClose;
        return {
          width: opts.resizeWidth,
          height: opts.resizeHeight,
          close,
        } as unknown as ImageBitmap;
      },
    });

    const img = makeFakeImage(2000, 1000);
    cache.getDrawSource('a', 'a.png', img, 500, 250, 'contain');
    await Promise.resolve();
    expect(cache.memoryBytes).toBe(500_000);

    nextClose = closeSpyB;
    cache.getDrawSource('b', 'b.png', img, 500, 250, 'contain');
    await Promise.resolve();
    expect(cache.size).toBe(1);
    expect(cache.memoryBytes).toBe(500_000);
    expect(closeSpyA).toHaveBeenCalledTimes(1);
    expect(resizeQualities).toEqual(['medium', 'medium']);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.memoryBytes).toBe(0);
    expect(closeSpyB).toHaveBeenCalledTimes(1);
  });
});

describe('outputAlwaysOnTop preference & focus-safe window rules', () => {
  it('defaults outputAlwaysOnTop to true and performanceMode to auto', () => {
    expect(DEFAULT_OUTPUT_SETTINGS.outputAlwaysOnTop).toBe(true);
    expect(DEFAULT_OUTPUT_SETTINGS.performanceMode).toBe('auto');

    const sanitizedDefault = sanitizeOutputSettings({});
    expect(sanitizedDefault.outputAlwaysOnTop).toBe(true);
    expect(sanitizedDefault.performanceMode).toBe('auto');

    const sanitizedCustom = sanitizeOutputSettings({
      outputAlwaysOnTop: false,
      performanceMode: 'low-end',
    });
    expect(sanitizedCustom.outputAlwaysOnTop).toBe(false);
    expect(sanitizedCustom.performanceMode).toBe('low-end');
  });

  it('enforces non-activating, taskbar-hidden topmost flags', () => {
    expect(resolveWindowTopmostFlags(undefined)).toEqual({
      alwaysOnTop: true,
      noActivate: true,
      showWindow: true,
      skipTaskbar: true,
    });
    expect(resolveWindowTopmostFlags(false)).toEqual({
      alwaysOnTop: false,
      noActivate: true,
      showWindow: true,
      skipTaskbar: true,
    });
  });
});

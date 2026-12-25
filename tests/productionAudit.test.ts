import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VISUALIZER_CONFIG } from '../src/lib/media';
import { computeVisualizerFrameSignature } from '../src/lib/visualizerRenderer';
import { WebGLCompositor } from '../src/lib/webglCompositor';
import { MidiController } from '../src/lib/midi';
import { AudioReactiveEngine } from '../src/lib/audioReactive';
import { PreScaledImageCache } from '../src/lib/imageOutput';

function createMockWebGLContext(options?: { failTexImage2D?: () => boolean }) {
  let textureId = 1;
  const deletedTextures: number[] = [];
  const clearColors: Array<[number, number, number, number]> = [];
  const uniform1fCalls: Array<[string, number]> = [];
  let texImage2DCalls = 0;

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    BLEND: 0x0be2,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9240,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    COLOR_BUFFER_BIT: 0x4000,
    TRIANGLE_STRIP: 0x0005,
    ONE: 1,
    ZERO: 0,
    ONE_MINUS_SRC_COLOR: 0x0301,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    DST_COLOR: 0x0306,

    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => ({})),
    deleteBuffer: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    useProgram: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    disable: vi.fn(),
    enable: vi.fn(),
    pixelStorei: vi.fn(),
    getUniformLocation: vi.fn((_prog: unknown, name: string) => ({ name })),
    uniform1i: vi.fn(),
    uniform1f: vi.fn((loc: { name: string }, value: number) => {
      uniform1fCalls.push([loc.name, value]);
    }),
    uniform2f: vi.fn(),
    viewport: vi.fn(),
    clearColor: vi.fn((r: number, g: number, b: number, a: number) => {
      clearColors.push([r, g, b, a]);
    }),
    clear: vi.fn(),
    activeTexture: vi.fn(),
    blendFunc: vi.fn(),
    drawArrays: vi.fn(),
    createTexture: vi.fn(() => ({ id: textureId++ })),
    deleteTexture: vi.fn((tex: { id: number }) => {
      deletedTextures.push(tex.id);
    }),
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(() => {
      texImage2DCalls += 1;
      if (options?.failTexImage2D?.()) {
        throw new Error('tainted or unready source');
      }
    }),
    texSubImage2D: vi.fn(),
  };

  return {
    gl: gl as unknown as WebGLRenderingContext,
    deletedTextures,
    clearColors,
    uniform1fCalls,
    getTexImage2DCalls: () => texImage2DCalls,
  };
}

describe('Production audit regressions', () => {
  it('detects FFT bin and waveform sample changes beyond indices 0 and 4', () => {
    const cfg = { ...DEFAULT_VISUALIZER_CONFIG };
    const binsA = new Uint8Array(32);
    const waveA = new Uint8Array(64).fill(128);
    const binsB = new Uint8Array(binsA);
    binsB[19] = 210;
    const waveB = new Uint8Array(waveA);
    waveB[41] = 240;

    const sigA = computeVisualizerFrameSignature(cfg, {
      bass: 0.2,
      mid: 0.3,
      high: 0.1,
      bins: binsA,
      wave: waveA,
    });
    const sigSame = computeVisualizerFrameSignature(cfg, {
      bass: 0.2,
      mid: 0.3,
      high: 0.1,
      bins: new Uint8Array(binsA),
      wave: new Uint8Array(waveA),
    });
    const sigBinChanged = computeVisualizerFrameSignature(cfg, {
      bass: 0.2,
      mid: 0.3,
      high: 0.1,
      bins: binsB,
      wave: waveA,
    });
    const sigWaveChanged = computeVisualizerFrameSignature(cfg, {
      bass: 0.2,
      mid: 0.3,
      high: 0.1,
      bins: binsA,
      wave: waveB,
    });
    const sigIdle = computeVisualizerFrameSignature(cfg, null);

    expect(sigA).toBe(sigSame);
    expect(sigBinChanged).not.toBe(sigA);
    expect(sigWaveChanged).not.toBe(sigA);
    expect(sigIdle).toContain('|idle');
  });

  it('blends WebGL flash overlay instead of clearing the scene to flat gray', () => {
    const mock = createMockWebGLContext();
    const canvas = {
      width: 640,
      height: 360,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const compositor = new WebGLCompositor(canvas, { getContext: () => mock.gl });
    expect(compositor.isAvailable()).toBe(true);

    const ok = compositor.render(
      [
        {
          id: 'layer-1',
          source: {} as HTMLImageElement,
          sourceKey: 'img:1',
          mediaWidth: 640,
          mediaHeight: 360,
          frameToken: 1,
          opacity: 1,
          blendMode: 'normal',
          wipeCutoff: 1,
          audioPulse: 0,
          maxBlurPx: 0,
        },
      ],
      640,
      360,
      'contain',
      true
    );

    expect(ok).toBe(true);
    // Only the initial black clear should happen — never a gray clear replacing the scene.
    expect(mock.clearColors).toEqual([[0, 0, 0, 1]]);
    expect(mock.uniform1fCalls.some(([name, v]) => name === 'u_flashAlpha' && Math.abs(v - 0.92) < 1e-4)).toBe(
      true
    );
    const lastWipe = [...mock.uniform1fCalls].reverse().find(([name]) => name === 'u_wipeX');
    const lastMult = [...mock.uniform1fCalls].reverse().find(([name]) => name === 'u_isMultiply');
    expect(lastWipe?.[1]).toBe(1);
    expect(lastMult?.[1]).toBe(0);
    compositor.dispose();
  });

  it('deletes uninitialized GPU texture on upload failure and avoids retrying the same broken frame', () => {
    let shouldFail = true;
    const mock = createMockWebGLContext({ failTexImage2D: () => shouldFail });
    const canvas = {
      width: 640,
      height: 360,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const compositor = new WebGLCompositor(canvas, { getContext: () => mock.gl });
    const item = {
      id: 'layer-bad',
      source: {} as HTMLVideoElement,
      sourceKey: 'vid:bad',
      mediaWidth: 640,
      mediaHeight: 360,
      frameToken: 10,
      opacity: 1,
      blendMode: 'normal' as const,
      wipeCutoff: 1,
      audioPulse: 0,
      maxBlurPx: 0,
    };

    expect(compositor.render([item], 640, 360, 'contain', false)).toBe(false);
    expect(compositor.getTextureCount()).toBe(0);
    expect(mock.deletedTextures.length).toBe(1);
    expect(mock.getTexImage2DCalls()).toBe(1);

    // Repeating the exact same failing frame token does not thrash texImage2D again.
    expect(compositor.render([item], 640, 360, 'contain', false)).toBe(false);
    expect(mock.getTexImage2DCalls()).toBe(1);

    // Advancing to a new frame token retries cleanly and succeeds once valid.
    shouldFail = false;
    expect(compositor.render([{ ...item, frameToken: 11 }], 640, 360, 'contain', false)).toBe(true);
    expect(mock.getTexImage2DCalls()).toBe(2);
    expect(compositor.getTextureCount()).toBe(1);

    compositor.dispose();
  });

  it('ignores stale MidiController.connect() resolution after disconnect()', async () => {
    let resolveAccess!: (val: unknown) => void;
    const fakeInput = {
      id: 'in-1',
      name: 'Launchpad',
      manufacturer: 'Novation',
      onmidimessage: null as ((ev: unknown) => void) | null,
    };
    const fakeAccess = {
      inputs: new Map([['in-1', fakeInput]]),
      onstatechange: null as (() => void) | null,
    };

    const originalNav = Object.getOwnPropertyDescriptor(navigator, 'requestMIDIAccess');
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      value: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveAccess = resolve;
          })
      ),
    });

    try {
      const midi = new MidiController();
      const onDevices = vi.fn();
      midi.setHandlers(() => {}, onDevices);

      const pending = midi.connect();
      midi.disconnect();
      resolveAccess(fakeAccess);
      const inputs = await pending;

      expect(inputs).toEqual([]);
      expect(fakeInput.onmidimessage).toBeNull();
      expect(fakeAccess.onstatechange).toBeNull();
    } finally {
      if (originalNav) {
        Object.defineProperty(navigator, 'requestMIDIAccess', originalNav);
      } else {
        delete (navigator as unknown as Record<string, unknown>).requestMIDIAccess;
      }
    }
  });

  it('stops retrying getUserMedia fallback candidates after AudioReactiveEngine.stop()', async () => {
    let rejectFirst!: (err: unknown) => void;
    const getUserMedia = vi.fn(
      () =>
        new Promise<MediaStream>((_resolve, reject) => {
          rejectFirst = reject;
        })
    );
    const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    try {
      const engine = new AudioReactiveEngine();
      const pending = engine.start({ deviceId: 'missing-mic-id' });
      expect(getUserMedia).toHaveBeenCalledTimes(1);

      engine.stop();
      const err = new Error('Device not found');
      err.name = 'NotFoundError';
      rejectFirst(err);

      const res = await pending;
      expect(res).toEqual({ deviceId: '', label: '', usedFallback: false });
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    } finally {
      if (originalMediaDevices) {
        Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
      } else {
        delete (navigator as unknown as Record<string, unknown>).mediaDevices;
      }
    }
  });

  it('falls back to original image and releases temp canvas when drawImage throws or 2D context is null', () => {
    const fakeImg = { complete: true, naturalWidth: 3840, naturalHeight: 2160 } as HTMLImageElement;

    const throwingCanvas = {
      width: 1920,
      height: 1080,
      getContext: () => ({
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low',
        drawImage: () => {
          throw new Error('corrupt image buffer');
        },
      }),
    };
    const throwingCache = new PreScaledImageCache({
      createCanvas: () => throwingCanvas as unknown as HTMLCanvasElement,
    });

    expect(
      throwingCache.getDrawSource('img-bad', 'file://bad.jpg', fakeImg, 1920, 1080, 'contain')
    ).toBe(fakeImg);
    expect(throwingCanvas.width).toBe(0);
    expect(throwingCanvas.height).toBe(0);
    expect(throwingCache.size).toBe(0);

    const nullCtxCanvas = {
      width: 1920,
      height: 1080,
      getContext: () => null,
    };
    const nullCtxCache = new PreScaledImageCache({
      createCanvas: () => nullCtxCanvas as unknown as HTMLCanvasElement,
    });

    expect(
      nullCtxCache.getDrawSource('img-noctx', 'file://noctx.jpg', fakeImg, 1920, 1080, 'contain')
    ).toBe(fakeImg);
    expect(nullCtxCanvas.width).toBe(0);
    expect(nullCtxCanvas.height).toBe(0);
    expect(nullCtxCache.size).toBe(0);
  });
});

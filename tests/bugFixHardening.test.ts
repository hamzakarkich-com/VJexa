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

import { compareSemver } from '../src/lib/remoteConfig';

describe('remote-config metadata sync', () => {
  it('points recommendedVersion at >= 0.2.2 and rolling stable channel without Nightly copy', () => {
    const raw = readFileSync(resolve(process.cwd(), 'remote-config/vjexa-config.json'), 'utf8');
    const cfg = JSON.parse(raw) as {
      updatePolicy: {
        recommendedVersion: string;
        releaseNotesOverrides?: Record<string, { title: string; notes: string }>;
      };
      announcements?: Array<{ id: string; title: string; message: string; linkUrl?: string }>;
    };

    expect(compareSemver(cfg.updatePolicy.recommendedVersion, '0.2.2')).toBeGreaterThanOrEqual(0);
    expect(cfg.updatePolicy.releaseNotesOverrides?.['0.2.2']?.title).toContain('0.2.2');
    expect(raw.toLowerCase()).not.toContain('nightly');

    const activeAnnouncement = cfg.announcements?.find((a) =>
      /^vjexa-\d+-\d+-\d+(?:-[0-9A-Za-z.-]+)?-release$/.test(a.id)
    );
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

describe('deep audit regression checks', () => {
  it('replays ended layers from inPointSec instead of resetting to 0', async () => {
    const { PlaybackEngine } = await import('../src/engine/PlaybackEngine');
    const engine = new PlaybackEngine();
    const layer = engine.triggerClip({
      id: 'clip-trim',
      name: 'Trimmed Loop',
      path: 'C:\\clips\\trim.mp4',
      url: 'asset://trim.mp4',
      mediaType: 'video',
      duration: '00:10',
      durationSec: 10,
      volume: 100,
      opacity: 100,
      blendMode: 'normal',
      loop: false,
      mute: false,
      speed: 1,
      inPointSec: 3.5,
      outPointSec: 8,
    });

    // Simulate natural end of clip in headless mode
    const internalLayers = (engine as unknown as { layers: Array<{ id: string; ended: boolean; playing: boolean; positionMs: number }> }).layers;
    const internal = internalLayers.find((l) => l.id === layer.id);
    expect(internal).toBeTruthy();
    if (internal) {
      internal.ended = true;
      internal.playing = false;
      internal.positionMs = 8000;
    }

    engine.togglePlayPause(layer.id);
    const updated = engine.getLayers().find((l) => l.id === layer.id);
    expect(updated?.ended).toBe(false);
    expect(updated?.playing).toBe(true);
    expect(updated?.positionMs).toBe(3500);

    engine.dispose();
  });

  it('stops camera layer automatically when all MediaStream tracks end', async () => {
    const { PlaybackEngine } = await import('../src/engine/PlaybackEngine');
    const engine = new PlaybackEngine();

    let onEnded: (() => void) | null = null;
    const mockTrack = {
      readyState: 'live',
      stop: () => {
        mockTrack.readyState = 'ended';
      },
      addEventListener: (ev: string, cb: () => void) => {
        if (ev === 'ended') onEnded = cb;
      },
    };
    const mockStream = {
      getTracks: () => [mockTrack],
    } as unknown as MediaStream;

    const cam = engine.addCameraLayer('USB Cam', mockStream);
    expect(engine.getLayers().some((l) => l.id === cam.id)).toBe(true);
    expect(onEnded).not.toBeNull();

    mockTrack.readyState = 'ended';
    onEnded?.();

    expect(engine.getLayers().some((l) => l.id === cam.id)).toBe(false);
    engine.dispose();
  });

  it('keeps native media picker extensions aligned with Rust AUDIO_EXTS', () => {
    const bridge = readFileSync(resolve(process.cwd(), 'src/lib/tauriBridge.ts'), 'utf8');
    const libRs = readFileSync(resolve(process.cwd(), 'src-tauri/src/lib.rs'), 'utf8');
    const audioMatch = libRs.match(/const AUDIO_EXTS:\s*&\[&str\]\s*=\s*&\[([^\]]+)\];/);
    expect(audioMatch).toBeTruthy();
    const audioExts = (audioMatch?.[1] ?? '')
      .split(',')
      .map((s) => s.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
    expect(audioExts.length).toBeGreaterThan(0);

    const pickerSection = bridge.slice(
      bridge.indexOf('export async function nativePickMediaFiles'),
      bridge.indexOf('export async function nativePickOpenProjectPath')
    );
    for (const ext of audioExts) {
      expect(pickerSection).toContain(`'${ext}'`);
    }
  });

  it('protects importNativePaths, WebGL context callbacks, and native ZIP32 overflow math', () => {
    const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const importSection = app.slice(
      app.indexOf('const importNativePaths'),
      app.indexOf('// Import browser File objects')
    );
    expect(importSection).toContain('} catch {');

    const keySection = app.slice(
      app.indexOf('const onKeyDown = (e: KeyboardEvent)'),
      app.indexOf('window.addEventListener(\'keydown\', onKeyDown)')
    );
    expect(keySection).toContain('midiDialogOpen');
    expect(keySection).toContain('cameraDialogOpen');
    expect(keySection).toContain('pendingPermission');
    expect(keySection).toContain('audioInputPrompt');

    const sceneCanvas = readFileSync(resolve(process.cwd(), 'src/components/SceneCanvas.tsx'), 'utf8');
    expect(sceneCanvas).toContain('scheduleDirtyRef.current()');

    const remoteOut = readFileSync(resolve(process.cwd(), 'src/components/RemoteOutputWindow.tsx'), 'utf8');
    expect(remoteOut).not.toContain("'loadedmetadata', startPlayback, { once: true");
    expect(remoteOut).not.toContain("'loadeddata', resumeIfNeeded, { once: true");

    const zipExport = readFileSync(resolve(process.cwd(), 'src/lib/zipExport.ts'), 'utf8');
    expect(zipExport).toContain('offset + centralSize + ZIP_EOCD_BYTES > MAX_ZIP_UINT32');

    const overlayCache = readFileSync(resolve(process.cwd(), 'src/lib/webglCompositor.ts'), 'utf8');
    expect(overlayCache).toContain('ctx.save();');
    expect(overlayCache).toContain('ctx.restore();');
  });

  it('keeps Rust permission deferral cleanup and finite D3D11 effect clamping intact', () => {
    const perms = readFileSync(resolve(process.cwd(), 'src-tauri/src/permissions.rs'), 'utf8');
    expect(perms).toContain('let _ = pending.deferral.Complete();');
    expect(perms).toContain('perm_state.take_pending_kind(id)');
    expect(perms).toContain('COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES');
    expect(perms).toContain('COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY');
    expect(perms).toContain('apply_args_decision(&args, false);');

    const nativeMod = readFileSync(resolve(process.cwd(), 'src-tauri/src/native_engine/mod.rs'), 'utf8');
    expect(nativeMod).toContain('if v.is_finite()');

    const d3d11 = readFileSync(resolve(process.cwd(), 'src-tauri/src/native_engine/d3d11_backend.rs'), 'utf8');
    expect(d3d11).toContain('CreateRenderTargetView returned None');
    expect(d3d11).toContain('let half_w = ((width + 1) / 2).max(1);');
    expect(d3d11).toContain('let half_h = ((height + 1) / 2).max(1);');
  });

  it('guards probe_media extensions, remote-config URL credentials, mic test unmount cleanup, and browser popup close fallback', () => {
    const libRs = readFileSync(resolve(process.cwd(), 'src-tauri/src/lib.rs'), 'utf8');
    const probeSection = libRs.slice(
      libRs.indexOf('async fn probe_media'),
      libRs.indexOf('fn run_ffmpeg_thumbnail')
    );
    expect(probeSection).toContain('classify_extension(path).is_none()');

    const verifyScript = readFileSync(resolve(process.cwd(), 'scripts/verify-remote-config.mjs'), 'utf8');
    expect(verifyScript).toContain('u.username || u.password');
    expect(verifyScript).toContain('typeof entry !== \'object\'');

    const settings = readFileSync(resolve(process.cwd(), 'src/components/SettingsDialog.tsx'), 'utf8');
    const micStartSection = settings.slice(
      settings.indexOf('const startMicTest ='),
      settings.indexOf('useEffect(() => {\n    mountedRef.current = true;')
    );
    expect(micStartSection).toContain('if (!mountedRef.current) {\n          testEngine.stop();');

    const remoteOut = readFileSync(resolve(process.cwd(), 'src/components/RemoteOutputWindow.tsx'), 'utf8');
    expect(remoteOut).toContain('if (!closed) window.close();');
  });

  it('guards non-finite seek positions and prevents playback behind blackout', async () => {
    const { PlaybackEngine } = await import('../src/engine/PlaybackEngine');
    const engine = new PlaybackEngine();
    const layer = engine.triggerClip(
      {
        id: 'audit-blk',
        assetId: 'asset_audit_blk',
        path: 'C:\\Media\\blk.mp4',
        name: 'Blk',
        folder: 'Media',
        mediaType: 'video',
        extension: '.mp4',
        duration: '0:10',
        durationSec: 10,
        volume: 80,
        opacity: 100,
        blendMode: 'normal',
        loop: true,
        mute: false,
      },
      'blob:audit-blk'
    );

    engine.seek(layer.id, Number.NaN);
    expect(engine.getLayers()[0].positionMs).toBe(0);
    engine.seek(layer.id, Number.POSITIVE_INFINITY);
    expect(engine.getLayers()[0].positionMs).toBe(0);

    engine.setBlackout(true);
    expect(engine.getLayers()[0].playing).toBe(false);

    // Clicking Play or Resume All while blacked out must not decode muted behind blackout
    engine.resumeAll();
    expect(engine.getLayers()[0].playing).toBe(false);

    // Restoring blackout resumes the layer cleanly
    engine.setBlackout(false);
    expect(engine.getLayers()[0].playing).toBe(true);

    engine.dispose();
  });

  it('caches OverlayCanvasCache per resolution without thrashing and prunes by layerId', async () => {
    const { OverlayCanvasCache } = await import('../src/lib/webglCompositor');
    const cache = new OverlayCanvasCache();
    let draws = 0;

    // jsdom lacks real 2D canvas contexts, so verify source contract and mock getContext
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function () {
      return {
        clearRect: () => {},
        save: () => {},
        restore: () => {},
      } as unknown as CanvasRenderingContext2D;
    } as unknown as typeof HTMLCanvasElement.prototype.getContext;

    try {
      const a1 = cache.getOrRender('layer-1', 'hello', 1280, 720, () => {
        draws += 1;
      });
      const b1 = cache.getOrRender('layer-1', 'hello', 1920, 1080, () => {
        draws += 1;
      });
      expect(draws).toBe(2);

      // Re-reading both sizes must hit cache without incrementing version or redrawing
      const a2 = cache.getOrRender('layer-1', 'hello', 1280, 720, () => {
        draws += 1;
      });
      const b2 = cache.getOrRender('layer-1', 'hello', 1920, 1080, () => {
        draws += 1;
      });
      expect(draws).toBe(2);
      expect(a2?.version).toBe(a1?.version);
      expect(b2?.version).toBe(b1?.version);

      // Pruning with active layer-1 keeps both variants alive
      cache.prune(new Set(['layer-1']));
      cache.getOrRender('layer-1', 'hello', 1280, 720, () => {
        draws += 1;
      });
      expect(draws).toBe(2);

      // Pruning without layer-1 evicts both variants
      cache.prune(new Set());
      cache.getOrRender('layer-1', 'hello', 1280, 720, () => {
        draws += 1;
      });
      expect(draws).toBe(3);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      cache.clear();
    }
  });

  it('keeps PreScaledImageCache generation map clean after prune and resets MediaElementAudioAnalyser sources on dispose', async () => {
    const { PreScaledImageCache } = await import('../src/lib/imageOutput');
    const cache = new PreScaledImageCache();
    cache.invalidate('dead-layer-1');
    cache.invalidate('dead-layer-2');
    const genMap = (cache as unknown as { generation: Map<string, number> }).generation;
    expect(genMap.size).toBe(2);
    cache.prune(new Set(['alive-layer']));
    expect(genMap.size).toBe(0);

    const audioReactive = readFileSync(resolve(process.cwd(), 'src/lib/audioReactive.ts'), 'utf8');
    const disposeSection = audioReactive.slice(audioReactive.indexOf('public dispose(): void'));
    expect(disposeSection).toContain('this.elementSources = new WeakMap()');

    const webgl = readFileSync(resolve(process.cwd(), 'src/lib/webglCompositor.ts'), 'utf8');
    expect(webgl).toContain('cw <= 0 || ch <= 0');
  });

  it('keeps all vj-* color tokens defined across src/', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).not.toContain('--color-vj-text-disabled');
    const studioPanels = readFileSync(resolve(process.cwd(), 'src/components/StudioPanels.tsx'), 'utf8');
    const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(studioPanels).not.toContain('text-vj-text-disabled');
    expect(app).not.toContain('text-vj-text-disabled');
  });

  it('sets crossOrigin on Tauri asset.localhost audio and falls back to non-CORS direct playback on error', async () => {
    const { isTauriAssetProtocolUrl } = await import('../src/lib/media');
    const { PlaybackEngine } = await import('../src/engine/PlaybackEngine');

    expect(isTauriAssetProtocolUrl('http://asset.localhost/C%3A%5Cmusic.mp3')).toBe(true);
    expect(isTauriAssetProtocolUrl('https://asset.localhost/C%3A%5Cmusic.mp3')).toBe(true);
    expect(isTauriAssetProtocolUrl('asset://localhost/music.mp3')).toBe(true);
    expect(isTauriAssetProtocolUrl('blob:http://tauri.localhost/123')).toBe(false);
    expect(isTauriAssetProtocolUrl('http://tauri.localhost/index.html')).toBe(false);
    expect(isTauriAssetProtocolUrl('https://example.com/music.mp3')).toBe(false);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const engine = new PlaybackEngine();
    engine.setHostContainer(host);
    const errors: string[] = [];
    engine.setErrorHandler((msg) => errors.push(msg));

    const clip = {
      id: 'audio-asset-1',
      assetId: 'asset-audio-1',
      path: 'C:\\Music\\track.mp3',
      name: 'Track',
      folder: 'Music',
      mediaType: 'audio' as const,
      extension: '.mp3',
      duration: '1:00',
      durationSec: 60,
      volume: 100,
      opacity: 100,
      blendMode: 'normal' as const,
      loop: false,
      mute: false,
    };

    const layer = engine.triggerClip(clip, 'http://asset.localhost/C%3A%5CMusic%5Ctrack.mp3');
    const firstAudio = host.querySelector('audio');
    expect(firstAudio).not.toBeNull();
    expect(firstAudio?.getAttribute('crossorigin')).toBe('anonymous');

    // If CORS fails on asset.localhost, PlaybackEngine must swap to a fresh non-CORS audio element
    // without stopping the layer or firing a user-facing error.
    firstAudio?.dispatchEvent(new Event('error'));
    expect(errors).toEqual([]);
    expect(engine.getLayers().some((l) => l.id === layer.id)).toBe(true);

    const fallbackAudio = host.querySelector('audio');
    expect(fallbackAudio).not.toBeNull();
    expect(fallbackAudio).not.toBe(firstAudio);
    expect(fallbackAudio?.getAttribute('crossorigin')).toBeNull();

    // If the fallback non-CORS audio element also fails, stop the layer and report the error.
    fallbackAudio?.dispatchEvent(new Event('error'));
    expect(engine.getLayers().length).toBe(0);
    expect(errors.length).toBe(1);

    engine.dispose();
    host.remove();
  });

  it('keeps activeDeckId valid across undo/redo/imports and ignores key repeat in App.tsx', async () => {
    const { resolveValidDeckId } = await import('../src/lib/media');
    const decks = [{ id: 'deck-a' }, { id: 'deck-b' }];
    expect(resolveValidDeckId(decks, 'deck-b')).toBe('deck-b');
    expect(resolveValidDeckId(decks, 'deck-deleted')).toBe('deck-a');
    expect(resolveValidDeckId([], 'deck-deleted')).toBe('deck-deleted');

    const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    // Undo and redo clamp activeDeckId to an existing deck
    expect(app).toContain('setActiveDeckId((cur) => resolveValidDeckId(target, cur));');
    // addAssetToDeck and imports guard against stale deckId
    expect((app.match(/const resolvedId = resolveValidDeckId\(prev, deckId\);/g) || []).length).toBeGreaterThanOrEqual(3);
    // Global keydown ignores key auto-repeat and uses resolveEventKey for Ctrl+Z/Y and clips 1-9
    expect(app).toContain('if (e.repeat) return;');
    expect(app).toContain('const resolvedKey = resolveEventKey(e);');
    expect(app).toContain("resolvedLower === 'z'");
    expect(app).toContain("resolvedLower === 'y'");
    expect(app).toContain('RESERVED_KEYS.has(resolvedKey)');
  });

  it('keeps exhaustive audit fixes intact across Rust backend and landing/SEO copy', () => {
    const libRs = readFileSync(resolve(process.cwd(), 'src-tauri/src/lib.rs'), 'utf8');
    expect(libRs).toContain('const MAX_PREFERENCES_BYTES: u64 = 1 * 1024 * 1024;');
    expect(libRs).toContain('Preferences file exceeds the 1 MB safety limit.');

    const perms = readFileSync(resolve(process.cwd(), 'src-tauri/src/permissions.rs'), 'utf8');
    expect(perms).toContain('Failed to persist media permission preference:');

    const audio = readFileSync(
      resolve(process.cwd(), 'src-tauri/src/native_engine/native_audio_backend.rs'),
      'utf8'
    );
    expect(audio).toContain('while ring.available_read_frames() > 0');
    expect(audio).not.toContain('sample_buf.as_mut().unwrap()');

    const d3d11 = readFileSync(
      resolve(process.cwd(), 'src-tauri/src/native_engine/d3d11_backend.rs'),
      'utf8'
    );
    expect(d3d11).toMatch(/!unsafe \{ IsWindow\(h\)\.as_bool\(\) \}[\s\S]{0,240}release_external_io\(\)/);

    const decoder = readFileSync(
      resolve(process.cwd(), 'src-tauri/src/native_engine/decoder.rs'),
      'utf8'
    );
    expect(decoder).toMatch(/Native HAP demux error[\s\S]{0,120}/);
    expect(decoder.match(/active\.tried_sw_fallback =\s*active\.backend == DecoderBackendKind::SoftwareFallback;/g)?.length).toBeGreaterThanOrEqual(2);

    const dwrite = readFileSync(
      resolve(process.cwd(), 'src-tauri/src/native_engine/text_overlay_dwrite.rs'),
      'utf8'
    );
    expect(dwrite).toContain('(anchor_y - box_h * 0.5).clamp(0.0, (h - box_h).max(0.0))');

    const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    expect(indexHtml.toLowerCase()).not.toContain('experimental native direct3d 11');
    expect(indexHtml.toLowerCase()).not.toContain('experimental direct3d 11');

    const landing = readFileSync(resolve(process.cwd(), 'src/components/LandingPage.tsx'), 'utf8');
    expect(landing.toLowerCase()).not.toContain('experimental direct3d 11');
    expect(landing).not.toContain('WebView2 Output is the default');
  });
});

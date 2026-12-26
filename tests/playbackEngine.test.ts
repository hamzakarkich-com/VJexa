import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaybackEngine } from '../src/engine/PlaybackEngine';
import type { Clip } from '../src/types';

function makeClip(id: string, mediaType: 'video' | 'image' = 'video'): Clip {
  return {
    id,
    assetId: `asset_${id}`,
    path: `C:\\Media\\${id}.${mediaType === 'video' ? 'mp4' : 'png'}`,
    name: `Clip ${id}`,
    folder: 'Media',
    mediaType,
    extension: mediaType === 'video' ? '.mp4' : '.png',
    duration: mediaType === 'video' ? '0:10' : 'Still',
    durationSec: mediaType === 'video' ? 10 : 0,
    volume: mediaType === 'video' ? 80 : 0,
    opacity: 100,
    blendMode: 'normal',
    loop: mediaType === 'video',
    mute: false,
  };
}

describe('PlaybackEngine', () => {
  let engine: PlaybackEngine;
  let host: HTMLDivElement;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    engine = new PlaybackEngine();
    engine.setHostContainer(host);
    engine.setFadeMs(0);
  });

  it('creates, updates, reorders, and removes layers', () => {
    expect(engine.getParallel()).toBe(false);
    engine.setParallel(true);
    const l1 = engine.triggerClip(makeClip('1', 'image'), 'data:image/png;base64,AA==');
    const l2 = engine.triggerClip(makeClip('2', 'image'), 'data:image/png;base64,AA==');

    expect(engine.getLayers()).toHaveLength(2);
    expect(engine.getOrderedLayers().map((l) => l.id)).toEqual([l1.id, l2.id]);

    engine.moveLayerOrder(l1.id, 'up');
    expect(engine.getOrderedLayers().map((l) => l.id)).toEqual([l2.id, l1.id]);

    engine.updateLayer(l1.id, { opacity: 45, blendMode: 'screen', enabled: false });
    const updated = engine.getLayers().find((l) => l.id === l1.id)!;
    expect(updated.opacity).toBe(45);
    expect(updated.blendMode).toBe('screen');
    expect(updated.enabled).toBe(false);

    engine.stopLayer(l1.id);
    expect(engine.getLayers()).toHaveLength(1);
    expect(engine.getLayers()[0].id).toBe(l2.id);

    engine.dispose();
    host.remove();
  });

  it('enforces single-layer mode and maxLayers cap', () => {
    engine.setParallel(false);
    engine.triggerClip(makeClip('1', 'image'), 'data:image/png;base64,AA==');
    engine.triggerClip(makeClip('2', 'image'), 'data:image/png;base64,AA==');
    expect(engine.getLayers()).toHaveLength(1);
    expect(engine.getLayers()[0].clipId).toBe('2');

    engine.setParallel(true);
    engine.setMaxLayers(2);
    engine.triggerClip(makeClip('3', 'image'), 'data:image/png;base64,AA==');
    engine.triggerClip(makeClip('4', 'image'), 'data:image/png;base64,AA==');
    expect(engine.getLayers()).toHaveLength(2);
    expect(engine.getOrderedLayers().map((l) => l.clipId)).toEqual(['3', '4']);

    engine.dispose();
    host.remove();
  });

  it('computes effective audio volume with layer volume, master volume, mute, and blackout', () => {
    const layer = engine.triggerClip(makeClip('v1', 'video'), 'blob:mock-1');
    engine.setMasterVolume(50);
    expect(engine.computeEffectiveVolume({ ...layer, fadeFactor: 1 })).toBeCloseTo(0.4, 5);

    engine.setMasterMute(true);
    expect(engine.computeEffectiveVolume({ ...layer, fadeFactor: 1 })).toBe(0);

    engine.setMasterMute(false);
    engine.setBlackout(true);
    expect(engine.computeEffectiveVolume({ ...layer, fadeFactor: 1 })).toBe(0);

    engine.setBlackout(false);
    engine.updateLayer(layer.id, { mute: true });
    const muted = engine.getLayers()[0];
    expect(engine.computeEffectiveVolume({ ...muted, fadeFactor: 1 })).toBe(0);

    engine.dispose();
    host.remove();
  });

  it('handles blackout pause/restore and emergency stop', () => {
    const l1 = engine.triggerClip(makeClip('v1', 'video'), 'blob:mock-1');
    expect(engine.hasActiveMotion()).toBe(true);

    engine.setBlackout(true);
    expect(engine.getBlackout()).toBe(true);
    expect(engine.hasActiveMotion()).toBe(false);

    engine.setBlackout(false);
    expect(engine.getBlackout()).toBe(false);
    expect(engine.getLayers().find((l) => l.id === l1.id)?.playing).toBe(true);

    engine.emergencyStop();
    expect(engine.getLayers()).toHaveLength(0);
    expect(engine.getBlackout()).toBe(true);

    engine.dispose();
    host.remove();
  });

  it('stops layers by clip id and builds consistent sync snapshots', () => {
    const clip = makeClip('shared', 'image');
    engine.triggerClip(clip, 'data:image/png;base64,AA==', true);
    engine.triggerClip(clip, 'data:image/png;base64,AA==', true);
    expect(engine.getLayers()).toHaveLength(2);

    engine.setMasterOpacity(65);
    const snap = engine.getSnapshot();
    expect(snap.type).toBe('STATE_SNAPSHOT');
    expect(snap.masterOpacity).toBe(65);
    expect(snap.layers).toHaveLength(2);

    engine.stopByClipId('shared');
    expect(engine.getLayers()).toHaveLength(0);

    engine.dispose();
    host.remove();
  });

  it('emits repaint notifications on image load and video frame-ready events without CORS on asset.localhost', () => {
    let calls = 0;
    const unsub = engine.subscribe(() => {
      calls += 1;
    });

    engine.triggerClip(makeClip('img1', 'image'), 'http://asset.localhost/C%3A%5Cposter.png');
    const imgEl = host.querySelector('img');
    expect(imgEl).not.toBeNull();
    expect(imgEl?.getAttribute('crossorigin')).toBeNull();
    const beforeImgLoad = calls;
    imgEl?.dispatchEvent(new Event('load'));
    expect(calls).toBeGreaterThan(beforeImgLoad);

    engine.triggerClip(makeClip('vid1', 'video'), 'http://asset.localhost/C%3A%5Cloop.mp4');
    const videoEl = host.querySelector('video');
    expect(videoEl).not.toBeNull();
    expect(videoEl?.getAttribute('crossorigin')).toBeNull();
    const beforeLoadedData = calls;
    videoEl?.dispatchEvent(new Event('loadeddata'));
    expect(calls).toBeGreaterThan(beforeLoadedData);

    const beforeSeeked = calls;
    videoEl?.dispatchEvent(new Event('seeked'));
    expect(calls).toBeGreaterThan(beforeSeeked);

    unsub();
    engine.dispose();
    host.remove();
  });

  it('holds the final frame on ended for non-looping videos and replays cleanly from start', () => {
    const clip = { ...makeClip('once', 'video'), loop: false };
    const layer = engine.triggerClip(clip, 'http://asset.localhost/C%3A%5Cintro.mp4');
    const videoEl = host.querySelector('video');
    expect(videoEl).not.toBeNull();

    videoEl?.dispatchEvent(new Event('ended'));

    // Layer and video element must stay mounted so preview and output keep showing the last frame
    expect(engine.getLayers()).toHaveLength(1);
    expect(host.querySelector('video')).toBe(videoEl);
    const held = engine.getLayers()[0];
    expect(held.playing).toBe(false);
    expect(held.ended).toBe(true);
    expect(engine.getSnapshot().layers?.[0]?.ended).toBe(true);

    // resumeAll must not unexpectedly restart finished clips holding their last frame
    engine.resumeAll();
    expect(engine.getLayers()[0].playing).toBe(false);
    expect(engine.getLayers()[0].ended).toBe(true);

    // Clicking Play/Replay on the ended layer resets to start and plays
    engine.togglePlayPause(layer.id);
    const replayed = engine.getLayers()[0];
    expect(replayed.playing).toBe(true);
    expect(replayed.ended).toBe(false);
    expect(replayed.positionMs).toBe(0);

    // Manual stop clears the held layer cleanly
    engine.stopLayer(layer.id);
    expect(engine.getLayers()).toHaveLength(0);
    expect(host.querySelector('video')).toBeNull();

    engine.dispose();
    host.remove();
  });

  it('registers the layer before calling video.play() so synchronous media events see it', () => {
    const origPlay = HTMLMediaElement.prototype.play;
    let layersDuringPlay = -1;
    HTMLMediaElement.prototype.play = function () {
      layersDuringPlay = engine.getLayers().length;
      return Promise.resolve();
    };
    try {
      const layer = engine.triggerClip(makeClip('sync-order', 'video'), 'http://asset.localhost/C%3A%5Cclip.mp4');
      expect(layersDuringPlay).toBe(1);
      expect(engine.getLayers()[0].id).toBe(layer.id);
    } finally {
      HTMLMediaElement.prototype.play = origPlay;
      engine.dispose();
      host.remove();
    }
  });

  it('does not reload during initial buffering and preserves playing state during stall recovery reload', () => {
    vi.useFakeTimers();
    try {
      engine.triggerClip(makeClip('stall-test', 'video'), 'http://asset.localhost/C%3A%5Ccountdown.mp4');
      const videoEl = host.querySelector('video')!;
      expect(videoEl).not.toBeNull();

      let paused = false;
      let readyState = 1;
      let currentTime = 0;
      let loadCalls = 0;
      const playSpy = vi.fn(() => {
        paused = false;
        return Promise.resolve();
      });
      const loadSpy = vi.fn(() => {
        loadCalls += 1;
        paused = true;
        // Simulate browser/WebView2 firing pause synchronously during el.load()
        videoEl.dispatchEvent(new Event('pause'));
      });

      Object.defineProperty(videoEl, 'paused', { configurable: true, get: () => paused });
      Object.defineProperty(videoEl, 'ended', { configurable: true, get: () => false });
      Object.defineProperty(videoEl, 'readyState', { configurable: true, get: () => readyState });
      Object.defineProperty(videoEl, 'duration', { configurable: true, get: () => 52 });
      Object.defineProperty(videoEl, 'currentTime', {
        configurable: true,
        get: () => currentTime,
        set: (v: number) => {
          currentTime = v;
        },
      });
      videoEl.play = playSpy;
      videoEl.load = loadSpy;

      engine.startClock();

      // Initial buffering (readyState === 1, currentTime === 0) must not trigger reload or seek nudge
      vi.advanceTimersByTime(6000);
      expect(loadCalls).toBe(0);
      expect(currentTime).toBe(0);

      // Once decoded frame exists and time freezes at 12s, 3-stage recovery runs
      readyState = 4;
      currentTime = 12;
      vi.advanceTimersByTime(200); // seed tracker
      vi.advanceTimersByTime(1800); // attempt 1: soft resume check
      expect(loadCalls).toBe(0);

      vi.advanceTimersByTime(1800); // attempt 2: micro-seek nudge
      expect(loadCalls).toBe(0);
      expect(currentTime).toBeGreaterThan(12);

      // Freeze at the nudged position so attempt 3 triggers reload
      const stuckAt = currentTime;
      vi.advanceTimersByTime(1800); // attempt 3: el.load() with transient pause event
      expect(loadCalls).toBe(1);
      expect(engine.getLayers()[0].playing).toBe(true);

      // Clock ticks while waiting for loadedmetadata must keep playing=true
      vi.advanceTimersByTime(400);
      expect(engine.getLayers()[0].playing).toBe(true);

      // Once metadata loads, position is restored and playback resumes
      videoEl.dispatchEvent(new Event('loadedmetadata'));
      expect(currentTime).toBeCloseTo(stuckAt, 1);
      expect(engine.getLayers()[0].playing).toBe(true);
      expect(playSpy).toHaveBeenCalled();
    } finally {
      engine.dispose();
      host.remove();
      vi.useRealTimers();
    }
  });

  it('increments seekSeq on explicit seek and caches canvas context without setting ctx.filter when neutral', () => {
    const layer = engine.triggerClip(makeClip('perf-1', 'video'), 'http://asset.localhost/C%3A%5Cperf.mp4');
    const initialSeq = engine.getSnapshot().layers?.[0]?.seekSeq ?? 0;
    engine.seek(layer.id, 3000);
    expect(engine.getSnapshot().layers?.[0]?.seekSeq).toBe(initialSeq + 1);

    const filterWrites: string[] = [];
    const fakeCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000000',
      get filter() {
        return 'none';
      },
      set filter(v: string) {
        filterWrites.push(v);
      },
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    const fakeCanvas = {
      width: 1920,
      height: 1080,
      getContext: vi.fn(() => fakeCtx),
    } as unknown as HTMLCanvasElement;

    const videoEl = host.querySelector('video')!;
    Object.defineProperty(videoEl, 'readyState', { configurable: true, get: () => 4 });
    Object.defineProperty(videoEl, 'videoWidth', { configurable: true, get: () => 1920 });
    Object.defineProperty(videoEl, 'videoHeight', { configurable: true, get: () => 1080 });

    engine.renderToCanvas(fakeCanvas);
    engine.renderToCanvas(fakeCanvas);
    expect(fakeCanvas.getContext).toHaveBeenCalledTimes(1);
    expect(filterWrites).toHaveLength(0);
    expect(fakeCtx.drawImage).toHaveBeenCalledTimes(2);

    engine.dispose();
    host.remove();
  });

  it('throttles routine position-only clock emits while keeping playback active', () => {
    vi.useFakeTimers();
    try {
      engine.triggerClip(makeClip('clock-1', 'video'), 'http://asset.localhost/C%3A%5Cclock.mp4');
      const videoEl = host.querySelector('video')!;
      let currentTime = 0;
      Object.defineProperty(videoEl, 'paused', { configurable: true, get: () => false });
      Object.defineProperty(videoEl, 'ended', { configurable: true, get: () => false });
      Object.defineProperty(videoEl, 'readyState', { configurable: true, get: () => 4 });
      Object.defineProperty(videoEl, 'duration', { configurable: true, get: () => 60 });
      Object.defineProperty(videoEl, 'currentTime', {
        configurable: true,
        get: () => currentTime,
      });

      let emits = 0;
      const unsub = engine.subscribe(() => {
        emits += 1;
      });
      engine.startClock();

      // Advance 2 seconds in 250ms ticks while video plays smoothly
      for (let i = 0; i < 8; i += 1) {
        currentTime += 0.25;
        vi.advanceTimersByTime(250);
      }

      // Expect ~4 throttled UI emits (500ms cadence) instead of 8+ per-tick emits
      expect(emits).toBeGreaterThanOrEqual(2);
      expect(emits).toBeLessThanOrEqual(5);

      unsub();
    } finally {
      engine.dispose();
      host.remove();
      vi.useRealTimers();
    }
  });

  it('updates blackout state and element mute before emitting notifications', () => {
    const layer = engine.triggerClip(makeClip('blk-1', 'video'), 'http://asset.localhost/C%3A%5Cblk.mp4');
    const videoEl = host.querySelector('video')!;
    const observedBlackout: boolean[] = [];
    const unsub = engine.subscribe(() => {
      observedBlackout.push(Boolean(engine.getSnapshot().blackout));
    });

    engine.setBlackout(true);
    expect(observedBlackout.length).toBeGreaterThan(0);
    expect(observedBlackout.every((v) => v === true)).toBe(true);
    expect(videoEl.muted).toBe(true);

    observedBlackout.length = 0;
    engine.setBlackout(false);
    expect(observedBlackout.length).toBeGreaterThan(0);
    expect(observedBlackout.every((v) => v === false)).toBe(true);
    expect(videoEl.muted).toBe(false);
    expect(engine.getLayers().find((l) => l.id === layer.id)?.playing).toBe(true);

    unsub();
    engine.dispose();
    host.remove();
  });

  it('keeps ended=true across clock ticks after pausing at custom outPointSec and ignores invalid outPointSec for loop', () => {
    vi.useFakeTimers();
    try {
      const layer = engine.triggerClip(
        { ...makeClip('trim-once', 'video'), loop: false, inPointSec: 1, outPointSec: 4 },
        'http://asset.localhost/C%3A%5Ctrim.mp4'
      );
      const videoEl = host.querySelector('video')!;
      let paused = false;
      let currentTime = 4.0;
      Object.defineProperty(videoEl, 'paused', { configurable: true, get: () => paused });
      Object.defineProperty(videoEl, 'ended', { configurable: true, get: () => false });
      Object.defineProperty(videoEl, 'readyState', { configurable: true, get: () => 4 });
      Object.defineProperty(videoEl, 'duration', { configurable: true, get: () => 10 });
      Object.defineProperty(videoEl, 'currentTime', {
        configurable: true,
        get: () => currentTime,
        set: (v: number) => {
          currentTime = v;
        },
      });
      videoEl.pause = () => {
        paused = true;
      };

      engine.startClock();
      vi.advanceTimersByTime(300);
      expect(paused).toBe(true);
      expect(engine.getLayers().find((l) => l.id === layer.id)?.ended).toBe(true);
      expect(engine.getLayers().find((l) => l.id === layer.id)?.positionMs).toBe(4000);

      // Next ticks while paused at outPointSec must preserve ended=true and positionMs
      vi.advanceTimersByTime(600);
      expect(engine.getLayers().find((l) => l.id === layer.id)?.ended).toBe(true);
      expect(engine.getLayers().find((l) => l.id === layer.id)?.positionMs).toBe(4000);

      // Invalid outPointSec (<= inPointSec + 0.1) must not disable native loop
      const invalidLoopLayer = engine.triggerClip(
        { ...makeClip('bad-out', 'video'), loop: true, inPointSec: 5, outPointSec: 5 },
        'http://asset.localhost/C%3A%5Cbad.mp4'
      );
      const allVideos = host.querySelectorAll('video');
      const invalidVideoEl = allVideos[allVideos.length - 1];
      expect(invalidLoopLayer.loop).toBe(true);
      expect(invalidVideoEl.loop).toBe(true);
    } finally {
      engine.dispose();
      host.remove();
      vi.useRealTimers();
    }
  });

  it('resolves getAudioModSignalFrame priority (visualizer -> mic -> pulse), exports audioModFrame, and keeps audioMod images animating', () => {
    engine.setParallel(true);
    const img = engine.triggerClip(makeClip('img-react', 'image'), 'data:image/png;base64,AA==');
    engine.updateLayer(img.id, {
      audioMod: {
        enabled: true,
        source: 'bass',
        opacityAmount: 0,
        scaleAmount: 0.5,
        rotationDegAmount: 0,
        hueShiftDegAmount: 0,
        rgbSplitAmount: 0,
      },
    });

    expect(engine.getAudioModSignalFrame()).toBeNull();
    expect(engine.hasActiveMotion()).toBe(false);

    // Priority 3: audioPulse fallback
    engine.setAudioPulse(0.8);
    const pulseFrame = engine.getAudioModSignalFrame();
    expect(pulseFrame?.bass).toBeCloseTo(0.8, 5);
    expect(engine.getSnapshot().audioModFrame?.bass).toBeCloseTo(0.8, 5);

    // Priority 2: live mic frame overrides pulse and triggers listener even without an audio visualizer layer
    let emits = 0;
    const unsub = engine.subscribe(() => {
      emits += 1;
    });
    const micFrame = { bins: [10, 20], wave: [128, 128], bass: 0.65, mid: 0.3, high: 0.1 };
    engine.setAudioPulse(0);
    engine.setMicVisualizerFrame(micFrame);
    expect(emits).toBeGreaterThan(0);
    expect(engine.getAudioModSignalFrame()?.bass).toBeCloseTo(0.65, 5);
    expect(engine.getSnapshot().audioModFrame?.bass).toBeCloseTo(0.65, 5);
    expect(engine.hasActiveMotion()).toBe(true);

    // Priority 1: active audio visualizer external frame overrides mic frame
    const vizLayer = engine.triggerClip(
      {
        ...makeClip('aud-viz', 'video'),
        mediaType: 'audio',
        extension: '.mp3',
        path: 'C:\\Media\\track.mp3',
      },
      'blob:mock-audio'
    );
    const extFrame = { bins: [200, 150], wave: [140, 110], bass: 0.95, mid: 0.55, high: 0.25 };
    engine.setExternalVisualizerFrame(vizLayer.id, extFrame);
    expect(engine.getAudioModSignalFrame()?.bass).toBeCloseTo(0.95, 5);
    expect(engine.getSnapshot().audioModFrame?.bass).toBeCloseTo(0.95, 5);

    // Turning mic off clears frame cleanly
    engine.setExternalVisualizerFrame(vizLayer.id, null);
    engine.setMicVisualizerFrame(null);
    expect(engine.getAudioModSignalFrame()).toBeNull();
    expect(engine.getSnapshot().audioModFrame).toBeUndefined();

    unsub();
    engine.dispose();
    host.remove();
  });

  it('notifies subscribers when external FFT frames update an enabled audio visualizer without audioMod', () => {
    const vizLayer = engine.triggerClip(
      {
        ...makeClip('aud-only', 'video'),
        mediaType: 'audio',
        extension: '.mp3',
        path: 'C:\\Media\\beat.mp3',
      },
      'blob:mock-audio-only'
    );

    let emits = 0;
    const unsub = engine.subscribe(() => {
      emits += 1;
    });

    engine.setExternalVisualizerFrame(vizLayer.id, {
      bins: [128, 192, 64],
      wave: [128, 150, 100],
      bass: 0.72,
      mid: 0.41,
      high: 0.18,
    });
    expect(emits).toBe(1);
    expect(engine.getVisualizerFrames()?.[vizLayer.id]?.bass).toBeCloseTo(0.72, 5);

    engine.setExternalVisualizerFrame(vizLayer.id, null);
    expect(emits).toBe(2);
    expect(engine.getVisualizerFrames()?.[vizLayer.id]).toBeUndefined();

    unsub();
    engine.dispose();
    host.remove();
  });
});

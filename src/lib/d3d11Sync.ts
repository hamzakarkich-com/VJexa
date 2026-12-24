import type { BlendMode } from '../types';

export interface D3d11EffectsPayload {
  opacity: number;
  brightness: number;
  contrast: number;
  saturation: number;
  invert: boolean;
  mirrorX: boolean;
  blendMode: BlendMode;
}

export interface D3d11MediaSnapshot {
  path: string;
  playing: boolean;
  loop: boolean;
  speed: number;
  positionMs: number;
  seekSeq: number;
}

export interface D3d11SyncCache {
  blackout: boolean | null;
  fitCover: boolean | null;
  effects: D3d11EffectsPayload | null;
  media: {
    path: string;
    playing: boolean;
    loop: boolean;
    speed: number;
    seekSeq: number;
  } | null;
  lastClockSyncAtMs: number;
  lastSeekAtMs: number;
  sustainedDriftSinceMs: number | null;
}

export interface D3d11SyncPlan {
  nextCache: D3d11SyncCache;
  setBlackout: boolean | null;
  setFitCover: boolean | null;
  setEffects: D3d11EffectsPayload | null;
  openMedia: {
    path: string;
    autoplay: boolean;
    loopEnabled: boolean;
    startMs: number;
    speed: number;
  } | null;
  stopMedia: boolean;
  setLoop: boolean | null;
  setSpeed: number | null;
  setPlaying: boolean | null;
  seekMs: number | null;
  syncClock: {
    positionMs: number;
    playing: boolean;
    speed: number;
  } | null;
}

export const D3D11_CLOCK_SYNC_INTERVAL_MS = 500;
export const D3D11_DRIFT_SEEK_THRESHOLD_MS = 400;
export const D3D11_DRIFT_SEEK_COOLDOWN_MS = 1500;
export const D3D11_DRIFT_SUSTAINED_MS = 600;

export function createD3d11SyncCache(): D3d11SyncCache {
  return {
    blackout: null,
    fitCover: null,
    effects: null,
    media: null,
    lastClockSyncAtMs: 0,
    lastSeekAtMs: 0,
    sustainedDriftSinceMs: null,
  };
}

function approxEqual(a: number, b: number, eps = 0.001): boolean {
  return Math.abs(a - b) <= eps;
}

export function effectsEqual(a: D3d11EffectsPayload | null, b: D3d11EffectsPayload): boolean {
  if (!a) return false;
  return (
    approxEqual(a.opacity, b.opacity) &&
    approxEqual(a.brightness, b.brightness) &&
    approxEqual(a.contrast, b.contrast) &&
    approxEqual(a.saturation, b.saturation) &&
    a.invert === b.invert &&
    a.mirrorX === b.mirrorX &&
    a.blendMode === b.blendMode
  );
}

/**
 * Computes the minimal set of Tauri IPC commands needed to keep the native D3D11
 * output in sync with the master WebView2 playback state.
 *
 * Ensures routine `positionMs` heartbeat ticks do NOT spam blackout, fit, effects,
 * or open/seek IPC calls.
 */
export function planD3d11Sync(
  prev: D3d11SyncCache,
  input: {
    blackout: boolean;
    fitCover: boolean;
    effects: D3d11EffectsPayload;
    topVideo: D3d11MediaSnapshot | null;
  },
  nowMs: number
): D3d11SyncPlan {
  const nextCache: D3d11SyncCache = { ...prev };
  const plan: D3d11SyncPlan = {
    nextCache,
    setBlackout: null,
    setFitCover: null,
    setEffects: null,
    openMedia: null,
    stopMedia: false,
    setLoop: null,
    setSpeed: null,
    setPlaying: null,
    seekMs: null,
    syncClock: null,
  };

  if (prev.blackout !== input.blackout) {
    plan.setBlackout = input.blackout;
    nextCache.blackout = input.blackout;
  }

  if (prev.fitCover !== input.fitCover) {
    plan.setFitCover = input.fitCover;
    nextCache.fitCover = input.fitCover;
  }

  if (!effectsEqual(prev.effects, input.effects)) {
    plan.setEffects = { ...input.effects };
    nextCache.effects = { ...input.effects };
  }

  const video = input.topVideo;
  if (!video) {
    if (prev.media) {
      plan.stopMedia = true;
      nextCache.media = null;
      nextCache.sustainedDriftSinceMs = null;
    }
    return plan;
  }

  const startMs = Math.max(0, Math.round(video.positionMs));
  const prevMedia = prev.media;

  if (!prevMedia || prevMedia.path !== video.path) {
    plan.openMedia = {
      path: video.path,
      autoplay: video.playing,
      loopEnabled: video.loop,
      startMs,
      speed: video.speed,
    };
    nextCache.media = {
      path: video.path,
      playing: video.playing,
      loop: video.loop,
      speed: video.speed,
      seekSeq: video.seekSeq,
    };
    nextCache.lastClockSyncAtMs = nowMs;
    nextCache.lastSeekAtMs = nowMs;
    nextCache.sustainedDriftSinceMs = null;
    return plan;
  }

  if (prevMedia.loop !== video.loop) {
    plan.setLoop = video.loop;
  }

  if (!approxEqual(prevMedia.speed, video.speed)) {
    plan.setSpeed = video.speed;
  }

  if (prevMedia.playing !== video.playing) {
    plan.setPlaying = video.playing;
    plan.syncClock = {
      positionMs: startMs,
      playing: video.playing,
      speed: video.speed,
    };
    nextCache.lastClockSyncAtMs = nowMs;
  }

  // Explicit user seek (tracked by PlaybackEngine.layerSeekSeq) is applied immediately.
  if (prevMedia.seekSeq !== video.seekSeq) {
    plan.seekMs = startMs;
    nextCache.lastSeekAtMs = nowMs;
    nextCache.lastClockSyncAtMs = nowMs;
    nextCache.sustainedDriftSinceMs = null;
  } else if (
    video.playing &&
    nowMs - prev.lastClockSyncAtMs >= D3D11_CLOCK_SYNC_INTERVAL_MS
  ) {
    // Lightweight master-clock sync only (never respawns FFmpeg).
    plan.syncClock = {
      positionMs: startMs,
      playing: video.playing,
      speed: video.speed,
    };
    nextCache.lastClockSyncAtMs = nowMs;
  }

  nextCache.media = {
    path: video.path,
    playing: video.playing,
    loop: video.loop,
    speed: video.speed,
    seekSeq: video.seekSeq,
  };

  return plan;
}

/**
 * Evaluates whether sustained clock drift between master audio and the native
 * decoder warrants a cooldown-guarded recovery seek (never on tiny jitter).
 */
export function evaluateSustainedDriftSeek(
  prev: D3d11SyncCache,
  driftMs: number,
  nowMs: number
): { shouldSeek: boolean; nextSustainedSinceMs: number | null; nextLastSeekAtMs: number } {
  if (!Number.isFinite(driftMs) || Math.abs(driftMs) <= D3D11_DRIFT_SEEK_THRESHOLD_MS) {
    return {
      shouldSeek: false,
      nextSustainedSinceMs: null,
      nextLastSeekAtMs: prev.lastSeekAtMs,
    };
  }
  const since = prev.sustainedDriftSinceMs ?? nowMs;
  const sustained = nowMs - since >= D3D11_DRIFT_SUSTAINED_MS;
  const cooldownReady = nowMs - prev.lastSeekAtMs >= D3D11_DRIFT_SEEK_COOLDOWN_MS;
  if (sustained && cooldownReady) {
    return {
      shouldSeek: true,
      nextSustainedSinceMs: null,
      nextLastSeekAtMs: nowMs,
    };
  }
  return {
    shouldSeek: false,
    nextSustainedSinceMs: since,
    nextLastSeekAtMs: prev.lastSeekAtMs,
  };
}

export type D3d11HealthState = 'healthy' | 'closed-externally' | 'fatal-device-loss';

/**
 * Classifies a native D3D11 renderer status snapshot so the UI cleanly distinguishes
 * a user closing the window externally (Alt+F4 / Task Manager) from a fatal GPU
 * device/swapchain loss that should trigger WebView2 fallback.
 */
export function classifyD3d11HealthStatus(
  status: {
    swapchainActive: boolean;
    outputHwndActive: boolean;
    lastError?: string | null;
  } | null
): D3d11HealthState {
  if (!status) return 'healthy';
  if (!status.swapchainActive && Boolean(status.lastError)) {
    return 'fatal-device-loss';
  }
  if (!status.outputHwndActive && !status.swapchainActive && !status.lastError) {
    return 'closed-externally';
  }
  return 'healthy';
}

/**
 * Strict FIFO async command serializer for native D3D11 / decoder IPC calls.
 * Prevents races such as `set_speed`, `seek`, or `pause` arriving before an
 * in-flight `openMedia` finishes creating the worker. Calling `invalidate()`
 * increments the session epoch so stale queued commands from before a close
 * or fallback are skipped immediately without running.
 */
export class D3d11IpcQueue {
  private tail: Promise<void> = Promise.resolve();
  private epoch = 0;

  public currentEpoch(): number {
    return this.epoch;
  }

  public invalidate(): number {
    this.epoch += 1;
    return this.epoch;
  }

  public enqueue(task: () => Promise<unknown> | void, expectedEpoch = this.epoch): Promise<void> {
    const next = this.tail.then(async () => {
      if (expectedEpoch !== this.epoch) return;
      try {
        await task();
      } catch {
        // Non-fatal individual IPC errors must never break the FIFO chain.
      }
    });
    this.tail = next;
    return next;
  }

  public enqueueForce(task: () => Promise<unknown> | void): Promise<void> {
    const next = this.tail.then(async () => {
      try {
        await task();
      } catch {
        // Keep queue alive even when cleanup IPC rejects.
      }
    });
    this.tail = next;
    return next;
  }
}


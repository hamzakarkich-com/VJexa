import { describe, expect, it } from 'vitest';
import {
  D3D11_CLOCK_SYNC_INTERVAL_MS,
  D3D11_DRIFT_SEEK_COOLDOWN_MS,
  D3D11_DRIFT_SEEK_THRESHOLD_MS,
  D3D11_DRIFT_SUSTAINED_MS,
  createD3d11SyncCache,
  evaluateSustainedDriftSeek,
  planD3d11Sync,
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

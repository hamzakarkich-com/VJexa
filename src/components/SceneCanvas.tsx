import { useEffect, useRef } from 'react';
import type { PlaybackEngine } from '../engine/PlaybackEngine';
import type { FitMode } from '../types';

interface SceneCanvasProps {
  engine: PlaybackEngine;
  width: number;
  height: number;
  fitMode: FitMode;
  previewFpsCap?: number;
  maxWidth?: number;
  maxHeight?: number;
  className?: string;
}

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/**
 * Shared real-time compositor viewport driven by PlaybackEngine.
 * Uses requestVideoFrameCallback when video decoding is the sole motion source
 * to avoid redrawing identical frames on high-refresh Windows displays, pauses
 * while the window is hidden/minimized, and supports an optional FPS cap when
 * the secondary Output window is open or Low-End Performance Mode is active.
 */
export function SceneCanvas({
  engine,
  width,
  height,
  fitMode,
  previewFpsCap,
  maxWidth = 3840,
  maxHeight = 2160,
  className = '',
}: SceneCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let rafId = 0;
    let throttleTimerId: number | null = null;
    let rvfcEntries: Array<{ video: VideoWithRVFC; handle: number }> = [];
    let active = true;
    let lastRenderAt = 0;
    const minIntervalMs =
      typeof previewFpsCap === 'number' && Number.isFinite(previewFpsCap) && previewFpsCap > 0
        ? Math.round(1000 / previewFpsCap)
        : 0;

    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

    const cancelPending = () => {
      if (throttleTimerId !== null) {
        window.clearTimeout(throttleTimerId);
        throttleTimerId = null;
      }
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (rvfcEntries.length > 0) {
        for (const entry of rvfcEntries) {
          entry.video.cancelVideoFrameCallback?.(entry.handle);
        }
        rvfcEntries = [];
      }
    };

    const scheduleRaf = () => {
      if (!active || isHidden() || rafId !== 0) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        renderFrame();
      });
    };

    const scheduleNext = () => {
      if (!active || isHidden() || rafId !== 0 || throttleTimerId !== null || rvfcEntries.length > 0) return;
      if (!engine.hasActiveMotion()) return;

      if (minIntervalMs > 0) {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const waitMs = Math.max(0, minIntervalMs - (now - lastRenderAt));
        if (waitMs > 4) {
          throttleTimerId = window.setTimeout(() => {
            throttleTimerId = null;
            scheduleRaf();
          }, waitMs);
          return;
        }
      }

      const targets = engine.getVideoFrameSyncTargets();
      if (
        targets &&
        targets.every((v) => typeof (v as VideoWithRVFC).requestVideoFrameCallback === 'function')
      ) {
        const nextEntries: Array<{ video: VideoWithRVFC; handle: number }> = [];
        for (const raw of targets) {
          const video = raw as VideoWithRVFC;
          const handle = video.requestVideoFrameCallback!(() => {
            if (!active || isHidden()) return;
            cancelPending();
            renderFrame();
          });
          nextEntries.push({ video, handle });
        }
        rvfcEntries = nextEntries;
        return;
      }

      scheduleRaf();
    };

    let lastVisualSig = '';
    const renderFrame = () => {
      if (!active || isHidden()) return;
      const canvas = canvasRef.current;
      if (canvas) {
        engine.renderToCanvas(canvas, { fitMode });
        lastRenderAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        lastVisualSig = engine.getVisualSignature();
      }
      scheduleNext();
    };

    const onEngineUpdate = () => {
      if (!active || isHidden()) return;
      if (!engine.hasActiveMotion()) {
        const nextSig = engine.getVisualSignature();
        if (nextSig === lastVisualSig) {
          return;
        }
      }
      cancelPending();
      if (minIntervalMs > 0) {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const waitMs = minIntervalMs - (now - lastRenderAt);
        if (waitMs > 4 && engine.hasActiveMotion()) {
          throttleTimerId = window.setTimeout(() => {
            throttleTimerId = null;
            scheduleRaf();
          }, waitMs);
          return;
        }
      }
      scheduleRaf();
    };

    const onVisibilityChange = () => {
      if (!active) return;
      if (isHidden()) {
        cancelPending();
      } else {
        renderFrame();
      }
    };

    // Initial paint + subscribe for state changes and visibility pauses
    if (!isHidden()) {
      renderFrame();
    }
    const unsub = engine.subscribe(onEngineUpdate);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      active = false;
      unsub();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      cancelPending();
    };
  }, [engine, fitMode, width, height, previewFpsCap]);

  return (
    <canvas
      ref={canvasRef}
      width={Math.max(320, Math.min(Math.max(320, maxWidth), Math.round(width)))}
      height={Math.max(180, Math.min(Math.max(180, maxHeight), Math.round(height)))}
      aria-label="Compositor output canvas"
      className={`bg-black object-contain ${className}`}
    />
  );
}

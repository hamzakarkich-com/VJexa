import { useEffect, useRef } from 'react';
import type { PlaybackEngine } from '../engine/PlaybackEngine';
import type { FitMode } from '../types';

interface SceneCanvasProps {
  engine: PlaybackEngine;
  width: number;
  height: number;
  fitMode: FitMode;
  className?: string;
}

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/**
 * Shared real-time compositor viewport driven by PlaybackEngine.
 * Uses requestVideoFrameCallback when video decoding is the sole motion source
 * to avoid redrawing identical frames on high-refresh Windows displays, falling
 * back to requestAnimationFrame during transitions, effects, camera input, or
 * browsers without rVFC support.
 */
export function SceneCanvas({
  engine,
  width,
  height,
  fitMode,
  className = '',
}: SceneCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let rafId = 0;
    let rvfcEntries: Array<{ video: VideoWithRVFC; handle: number }> = [];
    let active = true;

    const cancelPending = () => {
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

    const scheduleNext = () => {
      if (!active || rafId !== 0 || rvfcEntries.length > 0) return;
      if (!engine.hasActiveMotion()) return;

      const targets = engine.getVideoFrameSyncTargets();
      if (
        targets &&
        targets.every((v) => typeof (v as VideoWithRVFC).requestVideoFrameCallback === 'function')
      ) {
        const nextEntries: Array<{ video: VideoWithRVFC; handle: number }> = [];
        for (const raw of targets) {
          const video = raw as VideoWithRVFC;
          const handle = video.requestVideoFrameCallback!(() => {
            if (!active) return;
            cancelPending();
            renderFrame();
          });
          nextEntries.push({ video, handle });
        }
        rvfcEntries = nextEntries;
        return;
      }

      rafId = requestAnimationFrame(() => {
        rafId = 0;
        renderFrame();
      });
    };

    let lastVisualSig = '';
    const renderFrame = () => {
      if (!active) return;
      const canvas = canvasRef.current;
      if (canvas) {
        engine.renderToCanvas(canvas, { fitMode });
        lastVisualSig = engine.getVisualSignature();
      }
      scheduleNext();
    };

    const onEngineUpdate = () => {
      if (!active) return;
      if (!engine.hasActiveMotion()) {
        const nextSig = engine.getVisualSignature();
        if (nextSig === lastVisualSig) {
          return;
        }
      }
      cancelPending();
      if (rafId === 0) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          renderFrame();
        });
      }
    };

    // Initial paint + subscribe for state changes
    renderFrame();
    const unsub = engine.subscribe(onEngineUpdate);

    return () => {
      active = false;
      unsub();
      cancelPending();
    };
  }, [engine, fitMode, width, height]);

  return (
    <canvas
      ref={canvasRef}
      width={Math.max(320, Math.min(3840, Math.round(width)))}
      height={Math.max(180, Math.min(2160, Math.round(height)))}
      aria-label="Compositor output canvas"
      className={`bg-black object-contain ${className}`}
    />
  );
}

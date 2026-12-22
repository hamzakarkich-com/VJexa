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

/**
 * Shared real-time compositor viewport driven by PlaybackEngine.
 * Draws immediately on state changes and runs requestAnimationFrame only
 * while video layers are playing or transitions are actively fading,
 * reducing idle CPU/GPU usage during live standby.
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
    let active = true;

    const renderFrame = () => {
      if (!active) return;
      const canvas = canvasRef.current;
      if (canvas) {
        engine.renderToCanvas(canvas, { fitMode });
      }
      if (engine.hasActiveMotion()) {
        rafId = requestAnimationFrame(renderFrame);
      } else {
        rafId = 0;
      }
    };

    const schedule = () => {
      if (!active) return;
      if (rafId === 0) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    // Initial paint + subscribe for state changes
    renderFrame();
    const unsub = engine.subscribe(schedule);

    return () => {
      active = false;
      unsub();
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
      }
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

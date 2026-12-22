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
 * Shared real-time compositor viewport driven directly by PlaybackEngine
 * via requestAnimationFrame.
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
    const render = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        engine.renderToCanvas(canvas, { fitMode });
      }
      rafId = requestAnimationFrame(render);
    };
    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [engine, fitMode]);

  // Keep internal backing canvas scaled sensibly (max 1920px wide for preview smoothness, full res on output)
  return (
    <canvas
      ref={canvasRef}
      width={Math.max(320, Math.min(3840, width))}
      height={Math.max(180, Math.min(2160, height))}
      className={`bg-black object-contain ${className}`}
    />
  );
}

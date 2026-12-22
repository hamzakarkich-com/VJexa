import { useEffect, useRef } from 'react';
import type { LayerState } from '../types';

export interface LayerMediaRef {
  video: HTMLVideoElement;
}

interface SceneCanvasProps {
  layersRef: React.MutableRefObject<LayerState[]>;
  videosRef: React.MutableRefObject<Map<string, HTMLVideoElement>>;
  blackoutRef: React.MutableRefObject<boolean>;
  masterOpacityRef: React.MutableRefObject<number>;
  className?: string;
}

/**
 * Draws the shared multi-layer scene onto a 16:9 canvas using the single active
 * HTMLVideoElement per layer — mirroring VJexa's shared QGraphicsScene.
 */
export function SceneCanvas({
  layersRef,
  videosRef,
  blackoutRef,
  masterOpacityRef,
  className = '',
}: SceneCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let rafId = 0;
    const render = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const cw = canvas.width;
          const ch = canvas.height;
          ctx.globalAlpha = 1;
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, cw, ch);

          if (!blackoutRef.current) {
            const ordered = [...layersRef.current].sort((a, b) => a.z - b.z);
            const masterOp = masterOpacityRef.current / 100;
            for (const layer of ordered) {
              if (!layer.enabled) continue;
              const video = videosRef.current.get(layer.id);
              if (!video || video.readyState < 2 || video.videoWidth === 0) continue;

              const alpha = (layer.opacity / 100) * masterOp * layer.fadeFactor;
              if (alpha <= 0.001) continue;

              ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
              const scale = Math.min(cw / video.videoWidth, ch / video.videoHeight);
              const drawW = video.videoWidth * scale;
              const drawH = video.videoHeight * scale;
              ctx.drawImage(video, (cw - drawW) / 2, (ch - drawH) / 2, drawW, drawH);
            }
            ctx.globalAlpha = 1;
          }
        }
      }
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [layersRef, videosRef, blackoutRef, masterOpacityRef]);

  return (
    <canvas
      ref={canvasRef}
      width={1280}
      height={720}
      className={`bg-black object-contain ${className}`}
    />
  );
}

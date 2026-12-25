import { useEffect, useRef } from 'react';
import type { PlaybackEngine } from '../engine/PlaybackEngine';
import type { FitMode } from '../types';
import { createVsyncRenderScheduler } from '../lib/imageOutput';
import { WebGLCompositor } from '../lib/webglCompositor';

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

/**
 * Shared real-time compositor viewport driven by PlaybackEngine.
 *
 * - Coalesces all video frame callbacks into AT MOST one VSync-aligned render via
 *   `createVsyncRenderScheduler` (eliminating multi-video rVFC redraw storms).
 * - Uses the GPU `WebGLCompositor` when 2+ visible layers are active, with automatic
 *   transparent fallback to Canvas2D if WebGL is unavailable or context is lost.
 * - Pauses completely while the window is hidden/minimized and honors `previewFpsCap`.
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
  const canvas2dRef = useRef<HTMLCanvasElement | null>(null);
  const canvasGlRef = useRef<HTMLCanvasElement | null>(null);
  const glCompositorRef = useRef<WebGLCompositor | null>(null);
  const glDisabledRef = useRef(false);
  const activeBackendRef = useRef<'webgl' | 'canvas2d'>('canvas2d');
  const scheduleDirtyRef = useRef<() => void>(() => {});

  const safeW = Math.max(320, Math.min(Math.max(320, maxWidth), Math.round(width)));
  const safeH = Math.max(180, Math.min(Math.max(180, maxHeight), Math.round(height)));

  useEffect(() => {
    return () => {
      glCompositorRef.current?.dispose();
      glCompositorRef.current = null;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let lastVisualSig = '';

    const isHidden = () =>
      typeof document !== 'undefined' && document.visibilityState === 'hidden';

    const minIntervalMs =
      typeof previewFpsCap === 'number' && Number.isFinite(previewFpsCap) && previewFpsCap > 0
        ? Math.round(1000 / previewFpsCap)
        : 0;

    const setVisibleCanvas = (backend: 'webgl' | 'canvas2d') => {
      if (activeBackendRef.current === backend) return;
      activeBackendRef.current = backend;
      const c2d = canvas2dRef.current;
      const cgl = canvasGlRef.current;
      if (c2d) c2d.style.display = backend === 'canvas2d' ? 'block' : 'none';
      if (cgl) cgl.style.display = backend === 'webgl' ? 'block' : 'none';
    };

    const ensureWebGL = (): WebGLCompositor | null => {
      if (glDisabledRef.current) return null;
      const cgl = canvasGlRef.current;
      if (!cgl) return null;
      if (!glCompositorRef.current) {
        const comp = new WebGLCompositor(cgl, {
          onContextLost: () => {
            setVisibleCanvas('canvas2d');
            scheduleDirtyRef.current();
          },
          onContextRestored: () => {
            glDisabledRef.current = false;
            scheduleDirtyRef.current();
          },
        });
        if (!comp.isAvailable()) {
          comp.dispose();
          glDisabledRef.current = true;
          return null;
        }
        glCompositorRef.current = comp;
      }
      return glCompositorRef.current.isAvailable() ? glCompositorRef.current : null;
    };

    const renderFrame = () => {
      if (!active || isHidden()) return;
      const c2d = canvas2dRef.current;
      let renderedWithGl = false;

      if (engine.shouldUseWebGL(safeW, safeH, fitMode)) {
        const glComp = ensureWebGL();
        if (glComp) {
          renderedWithGl = engine.renderWithWebGL(glComp, safeW, safeH, { fitMode });
        }
      }

      if (renderedWithGl) {
        setVisibleCanvas('webgl');
      } else {
        setVisibleCanvas('canvas2d');
        if (c2d) {
          engine.renderToCanvas(c2d, { fitMode });
        }
      }

      lastVisualSig = engine.getVisualSignature();

      if (!engine.hasActiveMotion()) {
        return;
      }
      const targets = engine.getVideoFrameSyncTargets();
      if (targets && targets.length > 0) {
        scheduler.attachVideos(targets);
      } else {
        scheduler.markDirty();
      }
    };

    const scheduler = createVsyncRenderScheduler({
      onRender: renderFrame,
      minIntervalMs,
      isHidden,
    });

    const onEngineUpdate = () => {
      if (!active || isHidden()) return;
      if (!engine.hasActiveMotion()) {
        const nextSig = engine.getVisualSignature();
        if (nextSig === lastVisualSig) {
          return;
        }
      }
      scheduler.markDirty();
    };

    const onVisibilityChange = () => {
      if (!active) return;
      if (isHidden()) {
        scheduler.cancel();
      } else {
        scheduler.markDirty();
      }
    };

    scheduleDirtyRef.current = () => {
      if (!active || isHidden()) return;
      scheduler.markDirty();
    };

    // Initial paint + subscribe for state changes and visibility pauses
    if (!isHidden()) {
      scheduler.markDirty();
    }
    const unsub = engine.subscribe(onEngineUpdate);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      active = false;
      scheduleDirtyRef.current = () => {};
      unsub();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      scheduler.dispose();
    };
  }, [engine, fitMode, safeW, safeH, previewFpsCap]);

  return (
    <div className={`relative bg-black overflow-hidden ${className}`}>
      <canvas
        ref={canvas2dRef}
        width={safeW}
        height={safeH}
        aria-label="Compositor output canvas"
        className="block h-full w-full bg-black object-contain"
        style={{ display: 'block' }}
      />
      <canvas
        ref={canvasGlRef}
        width={safeW}
        height={safeH}
        aria-label="WebGL GPU compositor output canvas"
        className="block h-full w-full bg-black object-contain"
        style={{ display: 'none' }}
      />
    </div>
  );
}

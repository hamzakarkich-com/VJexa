import { useEffect, useRef, useState } from 'react';
import type { SceneSyncMessage } from '../types';
import { broadcastSceneSync, subscribeSceneSync } from '../lib/tauriBridge';

/**
 * Independent fullscreen output surface used by Tauri's secondary-monitor
 * native window (?window=output). Receives live layer state from the main
 * VJexa control window and composites all layers edge-to-edge on pure black.
 */
export function RemoteOutputWindow() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const elementsRef = useRef<Map<string, HTMLVideoElement | HTMLImageElement>>(new Map());
  const stateRef = useRef<SceneSyncMessage>({
    type: 'STATE_SNAPSHOT',
    layers: [],
    blackout: false,
    masterOpacity: 100,
    outputWidth: 1920,
    outputHeight: 1080,
    fitMode: 'contain',
  });
  const [dims, setDims] = useState({ w: 1920, h: 1080 });

  useEffect(() => {
    const syncElements = (snapshot: SceneSyncMessage) => {
      stateRef.current = snapshot;
      if (snapshot.outputWidth && snapshot.outputHeight) {
        setDims({ w: snapshot.outputWidth, h: snapshot.outputHeight });
      }
      const nextIds = new Set((snapshot.layers || []).map((l) => l.id));

      // Remove stale elements
      for (const [id, el] of elementsRef.current.entries()) {
        if (!nextIds.has(id)) {
          if (el instanceof HTMLVideoElement) {
            el.pause();
            el.removeAttribute('src');
            el.load();
          }
          el.remove();
          elementsRef.current.delete(id);
        }
      }

      // Create or update active layers (always muted in secondary window to prevent double audio)
      for (const l of snapshot.layers || []) {
        let el = elementsRef.current.get(l.id);
        if (!el) {
          if (l.mediaType === 'video') {
            const v = document.createElement('video');
            v.src = l.sourceUrl;
            v.muted = true;
            v.playsInline = true;
            v.loop = l.loop;
            v.preload = 'auto';
            v.crossOrigin = 'anonymous';
            v.currentTime = l.positionMs / 1000;
            if (l.playing) v.play().catch(() => {});
            hostRef.current?.appendChild(v);
            el = v;
          } else {
            const img = document.createElement('img');
            img.src = l.sourceUrl;
            img.crossOrigin = 'anonymous';
            hostRef.current?.appendChild(img);
            el = img;
          }
          elementsRef.current.set(l.id, el);
        } else if (el instanceof HTMLVideoElement) {
          el.loop = l.loop;
          const drift = Math.abs(el.currentTime - l.positionMs / 1000);
          if (drift > 0.35) {
            el.currentTime = l.positionMs / 1000;
          }
          if (l.playing && el.paused) el.play().catch(() => {});
          if (!l.playing && !el.paused) el.pause();
        }
      }
    };

    const unsub = subscribeSceneSync((msg) => {
      if (msg.type === 'STATE_SNAPSHOT') syncElements(msg);
    });

    broadcastSceneSync({ type: 'REQUEST_SNAPSHOT' });

    const els = elementsRef.current;
    return () => {
      unsub();
      els.forEach((el) => {
        if (el instanceof HTMLVideoElement) {
          el.pause();
          el.removeAttribute('src');
          el.load();
        }
        el.remove();
      });
      els.clear();
    };
  }, []);

  useEffect(() => {
    let rafId = 0;
    const render = () => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      const snap = stateRef.current;
      if (canvas && ctx) {
        const cw = canvas.width;
        const ch = canvas.height;
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, cw, ch);

        if (!snap.blackout) {
          const ordered = [...(snap.layers || [])].sort((a, b) => a.zIndex - b.zIndex);
          const masterOp = (snap.masterOpacity ?? 100) / 100;
          for (const l of ordered) {
            if (!l.enabled) continue;
            const alpha = (l.opacity / 100) * masterOp * l.fadeFactor;
            if (alpha <= 0.001) continue;
            const el = elementsRef.current.get(l.id);
            if (!el) continue;

            let mw = 0;
            let mh = 0;
            if (el instanceof HTMLVideoElement) {
              if (el.readyState < 2 || el.videoWidth === 0) continue;
              mw = el.videoWidth;
              mh = el.videoHeight;
            } else {
              if (!el.complete || el.naturalWidth === 0) continue;
              mw = el.naturalWidth;
              mh = el.naturalHeight;
            }

            ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
            const scale =
              snap.fitMode === 'cover'
                ? Math.max(cw / mw, ch / mh)
                : Math.min(cw / mw, ch / mh);
            const dw = mw * scale;
            const dh = mh * scale;
            ctx.drawImage(el, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
          }
          ctx.globalAlpha = 1;
        }
      }
      rafId = requestAnimationFrame(render);
    };
    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="fixed inset-0 flex items-center justify-center bg-black cursor-none overflow-hidden">
      <div
        ref={hostRef}
        aria-hidden="true"
        className="pointer-events-none fixed bottom-0 right-0 h-px w-px opacity-0 overflow-hidden"
      />
      <canvas
        ref={canvasRef}
        width={dims.w}
        height={dims.h}
        className="h-full w-full bg-black object-contain"
      />
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { SceneSyncMessage } from '../types';
import {
  blendModeToCompositeOp,
  buildCanvasFilter,
  clamp,
  drawTextOverlay,
  isCrossOriginHttpUrl,
  normalizeSpeed,
} from '../lib/media';
import {
  broadcastSceneSync,
  nativeCloseOutputWindow,
  subscribeSceneSync,
} from '../lib/tauriBridge';

/**
 * Independent fullscreen output surface used by Tauri's secondary-monitor
 * native window (?window=output). Receives live layer state from the main
 * VJexa control window and composites all layers edge-to-edge on pure black.
 */
export function RemoteOutputWindow() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const elementsRef = useRef<Map<string, HTMLVideoElement | HTMLImageElement>>(new Map());
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const stateRef = useRef<SceneSyncMessage>({
    type: 'STATE_SNAPSHOT',
    layers: [],
    blackout: false,
    flashActive: false,
    audioPulse: 0,
    transitionType: 'crossfade',
    masterOpacity: 100,
    outputWidth: 1920,
    outputHeight: 1080,
    fitMode: 'contain',
  });
  const [dims, setDims] = useState({ w: 1920, h: 1080 });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        broadcastSceneSync({ type: 'OUTPUT_CLOSED' });
        void nativeCloseOutputWindow().catch(() => {
          window.close();
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const removeElement = (id: string) => {
      const controller = abortControllersRef.current.get(id);
      if (controller) {
        controller.abort();
        abortControllersRef.current.delete(id);
      }
      const el = elementsRef.current.get(id);
      if (el) {
        elementsRef.current.delete(id);
        if (el instanceof HTMLVideoElement) {
          el.pause();
          el.removeAttribute('src');
          el.load();
        }
        el.remove();
      }
    };

    const syncElements = (snapshot: SceneSyncMessage) => {
      stateRef.current = snapshot;
      if (snapshot.outputWidth && snapshot.outputHeight) {
        setDims((prev) =>
          prev.w === snapshot.outputWidth && prev.h === snapshot.outputHeight
            ? prev
            : { w: snapshot.outputWidth!, h: snapshot.outputHeight! }
        );
      }
      const nextIds = new Set((snapshot.layers || []).map((l) => l.id));

      for (const id of [...elementsRef.current.keys()]) {
        if (!nextIds.has(id)) {
          removeElement(id);
        }
      }

      // Create or update active layers (always muted in secondary window to prevent double audio).
      // Note: 'text' layers are drawn directly on canvas. 'camera' layers are intentionally
      // skipped in the secondary native WebView2 window because MediaStream objects cannot be
      // transferred over JSON IPC / BroadcastChannel, and reopening getUserMedia in a second
      // window causes duplicate captures or exclusive-lock failures on Windows capture devices.
      for (const l of snapshot.layers || []) {
        if (l.mediaType === 'text' || l.mediaType === 'camera') continue;
        let el = elementsRef.current.get(l.id);
        if (!el) {
          const controller = new AbortController();
          abortControllersRef.current.set(l.id, controller);

          if (l.mediaType === 'video') {
            const v = document.createElement('video');
            v.muted = true;
            v.playsInline = true;
            v.loop = l.loop;
            v.playbackRate = normalizeSpeed(l.speed);
            v.preload = 'auto';
            if ('disableRemotePlayback' in v) {
              v.disableRemotePlayback = true;
            }
            v.style.width = '100%';
            v.style.height = '100%';
            v.style.objectFit = 'contain';
            if (isCrossOriginHttpUrl(l.sourceUrl)) {
              v.crossOrigin = 'anonymous';
            }
            const layerId = l.id;
            const startPlayback = () => {
              const latest = (stateRef.current.layers || []).find((x) => x.id === layerId);
              if (!latest) return;
              if (Number.isFinite(v.duration)) {
                const targetSec = Math.max(0, latest.positionMs / 1000);
                const desiredSec = latest.ended ? v.duration : targetSec;
                if (desiredSec > 0) {
                  try {
                    v.currentTime = Math.min(desiredSec, v.duration);
                  } catch {
                    // ignore seek race before ready
                  }
                }
              }
              if (latest.playing && !latest.ended) v.play().catch(() => {});
            };
            const resumeIfNeeded = () => {
              const latest = (stateRef.current.layers || []).find((x) => x.id === layerId);
              if (latest && latest.playing && !latest.ended && v.paused) {
                v.play().catch(() => {});
              }
            };
            v.addEventListener('loadedmetadata', startPlayback, { once: true, signal: controller.signal });
            v.addEventListener('loadeddata', resumeIfNeeded, { once: true, signal: controller.signal });
            v.addEventListener('canplay', resumeIfNeeded, { signal: controller.signal });
            v.src = l.sourceUrl;
            hostRef.current?.appendChild(v);
            el = v;
          } else {
            const img = document.createElement('img');
            if (isCrossOriginHttpUrl(l.sourceUrl)) {
              img.crossOrigin = 'anonymous';
            }
            img.alt = l.name;
            img.src = l.sourceUrl;
            hostRef.current?.appendChild(img);
            el = img;
          }
          elementsRef.current.set(l.id, el);
        } else if (el instanceof HTMLVideoElement) {
          el.loop = l.loop;
          el.playbackRate = normalizeSpeed(l.speed);
          if (l.ended && !l.loop) {
            if (!el.paused) el.pause();
            if (el.readyState >= 1 && Number.isFinite(el.duration) && el.duration > 0) {
              const distFromEnd = Math.abs(el.duration - el.currentTime);
              if (distFromEnd > 0.35) {
                try {
                  el.currentTime = el.duration;
                } catch {
                  // ignore seek race
                }
              }
            }
            continue;
          }
          if (el.readyState >= 1) {
            const drift = Math.abs(el.currentTime - l.positionMs / 1000);
            if (drift > 0.6) {
              try {
                el.currentTime = Math.max(0, l.positionMs / 1000);
              } catch {
                // ignore seek race
              }
            }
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
      for (const id of [...els.keys()]) {
        removeElement(id);
      }
    };
  }, []);

  useEffect(() => {
    let rafId = 0;
    const render = () => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d', { alpha: false });
      const snap = stateRef.current;
      if (canvas && ctx) {
        const cw = canvas.width;
        const ch = canvas.height;
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        if ('filter' in ctx) ctx.filter = 'none';
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, cw, ch);

        if (!snap.blackout) {
          const ordered = [...(snap.layers || [])].sort((a, b) => a.zIndex - b.zIndex);
          const masterOp = clamp(snap.masterOpacity ?? 100, 0, 100) / 100;
          const pulse = clamp(snap.audioPulse ?? 0, 0, 1);
          const transitionType = snap.transitionType ?? 'crossfade';

          for (const l of ordered) {
            if (!l.enabled) continue;
            const rawFade = clamp(l.fadeFactor, 0, 1);
            const effectiveFade =
              transitionType === 'dip-to-black'
                ? rawFade < 0.5
                  ? 0
                  : (rawFade - 0.5) * 2
                : rawFade;
            const alpha = (clamp(l.opacity, 0, 100) / 100) * masterOp * effectiveFade;
            if (alpha <= 0.001) continue;

            if (l.mediaType === 'text') {
              ctx.save();
              ctx.globalCompositeOperation = blendModeToCompositeOp(l.blendMode);
              ctx.globalAlpha = clamp(alpha, 0, 1);
              drawTextOverlay(ctx, cw, ch, l.textConfig);
              ctx.restore();
              continue;
            }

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

            ctx.save();
            if (transitionType === 'wipe' && rawFade < 0.999 && !l.fadingOut) {
              ctx.beginPath();
              ctx.rect(0, 0, cw * rawFade, ch);
              ctx.clip();
            }
            ctx.globalCompositeOperation =
              transitionType === 'additive' && rawFade < 0.999
                ? 'lighter'
                : blendModeToCompositeOp(l.blendMode);
            ctx.globalAlpha = clamp(alpha, 0, 1);
            if ('filter' in ctx) {
              ctx.filter = buildCanvasFilter(l.effects, pulse);
            }
            const baseScale =
              snap.fitMode === 'cover'
                ? Math.max(cw / mw, ch / mh)
                : Math.min(cw / mw, ch / mh);
            const scale = baseScale * (pulse > 0.01 ? 1 + pulse * 0.045 : 1);
            const dw = mw * scale;
            const dh = mh * scale;
            if (l.effects?.mirror) {
              ctx.translate(cw, 0);
              ctx.scale(-1, 1);
            }
            ctx.drawImage(el, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
            ctx.restore();
          }

          if (snap.flashActive) {
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 0.92;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, cw, ch);
          }

          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          if ('filter' in ctx) ctx.filter = 'none';
        }
      }
      rafId = requestAnimationFrame(render);
    };
    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="group fixed inset-0 flex items-center justify-center bg-black cursor-none overflow-hidden">
      <div
        ref={hostRef}
        aria-hidden="true"
        className="pointer-events-none fixed bottom-0 right-0 h-16 w-28 opacity-[0.01] overflow-hidden [transform:translate3d(0,0,0)]"
      />
      <canvas
        ref={canvasRef}
        width={dims.w}
        height={dims.h}
        aria-label="VJexa live fullscreen output"
        className="h-full w-full bg-black object-contain"
      />
      <button
        type="button"
        onClick={() => {
          broadcastSceneSync({ type: 'OUTPUT_CLOSED' });
          void nativeCloseOutputWindow().catch(() => {
            window.close();
          });
        }}
        className="fixed right-4 top-4 rounded-md border border-vj-border-strong bg-vj-surface/90 px-3 py-1.5 text-[12px] font-medium text-vj-text opacity-0 transition-opacity group-hover:opacity-100 hover:border-vj-primary hover:text-vj-primary-text cursor-pointer"
      >
        Exit Output (Esc)
      </button>
    </div>
  );
}

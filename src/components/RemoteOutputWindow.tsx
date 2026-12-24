import { useEffect, useRef, useState } from 'react';
import type { SceneSyncMessage } from '../types';
import {
  blendModeToCompositeOp,
  buildCanvasFilter,
  clamp,
  drawTextOverlay,
  hasActiveEffects,
  isCrossOriginHttpUrl,
  normalizeSpeed,
} from '../lib/media';
import {
  broadcastSceneSync,
  nativeCloseOutputWindow,
  subscribeSceneSync,
} from '../lib/tauriBridge';
import {
  PreScaledImageCache,
  computeSceneVisualSignature,
  getDirectMediaLayerId,
  isStaticScene,
} from '../lib/imageOutput';
import { drawAudioVisualizer } from '../lib/visualizerRenderer';
import {
  computeOutputCanvasDimensions,
  resolvePerformanceProfile,
  type PerformanceProfile,
} from '../lib/performance';

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

const DRIFT_SEEK_THRESHOLD_SEC = 1.5;
const DRIFT_SEEK_COOLDOWN_MS = 3000;

/**
 * Independent fullscreen output surface used by Tauri's secondary-monitor
 * native window (?window=output). Receives live layer state from the main
 * VJexa control window and presents either a zero-copy GPU <video>/<img> surface
 * (single clean video or image layer) or the full Canvas2D multi-layer compositor
 * with pre-scaled image caching.
 */
export function RemoteOutputWindow() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const elementsRef = useRef<Map<string, HTMLVideoElement | HTMLImageElement>>(new Map());
  const imageCacheRef = useRef<PreScaledImageCache | null>(null);
  const filterCacheRef = useRef<Map<string, { key: string; value: string }>>(new Map());
  const lastVisualSignatureRef = useRef<string>('');
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const lastSeekSeqRef = useRef<Map<string, number>>(new Map());
  const lastDriftSeekAtRef = useRef<Map<string, number>>(new Map());
  const scheduleRenderRef = useRef<() => void>(() => {});
  const directMediaIdRef = useRef<string | null>(null);
  const perfProfileRef = useRef<PerformanceProfile>(resolvePerformanceProfile('auto'));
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
    performanceMode: 'auto',
  });
  const [dims, setDims] = useState(() =>
    computeOutputCanvasDimensions(1920, 1080, perfProfileRef.current)
  );
  const [directMediaId, setDirectMediaId] = useState<string | null>(null);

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
    if (!imageCacheRef.current) {
      imageCacheRef.current = new PreScaledImageCache({
        maxEntries: perfProfileRef.current.imageCacheMaxEntries,
        maxMemoryBytes: perfProfileRef.current.imageCacheMaxBytes,
        smoothingQuality: perfProfileRef.current.smoothingQuality,
        onBitmapReady: () => {
          if (!directMediaIdRef.current) {
            scheduleRenderRef.current();
          }
        },
      });
    }

    const removeElement = (id: string) => {
      const controller = abortControllersRef.current.get(id);
      if (controller) {
        controller.abort();
        abortControllersRef.current.delete(id);
      }
      lastSeekSeqRef.current.delete(id);
      lastDriftSeekAtRef.current.delete(id);
      filterCacheRef.current.delete(id);
      imageCacheRef.current?.invalidate(id);
      const el = elementsRef.current.get(id);
      if (el) {
        elementsRef.current.delete(id);
        if (el instanceof HTMLVideoElement) {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } else if (el instanceof HTMLImageElement) {
          el.removeAttribute('src');
        }
        el.remove();
      }
    };

    const updateDirectMediaStyles = (nextDirectId: string | null, fitMode?: 'contain' | 'cover') => {
      const objectFit = fitMode === 'cover' ? 'cover' : 'contain';
      for (const [id, el] of elementsRef.current.entries()) {
        if (nextDirectId) {
          if (id === nextDirectId) {
            el.style.display = 'block';
            el.style.width = '100%';
            el.style.height = '100%';
            el.style.objectFit = objectFit;
          } else {
            el.style.display = 'none';
          }
        } else {
          el.style.display = 'block';
          el.style.width = '100%';
          el.style.height = '100%';
          el.style.objectFit = 'contain';
        }
      }
    };

    const syncElements = (snapshot: SceneSyncMessage) => {
      stateRef.current = snapshot;
      const nextProfile = resolvePerformanceProfile(snapshot.performanceMode ?? 'auto');
      const profileChanged =
        nextProfile.tier !== perfProfileRef.current.tier ||
        nextProfile.mode !== perfProfileRef.current.mode;
      perfProfileRef.current = nextProfile;
      if (profileChanged) {
        imageCacheRef.current?.setOptions({
          maxEntries: nextProfile.imageCacheMaxEntries,
          maxMemoryBytes: nextProfile.imageCacheMaxBytes,
          smoothingQuality: nextProfile.smoothingQuality,
        });
        filterCacheRef.current.clear();
      }
      if (
        typeof snapshot.outputWidth === 'number' &&
        Number.isFinite(snapshot.outputWidth) &&
        snapshot.outputWidth > 0 &&
        typeof snapshot.outputHeight === 'number' &&
        Number.isFinite(snapshot.outputHeight) &&
        snapshot.outputHeight > 0
      ) {
        const clampedW = Math.round(clamp(snapshot.outputWidth, 320, 7680));
        const clampedH = Math.round(clamp(snapshot.outputHeight, 180, 4320));
        const capped = computeOutputCanvasDimensions(clampedW, clampedH, nextProfile);
        setDims((prev) =>
          prev.width === capped.width && prev.height === capped.height ? prev : capped
        );
      }
      const nextIds = new Set((snapshot.layers || []).map((l) => l.id));

      for (const id of [...elementsRef.current.keys()]) {
        if (!nextIds.has(id)) {
          removeElement(id);
        }
      }

      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

      // Create or update active layers (always muted in secondary window to prevent double audio).
      // Note: 'text' layers are drawn directly on canvas. 'camera' layers are intentionally
      // skipped in the secondary native WebView2 window because MediaStream objects cannot be
      // transferred over JSON IPC / BroadcastChannel, and reopening getUserMedia in a second
      // window causes duplicate captures or exclusive-lock failures on Windows capture devices.
      for (const l of snapshot.layers || []) {
        if (l.mediaType === 'text' || l.mediaType === 'camera' || l.mediaType === 'audio') continue;
        let el = elementsRef.current.get(l.id);
        if (
          el &&
          ((l.mediaType === 'video' && !(el instanceof HTMLVideoElement)) ||
            (l.mediaType === 'image' && !(el instanceof HTMLImageElement)))
        ) {
          removeElement(l.id);
          el = undefined;
        }
        if (!el) {
          const controller = new AbortController();
          abortControllersRef.current.set(l.id, controller);
          lastSeekSeqRef.current.set(l.id, l.seekSeq ?? 0);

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
            v.style.objectFit = snapshot.fitMode === 'cover' ? 'cover' : 'contain';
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
              scheduleRenderRef.current();
            };
            const resumeIfNeeded = () => {
              const latest = (stateRef.current.layers || []).find((x) => x.id === layerId);
              if (latest && latest.playing && !latest.ended && v.paused) {
                v.play().catch(() => {});
              }
              scheduleRenderRef.current();
            };
            v.addEventListener('loadedmetadata', startPlayback, { once: true, signal: controller.signal });
            v.addEventListener('loadeddata', resumeIfNeeded, { once: true, signal: controller.signal });
            v.addEventListener('canplay', resumeIfNeeded, { signal: controller.signal });
            v.addEventListener('seeked', () => scheduleRenderRef.current(), { signal: controller.signal });
            v.addEventListener(
              'error',
              () => {
                if (!directMediaIdRef.current) scheduleRenderRef.current();
              },
              { signal: controller.signal }
            );
            v.src = l.sourceUrl;
            hostRef.current?.appendChild(v);
            el = v;
          } else {
            const img = document.createElement('img');
            img.decoding = 'async';
            img.draggable = false;
            img.style.width = '100%';
            img.style.height = '100%';
            img.style.objectFit = snapshot.fitMode === 'cover' ? 'cover' : 'contain';
            if (isCrossOriginHttpUrl(l.sourceUrl)) {
              img.crossOrigin = 'anonymous';
            }
            img.alt = l.name;
            img.addEventListener(
              'load',
              () => {
                imageCacheRef.current?.invalidate(l.id);
                if (!directMediaIdRef.current) {
                  scheduleRenderRef.current();
                }
              },
              { signal: controller.signal }
            );
            img.addEventListener(
              'error',
              () => {
                imageCacheRef.current?.invalidate(l.id);
                if (!directMediaIdRef.current) {
                  scheduleRenderRef.current();
                }
              },
              { signal: controller.signal }
            );
            img.src = l.sourceUrl;
            hostRef.current?.appendChild(img);
            el = img;
          }
          elementsRef.current.set(l.id, el);
        } else if (el instanceof HTMLImageElement) {
          if (el.getAttribute('src') !== l.sourceUrl) {
            imageCacheRef.current?.invalidate(l.id);
            if (isCrossOriginHttpUrl(l.sourceUrl)) {
              el.crossOrigin = 'anonymous';
            } else {
              el.removeAttribute('crossorigin');
            }
            el.src = l.sourceUrl;
          }
        } else if (el instanceof HTMLVideoElement) {
          if (el.getAttribute('src') !== l.sourceUrl) {
            if (isCrossOriginHttpUrl(l.sourceUrl)) {
              el.crossOrigin = 'anonymous';
            } else {
              el.removeAttribute('crossorigin');
            }
            el.src = l.sourceUrl;
            lastSeekSeqRef.current.set(l.id, l.seekSeq ?? 0);
            lastDriftSeekAtRef.current.delete(l.id);
          }
          el.muted = true;
          el.loop = l.loop;
          const nextSpeed = normalizeSpeed(l.speed);
          if (Math.abs(el.playbackRate - nextSpeed) > 0.001) {
            el.playbackRate = nextSpeed;
          }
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
          const incomingSeekSeq = l.seekSeq ?? 0;
          const prevSeekSeq = lastSeekSeqRef.current.get(l.id) ?? 0;
          const isExplicitSeek = incomingSeekSeq !== prevSeekSeq;
          if (isExplicitSeek) {
            lastSeekSeqRef.current.set(l.id, incomingSeekSeq);
          }

          if (el.readyState >= 1) {
            const targetSec = Math.max(0, l.positionMs / 1000);
            const drift = Math.abs(el.currentTime - targetSec);
            const lastDriftSeekAt = lastDriftSeekAtRef.current.get(l.id) ?? 0;
            // Apply manual user seeks immediately; only correct automatic heartbeat drift
            // when severely out of sync (>1.5s) and outside the cooldown window so WebView2
            // never enters a keyframe seek-stutter loop.
            if (
              isExplicitSeek ||
              (!el.seeking &&
                drift > DRIFT_SEEK_THRESHOLD_SEC &&
                nowMs - lastDriftSeekAt >= DRIFT_SEEK_COOLDOWN_MS)
            ) {
              try {
                el.currentTime = Number.isFinite(el.duration) && el.duration > 0
                  ? Math.min(targetSec, Math.max(0, el.duration - 0.05))
                  : targetSec;
                lastDriftSeekAtRef.current.set(l.id, nowMs);
              } catch {
                // ignore seek race
              }
            }
          }
          if (l.playing && el.paused) el.play().catch(() => {});
          if (!l.playing && !el.paused) el.pause();
        }
      }

      const prevDirectId = directMediaIdRef.current;
      const nextDirectId = getDirectMediaLayerId(snapshot);
      directMediaIdRef.current = nextDirectId;
      updateDirectMediaStyles(nextDirectId, snapshot.fitMode);
      setDirectMediaId((prev) => (prev === nextDirectId ? prev : nextDirectId));

      const nextSignature = computeSceneVisualSignature(snapshot);
      const visualChanged = nextSignature !== lastVisualSignatureRef.current;
      lastVisualSignatureRef.current = nextSignature;

      // Skip redundant Canvas2D redraws when:
      // - A single clean <video> or <img> is rendered directly on the GPU compositor, OR
      // - Nothing is actively playing/fading/flashing/pulsing and the visual signature didn't change.
      if (nextDirectId) {
        if (prevDirectId !== nextDirectId) {
          scheduleRenderRef.current();
        }
        return;
      }

      if (prevDirectId !== null || visualChanged || !isStaticScene(snapshot)) {
        scheduleRenderRef.current();
      }
    };

    const unsub = subscribeSceneSync((msg) => {
      if (msg.type === 'STATE_SNAPSHOT') syncElements(msg);
    });

    broadcastSceneSync({ type: 'REQUEST_SNAPSHOT' });

    const els = elementsRef.current;
    const cache = imageCacheRef.current;
    const filterCache = filterCacheRef.current;
    return () => {
      unsub();
      for (const id of [...els.keys()]) {
        removeElement(id);
      }
      cache?.clear();
      filterCache.clear();
    };
  }, []);

  // Reset cached 2D context only if canvas dimensions change
  useEffect(() => {
    ctxRef.current = canvasRef.current?.getContext('2d', { alpha: false }) ?? null;
    scheduleRenderRef.current();
  }, [dims.width, dims.height]);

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

    const getCanvasMotionState = (snap: SceneSyncMessage) => {
      if (directMediaIdRef.current || snap.blackout) {
        return { shouldLoop: false, rvfcTargets: null as HTMLVideoElement[] | null };
      }
      if (snap.flashActive || (snap.audioPulse ?? 0) > 0.01) {
        return { shouldLoop: true, rvfcTargets: null };
      }
      const layers = snap.layers || [];
      let hasPlayingVideo = false;
      let hasFade = false;
      const targets: HTMLVideoElement[] = [];
      for (const l of layers) {
        if (!l.enabled) continue;
        if (l.fadingOut || l.fadeFactor < 0.999) {
          hasFade = true;
        }
        if (l.mediaType === 'video' && l.playing && !l.ended) {
          hasPlayingVideo = true;
          const el = elementsRef.current.get(l.id);
          if (el instanceof HTMLVideoElement && el.readyState >= 2 && !el.paused) {
            targets.push(el);
          }
        }
      }
      if (hasFade) return { shouldLoop: true, rvfcTargets: null };
      if (hasPlayingVideo && targets.length > 0) {
        return { shouldLoop: true, rvfcTargets: targets };
      }
      return { shouldLoop: false, rvfcTargets: null };
    };

    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

    const render = () => {
      if (!active || isHidden()) return;
      const snap = stateRef.current;

      // Zero-copy direct <video>/<img> fast-path active: skip Canvas2D drawImage copies completely
      if (directMediaIdRef.current) {
        return;
      }

      const canvas = canvasRef.current;
      let ctx = ctxRef.current;
      if (canvas && !ctx) {
        ctx = canvas.getContext('2d', { alpha: false });
        ctxRef.current = ctx;
      }
      if (canvas && ctx) {
        const cw = canvas.width;
        const ch = canvas.height;
        const profile = perfProfileRef.current;
        const supportsFilter = 'filter' in ctx;
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        if ('imageSmoothingQuality' in ctx) {
          ctx.imageSmoothingQuality = profile.smoothingQuality;
        }
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, cw, ch);

        if (!snap.blackout && (snap.layers?.length ?? 0) > 0) {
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

            if (l.mediaType === 'audio') {
              ctx.save();
              const needsWipeClip = transitionType === 'wipe' && rawFade < 0.999 && !l.fadingOut;
              if (needsWipeClip) {
                ctx.beginPath();
                ctx.rect(0, 0, cw * rawFade, ch);
                ctx.clip();
              }
              ctx.globalCompositeOperation = blendModeToCompositeOp(l.blendMode);
              ctx.globalAlpha = clamp(alpha, 0, 1);
              drawAudioVisualizer(ctx, cw, ch, l.visualizerConfig, snap.visualizerFrames?.[l.id]);
              ctx.restore();
              continue;
            }

            const el = elementsRef.current.get(l.id);
            if (!el) continue;

            let drawSource: CanvasImageSource = el;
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
              if (imageCacheRef.current) {
                drawSource = imageCacheRef.current.getDrawSource(
                  l.id,
                  l.sourceUrl,
                  el,
                  cw,
                  ch,
                  snap.fitMode === 'cover' ? 'cover' : 'contain'
                );
              }
            }

            const needsWipeClip = transitionType === 'wipe' && rawFade < 0.999 && !l.fadingOut;
            const compositeOp =
              transitionType === 'additive' && rawFade < 0.999
                ? 'lighter'
                : blendModeToCompositeOp(l.blendMode);
            const needsFilter = supportsFilter && (pulse > 0.01 || hasActiveEffects(l.effects));
            let filterStr = 'none';
            if (needsFilter) {
              const fx = l.effects;
              const maxBlurPx = perfProfileRef.current.maxBlurPx;
              const fKey = `${fx?.brightness ?? 100}|${fx?.contrast ?? 100}|${fx?.saturation ?? 100}|${fx?.hue ?? 0}|${fx?.blur ?? 0}|${fx?.invert ? 1 : 0}|${Math.round(pulse * 100)}|${maxBlurPx}`;
              const cachedFilter = filterCacheRef.current.get(l.id);
              if (cachedFilter && cachedFilter.key === fKey) {
                filterStr = cachedFilter.value;
              } else {
                filterStr = buildCanvasFilter(l.effects, pulse, maxBlurPx);
                filterCacheRef.current.set(l.id, { key: fKey, value: filterStr });
              }
            } else {
              filterCacheRef.current.delete(l.id);
            }
            const applyFilter = supportsFilter && filterStr !== 'none';
            const mirror = Boolean(l.effects?.mirror);
            const clampedAlpha = clamp(alpha, 0, 1);

            const baseScale =
              snap.fitMode === 'cover'
                ? Math.max(cw / mw, ch / mh)
                : Math.min(cw / mw, ch / mh);
            const scale = baseScale * (pulse > 0.01 ? 1 + pulse * 0.045 : 1);
            const dw = mw * scale;
            const dh = mh * scale;
            const dx = (cw - dw) / 2;
            const dy = (ch - dh) / 2;

            const needsState = needsWipeClip || compositeOp !== 'source-over' || clampedAlpha < 0.999 || applyFilter || mirror;
            if (needsState) {
              ctx.save();
              if (needsWipeClip) {
                ctx.beginPath();
                ctx.rect(0, 0, cw * rawFade, ch);
                ctx.clip();
              }
              if (compositeOp !== 'source-over') {
                ctx.globalCompositeOperation = compositeOp;
              }
              if (clampedAlpha < 0.999) {
                ctx.globalAlpha = clampedAlpha;
              }
              if (applyFilter) {
                ctx.filter = filterStr;
              }
              if (mirror) {
                ctx.translate(cw, 0);
                ctx.scale(-1, 1);
              }
              ctx.drawImage(drawSource, dx, dy, dw, dh);
              if (applyFilter) {
                ctx.filter = 'none';
              }
              ctx.restore();
            } else {
              ctx.drawImage(drawSource, dx, dy, dw, dh);
            }
          }

          if (snap.flashActive) {
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 0.92;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, cw, ch);
          }

          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
        }
      }

      const { shouldLoop, rvfcTargets } = getCanvasMotionState(snap);
      if (!shouldLoop) return;
      if (
        rvfcTargets &&
        rvfcTargets.every((v) => typeof (v as VideoWithRVFC).requestVideoFrameCallback === 'function')
      ) {
        const nextEntries: Array<{ video: VideoWithRVFC; handle: number }> = [];
        for (const raw of rvfcTargets) {
          const video = raw as VideoWithRVFC;
          const handle = video.requestVideoFrameCallback!(() => {
            if (!active) return;
            cancelPending();
            render();
          });
          nextEntries.push({ video, handle });
        }
        rvfcEntries = nextEntries;
        return;
      }
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        render();
      });
    };

    const scheduleRender = () => {
      if (!active || isHidden()) return;
      cancelPending();
      if (directMediaIdRef.current) return;
      if (rafId === 0) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          render();
        });
      }
    };

    const onVisibilityChange = () => {
      if (!active) return;
      if (isHidden()) {
        cancelPending();
      } else {
        scheduleRender();
      }
    };

    scheduleRenderRef.current = scheduleRender;
    scheduleRender();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      active = false;
      scheduleRenderRef.current = () => {};
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      cancelPending();
    };
  }, []);

  return (
    <div className="group fixed inset-0 flex items-center justify-center bg-black cursor-none overflow-hidden">
      <div
        ref={hostRef}
        aria-hidden={directMediaId ? undefined : 'true'}
        className={
          directMediaId
            ? 'pointer-events-none fixed inset-0 z-[1] h-full w-full bg-black overflow-hidden [transform:translate3d(0,0,0)]'
            : 'pointer-events-none fixed bottom-0 right-0 h-16 w-28 opacity-[0.01] overflow-hidden [transform:translate3d(0,0,0)]'
        }
      />
      <canvas
        ref={canvasRef}
        width={dims.width}
        height={dims.height}
        aria-label="VJexa live fullscreen output"
        className={`h-full w-full bg-black object-contain ${directMediaId ? 'opacity-0' : 'opacity-100'}`}
      />
      <button
        type="button"
        onClick={() => {
          broadcastSceneSync({ type: 'OUTPUT_CLOSED' });
          void nativeCloseOutputWindow().catch(() => {
            window.close();
          });
        }}
        className="fixed right-4 top-4 z-10 rounded-md border border-vj-border-strong bg-vj-surface/90 px-3 py-1.5 text-[12px] font-medium text-vj-text opacity-0 transition-opacity group-hover:opacity-100 hover:border-vj-primary hover:text-vj-primary-text cursor-pointer"
      >
        Exit Output (Esc)
      </button>
    </div>
  );
}

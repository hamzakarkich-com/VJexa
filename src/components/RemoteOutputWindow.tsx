import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { BlendMode, CompositorBackend, LayerEffects, SceneSyncMessage } from '../types';
import {
  DEFAULT_LAYER_EFFECTS,
  blendModeToCompositeOp,
  buildCanvasFilter,
  clamp,
  computeAudioModulatedParams,
  drawTextOverlay,
  hasActiveAudioMod,
  hasActiveEffects,
  isCrossOriginHttpUrl,
  normalizeSpeed,
  normalizeVisualizerConfig,
  type AudioModSignalFrame,
} from '../lib/media';
import {
  buildCssMatrix3d,
  buildSliceCssMatrix3d,
  buildSoftEdgeCssMask,
  type OutputMappingConfig,
} from '../lib/outputMapping';
import {
  broadcastSceneSync,
  nativeCloseOutputWindow,
  subscribeSceneSync,
} from '../lib/tauriBridge';
import {
  PreScaledImageCache,
  computeSceneVisualSignature,
  computeVisibleLayers,
  createVsyncRenderScheduler,
  getDirectMediaLayerId,
  isStaticScene,
} from '../lib/imageOutput';
import {
  OverlayCanvasCache,
  WebGLCompositor,
  type WebGLLayerDrawItem,
} from '../lib/webglCompositor';
import {
  computeVisualizerFrameSignature,
  drawAudioVisualizer,
} from '../lib/visualizerRenderer';
import {
  computeOutputCanvasDimensions,
  resolvePerformanceProfile,
  type PerformanceProfile,
} from '../lib/performance';

const DRIFT_SEEK_THRESHOLD_SEC = 1.5;
const DRIFT_SEEK_COOLDOWN_MS = 3000;
const METRICS_BROADCAST_INTERVAL_MS = 1000;

/**
 * Independent fullscreen output surface used by Tauri's secondary-monitor
 * native window (?window=output). Receives live layer state from the main
 * VJexa control window and presents:
 * - Zero-copy GPU `<video>`/`<img>` surface (single clean media layer)
 * - Lightweight WebGL GPU multi-layer compositor (2+ visible layers)
 * - Occlusion-culled Canvas2D fallback compositor with pre-scaled image & text caches
 *
 * All video frame callbacks are coalesced through a single VSync scheduler
 * honoring the active PerformanceProfile FPS cap (30 FPS low-end / 60 FPS high).
 */
export function RemoteOutputWindow() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasGlRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const glCompositorRef = useRef<WebGLCompositor | null>(null);
  const glDisabledRef = useRef(false);
  const activeBackendRef = useRef<'webgl' | 'canvas2d'>('canvas2d');
  const overlayCacheRef = useRef<OverlayCanvasCache | null>(null);
  const vizRevisionRef = useRef<Map<string, number>>(new Map());
  const lastVizSigRef = useRef<Map<string, string>>(new Map());
  const hostRef = useRef<HTMLDivElement | null>(null);
  const elementsRef = useRef<Map<string, HTMLVideoElement | HTMLImageElement>>(new Map());
  const imageCacheRef = useRef<PreScaledImageCache | null>(null);
  const filterCacheRef = useRef<Map<string, { key: string; value: string }>>(new Map());
  const lastVisualSignatureRef = useRef<string>('');
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const lastSeekSeqRef = useRef<Map<string, number>>(new Map());
  const lastDriftSeekAtRef = useRef<Map<string, number>>(new Map());
  const scheduleRenderRef = useRef<() => void>(() => {});
  const updateFpsCapRef = useRef<(fps: number) => void>(() => {});
  const directMediaIdRef = useRef<string | null>(null);
  const perfProfileRef = useRef<PerformanceProfile>(resolvePerformanceProfile('auto'));
  const lastMetricsBroadcastAtRef = useRef<number>(0);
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
  const [outputMapping, setOutputMapping] = useState<OutputMappingConfig | undefined>(undefined);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        broadcastSceneSync({ type: 'OUTPUT_CLOSED' });
        void nativeCloseOutputWindow()
          .then((closed) => {
            if (!closed) window.close();
          })
          .catch(() => {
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
    if (!overlayCacheRef.current) {
      overlayCacheRef.current = new OverlayCanvasCache();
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
      vizRevisionRef.current.delete(id);
      lastVizSigRef.current.delete(id);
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
      setOutputMapping((prev) => {
        const next = snapshot.outputMapping;
        if (prev === next) return prev;
        if (!prev && !next) return prev;
        if (prev && next && JSON.stringify(prev) === JSON.stringify(next)) return prev;
        return next;
      });
      const nextProfile = resolvePerformanceProfile(snapshot.performanceMode ?? 'auto');
      const profileChanged =
        nextProfile.tier !== perfProfileRef.current.tier ||
        nextProfile.mode !== perfProfileRef.current.mode;
      perfProfileRef.current = nextProfile;
      updateFpsCapRef.current(nextProfile.outputFpsCap);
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
            v.addEventListener('loadedmetadata', startPlayback, { signal: controller.signal });
            v.addEventListener('loadeddata', resumeIfNeeded, { signal: controller.signal });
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

      if (nextDirectId) {
        if (prevDirectId !== nextDirectId) {
          broadcastSceneSync({
            type: 'OUTPUT_METRICS',
            outputMetrics: {
              compositorBackend: 'direct-zero-copy',
              visibleLayers: 1,
              culledLayers: Math.max(0, (snapshot.layers || []).filter((l) => l.enabled && l.opacity > 0.001).length - 1),
              lastRenderMs: 0,
            },
          });
          lastMetricsBroadcastAtRef.current = nowMs;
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
    const overlayCache = overlayCacheRef.current;
    return () => {
      unsub();
      for (const id of [...els.keys()]) {
        removeElement(id);
      }
      glCompositorRef.current?.dispose();
      glCompositorRef.current = null;
      cache?.clear();
      filterCache.clear();
      overlayCache?.clear();
    };
  }, []);

  // Reset cached 2D context only if canvas dimensions change
  useEffect(() => {
    ctxRef.current = canvasRef.current?.getContext('2d', { alpha: false }) ?? null;
    scheduleRenderRef.current();
  }, [dims.width, dims.height]);

  useEffect(() => {
    let active = true;

    const isHidden = () =>
      typeof document !== 'undefined' && document.visibilityState === 'hidden';

    const setVisibleCanvas = (backend: 'webgl' | 'canvas2d') => {
      if (activeBackendRef.current === backend) return;
      activeBackendRef.current = backend;
      const c2d = canvasRef.current;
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
            scheduleRenderRef.current();
          },
          onContextRestored: () => {
            glDisabledRef.current = false;
            scheduleRenderRef.current();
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

    const getMediaDims = (layerId: string): { w: number; h: number } | null => {
      const el = elementsRef.current.get(layerId);
      if (!el) return null;
      if (el instanceof HTMLVideoElement) {
        return el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0
          ? { w: el.videoWidth, h: el.videoHeight }
          : null;
      }
      return el.complete && el.naturalWidth > 0 && el.naturalHeight > 0
        ? { w: el.naturalWidth, h: el.naturalHeight }
        : null;
    };

    const reportMetrics = (
      backend: CompositorBackend,
      visibleLayers: number,
      culledLayers: number,
      lastRenderMs: number
    ) => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - lastMetricsBroadcastAtRef.current < METRICS_BROADCAST_INTERVAL_MS) return;
      lastMetricsBroadcastAtRef.current = now;
      broadcastSceneSync({
        type: 'OUTPUT_METRICS',
        outputMetrics: {
          compositorBackend: backend,
          visibleLayers,
          culledLayers,
          lastRenderMs,
        },
      });
    };

    const getCanvasMotionState = (
      snap: SceneSyncMessage,
      visibleLayers: NonNullable<SceneSyncMessage['layers']>
    ) => {
      if (directMediaIdRef.current || snap.blackout) {
        return { shouldLoop: false, rvfcTargets: null as HTMLVideoElement[] | null };
      }
      if (snap.flashActive || (snap.audioPulse ?? 0) > 0.01) {
        return { shouldLoop: true, rvfcTargets: null };
      }
      const hasAudioModSignal = Boolean(
        snap.audioModFrame ||
          (snap.visualizerFrames && Object.keys(snap.visualizerFrames).length > 0) ||
          (snap.audioPulse ?? 0) > 0.01
      );
      let hasPlayingVideo = false;
      let hasFade = false;
      const targets: HTMLVideoElement[] = [];
      for (const l of visibleLayers) {
        if (l.fadingOut || l.fadeFactor < 0.999) {
          hasFade = true;
        }
        if (hasAudioModSignal && hasActiveAudioMod(l.audioMod)) {
          return { shouldLoop: true, rvfcTargets: null };
        }
        if (
          l.mediaType === 'audio' &&
          (l.playing ||
            l.visualizerConfig?.source === 'mic' ||
            Boolean(snap.visualizerFrames?.[l.id]))
        ) {
          return { shouldLoop: true, rvfcTargets: null };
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

    const buildTextKey = (cfg?: {
      text: string;
      fontSize: number;
      color: string;
      bgColor: string;
      bgOpacity: number;
      align: string;
      position: string;
      offsetX?: number;
      offsetY?: number;
    }) => {
      if (!cfg) return 'default';
      return `${cfg.text}\x1f${cfg.fontSize}\x1f${cfg.color}\x1f${cfg.bgColor}\x1f${cfg.bgOpacity}\x1f${cfg.align}\x1f${cfg.position}\x1f${cfg.offsetX ?? 0}\x1f${cfg.offsetY ?? 0}`;
    };

    const render = () => {
      if (!active || isHidden()) return;
      const snap = stateRef.current;

      // Zero-copy direct <video>/<img> fast-path active: skip compositor completely
      if (directMediaIdRef.current) {
        overlayCacheRef.current?.clear();
        lastVizSigRef.current.clear();
        vizRevisionRef.current.clear();
        return;
      }

      const canvas = canvasRef.current;
      const cw = canvas?.width ?? canvasGlRef.current?.width ?? dims.width;
      const ch = canvas?.height ?? canvasGlRef.current?.height ?? dims.height;
      const fitMode = snap.fitMode === 'cover' ? 'cover' : 'contain';
      const profile = perfProfileRef.current;
      const masterOp = clamp(snap.masterOpacity ?? 100, 0, 100) / 100;
      const pulse = clamp(snap.audioPulse ?? 0, 0, 1);
      const transitionType = snap.transitionType ?? 'crossfade';
      const startMs = typeof performance !== 'undefined' ? performance.now() : 0;

      const cull =
        !snap.blackout && (snap.layers?.length ?? 0) > 0
          ? computeVisibleLayers(snap.layers || [], cw, ch, fitMode, {
              masterOpacity: snap.masterOpacity ?? 100,
              transitionType,
              getMediaDimensions: getMediaDims,
            })
          : { visible: [] as NonNullable<SceneSyncMessage['layers']>, culledCount: 0, occluderId: null };

      const visible = cull.visible;
      const activeOverlayIds = new Set<string>();
      let renderedWithGl = false;

      let sharedModFrame: AudioModSignalFrame | null = null;
      if (visible.some((layer) => hasActiveAudioMod(layer.audioMod))) {
        const vizValues = snap.visualizerFrames ? Object.values(snap.visualizerFrames) : [];
        if (vizValues.length > 0 && vizValues[0]) {
          sharedModFrame = vizValues[0];
        } else if (snap.audioModFrame) {
          sharedModFrame = snap.audioModFrame;
        } else if (pulse > 0.001) {
          sharedModFrame = {
            bass: pulse,
            mid: pulse * 0.7,
            high: pulse * 0.4,
            energy: pulse,
            beat: pulse > 0.65 ? (pulse - 0.65) / 0.35 : 0,
          };
        }
      }
      const resolveMod = (
        layer: NonNullable<SceneSyncMessage['layers']>[number],
        baseAlpha: number
      ): { alpha: number; effects: LayerEffects | undefined } => {
        if (!sharedModFrame || !hasActiveAudioMod(layer.audioMod)) {
          return { alpha: baseAlpha, effects: layer.effects };
        }
        const baseFx = layer.effects ?? DEFAULT_LAYER_EFFECTS;
        const m = computeAudioModulatedParams(
          {
            opacity: baseAlpha * 100,
            scaleX: baseFx.scaleX ?? 1,
            scaleY: baseFx.scaleY ?? 1,
            rotationDeg: baseFx.rotationDeg ?? 0,
            hueShiftDeg: baseFx.hueShiftDeg ?? 0,
            rgbSplit: baseFx.rgbSplit ?? 0,
          },
          layer.audioMod,
          sharedModFrame
        );
        return {
          alpha: clamp(m.opacity / 100, 0, 1),
          effects: {
            ...baseFx,
            scaleX: m.scaleX,
            scaleY: m.scaleY,
            rotationDeg: m.rotationDeg,
            hueShiftDeg: m.hueShiftDeg,
            rgbSplit: m.rgbSplit,
          },
        };
      };

      // Prefer GPU WebGL compositor when 2+ visible layers need blending
      if (!snap.blackout && visible.length >= 2) {
        const glComp = ensureWebGL();
        if (glComp) {
          const items: WebGLLayerDrawItem[] = [];
          const maxBlurPx = profile.maxBlurPx;
          for (const l of visible) {
            const rawFade = clamp(l.fadeFactor, 0, 1);
            const effectiveFade =
              transitionType === 'dip-to-black'
                ? rawFade < 0.5
                  ? 0
                  : (rawFade - 0.5) * 2
                : rawFade;
            const baseAlpha = clamp((clamp(l.opacity, 0, 100) / 100) * masterOp * effectiveFade, 0, 1);
            if (baseAlpha <= 0.001) continue;
            const { alpha, effects: effectiveEffects } = resolveMod(l, baseAlpha);
            if (alpha <= 0.001) continue;
            const wipeCutoff =
              transitionType === 'wipe' && rawFade < 0.999 && !l.fadingOut ? rawFade : 1.0;
            const blendMode: BlendMode =
              transitionType === 'additive' && rawFade < 0.999 ? 'add' : l.blendMode;

            if (l.mediaType === 'text') {
              const overlay = overlayCacheRef.current?.getOrRender(
                l.id,
                buildTextKey(l.textConfig),
                cw,
                ch,
                (c, w, h) => drawTextOverlay(c, w, h, l.textConfig)
              );
              if (!overlay) continue;
              activeOverlayIds.add(l.id);
              items.push({
                id: l.id,
                source: overlay.canvas,
                sourceKey: `text:${l.id}`,
                mediaWidth: cw,
                mediaHeight: ch,
                frameToken: overlay.version,
                opacity: alpha,
                blendMode,
                wipeCutoff,
                audioPulse: 0,
                maxBlurPx: 0,
              });
              continue;
            }

            if (l.mediaType === 'audio') {
              const cfg = normalizeVisualizerConfig(l.visualizerConfig);
              const vizData = snap.visualizerFrames?.[l.id] ?? null;
              const sig = computeVisualizerFrameSignature(cfg, vizData);
              const prevSig = lastVizSigRef.current.get(l.id);
              const rev = (vizRevisionRef.current.get(l.id) ?? 0) + (prevSig === sig ? 0 : 1);
              lastVizSigRef.current.set(l.id, sig);
              vizRevisionRef.current.set(l.id, rev);
              const overlay = overlayCacheRef.current?.getOrRender(
                l.id,
                `${sig}|${rev}`,
                cw,
                ch,
                (c, w, h) => drawAudioVisualizer(c, w, h, cfg, vizData)
              );
              if (!overlay) continue;
              activeOverlayIds.add(l.id);
              items.push({
                id: l.id,
                source: overlay.canvas,
                sourceKey: `viz:${l.id}`,
                mediaWidth: cw,
                mediaHeight: ch,
                frameToken: overlay.version,
                opacity: alpha,
                blendMode,
                wipeCutoff,
                audioPulse: 0,
                maxBlurPx: 0,
              });
              continue;
            }

            const el = elementsRef.current.get(l.id);
            if (!el) continue;
            if (el instanceof HTMLVideoElement) {
              if (el.readyState < 2 || el.videoWidth === 0 || el.videoHeight === 0) continue;
              items.push({
                id: l.id,
                source: el,
                sourceKey: l.sourceUrl || l.id,
                mediaWidth: el.videoWidth,
                mediaHeight: el.videoHeight,
                frameToken: el.currentTime,
                opacity: alpha,
                blendMode,
                effects: effectiveEffects,
                wipeCutoff,
                audioPulse: pulse,
                maxBlurPx,
              });
            } else {
              if (!el.complete || el.naturalWidth === 0 || el.naturalHeight === 0) continue;
              items.push({
                id: l.id,
                source: el,
                sourceKey: l.sourceUrl || l.id,
                mediaWidth: el.naturalWidth,
                mediaHeight: el.naturalHeight,
                frameToken: null,
                opacity: alpha,
                blendMode,
                effects: effectiveEffects,
                wipeCutoff,
                audioPulse: pulse,
                maxBlurPx,
              });
            }
          }

          renderedWithGl = glComp.render(items, cw, ch, fitMode, Boolean(snap.flashActive));
          if (renderedWithGl) {
            setVisibleCanvas('webgl');
            overlayCacheRef.current?.prune(activeOverlayIds);
            for (const id of [...lastVizSigRef.current.keys()]) {
              if (!activeOverlayIds.has(id)) {
                lastVizSigRef.current.delete(id);
                vizRevisionRef.current.delete(id);
              }
            }
            const drawMs = typeof performance !== 'undefined' ? performance.now() - startMs : 0;
            reportMetrics('webgl', visible.length, cull.culledCount, drawMs);
          }
        }
      }

      if (!renderedWithGl) {
        setVisibleCanvas('canvas2d');
        let ctx = ctxRef.current;
        if (canvas && !ctx) {
          ctx = canvas.getContext('2d', { alpha: false });
          ctxRef.current = ctx;
        }
        if (canvas && ctx) {
          const supportsFilter = 'filter' in ctx;
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          if ('imageSmoothingQuality' in ctx) {
            ctx.imageSmoothingQuality = profile.smoothingQuality;
          }
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, cw, ch);

          if (!snap.blackout && visible.length > 0) {
            for (const l of visible) {
              const rawFade = clamp(l.fadeFactor, 0, 1);
              const effectiveFade =
                transitionType === 'dip-to-black'
                  ? rawFade < 0.5
                    ? 0
                    : (rawFade - 0.5) * 2
                  : rawFade;
              const baseAlpha = (clamp(l.opacity, 0, 100) / 100) * masterOp * effectiveFade;
              if (baseAlpha <= 0.001) continue;
              const { alpha, effects: effectiveEffects } = resolveMod(l, baseAlpha);
              if (alpha <= 0.001) continue;

              if (l.mediaType === 'text') {
                const clampedAlpha = clamp(alpha, 0, 1);
                const needsWipeClip = transitionType === 'wipe' && rawFade < 0.999 && !l.fadingOut;
                const compositeOp =
                  transitionType === 'additive' && rawFade < 0.999
                    ? 'lighter'
                    : blendModeToCompositeOp(l.blendMode);
                const cachedText = overlayCacheRef.current?.getOrRender(
                  l.id,
                  buildTextKey(l.textConfig),
                  cw,
                  ch,
                  (c, w, h) => drawTextOverlay(c, w, h, l.textConfig)
                );
                if (cachedText) activeOverlayIds.add(l.id);
                const needsState = needsWipeClip || compositeOp !== 'source-over' || clampedAlpha < 0.999;
                if (needsState) {
                  ctx.save();
                  if (needsWipeClip) {
                    ctx.beginPath();
                    ctx.rect(0, 0, cw * rawFade, ch);
                    ctx.clip();
                  }
                  if (compositeOp !== 'source-over') ctx.globalCompositeOperation = compositeOp;
                  if (clampedAlpha < 0.999) ctx.globalAlpha = clampedAlpha;
                  if (cachedText) ctx.drawImage(cachedText.canvas, 0, 0, cw, ch);
                  else drawTextOverlay(ctx, cw, ch, l.textConfig);
                  ctx.restore();
                } else if (cachedText) {
                  ctx.drawImage(cachedText.canvas, 0, 0, cw, ch);
                } else {
                  drawTextOverlay(ctx, cw, ch, l.textConfig);
                }
                continue;
              }

              if (l.mediaType === 'audio') {
                const clampedAlpha = clamp(alpha, 0, 1);
                const needsWipeClip = transitionType === 'wipe' && rawFade < 0.999 && !l.fadingOut;
                const compositeOp =
                  transitionType === 'additive' && rawFade < 0.999
                    ? 'lighter'
                    : blendModeToCompositeOp(l.blendMode);
                const needsState = needsWipeClip || compositeOp !== 'source-over' || clampedAlpha < 0.999;
                if (needsState) ctx.save();
                if (needsWipeClip) {
                  ctx.beginPath();
                  ctx.rect(0, 0, cw * rawFade, ch);
                  ctx.clip();
                }
                if (compositeOp !== 'source-over') ctx.globalCompositeOperation = compositeOp;
                if (clampedAlpha < 0.999) ctx.globalAlpha = clampedAlpha;
                drawAudioVisualizer(ctx, cw, ch, l.visualizerConfig, snap.visualizerFrames?.[l.id]);
                if (needsState) ctx.restore();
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
                    fitMode
                  );
                }
              }

              const needsWipeClip = transitionType === 'wipe' && rawFade < 0.999 && !l.fadingOut;
              const compositeOp =
                transitionType === 'additive' && rawFade < 0.999
                  ? 'lighter'
                  : blendModeToCompositeOp(l.blendMode);
              const fxSource = effectiveEffects;
              const needsFilter = supportsFilter && (pulse > 0.01 || hasActiveEffects(fxSource));
              let filterStr = 'none';
              if (needsFilter) {
                const fx = fxSource;
                const maxBlurPx = profile.maxBlurPx;
                const fKey = `${fx?.brightness ?? 100}|${fx?.contrast ?? 100}|${fx?.saturation ?? 100}|${fx?.hue ?? 0}|${fx?.hueShiftDeg ?? 0}|${fx?.blur ?? 0}|${fx?.invert ? 1 : 0}|${Math.round(pulse * 100)}|${maxBlurPx}`;
                const cachedFilter = filterCacheRef.current.get(l.id);
                if (cachedFilter && cachedFilter.key === fKey) {
                  filterStr = cachedFilter.value;
                } else {
                  filterStr = buildCanvasFilter(fxSource, pulse, maxBlurPx);
                  filterCacheRef.current.set(l.id, { key: fKey, value: filterStr });
                }
              } else {
                filterCacheRef.current.delete(l.id);
              }
              const applyFilter = supportsFilter && filterStr !== 'none';
              const mirror = Boolean(fxSource?.mirror);
              const offsetX = Number.isFinite(fxSource?.offsetX) ? fxSource!.offsetX! : 0;
              const offsetY = Number.isFinite(fxSource?.offsetY) ? fxSource!.offsetY! : 0;
              const scaleX = Number.isFinite(fxSource?.scaleX) ? clamp(fxSource!.scaleX!, 0.1, 4) : 1;
              const scaleY = Number.isFinite(fxSource?.scaleY) ? clamp(fxSource!.scaleY!, 0.1, 4) : 1;
              const rotationDeg = Number.isFinite(fxSource?.rotationDeg) ? fxSource!.rotationDeg! : 0;
              const vignette = Number.isFinite(fxSource?.vignette) ? clamp(fxSource!.vignette! / 100, 0, 1) : 0;
              const hasTransform =
                offsetX !== 0 || offsetY !== 0 || scaleX !== 1 || scaleY !== 1 || rotationDeg !== 0;
              const hasVignette = vignette > 0.001;
              const clampedAlpha = clamp(alpha, 0, 1);

              const baseScale =
                fitMode === 'cover'
                  ? Math.max(cw / mw, ch / mh)
                  : Math.min(cw / mw, ch / mh);
              const scale = baseScale * (pulse > 0.01 ? 1 + pulse * 0.045 : 1);
              const dw = mw * scale;
              const dh = mh * scale;
              const dx = (cw - dw) / 2;
              const dy = (ch - dh) / 2;

              const needsState =
                needsWipeClip ||
                compositeOp !== 'source-over' ||
                clampedAlpha < 0.999 ||
                applyFilter ||
                mirror ||
                hasTransform ||
                hasVignette;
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
                if (hasTransform || mirror) {
                  ctx.translate(cw * 0.5 + (offsetX / 100) * cw, ch * 0.5 + (offsetY / 100) * ch);
                  if (rotationDeg !== 0) {
                    ctx.rotate((rotationDeg * Math.PI) / 180);
                  }
                  ctx.scale((mirror ? -1 : 1) * scaleX, scaleY);
                  ctx.drawImage(drawSource, -dw / 2, -dh / 2, dw, dh);
                  if (applyFilter) {
                    ctx.filter = 'none';
                  }
                  if (hasVignette && typeof ctx.createRadialGradient === 'function') {
                    const outerR = Math.hypot(dw, dh) * 0.5;
                    const grad = ctx.createRadialGradient(0, 0, outerR * 0.28, 0, 0, outerR);
                    grad.addColorStop(0, 'rgba(0,0,0,0)');
                    grad.addColorStop(1, `rgba(0,0,0,${vignette.toFixed(3)})`);
                    ctx.fillStyle = grad;
                    ctx.fillRect(-dw / 2, -dh / 2, dw, dh);
                  }
                } else {
                  ctx.drawImage(drawSource, dx, dy, dw, dh);
                  if (applyFilter) {
                    ctx.filter = 'none';
                  }
                  if (hasVignette && typeof ctx.createRadialGradient === 'function') {
                    const cx = cw * 0.5;
                    const cy = ch * 0.5;
                    const outerR = Math.hypot(dw, dh) * 0.5;
                    const grad = ctx.createRadialGradient(cx, cy, outerR * 0.28, cx, cy, outerR);
                    grad.addColorStop(0, 'rgba(0,0,0,0)');
                    grad.addColorStop(1, `rgba(0,0,0,${vignette.toFixed(3)})`);
                    ctx.fillStyle = grad;
                    ctx.fillRect(dx, dy, dw, dh);
                  }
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
          if ((snap.layers?.length ?? 0) === 0) {
            overlayCacheRef.current?.clear();
            lastVizSigRef.current.clear();
            vizRevisionRef.current.clear();
          } else {
            overlayCacheRef.current?.prune(activeOverlayIds);
            for (const id of [...lastVizSigRef.current.keys()]) {
              if (!activeOverlayIds.has(id)) {
                lastVizSigRef.current.delete(id);
                vizRevisionRef.current.delete(id);
              }
            }
          }
          const drawMs = typeof performance !== 'undefined' ? performance.now() - startMs : 0;
          reportMetrics('canvas2d', visible.length, cull.culledCount, drawMs);
        }
      }

      const { shouldLoop, rvfcTargets } = getCanvasMotionState(snap, visible);
      if (!shouldLoop) return;
      if (rvfcTargets && rvfcTargets.length > 0) {
        scheduler.attachVideos(rvfcTargets);
        return;
      }
      scheduler.markDirty();
    };

    const scheduler = createVsyncRenderScheduler({
      onRender: render,
      minIntervalMs: Math.round(1000 / perfProfileRef.current.outputFpsCap),
      isHidden,
    });

    const onVisibilityChange = () => {
      if (!active) return;
      if (isHidden()) {
        scheduler.cancel();
      } else {
        scheduler.markDirty();
      }
    };

    updateFpsCapRef.current = (fps: number) => {
      scheduler.setMinIntervalMs(fps > 0 ? Math.round(1000 / fps) : 0);
    };
    scheduleRenderRef.current = () => {
      if (!active || isHidden() || directMediaIdRef.current) return;
      scheduler.markDirty();
    };

    scheduler.markDirty();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      active = false;
      scheduleRenderRef.current = () => {};
      updateFpsCapRef.current = () => {};
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      scheduler.dispose();
    };
  }, [dims.width, dims.height]);

  const activeSlices =
    outputMapping?.enabled && outputMapping.slices && outputMapping.slices.length > 0
      ? outputMapping.slices.filter((s) => s.enabled && !s.bypass)
      : null;
  const singleSlice = activeSlices && activeSlices.length === 1 ? activeSlices[0] : null;
  const mappingTransform = singleSlice
    ? buildSliceCssMatrix3d(singleSlice, dims.width, dims.height)
    : buildCssMatrix3d(outputMapping, dims.width, dims.height);
  const softEdgeMask = buildSoftEdgeCssMask(outputMapping, singleSlice);
  const showTestPattern = Boolean(outputMapping?.enabled && outputMapping.testPattern);
  const wrapperStyle: CSSProperties | undefined =
    mappingTransform || softEdgeMask
      ? {
          ...(mappingTransform
            ? { transform: mappingTransform, transformOrigin: '0 0', willChange: 'transform' }
            : {}),
          ...(softEdgeMask
            ? {
                maskImage: softEdgeMask,
                WebkitMaskImage: softEdgeMask,
                maskComposite: softEdgeMask.includes('to bottom') && softEdgeMask.includes('to right') ? 'intersect' : undefined,
                WebkitMaskComposite:
                  softEdgeMask.includes('to bottom') && softEdgeMask.includes('to right')
                    ? 'source-in'
                    : undefined,
              }
            : {}),
        }
      : undefined;

  return (
    <div className="group fixed inset-0 flex items-center justify-center bg-black cursor-none overflow-hidden">
      <div
        className="relative flex h-full w-full items-center justify-center"
        style={wrapperStyle}
      >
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
        style={{ display: 'block' }}
      />
      <canvas
        ref={canvasGlRef}
        width={dims.width}
        height={dims.height}
        aria-label="VJexa live GPU fullscreen output"
        className={`h-full w-full bg-black object-contain ${directMediaId ? 'opacity-0' : 'opacity-100'}`}
        style={{ display: 'none' }}
      />
      {showTestPattern && (
        <svg
          aria-hidden="true"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          className="pointer-events-none fixed inset-0 z-[5] h-full w-full"
        >
          <rect x="0" y="0" width="1000" height="1000" fill="rgba(21, 23, 27, 0.35)" />
          {[1, 2, 3, 4, 5, 6, 7].map((i) => {
            const p = i * 125;
            return (
              <g key={i} stroke="rgba(255,255,255,0.28)" strokeWidth="2">
                <line x1={p} y1="0" x2={p} y2="1000" />
                <line x1="0" y1={p} x2="1000" y2={p} />
              </g>
            );
          })}
          <line x1="500" y1="0" x2="500" y2="1000" stroke="#2fc4d9" strokeWidth="4" />
          <line x1="0" y1="500" x2="1000" y2="500" stroke="#2fc4d9" strokeWidth="4" />
          <line x1="0" y1="0" x2="1000" y2="1000" stroke="#f0a43a" strokeWidth="3" />
          <line x1="1000" y1="0" x2="0" y2="1000" stroke="#f0a43a" strokeWidth="3" />
          <rect x="2" y="2" width="996" height="996" fill="none" stroke="#f0a43a" strokeWidth="4" />
          <circle cx="500" cy="500" r="180" fill="none" stroke="#ffffff" strokeWidth="4" />
        </svg>
      )}
      </div>
      <button
        type="button"
        onClick={() => {
          broadcastSceneSync({ type: 'OUTPUT_CLOSED' });
          void nativeCloseOutputWindow()
            .then((closed) => {
              if (!closed) window.close();
            })
            .catch(() => {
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

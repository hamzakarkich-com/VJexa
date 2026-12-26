import type {
  BlendMode,
  Clip,
  CompositorBackend,
  EngineMetrics,
  FitMode,
  LayerEffects,
  LayerState,
  MediaAsset,
  PerformanceMode,
  ProjectData,
  SceneSyncMessage,
  TextLayerConfig,
  TransitionType,
  VisualizerConfig,
  VisualizerSyncFrame,
} from '../types';
import type { OutputMappingConfig } from '../lib/outputMapping';
import { normalizeOutputMapping } from '../lib/outputMapping';
import {
  DEFAULT_LAYER_EFFECTS,
  DEFAULT_TEXT_CONFIG,
  DEFAULT_VISUALIZER_CONFIG,
  blendModeToCompositeOp,
  buildCanvasFilter,
  captureLiveThumbnail,
  clamp,
  computeAudioModulatedParams,
  drawTextOverlay,
  hasActiveAudioMod,
  hasActiveEffects,
  isCrossOriginHttpUrl,
  isTauriAssetProtocolUrl,
  normalizeAudioMod,
  normalizeBlendMode,
  normalizeLayerEffects,
  normalizeSpeed,
  normalizeTextConfig,
  normalizeTransitionType,
  normalizeVisualizerConfig,
  uid,
  type AudioModSignalFrame,
} from '../lib/media';
import { broadcastSceneSync } from '../lib/tauriBridge';
import {
  MediaElementAudioAnalyser,
  buildVisualizerSyncFrame,
} from '../lib/audioReactive';
import {
  computeVisualizerFrameSignature,
  drawAudioVisualizer,
} from '../lib/visualizerRenderer';
import {
  PreScaledImageCache,
  computeSceneVisualSignature,
  computeVisibleLayers,
  isStaticScene,
} from '../lib/imageOutput';
import {
  OverlayCanvasCache,
  type WebGLCompositor,
  type WebGLLayerDrawItem,
} from '../lib/webglCompositor';
import {
  normalizePerformanceMode,
  resolvePerformanceProfile,
  type PerformanceProfile,
} from '../lib/performance';

type Listener = () => void;

export interface CompositorOptions {
  width: number;
  height: number;
  fitMode: FitMode;
}

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Decoupled multi-layer real-time playback engine and compositor.
 * Manages one live media element (HTMLVideoElement or HTMLImageElement) per layer
 * so preview and fullscreen output composite from the exact same synchronized source
 * with zero double audio, clean resource disposal, smooth crossfades, blend modes,
 * and minimal React re-render overhead.
 */
export class PlaybackEngine {
  private layers: LayerState[] = [];
  private elements = new Map<string, HTMLVideoElement | HTMLImageElement | HTMLAudioElement>();
  private cameraStreams = new Map<string, MediaStream>();
  private abortControllers = new Map<string, AbortController>();
  private fadeRafs = new Map<string, number>();
  private hostContainer: HTMLElement | null = null;
  private listeners = new Set<Listener>();

  private parallel = false;
  private masterOpacity = 100;
  private masterVolume = 100;
  private masterMute = false;
  private nativeAudioSuppressedLayerId: string | null = null;
  private externalVisualizerFrames = new Map<string, VisualizerSyncFrame>();
  private blackout = false;
  private flashActive = false;
  private audioPulse = 0;
  private transitionType: TransitionType = 'crossfade';
  private heldPlayingLayerIds: string[] = [];
  private zCounter = 0;
  private maxLayers = 8;
  private fadeMs = 0;
  private fitMode: FitMode = 'contain';
  private outputWidth = 1920;
  private outputHeight = 1080;
  private outputMapping: OutputMappingConfig | null = null;
  private onErrorCb?: (message: string) => void;
  private onThumbnailCb?: (path: string, thumbnail: string) => void;
  private capturedThumbPaths = new Set<string>();
  private tickTimer: number | null = null;
  private lastSyncBroadcastAt = 0;
  private lastClockEmitAt = 0;
  private lastClockBroadcastAt = 0;
  private lastVisualizerBroadcastAt = 0;
  private totalErrors = 0;
  private lastRenderMs = 0;
  private compositorBackend: CompositorBackend = 'canvas2d';
  private lastVisibleLayers = 0;
  private lastCulledLayers = 0;
  private overlayCache = new OverlayCanvasCache();
  private vizRevision = new Map<string, number>();
  private lastVizSampleSig = new Map<string, string>();
  private canvasCtxCache = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D | null>();
  private layerSeekSeq = new Map<string, number>();
  private videoProgress = new Map<
    string,
    { lastTime: number; lastAdvanceAt: number; recoveryAttempts: number; reportedStall: boolean }
  >();
  private reloadingLayerIds = new Set<string>();
  private lastBroadcastSignature = '';
  private filterCache = new Map<string, { key: string; value: string }>();
  private audioAnalyser = new MediaElementAudioAnalyser();
  private micVisualizerFrame: VisualizerSyncFrame | null = null;
  private performanceMode: PerformanceMode = 'auto';
  private performanceProfile: PerformanceProfile = resolvePerformanceProfile('auto');
  private imageCache = new PreScaledImageCache({
    maxEntries: this.performanceProfile.imageCacheMaxEntries,
    maxMemoryBytes: this.performanceProfile.imageCacheMaxBytes,
    smoothingQuality: this.performanceProfile.smoothingQuality,
    onBitmapReady: () => {
      this.listeners.forEach((fn) => fn());
    },
  });

  public setHostContainer(el: HTMLElement | null): void {
    this.hostContainer = el;
  }

  public setErrorHandler(cb: (message: string) => void): void {
    this.onErrorCb = cb;
  }

  public setThumbnailHandler(cb: (path: string, thumbnail: string) => void): void {
    this.onThumbnailCb = cb;
  }

  private tryCaptureThumbnail(path: string, el: HTMLVideoElement | HTMLImageElement): void {
    if (!this.onThumbnailCb || !path || this.capturedThumbPaths.has(path)) return;
    const dataUrl = captureLiveThumbnail(el);
    if (dataUrl) {
      this.capturedThumbPaths.add(path);
      this.onThumbnailCb(path, dataUrl);
    }
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public setMicVisualizerFrame(frame: VisualizerSyncFrame | null): void {
    const hadFrame = this.micVisualizerFrame !== null;
    this.micVisualizerFrame = frame;
    if ((frame || hadFrame) && (this.hasActiveMicVisualizer() || this.hasActiveAudioModLayer())) {
      this.listeners.forEach((fn) => fn());
      if (frame) {
        this.throttledVisualizerSync();
      } else {
        this.pushSyncSnapshot(true);
      }
    }
  }

  private hasActiveMicVisualizer(): boolean {
    return this.layers.some(
      (l) => l.enabled && l.mediaType === 'audio' && l.visualizerConfig?.source === 'mic'
    );
  }

  private hasActiveAudioModLayer(): boolean {
    return this.layers.some(
      (l) => l.enabled && l.opacity > 0.001 && l.fadeFactor > 0.001 && hasActiveAudioMod(l.audioMod)
    );
  }

  private hasActiveAudioModSignal(): boolean {
    if (this.audioPulse > 0.01 || this.micVisualizerFrame !== null) return true;
    return this.layers.some(
      (l) =>
        l.enabled &&
        l.mediaType === 'audio' &&
        (l.playing || l.visualizerConfig?.source === 'mic' || this.externalVisualizerFrames.has(l.id))
    );
  }

  /**
   * Resolves the live audio-modulation signal using the same priority order as
   * the Preview Monitor: active visualizer frame → live mic frame → audio pulse.
   */
  public getAudioModSignalFrame(): AudioModSignalFrame | null {
    const frames = this.collectVisualizerFrames();
    if (frames) {
      const first = Object.values(frames)[0];
      if (first) return first;
    }
    if (this.micVisualizerFrame) return this.micVisualizerFrame;
    if (this.audioPulse > 0.001) {
      const p = clamp(this.audioPulse, 0, 1);
      return {
        bass: p,
        mid: p * 0.7,
        high: p * 0.4,
        energy: p,
        beat: p > 0.65 ? (p - 0.65) / 0.35 : 0,
      };
    }
    return null;
  }

  /** Returns the current normalized audio pulse [0..1] used by Preview scale/brightness bounce. */
  public getAudioPulse(): number {
    return this.audioPulse;
  }

  public hasActiveMotion(): boolean {
    if (this.blackout) return false;
    if (this.flashActive || this.audioPulse > 0.01) return true;
    if (this.fadeRafs.size > 0) return true;
    const modSignalActive = this.hasActiveAudioModSignal();
    return this.layers.some(
      (l) =>
        l.enabled &&
        ((l.mediaType === 'video' && l.playing) ||
          l.mediaType === 'camera' ||
          (l.mediaType === 'audio' && (l.playing || l.visualizerConfig?.source === 'mic')) ||
          (modSignalActive && l.opacity > 0.001 && l.fadeFactor > 0.001 && hasActiveAudioMod(l.audioMod)))
    );
  }

  /**
   * Returns active, playing HTMLVideoElement instances when video decoding is the only
   * source of frame updates (no active fades, flash, audio pulse, audio visualizer, or live camera).
   * Allows SceneCanvas to pace repaints with requestVideoFrameCallback instead of
   * redrawing duplicate frames on high-refresh (120Hz/144Hz) Windows displays.
   */
  public getVideoFrameSyncTargets(): HTMLVideoElement[] | null {
    if (this.blackout || this.flashActive || this.audioPulse > 0.01 || this.fadeRafs.size > 0) {
      return null;
    }
    if (typeof HTMLVideoElement === 'undefined') return null;
    const { visible } = computeVisibleLayers(
      this.getOrderedLayers(),
      this.outputWidth,
      this.outputHeight,
      this.fitMode,
      {
        masterOpacity: this.masterOpacity,
        transitionType: this.transitionType,
        getMediaDimensions: (id) => this.getMediaDimensions(id),
      }
    );
    const modSignalActive = this.hasActiveAudioModSignal();
    const targets: HTMLVideoElement[] = [];
    for (const layer of visible) {
      if (layer.mediaType === 'camera') return null;
      if (layer.mediaType === 'audio' && (layer.playing || layer.visualizerConfig?.source === 'mic')) {
        return null;
      }
      if (modSignalActive && hasActiveAudioMod(layer.audioMod)) {
        return null;
      }
      if (layer.mediaType === 'video' && layer.playing && !layer.ended) {
        const el = this.elements.get(layer.id);
        if (el instanceof HTMLVideoElement && el.readyState >= 2 && !el.paused) {
          targets.push(el);
        }
      }
    }
    return targets.length > 0 ? targets : null;
  }

  private getMediaDimensions(layerId: string): { w: number; h: number } | null {
    const el = this.elements.get(layerId);
    if (!el) return null;
    if (typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement) {
      return el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0
        ? { w: el.videoWidth, h: el.videoHeight }
        : null;
    }
    if (typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement) {
      return el.complete && el.naturalWidth > 0 && el.naturalHeight > 0
        ? { w: el.naturalWidth, h: el.naturalHeight }
        : null;
    }
    return null;
  }

  public getDecoderWarning(): string | null {
    if (this.performanceProfile.tier !== 'low-end') return null;
    let activeVideos = 0;
    for (const l of this.layers) {
      if (l.enabled && l.mediaType === 'video' && l.playing && !l.ended && l.opacity > 0.001) {
        activeVideos += 1;
      }
    }
    if (activeVideos > 4) {
      return `${activeVideos} video layers active on Low-End / integrated GPU profile — hardware decoder slots may saturate and drop frames.`;
    }
    return null;
  }

  public recordRenderMetrics(
    backend: CompositorBackend,
    visibleLayers: number,
    culledLayers: number,
    renderMs: number
  ): void {
    this.compositorBackend = backend;
    this.lastVisibleLayers = visibleLayers;
    this.lastCulledLayers = culledLayers;
    this.lastRenderMs = renderMs;
  }

  public getMetrics(): EngineMetrics {
    let playingVideos = 0;
    let imageLayers = 0;
    for (const l of this.layers) {
      if (l.mediaType === 'image') imageLayers += 1;
      else if (l.playing) playingVideos += 1;
    }
    return {
      activeLayers: this.layers.length,
      playingVideos,
      fadingLayers: this.fadeRafs.size,
      imageLayers,
      totalErrors: this.totalErrors,
      lastRenderMs: this.lastRenderMs,
      compositorBackend: this.compositorBackend,
      visibleLayers: this.lastVisibleLayers,
      culledLayers: this.lastCulledLayers,
      decoderWarning: this.getDecoderWarning(),
    };
  }

  public startClock(): void {
    if (this.tickTimer !== null || typeof window === 'undefined') return;
    this.tickTimer = window.setInterval(() => {
      if (this.layers.length === 0) return;
      let changed = false;
      let stateChanged = false;
      const tickNowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      for (const layer of this.layers) {
        if (layer.mediaType !== 'video' && layer.mediaType !== 'audio') continue;
        if (layer.mediaType === 'audio' && layer.visualizerConfig?.source === 'mic') continue;
        const el = this.elements.get(layer.id);
        if (!el || typeof HTMLMediaElement === 'undefined' || !(el instanceof HTMLMediaElement)) {
          continue;
        }
        if (this.reloadingLayerIds.has(layer.id)) {
          continue;
        }
        // Enforce custom in/out loop points when configured
        const inSec = typeof layer.inPointSec === 'number' && layer.inPointSec >= 0 ? layer.inPointSec : 0;
        const rawOut =
          typeof layer.outPointSec === 'number' && layer.outPointSec > inSec + 0.1
            ? layer.outPointSec
            : Number.isFinite(el.duration) && el.duration > 0
            ? el.duration
            : 0;
        const hasValidOut = this.hasValidOutPoint(layer);
        const hasCustomTrim = inSec > 0 || hasValidOut;
        const reachedOutPoint =
          hasCustomTrim && rawOut > inSec + 0.1 && el.currentTime >= rawOut - 0.04;
        if (reachedOutPoint) {
          if (layer.loop) {
            try {
              el.currentTime = inSec;
            } catch {
              // ignore seek race
            }
          } else if (hasValidOut) {
            if (!el.paused) {
              el.pause();
            }
            const outMs = Math.floor(rawOut * 1000);
            if (layer.playing || !layer.ended || Math.abs(layer.positionMs - outMs) > 120) {
              layer.playing = false;
              layer.ended = true;
              layer.positionMs = outMs;
              changed = true;
              stateChanged = true;
            }
            continue;
          }
        }
        const posMs = Math.floor((el.currentTime || 0) * 1000);
        const durMs =
          Number.isFinite(el.duration) && el.duration > 0
            ? Math.floor(el.duration * 1000)
            : layer.durationMs;
        const playing = !el.paused && !el.ended;
        const ended = !layer.loop && (el.ended || (hasValidOut && reachedOutPoint));
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const durForStall = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        const nearEnd = durForStall > 0 && el.currentTime >= durForStall - 0.15;
        if (
          layer.mediaType === 'video' &&
          layer.playing &&
          playing &&
          !el.seeking &&
          !el.ended &&
          !nearEnd &&
          (el.readyState >= 2 || el.currentTime > 0.05) &&
          !this.blackout
        ) {
          const tracker = this.videoProgress.get(layer.id);
          if (!tracker) {
            this.videoProgress.set(layer.id, {
              lastTime: el.currentTime,
              lastAdvanceAt: nowMs,
              recoveryAttempts: 0,
              reportedStall: false,
            });
          } else if (Math.abs(el.currentTime - tracker.lastTime) > 0.02) {
            tracker.lastTime = el.currentTime;
            tracker.lastAdvanceAt = nowMs;
            tracker.recoveryAttempts = 0;
            tracker.reportedStall = false;
          } else if (nowMs - tracker.lastAdvanceAt > 1500 && tracker.recoveryAttempts < 3) {
            tracker.lastAdvanceAt = nowMs;
            tracker.recoveryAttempts += 1;
            const resumeAt = Number.isFinite(el.currentTime) ? el.currentTime : 0;
            const dur = durForStall;
            if (tracker.recoveryAttempts === 1) {
              // Attempt 1: soft resume only if the element unexpectedly paused
              if (el.paused && layer.playing && !layer.ended) {
                el.play?.()?.catch?.(() => {});
              }
            } else if (tracker.recoveryAttempts === 2) {
              // Attempt 2: forward-only micro-seek nudge away from EOF to unstick WebView2 buffers
              if (el.readyState >= 2 && !el.seeking && layer.playing && !layer.ended) {
                const canNudgeForward = dur === 0 || resumeAt + 0.05 < dur - 0.1;
                if (canNudgeForward) {
                  const nudged = resumeAt + 0.05;
                  try {
                    el.currentTime = nudged;
                    tracker.lastTime = nudged;
                  } catch {
                    // ignore seek race
                  }
                }
              }
              if (layer.playing && !layer.ended && !this.blackout) {
                el.play?.()?.catch?.(() => {});
              }
            } else if (tracker.recoveryAttempts === 3 && layer.sourceUrl && layer.playing && !layer.ended) {
              // Attempt 3: reload stream and restore exact playback position only if still playing
              const targetLayerId = layer.id;
              this.reloadingLayerIds.add(targetLayerId);
              const controller = this.abortControllers.get(layer.id);
              const reloadTimer = setTimeout(() => {
                this.reloadingLayerIds.delete(targetLayerId);
              }, 10000);
              const clearReload = () => {
                clearTimeout(reloadTimer);
                this.reloadingLayerIds.delete(targetLayerId);
              };
              const onAbort = () => clearReload();
              controller?.signal.addEventListener('abort', onAbort, { once: true });
              const onReady = () => {
                clearReload();
                controller?.signal.removeEventListener('abort', onAbort);
                if (this.elements.get(targetLayerId) !== el) return;
                const cur = this.layers.find((l) => l.id === targetLayerId);
                if (!cur) return;
                try {
                  if (resumeAt > 0 && Number.isFinite(el.duration) && el.duration > 0) {
                    el.currentTime = Math.min(resumeAt, Math.max(0, el.duration - 0.05));
                  }
                } catch {
                  // ignore seek race
                }
                if (cur.playing && !this.blackout && !cur.ended) {
                  el.play?.()?.catch?.(() => {});
                  this.emit();
                } else {
                  el.pause?.();
                }
              };
              const onReloadError = () => {
                clearReload();
                controller?.signal.removeEventListener('abort', onAbort);
              };
              el.addEventListener(
                'loadedmetadata',
                onReady,
                controller ? { once: true, signal: controller.signal } : { once: true }
              );
              el.addEventListener(
                'error',
                onReloadError,
                controller ? { once: true, signal: controller.signal } : { once: true }
              );
              el.src = layer.sourceUrl;
              el.load();
            }
            changed = true;
          } else if (
            nowMs - tracker.lastAdvanceAt > 4000 &&
            tracker.recoveryAttempts >= 3 &&
            !tracker.reportedStall
          ) {
            tracker.reportedStall = true;
            const sec = Math.floor(Math.max(0, el.currentTime || 0));
            const mm = Math.floor(sec / 60);
            const ss = String(sec % 60).padStart(2, '0');
            this.onErrorCb?.(
              `Playback stalled at ${mm}:${ss} on "${layer.name}". Try scrubbing forward or converting to H.264 MP4.`
            );
          }
        } else {
          this.videoProgress.delete(layer.id);
        }
        const posChanged = Math.abs(posMs - layer.positionMs) > 120;
        const metaChanged =
          durMs !== layer.durationMs ||
          playing !== layer.playing ||
          ended !== Boolean(layer.ended);
        if (posChanged || metaChanged) {
          layer.positionMs = posMs;
          layer.durationMs = durMs;
          layer.playing = playing;
          layer.ended = ended;
          changed = true;
          if (metaChanged) {
            stateChanged = true;
          }
        }
      }
      if (changed) {
        const shouldEmit = stateChanged || tickNowMs - this.lastClockEmitAt >= 500;
        if (shouldEmit) {
          this.lastClockEmitAt = tickNowMs;
          // Broadcast full IPC snapshots immediately on discrete state changes and at a low
          // heartbeat (~1.5s) for pure timecode progression to avoid flooding Tauri IPC.
          const shouldBroadcast = stateChanged || tickNowMs - this.lastClockBroadcastAt >= 1500;
          if (shouldBroadcast) {
            this.lastClockBroadcastAt = tickNowMs;
          }
          this.emit(shouldBroadcast);
        }
      }
    }, 250);
  }

  public stopClock(): void {
    if (this.tickTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private emit(broadcast = true): void {
    this.listeners.forEach((fn) => fn());
    if (broadcast) {
      this.pushSyncSnapshot();
    }
  }

  public getSnapshot(): SceneSyncMessage {
    return {
      type: 'STATE_SNAPSHOT',
      blackout: this.blackout,
      flashActive: this.flashActive,
      audioPulse: this.audioPulse,
      transitionType: this.transitionType,
      masterOpacity: this.masterOpacity,
      outputWidth: this.outputWidth,
      outputHeight: this.outputHeight,
      fitMode: this.fitMode,
      performanceMode: this.performanceMode,
      outputMapping: this.outputMapping ?? undefined,
      layers: this.layers.map((l) => ({
        id: l.id,
        name: l.name,
        mediaType: l.mediaType,
        sourceUrl: l.sourceUrl,
        zIndex: l.zIndex,
        enabled: l.enabled,
        playing: l.playing,
        ended: Boolean(l.ended),
        opacity: l.opacity,
        blendMode: l.blendMode,
        fadeFactor: l.fadeFactor,
        fadingOut: Boolean(l.fadingOut),
        loop: l.loop,
        speed: normalizeSpeed(l.speed),
        effects: l.effects ? normalizeLayerEffects(l.effects) : undefined,
        audioMod: l.audioMod ? normalizeAudioMod(l.audioMod) : undefined,
        textConfig: l.textConfig ? normalizeTextConfig(l.textConfig) : undefined,
        visualizerConfig: l.visualizerConfig
          ? normalizeVisualizerConfig(l.visualizerConfig)
          : undefined,
        positionMs: l.positionMs,
        seekSeq: this.layerSeekSeq.get(l.id) ?? 0,
      })),
      visualizerFrames: this.collectVisualizerFrames(),
      audioModFrame: this.buildCompactAudioModFrame(),
    };
  }

  private buildCompactAudioModFrame(): SceneSyncMessage['audioModFrame'] | undefined {
    if (!this.hasActiveAudioModLayer()) return undefined;
    const frame = this.getAudioModSignalFrame();
    if (!frame) return undefined;
    const compact: NonNullable<SceneSyncMessage['audioModFrame']> = {
      bass: frame.bass ?? 0,
      mid: frame.mid ?? 0,
      high: frame.high ?? 0,
    };
    if (frame.energy !== undefined) compact.energy = frame.energy;
    if (frame.beat !== undefined) compact.beat = frame.beat;
    return compact;
  }

  private collectVisualizerFrames(): Record<string, VisualizerSyncFrame> | undefined {
    let result: Record<string, VisualizerSyncFrame> | undefined;
    for (const l of this.layers) {
      if (!l.enabled || l.mediaType !== 'audio') continue;
      const cfg = l.visualizerConfig;
      if (cfg?.source === 'mic') {
        if (this.micVisualizerFrame) {
          if (!result) result = {};
          result[l.id] = this.micVisualizerFrame;
        }
      } else if (l.playing) {
        const sample = this.audioAnalyser.sample(l.id, cfg?.smoothing);
        if (sample) {
          if (!result) result = {};
          result[l.id] = buildVisualizerSyncFrame(sample);
        }
      }
      const extFrame = this.externalVisualizerFrames.get(l.id);
      if (extFrame) {
        if (!result) result = {};
        result[l.id] = extFrame;
      }
    }
    return result;
  }

  public getVisualizerFrames(): Record<string, VisualizerSyncFrame> | undefined {
    return this.collectVisualizerFrames();
  }

  /**
   * Suppresses (mutes) the WebView2 `<audio>` element for a single layer ONLY while
   * the native WASAPI backend is actively playing that track (prevents double audio).
   * Passing `null` immediately restores normal WebView2 volume/mute rules.
   */
  public setNativeAudioSuppressedLayer(layerId: string | null): void {
    const prev = this.nativeAudioSuppressedLayerId;
    if (prev === layerId) return;
    this.nativeAudioSuppressedLayerId = layerId;
    if (prev) {
      const prevLayer = this.layers.find((l) => l.id === prev);
      if (prevLayer) this.applyMediaProps(prevLayer);
    }
    if (layerId) {
      const nextLayer = this.layers.find((l) => l.id === layerId);
      if (nextLayer) this.applyMediaProps(nextLayer);
    }
  }

  public getNativeAudioSuppressedLayer(): string | null {
    return this.nativeAudioSuppressedLayerId;
  }

  /** Feeds FFT frames sampled from native WASAPI audio into preview/D3D11 visualizers. */
  public setExternalVisualizerFrame(layerId: string, frame: VisualizerSyncFrame | null): void {
    const hadFrame = this.externalVisualizerFrames.has(layerId);
    if (!frame) {
      this.externalVisualizerFrames.delete(layerId);
    } else {
      this.externalVisualizerFrames.set(layerId, frame);
    }
    const hasEnabledAudioLayer = this.layers.some(
      (l) =>
        l.id === layerId &&
        l.enabled &&
        l.mediaType === 'audio' &&
        l.visualizerConfig?.source !== 'mic'
    );
    if ((frame || hadFrame) && (this.hasActiveAudioModLayer() || hasEnabledAudioLayer)) {
      this.listeners.forEach((fn) => fn());
      if (frame) {
        this.throttledVisualizerSync();
      } else {
        this.pushSyncSnapshot(true);
      }
    }
  }

  private throttledVisualizerSync(): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // Adaptive compact frequency-bin sync: ~30 Hz standard, ~25 Hz on low-end GPUs.
    const intervalMs = this.performanceProfile.tier === 'low-end' ? 40 : 33;
    if (now - this.lastVisualizerBroadcastAt >= intervalMs) {
      this.lastVisualizerBroadcastAt = now;
      broadcastSceneSync(this.getSnapshot());
    }
  }

  public getVisualSignature(): string {
    return computeSceneVisualSignature(this.getSnapshot());
  }

  public pushSyncSnapshot(force = false): void {
    const snap = this.getSnapshot();
    const sig = computeSceneVisualSignature(snap);
    if (!force && isStaticScene(snap) && sig === this.lastBroadcastSignature) {
      return;
    }
    this.lastBroadcastSignature = sig;
    this.lastSyncBroadcastAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    broadcastSceneSync(snap);
  }

  private throttledSyncSnapshot(): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastSyncBroadcastAt >= 32) {
      this.pushSyncSnapshot();
    }
  }

  public getLayers(): LayerState[] {
    return this.layers.map((l) => ({ ...l }));
  }

  public getOrderedLayers(): LayerState[] {
    return [...this.layers].sort((a, b) => a.zIndex - b.zIndex);
  }

  public getParallel(): boolean {
    return this.parallel;
  }

  public getMasterOpacity(): number {
    return this.masterOpacity;
  }

  public getMasterVolume(): number {
    return this.masterVolume;
  }

  public getMasterMute(): boolean {
    return this.masterMute;
  }

  public getBlackout(): boolean {
    return this.blackout;
  }

  public getFadeMs(): number {
    return this.fadeMs;
  }

  public getTransitionType(): TransitionType {
    return this.transitionType;
  }

  public getFlash(): boolean {
    return this.flashActive;
  }

  public setTransitionType(type: TransitionType): void {
    this.transitionType = normalizeTransitionType(type);
    this.emit();
  }

  public setFlash(on: boolean): void {
    if (this.flashActive === on) return;
    this.flashActive = on;
    this.emit();
  }

  public setAudioPulse(energy: number): void {
    const clamped = clamp(energy, 0, 1);
    if (Math.abs(clamped - this.audioPulse) < 0.01 && clamped === 0 && this.audioPulse === 0) return;
    this.audioPulse = clamped;
    this.listeners.forEach((fn) => fn());
    this.throttledSyncSnapshot();
  }

  public setMaxLayers(cap: number): void {
    this.maxLayers = Math.round(clamp(cap, 1, 16));
  }

  public setFadeMs(ms: number): void {
    this.fadeMs = Math.round(clamp(ms, 0, 10000));
  }

  public setOutputConfig(width: number, height: number, fitMode: FitMode): void {
    this.outputWidth = Math.round(clamp(width, 320, 7680));
    this.outputHeight = Math.round(clamp(height, 180, 4320));
    this.fitMode = fitMode === 'cover' ? 'cover' : 'contain';
    this.emit();
  }

  public setOutputMapping(mapping?: Partial<OutputMappingConfig> | null): void {
    this.outputMapping = mapping ? normalizeOutputMapping(mapping) : null;
    this.emit();
  }

  public getPerformanceMode(): PerformanceMode {
    return this.performanceMode;
  }

  public getPerformanceProfile(): PerformanceProfile {
    return this.performanceProfile;
  }

  public setPerformanceMode(mode?: PerformanceMode): void {
    const normalized = normalizePerformanceMode(mode);
    const nextProfile = resolvePerformanceProfile(normalized);
    const changed =
      this.performanceMode !== normalized ||
      this.performanceProfile.tier !== nextProfile.tier;
    this.performanceMode = normalized;
    this.performanceProfile = nextProfile;
    this.imageCache.setOptions({
      maxEntries: nextProfile.imageCacheMaxEntries,
      maxMemoryBytes: nextProfile.imageCacheMaxBytes,
      smoothingQuality: nextProfile.smoothingQuality,
    });
    if (changed) {
      this.filterCache.clear();
      this.emit();
    }
  }

  public setParallel(on: boolean): void {
    this.parallel = on;
    if (!on && this.layers.length > 1) {
      const ordered = this.getOrderedLayers();
      const keep = ordered[ordered.length - 1];
      ordered.forEach((l) => {
        if (l.id !== keep.id) this.stopLayerInternal(l.id);
      });
    }
    this.emit();
  }

  public setMasterOpacity(value: number): void {
    this.masterOpacity = clamp(value, 0, 100);
    this.emit();
  }

  public setMasterVolume(value: number): void {
    this.masterVolume = clamp(value, 0, 100);
    for (const layer of this.layers) {
      this.applyMediaProps(layer);
    }
    this.emit();
  }

  public setMasterMute(on: boolean): void {
    this.masterMute = on;
    for (const layer of this.layers) {
      this.applyMediaProps(layer);
    }
    this.emit();
  }

  public setBlackout(on: boolean): void {
    const wasBlackout = this.blackout;
    this.blackout = on;
    if (on && !wasBlackout) {
      this.heldPlayingLayerIds = this.pauseAll(false);
    } else if (!on && wasBlackout) {
      this.resumeByIds(this.heldPlayingLayerIds);
      this.heldPlayingLayerIds = [];
    }
    for (const layer of this.layers) {
      this.applyMediaProps(layer);
    }
    this.emit();
  }

  public computeEffectiveVolume(layer: Pick<LayerState, 'volume' | 'mute' | 'enabled' | 'fadeFactor' | 'mediaType'>): number {
    if (layer.mediaType !== 'video' && layer.mediaType !== 'audio') return 0;
    if (layer.mute || !layer.enabled || this.masterMute || this.blackout) return 0;
    const layerVol = clamp(layer.volume, 0, 100) / 100;
    const masterVol = clamp(this.masterVolume, 0, 100) / 100;
    const fade = clamp(layer.fadeFactor, 0, 1);
    return clamp(layerVol * masterVol * fade, 0, 1);
  }

  private hasValidOutPoint(layer: Pick<LayerState, 'inPointSec' | 'outPointSec'>): boolean {
    const inSec =
      typeof layer.inPointSec === 'number' && Number.isFinite(layer.inPointSec) && layer.inPointSec >= 0
        ? layer.inPointSec
        : 0;
    return (
      typeof layer.outPointSec === 'number' &&
      Number.isFinite(layer.outPointSec) &&
      layer.outPointSec > inSec + 0.1
    );
  }

  private applyMediaProps(layer: LayerState): void {
    const el = this.elements.get(layer.id);
    if (el && typeof HTMLMediaElement !== 'undefined' && el instanceof HTMLMediaElement) {
      if (layer.mediaType === 'video' || layer.mediaType === 'audio') {
        const suppressedByNativeAudio =
          layer.mediaType === 'audio' && layer.id === this.nativeAudioSuppressedLayerId;
        el.volume = suppressedByNativeAudio ? 0 : this.computeEffectiveVolume(layer);
        el.muted =
          suppressedByNativeAudio ||
          layer.mute ||
          !layer.enabled ||
          this.masterMute ||
          this.blackout ||
          this.masterVolume <= 0;
        el.loop = layer.loop && !this.hasValidOutPoint(layer);
        el.playbackRate = normalizeSpeed(layer.speed);
      } else {
        el.muted = true;
      }
    }
  }

  private cancelFade(layerId: string): void {
    const raf = this.fadeRafs.get(layerId);
    if (raf !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(raf);
      this.fadeRafs.delete(layerId);
    }
  }

  private startFadeOut(layerId: string, durationMs: number): void {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer) return;
    this.cancelFade(layerId);

    if (durationMs <= 0 || typeof requestAnimationFrame !== 'function') {
      this.stopLayerInternal(layerId);
      return;
    }

    layer.fadingOut = true;
    const startFactor = layer.fadeFactor;
    const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const step = (now: number) => {
      const cur = this.layers.find((l) => l.id === layerId);
      if (!cur) {
        this.fadeRafs.delete(layerId);
        return;
      }
      const progress = Math.min(1, (now - startTime) / durationMs);
      cur.fadeFactor = startFactor * (1 - smoothstep(progress));
      this.applyMediaProps(cur);
      if (progress < 1) {
        this.fadeRafs.set(layerId, requestAnimationFrame(step));
        this.throttledSyncSnapshot();
      } else {
        this.fadeRafs.delete(layerId);
        this.stopLayerInternal(layerId);
        this.emit();
      }
    };
    this.fadeRafs.set(layerId, requestAnimationFrame(step));
  }

  public triggerClip(clip: Clip, sourceUrl: string, forceNewLayer = false): LayerState {
    const toReplace =
      forceNewLayer
        ? []
        : this.layers
            .filter((l) => !l.fadingOut && (!this.parallel || l.clipId === clip.id))
            .map((l) => l.id);

    const useFade = this.fadeMs > 0 && typeof requestAnimationFrame === 'function';

    if (!useFade) {
      for (const id of toReplace) this.stopLayerInternal(id);
    } else {
      for (const id of toReplace) this.startFadeOut(id, this.fadeMs);
    }

    // Evict oldest non-fading-out layer (or oldest overall) when at capacity
    const capLimit = useFade && toReplace.length > 0 ? this.maxLayers + toReplace.length : this.maxLayers;
    while (this.layers.length >= capLimit) {
      const ordered = this.getOrderedLayers();
      const victim = ordered.find((l) => l.fadingOut) ?? ordered[0];
      if (!victim) break;
      this.stopLayerInternal(victim.id);
    }

    const layerId = uid();
    this.zCounter += 1;

    const layer: LayerState = {
      id: layerId,
      name: clip.name,
      clipId: clip.id,
      assetId: clip.assetId,
      path: clip.path,
      mediaType: clip.mediaType,
      sourceUrl,
      zIndex: this.zCounter,
      enabled: true,
      playing: (clip.mediaType === 'video' || clip.mediaType === 'audio') && !this.blackout,
      ended: false,
      volume: clip.mediaType === 'video' || clip.mediaType === 'audio' ? clamp(clip.volume, 0, 100) : 0,
      opacity: clamp(clip.opacity, 0, 100),
      blendMode: normalizeBlendMode(clip.blendMode),
      fadeFactor: useFade ? 0 : 1,
      fadingOut: false,
      loop: clip.loop,
      mute: clip.mute,
      speed: normalizeSpeed(clip.speed),
      inPointSec: clip.inPointSec,
      outPointSec: clip.outPointSec,
      effects: clip.effects ? normalizeLayerEffects(clip.effects) : { ...DEFAULT_LAYER_EFFECTS },
      audioMod: clip.audioMod ? normalizeAudioMod(clip.audioMod) : undefined,
      textConfig: clip.textConfig ? normalizeTextConfig(clip.textConfig) : undefined,
      visualizerConfig:
        clip.mediaType === 'audio'
          ? normalizeVisualizerConfig(clip.visualizerConfig ?? { ...DEFAULT_VISUALIZER_CONFIG, source: 'clip' })
          : undefined,
      positionMs: clip.inPointSec ? Math.floor(clip.inPointSec * 1000) : 0,
      durationMs: clip.durationSec > 0 ? Math.floor(clip.durationSec * 1000) : 0,
    };

    // Register layer before attaching media elements or calling play() so synchronous
    // media events (play, loadedmetadata, error, waiting) always observe the layer state.
    this.layers.push(layer);

    if (typeof document !== 'undefined') {
      const controller = new AbortController();
      this.abortControllers.set(layerId, controller);
      const { signal } = controller;

      if (clip.mediaType === 'video') {
        const video = document.createElement('video');
        video.playsInline = true;
        video.preload = 'auto';
        if ('disableRemotePlayback' in video) {
          video.disableRemotePlayback = true;
        }
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'contain';
        if (isCrossOriginHttpUrl(sourceUrl)) {
          video.crossOrigin = 'anonymous';
        }
        video.loop = clip.loop && !this.hasValidOutPoint(layer);
        video.playbackRate = normalizeSpeed(clip.speed);
        video.src = sourceUrl;

        video.addEventListener(
          'play',
          () => {
            const cur = this.layers.find((l) => l.id === layerId);
            if (cur) {
              cur.playing = true;
              cur.ended = false;
              this.emit();
            }
          },
          { signal }
        );

        video.addEventListener(
          'playing',
          () => {
            const cur = this.layers.find((l) => l.id === layerId);
            if (cur) {
              cur.playing = true;
              cur.ended = false;
              this.emit(false);
            }
          },
          { signal }
        );

        video.addEventListener(
          'pause',
          () => {
            if (this.reloadingLayerIds.has(layerId)) return;
            const cur = this.layers.find((l) => l.id === layerId);
            if (cur) {
              cur.playing = false;
              this.emit();
            }
          },
          { signal }
        );

        video.addEventListener(
          'ended',
          () => {
            const cur = this.layers.find((l) => l.id === layerId);
            if (cur && !cur.loop) {
              // Hold the final decoded video frame on screen until stopped or re-triggered
              cur.playing = false;
              cur.ended = true;
              if (Number.isFinite(video.duration) && video.duration > 0) {
                cur.durationMs = Math.floor(video.duration * 1000);
                cur.positionMs = cur.durationMs;
              }
              this.emit();
            }
          },
          { signal }
        );

        let appliedInitialInPoint = false;
        video.addEventListener(
          'loadedmetadata',
          () => {
            const cur = this.layers.find((l) => l.id === layerId);
            if (cur && Number.isFinite(video.duration)) {
              cur.durationMs = Math.floor(video.duration * 1000);
              if (
                !appliedInitialInPoint &&
                typeof cur.inPointSec === 'number' &&
                cur.inPointSec > 0 &&
                video.duration > 0
              ) {
                appliedInitialInPoint = true;
                const clampedIn = Math.min(cur.inPointSec, video.duration);
                try {
                  video.currentTime = clampedIn;
                  cur.positionMs = Math.floor(clampedIn * 1000);
                } catch {
                  // Ignore seek errors before ready
                }
              }
              this.emit();
            }
          },
          { signal }
        );

        // Repaint as soon as a decoded video frame is ready or seeked (even while paused)
        const emitFrameReady = () => {
          if (this.elements.has(layerId)) {
            this.tryCaptureThumbnail(clip.path, video);
            this.emit(false);
          }
        };
        video.addEventListener('loadeddata', emitFrameReady, { signal });
        video.addEventListener(
          'canplay',
          () => {
            const cur = this.layers.find((l) => l.id === layerId);
            if (cur && cur.playing && !cur.ended && !this.blackout && video.paused) {
              video.play?.()?.catch?.(() => {});
            }
            emitFrameReady();
          },
          { signal }
        );
        video.addEventListener('seeked', emitFrameReady, { signal });

        // Track buffering/stalling events so recovery kicks in promptly on WebView2 asset.localhost
        const onBuffering = () => {
          const cur = this.layers.find((l) => l.id === layerId);
          if (!cur || !cur.playing || cur.ended || this.blackout) return;
          if (!this.videoProgress.has(layerId)) {
            this.videoProgress.set(layerId, {
              lastTime: video.currentTime,
              lastAdvanceAt: typeof performance !== 'undefined' ? performance.now() : Date.now(),
              recoveryAttempts: 0,
              reportedStall: false,
            });
          }
        };
        video.addEventListener('waiting', onBuffering, { signal });
        video.addEventListener('stalled', onBuffering, { signal });

        video.addEventListener(
          'error',
          () => {
            this.reloadingLayerIds.delete(layerId);
            if (!this.elements.has(layerId)) return;
            this.totalErrors += 1;
            const code = video.error?.code;
            const reason =
              code === 1
                ? 'loading aborted'
                : code === 2
                  ? 'network or local file access blocked'
                  : code === 3
                    ? 'video decode error (corrupted or unsupported codec)'
                    : 'unsupported format, codec, or blocked file URL';
            this.stopLayer(layerId);
            this.onErrorCb?.(`Cannot play "${clip.name}": ${reason}.`);
          },
          { signal }
        );

        this.hostContainer?.appendChild(video);
        this.elements.set(layerId, video);
        this.applyMediaProps(layer);
        if (!this.blackout && typeof video.play === 'function') {
          const playPromise = video.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch((err: unknown) => {
              if (!this.elements.has(layerId)) return;
              const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
              if (name === 'NotAllowedError' && !video.muted) {
                video.muted = true;
                video.play?.().catch(() => {});
                this.onErrorCb?.(`Playing "${clip.name}" muted — click anywhere in the window to enable audio.`);
              } else if (name !== 'AbortError') {
                const cur = this.layers.find((l) => l.id === layerId);
                if (cur) {
                  cur.playing = false;
                  this.emit();
                }
              }
            });
          }
        }
      } else if (clip.mediaType === 'audio') {
        const needsCorsForAnalyser =
          isCrossOriginHttpUrl(sourceUrl) || isTauriAssetProtocolUrl(sourceUrl);
        let didFallbackFromCors = false;
        let attemptController: AbortController | null = null;
        signal.addEventListener(
          'abort',
          () => {
            attemptController?.abort();
          },
          { once: true }
        );

        const mountAudioElement = (useCorsForAnalyser: boolean): void => {
          attemptController?.abort();
          const elController = new AbortController();
          attemptController = elController;
          const elSignal = elController.signal;

          const curLayer = this.layers.find((l) => l.id === layerId);
          if (!curLayer || signal.aborted) return;

          const audio = document.createElement('audio');
          audio.preload = 'auto';
          if (useCorsForAnalyser && needsCorsForAnalyser) {
            // Tauri v2 serves local files from http(s)://asset.localhost while the app runs on
            // http://tauri.localhost. Without crossOrigin="anonymous", WebView2 silences
            // MediaElementAudioSourceNode output (zeroes) while currentTime keeps advancing.
            audio.crossOrigin = 'anonymous';
          }
          audio.loop = curLayer.loop && !this.hasValidOutPoint(curLayer);
          audio.playbackRate = normalizeSpeed(curLayer.speed);
          audio.src = sourceUrl;

          audio.addEventListener(
            'play',
            () => {
              if (this.elements.get(layerId) !== audio) return;
              if (useCorsForAnalyser) {
                this.audioAnalyser.resume();
              }
              const cur = this.layers.find((l) => l.id === layerId);
              if (cur) {
                cur.playing = true;
                cur.ended = false;
                this.emit();
              }
            },
            { signal: elSignal }
          );
          audio.addEventListener(
            'pause',
            () => {
              if (this.elements.get(layerId) !== audio) return;
              const cur = this.layers.find((l) => l.id === layerId);
              if (cur) {
                cur.playing = false;
                this.emit();
              }
            },
            { signal: elSignal }
          );
          audio.addEventListener(
            'ended',
            () => {
              if (this.elements.get(layerId) !== audio) return;
              const cur = this.layers.find((l) => l.id === layerId);
              if (cur && !cur.loop) {
                cur.playing = false;
                cur.ended = true;
                if (Number.isFinite(audio.duration) && audio.duration > 0) {
                  cur.durationMs = Math.floor(audio.duration * 1000);
                  cur.positionMs = cur.durationMs;
                }
                this.emit();
              }
            },
            { signal: elSignal }
          );
          let appliedAudioInPoint = false;
          audio.addEventListener(
            'loadedmetadata',
            () => {
              if (this.elements.get(layerId) !== audio) return;
              const cur = this.layers.find((l) => l.id === layerId);
              if (cur && Number.isFinite(audio.duration)) {
                cur.durationMs = Math.floor(audio.duration * 1000);
                if (
                  !appliedAudioInPoint &&
                  typeof cur.inPointSec === 'number' &&
                  cur.inPointSec > 0 &&
                  audio.duration > 0
                ) {
                  appliedAudioInPoint = true;
                  const clampedIn = Math.min(cur.inPointSec, audio.duration);
                  try {
                    audio.currentTime = clampedIn;
                    cur.positionMs = Math.floor(clampedIn * 1000);
                  } catch {
                    // Ignore seek errors before ready
                  }
                }
                this.emit();
              }
            },
            { signal: elSignal }
          );
          audio.addEventListener(
            'error',
            () => {
              if (this.elements.get(layerId) !== audio) return;
              if (useCorsForAnalyser && needsCorsForAnalyser && !didFallbackFromCors) {
                didFallbackFromCors = true;
                this.audioAnalyser.detach(layerId);
                try {
                  audio.pause?.();
                  audio.removeAttribute('src');
                  audio.load?.();
                } catch {
                  // Ignore teardown errors on failed CORS audio element
                }
                audio.remove();
                mountAudioElement(false);
                return;
              }
              this.totalErrors += 1;
              this.stopLayer(layerId);
              this.onErrorCb?.(`Cannot play audio "${clip.name}" — unsupported format or missing file.`);
            },
            { signal: elSignal }
          );

          this.hostContainer?.appendChild(audio);
          this.elements.set(layerId, audio);
          if (useCorsForAnalyser) {
            this.audioAnalyser.attach(layerId, audio, curLayer.visualizerConfig?.smoothing ?? 0.72);
          }
          this.applyMediaProps(curLayer);
          if (!this.blackout && typeof audio.play === 'function') {
            audio
              .play()
              ?.then(() => {
                if (useCorsForAnalyser && this.elements.get(layerId) === audio) {
                  this.audioAnalyser.resume();
                }
              })
              ?.catch((err: unknown) => {
                if (this.elements.get(layerId) !== audio) return;
                const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
                if (name === 'NotAllowedError') {
                  const cur = this.layers.find((l) => l.id === layerId);
                  if (cur) {
                    cur.playing = false;
                    this.emit();
                  }
                  this.onErrorCb?.(`Browser blocked auto-play for "${clip.name}" — click Play to start audio.`);
                } else if (name !== 'AbortError') {
                  const cur = this.layers.find((l) => l.id === layerId);
                  if (cur) {
                    cur.playing = false;
                    this.emit();
                  }
                }
              });
          }
        };

        mountAudioElement(true);
      } else {
        const img = document.createElement('img');
        img.decoding = 'async';
        if (isCrossOriginHttpUrl(sourceUrl)) {
          img.crossOrigin = 'anonymous';
        }
        img.alt = clip.name;
        img.addEventListener(
          'load',
          () => {
            if (this.elements.has(layerId)) {
              this.imageCache.invalidate(layerId);
              this.tryCaptureThumbnail(clip.path, img);
              this.emit(false);
            }
          },
          { signal }
        );
        img.addEventListener(
          'error',
          () => {
            if (!this.elements.has(layerId)) return;
            this.totalErrors += 1;
            this.stopLayer(layerId);
            this.onErrorCb?.(`Cannot load image "${clip.name}" — check file path or format.`);
          },
          { signal }
        );
        img.src = sourceUrl;
        this.hostContainer?.appendChild(img);
        this.elements.set(layerId, img);
      }
    }

    if (useFade) {
      const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const duration = this.fadeMs;
      const step = (now: number) => {
        const cur = this.layers.find((l) => l.id === layerId);
        if (!cur || cur.fadingOut) {
          this.fadeRafs.delete(layerId);
          return;
        }
        const progress = Math.min(1, (now - start) / duration);
        cur.fadeFactor = smoothstep(progress);
        this.applyMediaProps(cur);
        if (progress < 1) {
          this.fadeRafs.set(layerId, requestAnimationFrame(step));
          this.throttledSyncSnapshot();
        } else {
          this.fadeRafs.delete(layerId);
          this.emit();
        }
      };
      this.fadeRafs.set(layerId, requestAnimationFrame(step));
    }

    this.emit();
    return { ...layer };
  }

  /**
   * Adds a live text / lower-third overlay layer composited on both Preview and Output.
   */
  public addTextLayer(name: string, config?: Partial<TextLayerConfig>): LayerState {
    while (this.layers.length >= this.maxLayers) {
      const ordered = this.getOrderedLayers();
      const victim = ordered.find((l) => l.fadingOut) ?? ordered[0];
      if (!victim) break;
      this.stopLayerInternal(victim.id);
    }
    const layerId = uid();
    this.zCounter += 1;
    const layer: LayerState = {
      id: layerId,
      name: name.trim() || 'Text Overlay',
      clipId: null,
      assetId: null,
      path: `text://${layerId}`,
      mediaType: 'text',
      sourceUrl: '',
      zIndex: this.zCounter,
      enabled: true,
      playing: false,
      ended: false,
      volume: 0,
      opacity: 100,
      blendMode: 'normal',
      fadeFactor: 1,
      fadingOut: false,
      loop: false,
      mute: true,
      speed: 1,
      effects: { ...DEFAULT_LAYER_EFFECTS },
      textConfig: normalizeTextConfig(config ?? DEFAULT_TEXT_CONFIG),
      positionMs: 0,
      durationMs: 0,
    };
    this.layers.push(layer);
    this.emit();
    return { ...layer };
  }

  /**
   * Adds a live camera / HDMI capture card MediaStream layer with clean track teardown on stop.
   */
  public addCameraLayer(name: string, stream: MediaStream): LayerState {
    while (this.layers.length >= this.maxLayers) {
      const ordered = this.getOrderedLayers();
      const victim = ordered.find((l) => l.fadingOut) ?? ordered[0];
      if (!victim) break;
      this.stopLayerInternal(victim.id);
    }
    const layerId = uid();
    this.zCounter += 1;
    const layer: LayerState = {
      id: layerId,
      name: name.trim() || 'Live Camera',
      clipId: null,
      assetId: null,
      path: `camera://${layerId}`,
      mediaType: 'camera',
      sourceUrl: '',
      zIndex: this.zCounter,
      enabled: true,
      playing: true,
      ended: false,
      volume: 0,
      opacity: 100,
      blendMode: 'normal',
      fadeFactor: 1,
      fadingOut: false,
      loop: false,
      mute: true,
      speed: 1,
      effects: { ...DEFAULT_LAYER_EFFECTS },
      positionMs: 0,
      durationMs: 0,
    };

    if (typeof document !== 'undefined') {
      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.autoplay = true;
      video.srcObject = stream;
      this.hostContainer?.appendChild(video);
      this.elements.set(layerId, video);
      video.play?.()?.catch?.(() => {});
    }
    this.cameraStreams.set(layerId, stream);
    this.layers.push(layer);
    const tracks = typeof stream.getTracks === 'function' ? stream.getTracks() : [];
    if (tracks.length > 0 && typeof AbortController !== 'undefined') {
      const controller = new AbortController();
      this.abortControllers.set(layerId, controller);
      for (const track of tracks) {
        if (typeof track.addEventListener === 'function') {
          track.addEventListener(
            'ended',
            () => {
              const allEnded = tracks.every((t) => t.readyState === 'ended');
              if (allEnded && this.cameraStreams.get(layerId) === stream) {
                this.stopLayer(layerId);
              }
            },
            { once: true, signal: controller.signal }
          );
        }
      }
    }
    this.emit();
    return { ...layer };
  }

  /**
   * Adds a real-time audio visualizer overlay layer (defaults to live Mic / Line-In).
   */
  public addVisualizerLayer(
    name: string,
    config?: Partial<VisualizerConfig>
  ): LayerState {
    while (this.layers.length >= this.maxLayers) {
      const ordered = this.getOrderedLayers();
      const victim = ordered.find((l) => l.fadingOut) ?? ordered[0];
      if (!victim) break;
      this.stopLayerInternal(victim.id);
    }
    const layerId = uid();
    this.zCounter += 1;
    const normalized = normalizeVisualizerConfig(
      config ?? { ...DEFAULT_VISUALIZER_CONFIG, source: 'mic' }
    );
    const layer: LayerState = {
      id: layerId,
      name: name.trim() || 'Audio Visualizer',
      clipId: null,
      assetId: null,
      path: `visualizer://${layerId}`,
      mediaType: 'audio',
      sourceUrl: '',
      zIndex: this.zCounter,
      enabled: true,
      playing: normalized.source === 'mic',
      ended: false,
      volume: 0,
      opacity: 100,
      blendMode: 'screen',
      fadeFactor: 1,
      fadingOut: false,
      loop: false,
      mute: true,
      speed: 1,
      effects: { ...DEFAULT_LAYER_EFFECTS },
      visualizerConfig: normalized,
      positionMs: 0,
      durationMs: 0,
    };
    this.layers.push(layer);
    this.emit();
    return { ...layer };
  }

  /**
   * Restores saved project layers in a strictly paused state (never auto-plays
   * audio/video and never triggers camera or microphone permission prompts).
   * - Sorts layers by saved `zIndex` ascending (preserving relative order for ties).
   * - Restores `text` and non-mic synthetic `visualizer://` layers directly with saved config/effects.
   * - Restores `image`, `video`, and clip-based `audio` layers only when their `path` exists in
   *   `mediaAssets` with `available === true` and a resolved `url`.
   * - Skips `camera` layers and `mic` visualizer layers.
   */
  public restoreLayersPaused(
    savedLayers: ProjectData['layers'],
    mediaAssets: MediaAsset[]
  ): LayerState[] {
    for (const existing of [...this.layers]) {
      this.stopLayerInternal(existing.id);
    }
    this.heldPlayingLayerIds = [];

    if (!Array.isArray(savedLayers) || savedLayers.length === 0) {
      this.emit();
      return [];
    }

    const mediaByPath = new Map<string, MediaAsset>();
    for (const asset of mediaAssets) {
      if (asset.path && asset.available && asset.url) {
        mediaByPath.set(asset.path, asset);
      }
    }

    const sorted = savedLayers
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const za = Number.isFinite(a.item.zIndex) ? a.item.zIndex : a.idx;
        const zb = Number.isFinite(b.item.zIndex) ? b.item.zIndex : b.idx;
        if (za !== zb) return za - zb;
        return a.idx - b.idx;
      })
      .map((entry) => entry.item);

    const eligible: LayerState[] = [];
    let maxZ = this.zCounter;

    for (const saved of sorted) {
      if (saved.mediaType === 'camera') {
        continue;
      }

      const isMicVisualizer =
        saved.mediaType === 'audio' && saved.visualizerConfig?.source === 'mic';
      if (isMicVisualizer) {
        continue;
      }

      const isText = saved.mediaType === 'text';
      const isNonMicVisualizer =
        saved.mediaType === 'audio' &&
        typeof saved.path === 'string' &&
        saved.path.startsWith('visualizer://') &&
        saved.visualizerConfig?.source !== 'mic';

      const zIndex = Number.isFinite(saved.zIndex) ? saved.zIndex : ++maxZ;
      if (zIndex > maxZ) maxZ = zIndex;

      if (isText) {
        const layerId = saved.id?.trim() ? saved.id : uid();
        eligible.push({
          id: layerId,
          name: saved.name?.trim() || 'Text Overlay',
          clipId: saved.clipId ?? null,
          assetId: null,
          path: saved.path || `text://${layerId}`,
          mediaType: 'text',
          sourceUrl: '',
          zIndex,
          enabled: Boolean(saved.enabled),
          playing: false,
          ended: false,
          volume: 0,
          opacity: clamp(saved.opacity ?? 100, 0, 100),
          blendMode: normalizeBlendMode(saved.blendMode),
          fadeFactor: 1,
          fadingOut: false,
          loop: false,
          mute: true,
          speed: 1,
          effects: saved.effects
            ? normalizeLayerEffects(saved.effects)
            : { ...DEFAULT_LAYER_EFFECTS },
          textConfig: normalizeTextConfig(saved.textConfig ?? DEFAULT_TEXT_CONFIG),
          positionMs: 0,
          durationMs: 0,
        });
        continue;
      }

      if (isNonMicVisualizer) {
        const layerId = saved.id?.trim() ? saved.id : uid();
        const vizCfg = normalizeVisualizerConfig(
          saved.visualizerConfig ?? { ...DEFAULT_VISUALIZER_CONFIG, source: 'clip' }
        );
        eligible.push({
          id: layerId,
          name: saved.name?.trim() || 'Audio Visualizer',
          clipId: saved.clipId ?? null,
          assetId: null,
          path: saved.path || `visualizer://${layerId}`,
          mediaType: 'audio',
          sourceUrl: '',
          zIndex,
          enabled: Boolean(saved.enabled),
          playing: false,
          ended: false,
          volume: 0,
          opacity: clamp(saved.opacity ?? 100, 0, 100),
          blendMode: normalizeBlendMode(saved.blendMode ?? 'screen'),
          fadeFactor: 1,
          fadingOut: false,
          loop: false,
          mute: true,
          speed: 1,
          effects: saved.effects
            ? normalizeLayerEffects(saved.effects)
            : { ...DEFAULT_LAYER_EFFECTS },
          visualizerConfig: vizCfg,
          positionMs: 0,
          durationMs: 0,
        });
        continue;
      }

      const asset = saved.path ? mediaByPath.get(saved.path) : undefined;
      if (!asset || !asset.url) {
        continue;
      }

      const layerId = saved.id?.trim() ? saved.id : uid();
      const sourceUrl = asset.url;
      eligible.push({
        id: layerId,
        name: saved.name?.trim() || asset.name,
        clipId: saved.clipId ?? null,
        assetId: asset.id,
        path: asset.path,
        mediaType: saved.mediaType,
        sourceUrl,
        zIndex,
        enabled: Boolean(saved.enabled),
        playing: false,
        ended: false,
        volume:
          saved.mediaType === 'video' || saved.mediaType === 'audio'
            ? clamp(saved.volume ?? 100, 0, 100)
            : 0,
        opacity: clamp(saved.opacity ?? 100, 0, 100),
        blendMode: normalizeBlendMode(saved.blendMode),
        fadeFactor: 1,
        fadingOut: false,
        loop: Boolean(saved.loop),
        mute: Boolean(saved.mute),
        speed: normalizeSpeed(saved.speed),
        effects: saved.effects
          ? normalizeLayerEffects(saved.effects)
          : { ...DEFAULT_LAYER_EFFECTS },
        audioMod: saved.audioMod ? normalizeAudioMod(saved.audioMod) : undefined,
        textConfig: saved.textConfig ? normalizeTextConfig(saved.textConfig) : undefined,
        visualizerConfig:
          saved.mediaType === 'audio'
            ? normalizeVisualizerConfig(
                saved.visualizerConfig ?? { ...DEFAULT_VISUALIZER_CONFIG, source: 'clip' }
              )
            : undefined,
        positionMs: 0,
        durationMs: asset.durationSec > 0 ? Math.floor(asset.durationSec * 1000) : 0,
      });
    }

    // Keep the top-most layers if a saved project exceeded current maxLayers.
    const capped =
      eligible.length > this.maxLayers ? eligible.slice(eligible.length - this.maxLayers) : eligible;

    this.zCounter = Math.max(this.zCounter, maxZ);

    for (const layer of capped) {
      this.layers.push(layer);
      if (typeof document === 'undefined' || !layer.sourceUrl) {
        continue;
      }

      const controller = new AbortController();
      this.abortControllers.set(layer.id, controller);
      const { signal } = controller;

      if (layer.mediaType === 'video') {
        const video = document.createElement('video');
        video.playsInline = true;
        video.preload = 'metadata';
        video.autoplay = false;
        if ('disableRemotePlayback' in video) {
          video.disableRemotePlayback = true;
        }
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'contain';
        if (isCrossOriginHttpUrl(layer.sourceUrl)) {
          video.crossOrigin = 'anonymous';
        }
        video.loop = layer.loop;
        video.playbackRate = normalizeSpeed(layer.speed);
        video.src = layer.sourceUrl;

        video.addEventListener(
          'loadedmetadata',
          () => {
            const cur = this.layers.find((l) => l.id === layer.id);
            if (cur && Number.isFinite(video.duration)) {
              cur.durationMs = Math.floor(video.duration * 1000);
              this.emit(false);
            }
          },
          { signal }
        );
        video.addEventListener(
          'loadeddata',
          () => {
            if (this.elements.has(layer.id)) {
              this.tryCaptureThumbnail(layer.path, video);
              this.emit(false);
            }
          },
          { signal }
        );
        video.addEventListener(
          'error',
          () => {
            if (!this.elements.has(layer.id)) return;
            this.totalErrors += 1;
            this.stopLayer(layer.id);
          },
          { signal }
        );

        this.hostContainer?.appendChild(video);
        this.elements.set(layer.id, video);
        this.applyMediaProps(layer);
      } else if (layer.mediaType === 'audio') {
        const audio = document.createElement('audio');
        audio.preload = 'metadata';
        audio.autoplay = false;
        if (
          isCrossOriginHttpUrl(layer.sourceUrl) ||
          isTauriAssetProtocolUrl(layer.sourceUrl)
        ) {
          audio.crossOrigin = 'anonymous';
        }
        audio.loop = layer.loop;
        audio.playbackRate = normalizeSpeed(layer.speed);
        audio.src = layer.sourceUrl;

        audio.addEventListener(
          'loadedmetadata',
          () => {
            const cur = this.layers.find((l) => l.id === layer.id);
            if (cur && Number.isFinite(audio.duration)) {
              cur.durationMs = Math.floor(audio.duration * 1000);
              this.emit(false);
            }
          },
          { signal }
        );
        audio.addEventListener(
          'error',
          () => {
            if (!this.elements.has(layer.id)) return;
            this.totalErrors += 1;
            this.stopLayer(layer.id);
          },
          { signal }
        );

        this.hostContainer?.appendChild(audio);
        this.elements.set(layer.id, audio);
        this.applyMediaProps(layer);
      } else if (layer.mediaType === 'image') {
        const img = document.createElement('img');
        img.decoding = 'async';
        if (isCrossOriginHttpUrl(layer.sourceUrl)) {
          img.crossOrigin = 'anonymous';
        }
        img.alt = layer.name;
        img.addEventListener(
          'load',
          () => {
            if (this.elements.has(layer.id)) {
              this.imageCache.invalidate(layer.id);
              this.tryCaptureThumbnail(layer.path, img);
              this.emit(false);
            }
          },
          { signal }
        );
        img.addEventListener(
          'error',
          () => {
            if (!this.elements.has(layer.id)) return;
            this.totalErrors += 1;
            this.stopLayer(layer.id);
          },
          { signal }
        );
        img.src = layer.sourceUrl;
        this.hostContainer?.appendChild(img);
        this.elements.set(layer.id, img);
      }
    }

    this.emit();
    return capped.map((l) => ({ ...l }));
  }

  public updateLayer(
    layerId: string,
    patch: Partial<
      Pick<
        LayerState,
        | 'enabled'
        | 'opacity'
        | 'volume'
        | 'mute'
        | 'loop'
        | 'name'
        | 'blendMode'
        | 'speed'
        | 'inPointSec'
        | 'outPointSec'
        | 'effects'
        | 'audioMod'
        | 'textConfig'
        | 'visualizerConfig'
      >
    >
  ): void {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer) return;
    if (patch.enabled !== undefined) layer.enabled = patch.enabled;
    if (patch.opacity !== undefined) layer.opacity = clamp(patch.opacity, 0, 100);
    if (patch.volume !== undefined) layer.volume = clamp(patch.volume, 0, 100);
    if (patch.mute !== undefined) layer.mute = patch.mute;
    if (patch.loop !== undefined) layer.loop = patch.loop;
    if (patch.name !== undefined) layer.name = patch.name;
    if (patch.blendMode !== undefined) layer.blendMode = normalizeBlendMode(patch.blendMode);
    if (patch.speed !== undefined) layer.speed = normalizeSpeed(patch.speed);
    if ('inPointSec' in patch) layer.inPointSec = patch.inPointSec;
    if ('outPointSec' in patch) layer.outPointSec = patch.outPointSec;
    if (patch.effects !== undefined) {
      layer.effects = normalizeLayerEffects(patch.effects);
    }
    if ('audioMod' in patch) {
      layer.audioMod = patch.audioMod ? normalizeAudioMod(patch.audioMod) : undefined;
    }
    if (patch.textConfig !== undefined) {
      layer.textConfig = normalizeTextConfig(patch.textConfig);
    }
    if (patch.visualizerConfig !== undefined) {
      layer.visualizerConfig = normalizeVisualizerConfig(patch.visualizerConfig);
      this.audioAnalyser.setSmoothing(layerId, layer.visualizerConfig.smoothing);
    }
    this.applyMediaProps(layer);
    this.emit();
  }

  public moveLayerOrder(layerId: string, direction: 'up' | 'down'): void {
    const ordered = this.getOrderedLayers();
    const idx = ordered.findIndex((l) => l.id === layerId);
    if (idx < 0) return;
    const swapIdx = direction === 'up' ? idx + 1 : idx - 1;
    if (swapIdx < 0 || swapIdx >= ordered.length) return;
    const a = ordered[idx];
    const b = ordered[swapIdx];
    const tmp = a.zIndex;
    a.zIndex = b.zIndex;
    b.zIndex = tmp;
    this.emit();
  }

  public togglePlayPause(layerId: string): void {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || (layer.mediaType !== 'video' && layer.mediaType !== 'audio')) return;
    if (layer.mediaType === 'audio' && layer.visualizerConfig?.source === 'mic') return;
    const el = this.elements.get(layerId);
    if (el && typeof HTMLMediaElement !== 'undefined' && el instanceof HTMLMediaElement) {
      if (el.paused || el.ended || layer.ended) {
        if (el.ended || layer.ended) {
          const restartSec =
            typeof layer.inPointSec === 'number' && layer.inPointSec > 0 ? layer.inPointSec : 0;
          try {
            el.currentTime = restartSec;
          } catch {
            // Ignore seek errors before metadata is ready
          }
          layer.positionMs = Math.floor(restartSec * 1000);
          layer.ended = false;
        }
        if (this.blackout) {
          if (this.heldPlayingLayerIds.includes(layerId)) {
            this.heldPlayingLayerIds = this.heldPlayingLayerIds.filter((id) => id !== layerId);
          } else {
            this.heldPlayingLayerIds.push(layerId);
          }
          layer.playing = false;
        } else {
          el.play?.()?.catch?.(() => {});
          layer.playing = true;
        }
      } else {
        el.pause?.();
        layer.playing = false;
      }
    } else {
      if (layer.ended) {
        const restartSec =
          typeof layer.inPointSec === 'number' && layer.inPointSec > 0 ? layer.inPointSec : 0;
        layer.positionMs = Math.floor(restartSec * 1000);
        layer.ended = false;
        if (this.blackout) {
          if (!this.heldPlayingLayerIds.includes(layerId)) {
            this.heldPlayingLayerIds.push(layerId);
          }
          layer.playing = false;
        } else {
          layer.playing = true;
        }
      } else if (this.blackout && !layer.playing) {
        if (this.heldPlayingLayerIds.includes(layerId)) {
          this.heldPlayingLayerIds = this.heldPlayingLayerIds.filter((id) => id !== layerId);
        } else {
          this.heldPlayingLayerIds.push(layerId);
        }
      } else {
        layer.playing = !layer.playing;
      }
    }
    this.emit();
  }

  public seek(layerId: string, positionMs: number): void {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || (layer.mediaType !== 'video' && layer.mediaType !== 'audio')) return;
    if (layer.mediaType === 'audio' && layer.visualizerConfig?.source === 'mic') return;
    const safePos = Number.isFinite(positionMs) ? positionMs : 0;
    const clampedMs = Math.max(0, layer.durationMs > 0 ? Math.min(safePos, layer.durationMs) : safePos);
    const el = this.elements.get(layerId);
    if (el && typeof HTMLMediaElement !== 'undefined' && el instanceof HTMLMediaElement) {
      try {
        el.currentTime = clampedMs / 1000;
      } catch {
        // Ignore seek errors before metadata is loaded
      }
    }
    layer.positionMs = clampedMs;
    this.videoProgress.delete(layerId);
    this.layerSeekSeq.set(layerId, (this.layerSeekSeq.get(layerId) ?? 0) + 1);
    if (layer.durationMs <= 0 || clampedMs < layer.durationMs - 50) {
      layer.ended = false;
    }
    this.emit();
  }

  public getLayerSeekSeq(layerId: string): number {
    return this.layerSeekSeq.get(layerId) ?? 0;
  }

  public pauseAll(shouldEmit = true): string[] {
    const pausedIds: string[] = [];
    for (const layer of this.layers) {
      if (layer.mediaType !== 'video' && layer.mediaType !== 'audio') continue;
      if (layer.mediaType === 'audio' && layer.visualizerConfig?.source === 'mic') continue;
      const el = this.elements.get(layer.id);
      if (el && typeof HTMLMediaElement !== 'undefined' && el instanceof HTMLMediaElement) {
        if (!el.paused || layer.playing) {
          el.pause?.();
          layer.playing = false;
          pausedIds.push(layer.id);
        }
      } else if (layer.playing) {
        layer.playing = false;
        pausedIds.push(layer.id);
      }
    }
    if (shouldEmit) this.emit();
    return pausedIds;
  }

  public resumeByIds(ids: string[]): void {
    for (const id of ids) {
      const layer = this.layers.find((l) => l.id === id);
      if (!layer || (layer.mediaType !== 'video' && layer.mediaType !== 'audio')) continue;
      if (layer.mediaType === 'audio' && layer.visualizerConfig?.source === 'mic') continue;
      if (this.blackout) {
        if (!layer.ended && !this.heldPlayingLayerIds.includes(id)) {
          this.heldPlayingLayerIds.push(id);
        }
        continue;
      }
      const el = this.elements.get(id);
      if (el && typeof HTMLMediaElement !== 'undefined' && el instanceof HTMLMediaElement) {
        el.play?.()?.catch?.(() => {});
      }
      layer.playing = true;
    }
    this.emit();
  }

  public resumeAll(): void {
    this.resumeByIds(this.layers.filter((l) => !l.ended).map((l) => l.id));
  }

  private stopLayerInternal(layerId: string): void {
    this.cancelFade(layerId);
    this.audioAnalyser.detach(layerId);
    const controller = this.abortControllers.get(layerId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(layerId);
    }
    const stream = this.cameraStreams.get(layerId);
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      this.cameraStreams.delete(layerId);
    }
    const el = this.elements.get(layerId);
    if (el) {
      this.elements.delete(layerId);
      if (typeof HTMLMediaElement !== 'undefined' && el instanceof HTMLMediaElement) {
        el.pause();
        if (typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement) {
          el.srcObject = null;
        }
        el.removeAttribute('src');
        el.load();
      } else if (typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement) {
        el.removeAttribute('src');
      }
      el.remove();
    }
    this.videoProgress.delete(layerId);
    this.reloadingLayerIds.delete(layerId);
    this.heldPlayingLayerIds = this.heldPlayingLayerIds.filter((id) => id !== layerId);
    this.layerSeekSeq.delete(layerId);
    this.filterCache.delete(layerId);
    this.imageCache.invalidate(layerId);
    this.vizRevision.delete(layerId);
    this.lastVizSampleSig.delete(layerId);
    this.layers = this.layers.filter((l) => l.id !== layerId);
  }

  public stopLayer(layerId: string): void {
    this.stopLayerInternal(layerId);
    this.emit();
  }

  public stopByClipId(clipId: string): void {
    const ids = this.layers.filter((l) => l.clipId === clipId).map((l) => l.id);
    if (ids.length === 0) return;
    ids.forEach((id) => this.stopLayerInternal(id));
    this.emit();
  }

  public stopAll(): void {
    for (const l of [...this.layers]) {
      this.stopLayerInternal(l.id);
    }
    this.heldPlayingLayerIds = [];
    this.emit();
  }

  public emergencyStop(): void {
    this.stopAll();
    this.blackout = true;
    this.emit();
  }

  private buildTextCacheKey(cfg?: TextLayerConfig): string {
    if (!cfg) return 'default';
    return `${cfg.text}\x1f${cfg.fontSize}\x1f${cfg.color}\x1f${cfg.bgColor}\x1f${cfg.bgOpacity}\x1f${cfg.align}\x1f${cfg.position}\x1f${cfg.offsetX ?? 0}\x1f${cfg.offsetY ?? 0}`;
  }

  private sampleAudioViz(layer: LayerState): {
    bins: ArrayLike<number>;
    wave: ArrayLike<number>;
    bass: number;
    mid: number;
    high: number;
  } | null {
    const cfg = normalizeVisualizerConfig(layer.visualizerConfig);
    if (cfg.source === 'mic') {
      return this.micVisualizerFrame;
    }
    // Use native WASAPI FFT frames when the backend is driving playback (WebView2 <audio> is muted).
    const extFrame = this.externalVisualizerFrames.get(layer.id);
    if (extFrame) {
      return extFrame;
    }
    const sample = this.audioAnalyser.sample(layer.id, cfg.smoothing);
    if (layer.playing) {
      this.throttledVisualizerSync();
    }
    if (!sample) return null;
    return {
      bins: sample.bins,
      wave: sample.waveform,
      bass: sample.bass,
      mid: sample.mid,
      high: sample.high,
    };
  }

  /**
   * Returns true when WebGL GPU compositing should be preferred (2+ visible layers).
   */
  public shouldUseWebGL(width: number, height: number, fitMode?: FitMode): boolean {
    if (this.blackout || this.layers.length < 2) return false;
    const fit = fitMode ?? this.fitMode;
    const { visible } = computeVisibleLayers(this.getOrderedLayers(), width, height, fit, {
      masterOpacity: this.masterOpacity,
      transitionType: this.transitionType,
      getMediaDimensions: (id) => this.getMediaDimensions(id),
    });
    return visible.length >= 2;
  }

  /**
   * Composites visible layers via the GPU WebGLCompositor.
   * Returns `true` when rendered cleanly on GPU, or `false` so the caller can fall back
   * immediately to `renderToCanvas` (Canvas2D).
   */
  public renderWithWebGL(
    compositor: WebGLCompositor,
    cw: number,
    ch: number,
    options?: Partial<CompositorOptions>
  ): boolean {
    if (!compositor.isAvailable()) return false;
    const start = typeof performance !== 'undefined' ? performance.now() : 0;
    const fit = options?.fitMode ?? this.fitMode;

    if (this.blackout || this.layers.length === 0) {
      if (this.layers.length === 0) {
        this.overlayCache.clear();
        this.lastVizSampleSig.clear();
        this.vizRevision.clear();
      }
      const ok = compositor.render([], cw, ch, fit, this.flashActive);
      if (ok) {
        this.recordRenderMetrics(
          'webgl',
          0,
          0,
          typeof performance !== 'undefined' ? performance.now() - start : 0
        );
      }
      return ok;
    }

    const { visible, culledCount } = computeVisibleLayers(
      this.getOrderedLayers(),
      cw,
      ch,
      fit,
      {
        masterOpacity: this.masterOpacity,
        transitionType: this.transitionType,
        getMediaDimensions: (id) => this.getMediaDimensions(id),
      }
    );

    const masterOp = clamp(this.masterOpacity, 0, 100) / 100;
    const pulse = this.audioPulse;
    const items: WebGLLayerDrawItem[] = [];
    const activeOverlayIds = new Set<string>();
    const maxBlurPx = this.performanceProfile.maxBlurPx;
    const sharedModFrame = this.resolveModSignalFrame(visible);

    for (const layer of visible) {
      const rawFade = clamp(layer.fadeFactor, 0, 1);
      const effectiveFade =
        this.transitionType === 'dip-to-black'
          ? rawFade < 0.5
            ? 0
            : (rawFade - 0.5) * 2
          : rawFade;
      const baseAlpha = clamp((clamp(layer.opacity, 0, 100) / 100) * masterOp * effectiveFade, 0, 1);
      if (baseAlpha <= 0.001) continue;
      const { alpha, effects: effectiveEffects } = this.resolveLayerAudioMod(
        layer,
        baseAlpha,
        sharedModFrame
      );
      if (alpha <= 0.001) continue;

      const wipeCutoff =
        this.transitionType === 'wipe' && rawFade < 0.999 && !layer.fadingOut ? rawFade : 1.0;
      const blendMode: BlendMode =
        this.transitionType === 'additive' && rawFade < 0.999 ? 'add' : layer.blendMode;

      if (layer.mediaType === 'text') {
        const key = this.buildTextCacheKey(layer.textConfig);
        const overlay = this.overlayCache.getOrRender(layer.id, key, cw, ch, (c, w, h) => {
          drawTextOverlay(c, w, h, layer.textConfig);
        });
        if (!overlay) continue;
        activeOverlayIds.add(layer.id);
        items.push({
          id: layer.id,
          source: overlay.canvas,
          sourceKey: `text:${layer.id}`,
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

      if (layer.mediaType === 'audio') {
        const cfg = normalizeVisualizerConfig(layer.visualizerConfig);
        const vizData = this.sampleAudioViz(layer);
        const sig = computeVisualizerFrameSignature(cfg, vizData);
        const prevSig = this.lastVizSampleSig.get(layer.id);
        const rev = (this.vizRevision.get(layer.id) ?? 0) + (prevSig === sig ? 0 : 1);
        this.lastVizSampleSig.set(layer.id, sig);
        this.vizRevision.set(layer.id, rev);
        const overlay = this.overlayCache.getOrRender(layer.id, `${sig}|${rev}`, cw, ch, (c, w, h) => {
          drawAudioVisualizer(c, w, h, cfg, vizData);
        });
        if (!overlay) continue;
        activeOverlayIds.add(layer.id);
        items.push({
          id: layer.id,
          source: overlay.canvas,
          sourceKey: `viz:${layer.id}`,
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

      const el = this.elements.get(layer.id);
      if (!el) continue;

      if (typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement) {
        if (el.readyState < 2 || el.videoWidth === 0 || el.videoHeight === 0) continue;
        items.push({
          id: layer.id,
          source: el,
          sourceKey: layer.sourceUrl || layer.id,
          mediaWidth: el.videoWidth,
          mediaHeight: el.videoHeight,
          // Always upload on live camera streams (no advancing currentTime) or when video time changes.
          frameToken:
            layer.mediaType === 'camera'
              ? (typeof performance !== 'undefined' ? performance.now() : Date.now())
              : el.currentTime,
          opacity: alpha,
          blendMode,
          effects: effectiveEffects,
          wipeCutoff,
          audioPulse: pulse,
          maxBlurPx,
        });
      } else if (typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement) {
        if (!el.complete || el.naturalWidth === 0 || el.naturalHeight === 0) continue;
        items.push({
          id: layer.id,
          source: el,
          sourceKey: layer.sourceUrl || layer.id,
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

    this.overlayCache.prune(activeOverlayIds);

    const ok = compositor.render(items, cw, ch, fit, this.flashActive);
    if (ok) {
      this.recordRenderMetrics(
        'webgl',
        visible.length,
        culledCount,
        typeof performance !== 'undefined' ? performance.now() - start : 0
      );
    }
    return ok;
  }

  /**
   * Composites visible (occlusion-culled) layers in real time onto a Canvas2D target.
   * Serves as the reliable fallback when WebGL is unavailable or single-layer mode is active.
   */
  public renderToCanvas(canvas: HTMLCanvasElement, options?: Partial<CompositorOptions>): void {
    let ctx = this.canvasCtxCache.get(canvas);
    if (ctx === undefined) {
      ctx = canvas.getContext('2d', { alpha: false });
      this.canvasCtxCache.set(canvas, ctx);
    }
    if (!ctx) return;

    const start = typeof performance !== 'undefined' ? performance.now() : 0;
    const cw = canvas.width;
    const ch = canvas.height;
    const fit = options?.fitMode ?? this.fitMode;

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = this.performanceProfile.smoothingQuality;
    }
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, cw, ch);

    if (this.blackout || this.layers.length === 0) {
      if (this.layers.length === 0) {
        this.overlayCache.clear();
        this.lastVizSampleSig.clear();
        this.vizRevision.clear();
      }
      this.recordRenderMetrics(
        'canvas2d',
        0,
        0,
        typeof performance !== 'undefined' ? performance.now() - start : 0
      );
      return;
    }

    const { visible, culledCount } = computeVisibleLayers(
      this.getOrderedLayers(),
      cw,
      ch,
      fit,
      {
        masterOpacity: this.masterOpacity,
        transitionType: this.transitionType,
        getMediaDimensions: (id) => this.getMediaDimensions(id),
      }
    );

    const masterOp = clamp(this.masterOpacity, 0, 100) / 100;
    const pulse = this.audioPulse;
    const supportsFilter = 'filter' in ctx;
    const maxBlurPx = this.performanceProfile.maxBlurPx;
    const activeOverlayIds = new Set<string>();
    const sharedModFrame = this.resolveModSignalFrame(visible);

    for (const layer of visible) {
      const rawFade = clamp(layer.fadeFactor, 0, 1);
      const effectiveFade =
        this.transitionType === 'dip-to-black'
          ? rawFade < 0.5
            ? 0
            : (rawFade - 0.5) * 2
          : rawFade;
      const baseAlpha = (clamp(layer.opacity, 0, 100) / 100) * masterOp * effectiveFade;
      if (baseAlpha <= 0.001) continue;
      const { alpha, effects: effectiveEffects } = this.resolveLayerAudioMod(
        layer,
        baseAlpha,
        sharedModFrame
      );
      if (alpha <= 0.001) continue;

      if (layer.mediaType === 'text') {
        const clampedAlpha = clamp(alpha, 0, 1);
        const needsWipeClip = this.transitionType === 'wipe' && rawFade < 0.999 && !layer.fadingOut;
        const compositeOp =
          this.transitionType === 'additive' && rawFade < 0.999
            ? 'lighter'
            : blendModeToCompositeOp(layer.blendMode);
        const cachedText = this.overlayCache.getOrRender(
          layer.id,
          this.buildTextCacheKey(layer.textConfig),
          cw,
          ch,
          (c, w, h) => drawTextOverlay(c, w, h, layer.textConfig)
        );
        if (cachedText) {
          activeOverlayIds.add(layer.id);
        }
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
          else drawTextOverlay(ctx, cw, ch, layer.textConfig);
          ctx.restore();
        } else if (cachedText) {
          ctx.drawImage(cachedText.canvas, 0, 0, cw, ch);
        } else {
          drawTextOverlay(ctx, cw, ch, layer.textConfig);
        }
        continue;
      }

      if (layer.mediaType === 'audio') {
        activeOverlayIds.add(layer.id);
        const cfg = normalizeVisualizerConfig(layer.visualizerConfig);
        const vizData = this.sampleAudioViz(layer);
        const clampedAlpha = clamp(alpha, 0, 1);
        const needsWipeClip = this.transitionType === 'wipe' && rawFade < 0.999 && !layer.fadingOut;
        const compositeOp =
          this.transitionType === 'additive' && rawFade < 0.999
            ? 'lighter'
            : blendModeToCompositeOp(layer.blendMode);
        const needsState = needsWipeClip || compositeOp !== 'source-over' || clampedAlpha < 0.999;
        if (needsState) ctx.save();
        if (needsWipeClip) {
          ctx.beginPath();
          ctx.rect(0, 0, cw * rawFade, ch);
          ctx.clip();
        }
        if (compositeOp !== 'source-over') ctx.globalCompositeOperation = compositeOp;
        if (clampedAlpha < 0.999) ctx.globalAlpha = clampedAlpha;
        drawAudioVisualizer(ctx, cw, ch, cfg, vizData);
        if (needsState) ctx.restore();
        continue;
      }

      const el = this.elements.get(layer.id);
      if (!el) continue;

      let drawSource: CanvasImageSource;
      let mediaW = 0;
      let mediaH = 0;
      if (typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement) {
        if (el.readyState < 2 || el.videoWidth === 0) continue;
        drawSource = el;
        mediaW = el.videoWidth;
        mediaH = el.videoHeight;
      } else if (typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement) {
        if (!el.complete || el.naturalWidth === 0) continue;
        mediaW = el.naturalWidth;
        mediaH = el.naturalHeight;
        drawSource = this.imageCache.getDrawSource(layer.id, layer.sourceUrl, el, cw, ch, fit);
      } else {
        continue;
      }

      const needsWipeClip = this.transitionType === 'wipe' && rawFade < 0.999 && !layer.fadingOut;
      const compositeOp =
        this.transitionType === 'additive' && rawFade < 0.999
          ? 'lighter'
          : blendModeToCompositeOp(layer.blendMode);
      const fxSource = effectiveEffects;
      const needsFilter = supportsFilter && (pulse > 0.01 || hasActiveEffects(fxSource));
      let filterStr = 'none';
      if (needsFilter) {
        const fx = fxSource;
        const fKey = `${fx?.brightness ?? 100}|${fx?.contrast ?? 100}|${fx?.saturation ?? 100}|${fx?.hue ?? 0}|${fx?.hueShiftDeg ?? 0}|${fx?.blur ?? 0}|${fx?.invert ? 1 : 0}|${Math.round(pulse * 100)}|${maxBlurPx}`;
        const cached = this.filterCache.get(layer.id);
        if (cached && cached.key === fKey) {
          filterStr = cached.value;
        } else {
          filterStr = buildCanvasFilter(fxSource, pulse, maxBlurPx);
          this.filterCache.set(layer.id, { key: fKey, value: filterStr });
        }
      } else {
        this.filterCache.delete(layer.id);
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
        fit === 'cover'
          ? Math.max(cw / mediaW, ch / mediaH)
          : Math.min(cw / mediaW, ch / mediaH);
      const scale = baseScale * (pulse > 0.01 ? 1 + pulse * 0.045 : 1);
      const drawW = mediaW * scale;
      const drawH = mediaH * scale;
      const dx = (cw - drawW) / 2;
      const dy = (ch - drawH) / 2;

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
          ctx.drawImage(drawSource, -drawW / 2, -drawH / 2, drawW, drawH);
          if (applyFilter) {
            ctx.filter = 'none';
          }
          if (hasVignette && typeof ctx.createRadialGradient === 'function') {
            const outerR = Math.hypot(drawW, drawH) * 0.5;
            const grad = ctx.createRadialGradient(0, 0, outerR * 0.28, 0, 0, outerR);
            grad.addColorStop(0, 'rgba(0,0,0,0)');
            grad.addColorStop(1, `rgba(0,0,0,${vignette.toFixed(3)})`);
            ctx.fillStyle = grad;
            ctx.fillRect(-drawW / 2, -drawH / 2, drawW, drawH);
          }
        } else {
          ctx.drawImage(drawSource, dx, dy, drawW, drawH);
          if (applyFilter) {
            ctx.filter = 'none';
          }
          if (hasVignette && typeof ctx.createRadialGradient === 'function') {
            const cx = cw * 0.5;
            const cy = ch * 0.5;
            const outerR = Math.hypot(drawW, drawH) * 0.5;
            const grad = ctx.createRadialGradient(cx, cy, outerR * 0.28, cx, cy, outerR);
            grad.addColorStop(0, 'rgba(0,0,0,0)');
            grad.addColorStop(1, `rgba(0,0,0,${vignette.toFixed(3)})`);
            ctx.fillStyle = grad;
            ctx.fillRect(dx, dy, drawW, drawH);
          }
        }
        ctx.restore();
      } else {
        ctx.drawImage(drawSource, dx, dy, drawW, drawH);
      }
    }

    this.overlayCache.prune(activeOverlayIds);

    if (this.flashActive) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
    }

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    this.recordRenderMetrics(
      'canvas2d',
      visible.length,
      culledCount,
      typeof performance !== 'undefined' ? performance.now() - start : 0
    );
  }

  private resolveModSignalFrame(visible: ReadonlyArray<LayerState>): AudioModSignalFrame | null {
    const needsMod = visible.some((l) => hasActiveAudioMod(l.audioMod));
    if (!needsMod) return null;
    return this.getAudioModSignalFrame();
  }

  private resolveLayerAudioMod(
    layer: LayerState,
    baseAlpha: number,
    frame: AudioModSignalFrame | null
  ): { alpha: number; effects: LayerEffects | undefined } {
    if (!frame || !hasActiveAudioMod(layer.audioMod)) {
      return { alpha: baseAlpha, effects: layer.effects };
    }
    const baseFx = layer.effects ?? DEFAULT_LAYER_EFFECTS;
    const modulated = computeAudioModulatedParams(
      {
        opacity: baseAlpha * 100,
        scaleX: baseFx.scaleX ?? 1,
        scaleY: baseFx.scaleY ?? 1,
        rotationDeg: baseFx.rotationDeg ?? 0,
        hueShiftDeg: baseFx.hueShiftDeg ?? 0,
        rgbSplit: baseFx.rgbSplit ?? 0,
      },
      layer.audioMod,
      frame
    );
    return {
      alpha: clamp(modulated.opacity / 100, 0, 1),
      effects: {
        ...baseFx,
        scaleX: modulated.scaleX,
        scaleY: modulated.scaleY,
        rotationDeg: modulated.rotationDeg,
        hueShiftDeg: modulated.hueShiftDeg,
        rgbSplit: modulated.rgbSplit,
      },
    };
  }

  public dispose(): void {
    this.stopClock();
    this.stopAll();
    this.micVisualizerFrame = null;
    this.capturedThumbPaths.clear();
    this.onErrorCb = undefined;
    this.onThumbnailCb = undefined;
    this.videoProgress.clear();
    this.reloadingLayerIds.clear();
    this.nativeAudioSuppressedLayerId = null;
    this.externalVisualizerFrames.clear();
    this.layerSeekSeq.clear();
    this.vizRevision.clear();
    this.lastVizSampleSig.clear();
    this.overlayCache.clear();
    this.audioAnalyser.dispose();
    this.imageCache.clear();
    this.filterCache.clear();
    this.listeners.clear();
  }
}

export type { BlendMode };

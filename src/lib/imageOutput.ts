import type { AudioModConfig, FitMode, LayerEffects, SceneSyncMessage, TextLayerConfig } from '../types';
import {
  hasActiveAudioMod,
  hasActiveEffects,
  hasActiveTransform,
  type AudioModSignalFrame,
} from './media';
import { isIdentityOutputMapping } from './outputMapping';

/**
 * Returns the layer ID when the scene consists of a single clean video OR image
 * layer that can bypass Canvas2D completely and render directly on a GPU-composited
 * HTML element (`<video>` or `<img>`) with zero per-frame redraw/scaling overhead.
 */
export function getDirectMediaLayerId(snapshot: SceneSyncMessage): string | null {
  if (
    snapshot.blackout ||
    snapshot.flashActive ||
    (snapshot.audioPulse ?? 0) > 0.01 ||
    !isIdentityOutputMapping(snapshot.outputMapping)
  ) {
    return null;
  }
  if ((snapshot.masterOpacity ?? 100) < 99.9) {
    return null;
  }
  const visible = (snapshot.layers || []).filter(
    (l) => l.enabled && l.opacity > 0.001 && l.fadeFactor > 0.001
  );
  if (visible.length !== 1) return null;
  const only = visible[0];
  if (
    (only.mediaType !== 'video' && only.mediaType !== 'image') ||
    only.fadingOut ||
    only.fadeFactor < 0.999 ||
    only.opacity < 99.9 ||
    only.blendMode !== 'normal' ||
    hasActiveEffects(only.effects) ||
    hasActiveAudioMod(only.audioMod)
  ) {
    return null;
  }
  return only.id;
}

/**
 * Returns true when an enabled, visibly opaque image layer is present in the scene.
 * Used to fall back cleanly from single-video D3D11 output to WebView2 Output
 * (which renders images via direct `<img>` fast-path or pre-scaled cache).
 */
export function hasVisibleImageLayer(
  layers: ReadonlyArray<{
    enabled: boolean;
    mediaType: string;
    opacity: number;
    fadeFactor: number;
  }>
): boolean {
  return layers.some(
    (l) => l.enabled && l.mediaType === 'image' && l.opacity > 0.001 && l.fadeFactor > 0.001
  );
}

const NATIVE_STATIC_IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp)$/i;
const REMOTE_OR_VIRTUAL_URI_RE = /^(data|blob|https?|asset):/i;

/**
 * Returns true when an image layer points to a local static file supported by
 * the native Rust D3D11 image loader (`png`, `jpg`, `jpeg`, `webp`, `bmp`).
 * Animated `.gif` files and remote/data/blob URLs stay on WebView2 Output.
 */
export function isNativeD3d11StaticImageLayer(layer: {
  mediaType: string;
  path?: string;
}): boolean {
  if (layer.mediaType !== 'image') return false;
  const trimmed = (layer.path ?? '').trim();
  if (!trimmed || REMOTE_OR_VIRTUAL_URI_RE.test(trimmed)) return false;
  return NATIVE_STATIC_IMAGE_EXT_RE.test(trimmed);
}

/**
 * Returns true when an enabled, visible image layer cannot be decoded natively
 * by D3D11 (e.g. animated `.gif`, missing path, or `data:`/`blob:`/`http:` URL)
 * and therefore requires WebView2 Output.
 */
export function hasNonNativeD3d11ImageLayer(
  layers: ReadonlyArray<{
    enabled: boolean;
    mediaType: string;
    opacity: number;
    fadeFactor: number;
    path?: string;
  }>
): boolean {
  return layers.some(
    (l) =>
      l.enabled &&
      l.mediaType === 'image' &&
      l.opacity > 0.001 &&
      l.fadeFactor > 0.001 &&
      !isNativeD3d11StaticImageLayer(l)
  );
}

/**
 * Returns true when an enabled audio / visualizer layer is visible so D3D11
 * single-video output cleanly falls back to WebView2 Canvas2D output.
 */
export function hasVisibleAudioLayer(
  layers: ReadonlyArray<{
    enabled: boolean;
    mediaType: string;
    opacity: number;
    fadeFactor: number;
  }>
): boolean {
  return layers.some(
    (l) => l.enabled && l.mediaType === 'audio' && l.opacity > 0.001 && l.fadeFactor > 0.001
  );
}

/**
 * Returns true when the scene has no active animation source (no playing video,
 * camera, audio visualizer, active fade, flash, or audio pulse).
 */
export function isStaticScene(snapshot: SceneSyncMessage): boolean {
  if (snapshot.blackout) return true;
  if (snapshot.flashActive || (snapshot.audioPulse ?? 0) > 0.01) return false;
  for (const l of snapshot.layers || []) {
    if (!l.enabled) continue;
    if (l.fadingOut || l.fadeFactor < 0.999) return false;
    if (l.mediaType === 'camera') return false;
    if (
      l.mediaType === 'audio' &&
      (l.playing ||
        l.visualizerConfig?.source === 'mic' ||
        Boolean(snapshot.visualizerFrames?.[l.id]))
    ) {
      return false;
    }
    if (l.mediaType === 'video' && l.playing && !l.ended) return false;
    if (l.opacity > 0.001 && hasActiveAudioMod(l.audioMod)) return false;
  }
  return true;
}

export interface CullableLayer {
  id: string;
  mediaType: string;
  sourceUrl?: string;
  name?: string;
  zIndex: number;
  enabled: boolean;
  opacity: number;
  blendMode: string;
  fadeFactor: number;
  fadingOut?: boolean;
  effects?: Partial<LayerEffects>;
  audioMod?: Partial<AudioModConfig>;
}

export interface OcclusionCullOptions {
  masterOpacity?: number;
  transitionType?: 'crossfade' | 'dip-to-black' | 'additive' | 'wipe';
  mediaDimensions?: ReadonlyMap<string, { w: number; h: number }>;
  getMediaDimensions?: (layerId: string) => { w: number; h: number } | null;
}

export interface OcclusionCullResult<T extends CullableLayer> {
  /** Layers to draw in bottom-to-top order (zIndex ascending). */
  visible: T[];
  /** Count of enabled, non-zero-opacity layers skipped because an opaque full-frame layer sits above them. */
  culledCount: number;
  /** Layer ID of the highest guaranteed opaque full-frame occluder, if any. */
  occluderId: string | null;
}

const OPAQUE_IMAGE_EXT_RE = /\.(jpe?g|bmp)(\?.*|#.*)?$/i;
const OPAQUE_IMAGE_DATA_RE = /^data:image\/(jpe?g|bmp)[;,]/i;

/**
 * Returns true only for image formats that cannot carry an alpha channel.
 * Conservative by design: PNG/WebP/GIF or unknown URLs return false so logos
 * and transparent overlays never hide layers underneath.
 */
export function isOpaqueImageSource(sourceUrl?: string, name?: string): boolean {
  const url = (sourceUrl ?? '').trim();
  const label = (name ?? '').trim();
  if (OPAQUE_IMAGE_DATA_RE.test(url)) return true;
  if (OPAQUE_IMAGE_EXT_RE.test(url)) return true;
  if (!url.startsWith('data:') && OPAQUE_IMAGE_EXT_RE.test(label)) return true;
  return false;
}

function getEffectiveFadeFactor(
  rawFade: number,
  transitionType?: 'crossfade' | 'dip-to-black' | 'additive' | 'wipe'
): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(rawFade) ? rawFade : 0));
  if (transitionType === 'dip-to-black') {
    return clamped < 0.5 ? 0 : (clamped - 0.5) * 2;
  }
  return clamped;
}

/**
 * Scans ordered layers from top (highest zIndex) to bottom and stops as soon as
 * a guaranteed opaque, full-frame layer is encountered, skipping every layer
 * hidden beneath it to eliminate wasted decoding, filtering, and compositing.
 *
 * Returns `visible` in bottom-to-top draw order (`zIndex` ascending).
 */
export function computeVisibleLayers<T extends CullableLayer>(
  orderedLayers: ReadonlyArray<T>,
  cw: number,
  ch: number,
  fitMode: FitMode,
  options?: OcclusionCullOptions
): OcclusionCullResult<T> {
  if (!orderedLayers || orderedLayers.length === 0) {
    return { visible: [], culledCount: 0, occluderId: null };
  }
  const masterOpacity = options?.masterOpacity ?? 100;
  const masterOp = Math.max(0, Math.min(100, Number.isFinite(masterOpacity) ? masterOpacity : 100)) / 100;
  if (masterOp <= 0.001) {
    return { visible: [], culledCount: 0, occluderId: null };
  }

  const transitionType = options?.transitionType ?? 'crossfade';
  const sortedTopDown = [...orderedLayers].sort((a, b) => b.zIndex - a.zIndex);
  const visibleTopDown: T[] = [];
  let culledCount = 0;
  let occluderId: string | null = null;
  let occluded = false;

  for (const l of sortedTopDown) {
    if (!l.enabled) continue;
    const rawFade = Math.max(0, Math.min(1, Number.isFinite(l.fadeFactor) ? l.fadeFactor : 0));
    const effectiveFade = getEffectiveFadeFactor(rawFade, transitionType);
    const alpha = (Math.max(0, Math.min(100, Number.isFinite(l.opacity) ? l.opacity : 0)) / 100) * masterOp * effectiveFade;
    if (alpha <= 0.001) continue;

    if (occluded) {
      culledCount += 1;
      continue;
    }

    visibleTopDown.push(l);

    const isOpaqueMedia =
      l.mediaType === 'video' ||
      (l.mediaType === 'image' && isOpaqueImageSource(l.sourceUrl, l.name));
    if (!isOpaqueMedia) continue;

    const hasBlur = (l.effects?.blur ?? 0) > 0.001;
    const isTransformed = hasActiveTransform(l.effects);
    const hasMod = hasActiveAudioMod(l.audioMod);
    const isOpaqueFullBlend =
      l.blendMode === 'normal' &&
      l.opacity >= 99.9 &&
      masterOpacity >= 99.9 &&
      rawFade >= 0.999 &&
      !l.fadingOut &&
      !hasBlur &&
      !isTransformed &&
      !hasMod;
    if (!isOpaqueFullBlend) continue;

    if (cw <= 0 || ch <= 0) continue;

    let coversFullFrame = false;
    if (fitMode === 'cover') {
      coversFullFrame = true;
    } else {
      const dims = options?.getMediaDimensions
        ? options.getMediaDimensions(l.id)
        : options?.mediaDimensions?.get(l.id) ?? null;
      if (dims && dims.w > 0 && dims.h > 0) {
        const scale = Math.min(cw / dims.w, ch / dims.h);
        const dw = dims.w * scale;
        const dh = dims.h * scale;
        coversFullFrame = dw >= cw * 0.995 && dh >= ch * 0.995;
      }
    }

    if (coversFullFrame) {
      occluded = true;
      occluderId = l.id;
    }
  }

  visibleTopDown.reverse();
  return { visible: visibleTopDown, culledCount, occluderId };
}

export interface VideoFrameCallbackTarget {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
}

export interface VsyncRenderSchedulerOptions {
  onRender: () => void;
  minIntervalMs?: number;
  isHidden?: () => boolean;
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (handle: number) => void;
  setTimeout?: (cb: () => void, ms: number) => number;
  clearTimeout?: (handle: number) => void;
  now?: () => number;
}

export interface VsyncRenderScheduler {
  /** Marks the frame dirty and schedules at most one VSync-aligned render. */
  markDirty: () => void;
  /** Updates the minimum interval (ms) between renders (e.g., 1000/30 for 30 FPS cap). */
  setMinIntervalMs: (ms: number) => void;
  /** Arms coalesced requestVideoFrameCallback listeners on active video layers. */
  attachVideos: (videos: ReadonlyArray<VideoFrameCallbackTarget>) => void;
  /** Cancels any pending rAF, throttle timer, and video frame callbacks. */
  cancel: () => void;
  /** True when a rAF or throttle timer is currently queued. */
  isPending: () => boolean;
  /** Permanently disposes the scheduler. */
  dispose: () => void;
}

/**
 * Single-VSync coalesced render scheduler.
 *
 * When multiple videos decode frames inside the same display interval (e.g. 4–8 videos
 * firing requestVideoFrameCallback within 16.6ms), every callback merely flips `dirty = true`
 * and queues AT MOST one requestAnimationFrame (respecting `minIntervalMs` FPS caps),
 * completely eliminating the multi-video redraw storm.
 */
export function createVsyncRenderScheduler(
  options: VsyncRenderSchedulerOptions
): VsyncRenderScheduler {
  const raf =
    options.requestAnimationFrame ??
    ((cb: () => void) => requestAnimationFrame(cb));
  const cancelRaf =
    options.cancelAnimationFrame ??
    ((h: number) => cancelAnimationFrame(h));
  const setTimer =
    options.setTimeout ??
    ((cb: () => void, ms: number) =>
      typeof window !== 'undefined' ? window.setTimeout(cb, ms) : (setTimeout(cb, ms) as unknown as number));
  const clearTimer =
    options.clearTimeout ??
    ((h: number) => {
      if (typeof window !== 'undefined') window.clearTimeout(h);
      else clearTimeout(h);
    });
  const nowFn =
    options.now ??
    (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const isHidden = options.isHidden ?? (() => false);

  let disposed = false;
  let dirty = false;
  let rafId = 0;
  let timerId: number | null = null;
  let lastRenderAt = -Infinity;
  let minIntervalMs =
    typeof options.minIntervalMs === 'number' && Number.isFinite(options.minIntervalMs) && options.minIntervalMs > 0
      ? options.minIntervalMs
      : 0;
  let watchedVideos: Array<{ target: VideoFrameCallbackTarget; handle: number }> = [];

  const cancelRvfc = () => {
    if (watchedVideos.length === 0) return;
    for (const entry of watchedVideos) {
      entry.target.cancelVideoFrameCallback?.(entry.handle);
    }
    watchedVideos = [];
  };

  const cancelFrame = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    if (rafId !== 0) {
      cancelRaf(rafId);
      rafId = 0;
    }
  };

  const flush = () => {
    rafId = 0;
    if (disposed || isHidden()) return;
    if (!dirty) return;
    dirty = false;
    lastRenderAt = nowFn();
    options.onRender();
  };

  const scheduleRaf = () => {
    if (disposed || isHidden()) return;
    if (rafId !== 0 || timerId !== null) return;

    if (minIntervalMs > 0 && Number.isFinite(lastRenderAt)) {
      const waitMs = minIntervalMs - (nowFn() - lastRenderAt);
      if (waitMs > 4) {
        timerId = setTimer(() => {
          timerId = null;
          if (disposed || isHidden() || !dirty) return;
          if (rafId === 0) {
            rafId = raf(flush);
          }
        }, waitMs);
        return;
      }
    }

    rafId = raf(flush);
  };

  const markDirty = () => {
    if (disposed || isHidden()) return;
    dirty = true;
    scheduleRaf();
  };

  const attachVideos = (videos: ReadonlyArray<VideoFrameCallbackTarget>) => {
    cancelRvfc();
    if (disposed || isHidden() || videos.length === 0) return;

    const supportsAll = videos.every(
      (v) => typeof v.requestVideoFrameCallback === 'function'
    );
    if (!supportsAll) {
      markDirty();
      return;
    }

    const nextEntries: Array<{ target: VideoFrameCallbackTarget; handle: number }> = [];
    for (const target of videos) {
      const handle = target.requestVideoFrameCallback!(() => {
        if (disposed || isHidden()) return;
        // Coalesce into a single VSync render — never call onRender() directly here!
        markDirty();
      });
      nextEntries.push({ target, handle });
    }
    watchedVideos = nextEntries;
  };

  return {
    markDirty,
    setMinIntervalMs: (ms: number) => {
      minIntervalMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
    },
    attachVideos,
    cancel: () => {
      dirty = false;
      cancelFrame();
      cancelRvfc();
    },
    isPending: () => rafId !== 0 || timerId !== null,
    dispose: () => {
      disposed = true;
      dirty = false;
      cancelFrame();
      cancelRvfc();
    },
  };
}

function serializeEffects(fx?: LayerEffects): string {
  if (!fx) return '';
  return [
    Math.round(fx.brightness),
    Math.round(fx.contrast),
    Math.round(fx.saturation),
    Math.round(fx.hue),
    Math.round(fx.blur * 10),
    fx.invert ? 1 : 0,
    fx.mirror ? 1 : 0,
    Math.round((fx.offsetX ?? 0) * 10),
    Math.round((fx.offsetY ?? 0) * 10),
    Math.round((fx.scaleX ?? 1) * 100),
    Math.round((fx.scaleY ?? 1) * 100),
    Math.round((fx.rotationDeg ?? 0) * 10),
    Math.round(fx.hueShiftDeg ?? 0),
    Math.round(fx.vignette ?? 0),
    Math.round(fx.rgbSplit ?? 0),
  ].join(',');
}

function serializeText(cfg?: TextLayerConfig): string {
  if (!cfg) return '';
  return [
    cfg.text,
    cfg.fontSize,
    cfg.color,
    cfg.bgColor,
    cfg.bgOpacity,
    cfg.align,
    cfg.position,
    cfg.offsetX ?? 0,
    cfg.offsetY ?? 0,
  ].join('\x1f');
}

/**
 * Computes a lightweight visual signature for dirty-checking Canvas2D redraws
 * and throttling redundant STATE_SNAPSHOT broadcasts.
 *
 * Intentionally excludes non-visual heartbeat fields (`positionMs`, `seekSeq`,
 * `loop`, `speed`, `name`) so unchanged static scenes never trigger redundant draws.
 */
export function computeSceneVisualSignature(snapshot: SceneSyncMessage): string {
  const pulse = Math.round((snapshot.audioPulse ?? 0) * 100);
  const masterOp = Math.round((snapshot.masterOpacity ?? 100) * 10);
  const header = [
    snapshot.blackout ? 1 : 0,
    snapshot.flashActive ? 1 : 0,
    pulse,
    snapshot.transitionType ?? 'crossfade',
    masterOp,
    snapshot.outputWidth ?? 1920,
    snapshot.outputHeight ?? 1080,
    snapshot.fitMode ?? 'contain',
  ].join('|');

  const visible = (snapshot.layers || [])
    .filter((l) => l.enabled && l.opacity > 0.001 && l.fadeFactor > 0.001)
    .sort((a, b) => a.zIndex - b.zIndex);

  if (visible.length === 0) {
    return `${header}||`;
  }

  const hasVisibleMod = visible.some((l) => hasActiveAudioMod(l.audioMod));
  const vizFirst =
    hasVisibleMod && snapshot.visualizerFrames
      ? Object.values(snapshot.visualizerFrames)[0] ?? null
      : null;
  const modSigFrame: AudioModSignalFrame | null = hasVisibleMod
    ? (snapshot.audioModFrame ?? vizFirst)
    : null;
  const modSigToken = modSigFrame
    ? `|mod:${Math.round((modSigFrame.bass ?? 0) * 50)},${Math.round((modSigFrame.mid ?? 0) * 50)},${Math.round((modSigFrame.high ?? 0) * 50)},${Math.round((modSigFrame.energy ?? 0) * 50)},${Math.round((modSigFrame.beat ?? 0) * 50)}`
    : '';

  const parts = visible.map((l) =>
    [
      l.id,
      l.mediaType,
      l.sourceUrl,
      l.zIndex,
      l.playing ? 1 : 0,
      l.ended ? 1 : 0,
      Math.round(l.opacity * 10),
      l.blendMode,
      Math.round(l.fadeFactor * 1000),
      l.fadingOut ? 1 : 0,
      serializeEffects(l.effects),
      hasActiveAudioMod(l.audioMod)
        ? `${l.audioMod!.source},${l.audioMod!.opacityAmount},${l.audioMod!.scaleAmount},${l.audioMod!.rotationDegAmount},${l.audioMod!.hueShiftDegAmount},${l.audioMod!.rgbSplitAmount}`
        : '',
      l.mediaType === 'text' ? serializeText(l.textConfig) : '',
      l.mediaType === 'audio' && l.visualizerConfig
        ? `${l.visualizerConfig.mode},${l.visualizerConfig.source},${l.visualizerConfig.primaryColor},${l.visualizerConfig.secondaryColor},${l.visualizerConfig.sensitivity},${l.visualizerConfig.thickness},${l.visualizerConfig.glow ? 1 : 0},${l.visualizerConfig.offsetX ?? 0},${l.visualizerConfig.offsetY ?? 0},${l.visualizerConfig.scale ?? 1}`
        : '',
    ].join(':')
  );

  return `${header}${modSigToken}||${parts.join(';')}`;
}

export function computeImageCacheKey(
  layerId: string,
  sourceUrl: string,
  targetW: number,
  targetH: number,
  fitMode: FitMode
): string {
  return `${layerId}\x00${sourceUrl}\x00${Math.round(targetW)}x${Math.round(targetH)}\x00${fitMode}`;
}

/**
 * Computes pre-scaled target dimensions for an image drawn into a canvas of
 * `(targetW, targetH)` under `fitMode`.
 *
 * Returns `null` when the image is already close to or smaller than the drawn
 * size (within 15% tolerance), avoiding unnecessary memory allocation.
 */
export function computePreScaleDimensions(
  naturalW: number,
  naturalH: number,
  targetW: number,
  targetH: number,
  fitMode: FitMode
): { w: number; h: number } | null {
  if (
    !Number.isFinite(naturalW) ||
    !Number.isFinite(naturalH) ||
    !Number.isFinite(targetW) ||
    !Number.isFinite(targetH) ||
    naturalW <= 0 ||
    naturalH <= 0 ||
    targetW <= 0 ||
    targetH <= 0
  ) {
    return null;
  }

  const baseScale =
    fitMode === 'cover'
      ? Math.max(targetW / naturalW, targetH / naturalH)
      : Math.min(targetW / naturalW, targetH / naturalH);

  // Skip pre-scaling if the image isn't meaningfully larger than the drawn area.
  if (baseScale >= 1 / 1.15) {
    return null;
  }

  const w = Math.max(1, Math.round(naturalW * baseScale));
  const h = Math.max(1, Math.round(naturalH * baseScale));
  return { w, h };
}

export type CachedImageSurface = CanvasImageSource & { width: number; height: number };

export type ImageSmoothingQualityLevel = 'low' | 'medium' | 'high';

const DEFAULT_MAX_ENTRIES = 12;
const DEFAULT_MAX_MEMORY_BYTES = 64 * 1024 * 1024;

interface CacheEntry {
  key: string;
  surface: CachedImageSurface;
  kind: 'bitmap' | 'canvas';
  byteSize: number;
  pendingBitmap: boolean;
  disposed: boolean;
}

export interface ImageCacheDeps {
  createCanvas?: (w: number, h: number) => HTMLCanvasElement | null;
  createBitmap?: (
    img: HTMLImageElement,
    options: { resizeWidth: number; resizeHeight: number; resizeQuality: ImageSmoothingQualityLevel }
  ) => Promise<ImageBitmap>;
  onBitmapReady?: (layerId: string) => void;
  maxEntries?: number;
  maxMemoryBytes?: number;
  smoothingQuality?: ImageSmoothingQualityLevel;
}

function estimateRgbaBytes(w: number, h: number): number {
  return Math.max(0, Math.round(w)) * Math.max(0, Math.round(h)) * 4;
}

function defaultCreateCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function disposeEntry(entry: CacheEntry): void {
  if (entry.disposed) return;
  entry.disposed = true;
  if (entry.kind === 'bitmap') {
    const bmp = entry.surface as ImageBitmap;
    if (typeof bmp.close === 'function') {
      try {
        bmp.close();
      } catch {
        // Ignore already-closed bitmap
      }
    }
  } else {
    const c = entry.surface as HTMLCanvasElement;
    if (c && typeof c === 'object' && 'width' in c && 'height' in c) {
      c.width = 0;
      c.height = 0;
    }
  }
}

/**
 * Bounded LRU per-layer cache storing pre-scaled offscreen canvases or `ImageBitmap`
 * surfaces sized to the actual output dimensions, eliminating repeated 4K/8K
 * software downscaling on every Canvas2D composite frame while strictly capping RAM.
 *
 * Guarantees deterministic cleanup (`ImageBitmap.close()` / canvas zero-sizing)
 * whenever a layer's URL, output resolution, or fitMode changes, on LRU eviction,
 * or on removal.
 */
export class PreScaledImageCache {
  private entries = new Map<string, CacheEntry>();
  private generation = new Map<string, number>();
  private totalBytes = 0;
  private maxEntries: number;
  private maxMemoryBytes: number;
  private smoothingQuality: ImageSmoothingQualityLevel;
  private readonly createCanvas: (w: number, h: number) => HTMLCanvasElement | null;
  private readonly createBitmapFn?: (
    img: HTMLImageElement,
    options: { resizeWidth: number; resizeHeight: number; resizeQuality: ImageSmoothingQualityLevel }
  ) => Promise<ImageBitmap>;
  private readonly onBitmapReady?: (layerId: string) => void;

  constructor(deps?: ImageCacheDeps) {
    this.createCanvas = deps?.createCanvas ?? defaultCreateCanvas;
    this.createBitmapFn =
      deps?.createBitmap ??
      (typeof createImageBitmap === 'function'
        ? (img, opts) => createImageBitmap(img, opts)
        : undefined);
    this.onBitmapReady = deps?.onBitmapReady;
    this.maxEntries =
      typeof deps?.maxEntries === 'number' && Number.isFinite(deps.maxEntries) && deps.maxEntries >= 1
        ? Math.floor(deps.maxEntries)
        : DEFAULT_MAX_ENTRIES;
    this.maxMemoryBytes =
      typeof deps?.maxMemoryBytes === 'number' && Number.isFinite(deps.maxMemoryBytes) && deps.maxMemoryBytes > 0
        ? Math.floor(deps.maxMemoryBytes)
        : DEFAULT_MAX_MEMORY_BYTES;
    this.smoothingQuality = deps?.smoothingQuality ?? 'high';
  }

  public get size(): number {
    return this.entries.size;
  }

  public get memoryBytes(): number {
    return this.totalBytes;
  }

  public setOptions(opts: {
    maxEntries?: number;
    maxMemoryBytes?: number;
    smoothingQuality?: ImageSmoothingQualityLevel;
  }): void {
    if (typeof opts.maxEntries === 'number' && Number.isFinite(opts.maxEntries) && opts.maxEntries >= 1) {
      this.maxEntries = Math.floor(opts.maxEntries);
    }
    if (typeof opts.maxMemoryBytes === 'number' && Number.isFinite(opts.maxMemoryBytes) && opts.maxMemoryBytes > 0) {
      this.maxMemoryBytes = Math.floor(opts.maxMemoryBytes);
    }
    if (opts.smoothingQuality) {
      this.smoothingQuality = opts.smoothingQuality;
    }
    this.evictIfNeeded();
  }

  public hasKey(layerId: string, key: string): boolean {
    const entry = this.entries.get(layerId);
    return Boolean(entry && entry.key === key && !entry.disposed);
  }

  private evictIfNeeded(protectedLayerId?: string): void {
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxMemoryBytes) {
      let victimId: string | null = null;
      for (const id of this.entries.keys()) {
        if (id !== protectedLayerId) {
          victimId = id;
          break;
        }
      }
      if (victimId === null) {
        // Only the protected entry remains; only evict if it alone violates a zero-size cap
        break;
      }
      this.invalidate(victimId);
    }
  }

  /**
   * Returns a cached pre-scaled surface for the image if downscaling is needed,
   * or the original `img` when small enough (or when offscreen canvas creation is
   * unavailable in headless environments).
   */
  public getDrawSource(
    layerId: string,
    sourceUrl: string,
    img: HTMLImageElement,
    targetW: number,
    targetH: number,
    fitMode: FitMode
  ): CanvasImageSource {
    const scaled = computePreScaleDimensions(
      img.naturalWidth,
      img.naturalHeight,
      targetW,
      targetH,
      fitMode
    );
    if (!scaled) {
      // Image is already at or below output size; drop any stale pre-scaled entry.
      this.invalidate(layerId);
      return img;
    }

    const key = computeImageCacheKey(layerId, sourceUrl, targetW, targetH, fitMode);
    const existing = this.entries.get(layerId);
    if (existing && existing.key === key && !existing.disposed) {
      // Promote to most-recently-used position in Map insertion order.
      this.entries.delete(layerId);
      this.entries.set(layerId, existing);
      return existing.surface;
    }

    // Replace stale entry for this layer and bump generation to cancel in-flight bitmaps.
    this.invalidate(layerId);
    const gen = (this.generation.get(layerId) ?? 0) + 1;
    this.generation.set(layerId, gen);

    // Build synchronous pre-scaled offscreen canvas immediately so frame 1 is fast & cached.
    const canvas = this.createCanvas(scaled.w, scaled.h);
    if (!canvas) {
      return img;
    }
    const ctx = canvas.getContext?.('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return img;
    }
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = this.smoothingQuality;
    }
    try {
      ctx.drawImage(img, 0, 0, scaled.w, scaled.h);
    } catch {
      canvas.width = 0;
      canvas.height = 0;
      return img;
    }
    const byteSize = estimateRgbaBytes(scaled.w, scaled.h);
    const entry: CacheEntry = {
      key,
      surface: canvas,
      kind: 'canvas',
      byteSize,
      pendingBitmap: false,
      disposed: false,
    };
    this.entries.set(layerId, entry);
    this.totalBytes += byteSize;
    this.evictIfNeeded(layerId);

    // Optionally upgrade to a GPU-friendly resized ImageBitmap in the background.
    if (this.createBitmapFn && img.complete && img.naturalWidth > 0) {
      entry.pendingBitmap = true;
      this.createBitmapFn(img, {
        resizeWidth: scaled.w,
        resizeHeight: scaled.h,
        resizeQuality: this.smoothingQuality,
      })
        .then((bitmap) => {
          const curGen = this.generation.get(layerId);
          const cur = this.entries.get(layerId);
          if (curGen !== gen || !cur || cur.key !== key || cur.disposed) {
            if (typeof bitmap.close === 'function') {
              try {
                bitmap.close();
              } catch {
                // ignore
              }
            }
            return;
          }
          const nextBytes = estimateRgbaBytes(bitmap.width || scaled.w, bitmap.height || scaled.h);
          const upgraded: CacheEntry = {
            key,
            surface: bitmap,
            kind: 'bitmap',
            byteSize: nextBytes,
            pendingBitmap: false,
            disposed: false,
          };
          this.totalBytes = Math.max(0, this.totalBytes - cur.byteSize) + nextBytes;
          this.entries.delete(layerId);
          this.entries.set(layerId, upgraded);
          disposeEntry(cur);
          this.evictIfNeeded(layerId);
          this.onBitmapReady?.(layerId);
        })
        .catch(() => {
          const cur = this.entries.get(layerId);
          if (cur && cur.key === key) {
            cur.pendingBitmap = false;
          }
        });
    }

    return entry.surface;
  }

  public invalidate(layerId: string): void {
    this.generation.set(layerId, (this.generation.get(layerId) ?? 0) + 1);
    const prev = this.entries.get(layerId);
    if (prev) {
      this.entries.delete(layerId);
      this.totalBytes = Math.max(0, this.totalBytes - prev.byteSize);
      disposeEntry(prev);
    }
  }

  public prune(activeLayerIds: ReadonlySet<string>): void {
    for (const id of [...this.entries.keys()]) {
      if (!activeLayerIds.has(id)) {
        this.invalidate(id);
        this.generation.delete(id);
      }
    }
    for (const id of [...this.generation.keys()]) {
      if (!activeLayerIds.has(id)) {
        this.generation.delete(id);
      }
    }
  }

  public clear(): void {
    for (const id of [...this.entries.keys()]) {
      this.invalidate(id);
    }
    this.totalBytes = 0;
    this.generation.clear();
  }
}

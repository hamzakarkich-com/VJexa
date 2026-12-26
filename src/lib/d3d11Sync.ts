import type { BlendMode, LayerState, TransitionType, VisualizerSyncFrame } from '../types';
import {
  computeAudioModulatedParams,
  hasActiveAudioMod,
  normalizeLayerEffects,
  normalizeTextConfig,
  normalizeVisualizerConfig,
  type AudioModSignalFrame,
} from './media';
import type {
  NativeMultiLayerState,
  NativeTextOverlayLayerPayload,
  NativeVisualizerLayerPayload,
} from './tauriBridge';

export interface D3d11EffectsPayload {
  opacity: number;
  brightness: number;
  contrast: number;
  saturation: number;
  invert: boolean;
  mirrorX: boolean;
  blendMode: BlendMode;
  hueShiftRad?: number;
  vignette?: number;
  rgbSplit?: number;
  offsetX?: number;
  offsetY?: number;
  scaleX?: number;
  scaleY?: number;
  rotationRad?: number;
}

export interface D3d11MediaSnapshot {
  path: string;
  playing: boolean;
  loop: boolean;
  speed: number;
  positionMs: number;
  seekSeq: number;
}

export interface D3d11SyncCache {
  blackout: boolean | null;
  fitCover: boolean | null;
  effects: D3d11EffectsPayload | null;
  media: {
    path: string;
    playing: boolean;
    loop: boolean;
    speed: number;
    seekSeq: number;
  } | null;
  lastClockSyncAtMs: number;
  lastSeekAtMs: number;
  sustainedDriftSinceMs: number | null;
}

export interface D3d11SyncPlan {
  nextCache: D3d11SyncCache;
  setBlackout: boolean | null;
  setFitCover: boolean | null;
  setEffects: D3d11EffectsPayload | null;
  openMedia: {
    path: string;
    autoplay: boolean;
    loopEnabled: boolean;
    startMs: number;
    speed: number;
  } | null;
  stopMedia: boolean;
  setLoop: boolean | null;
  setSpeed: number | null;
  setPlaying: boolean | null;
  seekMs: number | null;
  syncClock: {
    positionMs: number;
    playing: boolean;
    speed: number;
  } | null;
}

export const D3D11_CLOCK_SYNC_INTERVAL_MS = 500;
export const D3D11_DRIFT_SEEK_THRESHOLD_MS = 400;
export const D3D11_DRIFT_SEEK_COOLDOWN_MS = 1500;
export const D3D11_DRIFT_SUSTAINED_MS = 600;

export function createD3d11SyncCache(): D3d11SyncCache {
  return {
    blackout: null,
    fitCover: null,
    effects: null,
    media: null,
    lastClockSyncAtMs: 0,
    lastSeekAtMs: 0,
    sustainedDriftSinceMs: null,
  };
}

function approxEqual(a: number, b: number, eps = 0.001): boolean {
  return Math.abs(a - b) <= eps;
}

export function effectsEqual(a: D3d11EffectsPayload | null, b: D3d11EffectsPayload): boolean {
  if (!a) return false;
  return (
    approxEqual(a.opacity, b.opacity) &&
    approxEqual(a.brightness, b.brightness) &&
    approxEqual(a.contrast, b.contrast) &&
    approxEqual(a.saturation, b.saturation) &&
    a.invert === b.invert &&
    a.mirrorX === b.mirrorX &&
    a.blendMode === b.blendMode &&
    approxEqual(a.hueShiftRad ?? 0, b.hueShiftRad ?? 0) &&
    approxEqual(a.vignette ?? 0, b.vignette ?? 0) &&
    approxEqual(a.rgbSplit ?? 0, b.rgbSplit ?? 0) &&
    approxEqual(a.offsetX ?? 0, b.offsetX ?? 0) &&
    approxEqual(a.offsetY ?? 0, b.offsetY ?? 0) &&
    approxEqual(a.scaleX ?? 1, b.scaleX ?? 1) &&
    approxEqual(a.scaleY ?? 1, b.scaleY ?? 1) &&
    approxEqual(a.rotationRad ?? 0, b.rotationRad ?? 0)
  );
}

/**
 * Computes the minimal set of Tauri IPC commands needed to keep the native D3D11
 * output in sync with the master WebView2 playback state.
 *
 * Ensures routine `positionMs` heartbeat ticks do NOT spam blackout, fit, effects,
 * or open/seek IPC calls.
 */
export function planD3d11Sync(
  prev: D3d11SyncCache,
  input: {
    blackout: boolean;
    fitCover: boolean;
    effects: D3d11EffectsPayload;
    topVideo: D3d11MediaSnapshot | null;
  },
  nowMs: number
): D3d11SyncPlan {
  const nextCache: D3d11SyncCache = { ...prev };
  const plan: D3d11SyncPlan = {
    nextCache,
    setBlackout: null,
    setFitCover: null,
    setEffects: null,
    openMedia: null,
    stopMedia: false,
    setLoop: null,
    setSpeed: null,
    setPlaying: null,
    seekMs: null,
    syncClock: null,
  };

  if (prev.blackout !== input.blackout) {
    plan.setBlackout = input.blackout;
    nextCache.blackout = input.blackout;
  }

  if (prev.fitCover !== input.fitCover) {
    plan.setFitCover = input.fitCover;
    nextCache.fitCover = input.fitCover;
  }

  if (!effectsEqual(prev.effects, input.effects)) {
    plan.setEffects = { ...input.effects };
    nextCache.effects = { ...input.effects };
  }

  const video = input.topVideo;
  if (!video) {
    if (prev.media) {
      plan.stopMedia = true;
      nextCache.media = null;
      nextCache.sustainedDriftSinceMs = null;
    }
    return plan;
  }

  const startMs = Math.max(0, Math.round(video.positionMs));
  const prevMedia = prev.media;

  if (!prevMedia || prevMedia.path !== video.path) {
    plan.openMedia = {
      path: video.path,
      autoplay: video.playing,
      loopEnabled: video.loop,
      startMs,
      speed: video.speed,
    };
    nextCache.media = {
      path: video.path,
      playing: video.playing,
      loop: video.loop,
      speed: video.speed,
      seekSeq: video.seekSeq,
    };
    nextCache.lastClockSyncAtMs = nowMs;
    nextCache.lastSeekAtMs = nowMs;
    nextCache.sustainedDriftSinceMs = null;
    return plan;
  }

  if (prevMedia.loop !== video.loop) {
    plan.setLoop = video.loop;
  }

  if (!approxEqual(prevMedia.speed, video.speed)) {
    plan.setSpeed = video.speed;
  }

  if (prevMedia.playing !== video.playing) {
    plan.setPlaying = video.playing;
    plan.syncClock = {
      positionMs: startMs,
      playing: video.playing,
      speed: video.speed,
    };
    nextCache.lastClockSyncAtMs = nowMs;
  }

  // Explicit user seek (tracked by PlaybackEngine.layerSeekSeq) is applied immediately.
  if (prevMedia.seekSeq !== video.seekSeq) {
    plan.seekMs = startMs;
    nextCache.lastSeekAtMs = nowMs;
    nextCache.lastClockSyncAtMs = nowMs;
    nextCache.sustainedDriftSinceMs = null;
  } else if (
    video.playing &&
    nowMs - prev.lastClockSyncAtMs >= D3D11_CLOCK_SYNC_INTERVAL_MS
  ) {
    // Lightweight master-clock sync only (never respawns FFmpeg).
    plan.syncClock = {
      positionMs: startMs,
      playing: video.playing,
      speed: video.speed,
    };
    nextCache.lastClockSyncAtMs = nowMs;
  }

  nextCache.media = {
    path: video.path,
    playing: video.playing,
    loop: video.loop,
    speed: video.speed,
    seekSeq: video.seekSeq,
  };

  return plan;
}

/**
 * Evaluates whether sustained clock drift between master audio and the native
 * decoder warrants a cooldown-guarded recovery seek (never on tiny jitter).
 */
export function evaluateSustainedDriftSeek(
  prev: D3d11SyncCache,
  driftMs: number,
  nowMs: number
): { shouldSeek: boolean; nextSustainedSinceMs: number | null; nextLastSeekAtMs: number } {
  if (!Number.isFinite(driftMs) || Math.abs(driftMs) <= D3D11_DRIFT_SEEK_THRESHOLD_MS) {
    return {
      shouldSeek: false,
      nextSustainedSinceMs: null,
      nextLastSeekAtMs: prev.lastSeekAtMs,
    };
  }
  const since = prev.sustainedDriftSinceMs ?? nowMs;
  const sustained = nowMs - since >= D3D11_DRIFT_SUSTAINED_MS;
  const cooldownReady = nowMs - prev.lastSeekAtMs >= D3D11_DRIFT_SEEK_COOLDOWN_MS;
  if (sustained && cooldownReady) {
    return {
      shouldSeek: true,
      nextSustainedSinceMs: null,
      nextLastSeekAtMs: nowMs,
    };
  }
  return {
    shouldSeek: false,
    nextSustainedSinceMs: since,
    nextLastSeekAtMs: prev.lastSeekAtMs,
  };
}

export type D3d11HealthState = 'healthy' | 'closed-externally' | 'fatal-device-loss';

/**
 * Classifies a native D3D11 renderer status snapshot so the UI cleanly distinguishes
 * a user closing the window externally (Alt+F4 / Task Manager) from a fatal GPU
 * device/swapchain loss that should trigger WebView2 fallback.
 */
export function classifyD3d11HealthStatus(
  status: {
    swapchainActive: boolean;
    outputHwndActive: boolean;
    lastError?: string | null;
  } | null
): D3d11HealthState {
  if (!status) return 'healthy';
  if (!status.swapchainActive && Boolean(status.lastError)) {
    return 'fatal-device-loss';
  }
  if (!status.outputHwndActive && !status.swapchainActive && !status.lastError) {
    return 'closed-externally';
  }
  return 'healthy';
}

/**
 * Strict FIFO async command serializer for native D3D11 / decoder IPC calls.
 * Prevents races such as `set_speed`, `seek`, or `pause` arriving before an
 * in-flight `openMedia` finishes creating the worker. Calling `invalidate()`
 * increments the session epoch so stale queued commands from before a close
 * or fallback are skipped immediately without running.
 */
export class D3d11IpcQueue {
  private tail: Promise<void> = Promise.resolve();
  private epoch = 0;

  public currentEpoch(): number {
    return this.epoch;
  }

  public invalidate(): number {
    this.epoch += 1;
    return this.epoch;
  }

  public enqueue(task: () => Promise<unknown> | void, expectedEpoch = this.epoch): Promise<void> {
    const next = this.tail.then(async () => {
      if (expectedEpoch !== this.epoch) return;
      try {
        await task();
      } catch {
        // Non-fatal individual IPC errors must never break the FIFO chain.
      }
    });
    this.tail = next;
    return next;
  }

  public enqueueForce(task: () => Promise<unknown> | void): Promise<void> {
    const next = this.tail.then(async () => {
      try {
        await task();
      } catch {
        // Keep queue alive even when cleanup IPC rejects.
      }
    });
    this.tail = next;
    return next;
  }
}

export const VISUALIZER_SYNC_INTERVAL_MS = 33;
export const VISUALIZER_SYNC_INTERVAL_LOW_END_MS = 40;

const SILENT_VISUALIZER_FRAME: {
  bins: number[];
  wave: number[];
  bass: number;
  mid: number;
  high: number;
} = {
  bins: [],
  wave: [],
  bass: 0,
  mid: 0,
  high: 0,
};

export function shouldSendVisualizerSync(
  lastSentAtMs: number,
  nowMs: number,
  lowEndTier: boolean
): boolean {
  if (lastSentAtMs <= 0) return true;
  const interval = lowEndTier
    ? VISUALIZER_SYNC_INTERVAL_LOW_END_MS
    : VISUALIZER_SYNC_INTERVAL_MS;
  return nowMs - lastSentAtMs >= interval;
}

/**
 * Maps raw layer `fadeFactor` through the active `transitionType`, matching
 * `PlaybackEngine` (`dip-to-black` dips to 0 below 0.5 then ramps 0→1).
 */
export function computeEffectiveFade(
  rawFade: number,
  transitionType?: TransitionType
): number {
  const clamped = Number.isFinite(rawFade) ? Math.max(0, Math.min(1, rawFade)) : 0;
  if (transitionType === 'dip-to-black') {
    return clamped < 0.5 ? 0 : (clamped - 0.5) * 2;
  }
  return clamped;
}

/**
 * Resolves the effective blend mode for a layer during transitions, matching
 * `PlaybackEngine` (`additive` forces `'add'` while `rawFade < 0.999`).
 */
export function computeEffectiveBlendMode(
  blendMode: BlendMode,
  rawFade: number,
  transitionType?: TransitionType
): BlendMode {
  const clamped = Number.isFinite(rawFade) ? Math.max(0, Math.min(1, rawFade)) : 1;
  if (transitionType === 'additive' && clamped < 0.999) {
    return 'add';
  }
  return blendMode;
}

/**
 * Applies `PlaybackEngine` / `webglCompositor` `audioPulse` bounce:
 * scale × `(1 + pulse * 0.045)` and brightness `+ pulse * 0.35` when `pulse > 0.01`.
 */
export function applyAudioPulseToEffects(
  scaleX: number,
  scaleY: number,
  brightness01: number,
  audioPulse?: number
): { scaleX: number; scaleY: number; brightness01: number } {
  const p = typeof audioPulse === 'number' && Number.isFinite(audioPulse)
    ? Math.max(0, Math.min(1, audioPulse))
    : 0;
  if (p <= 0.01) {
    return { scaleX, scaleY, brightness01 };
  }
  const scaleMul = 1 + p * 0.045;
  return {
    scaleX: scaleX * scaleMul,
    scaleY: scaleY * scaleMul,
    brightness01: Math.max(0, brightness01 + p * 0.35),
  };
}

/**
 * Builds compact `snake_case` visualizer layer payloads matching Rust
 * `NativeVisualizerLayerState` for direct D3D11 instanced rendering.
 * Returns an empty array when blackout is active or no visible audio layers exist.
 */
export function buildNativeVisualizerPayloads(
  layers: ReadonlyArray<
    Pick<LayerState, 'id' | 'mediaType' | 'enabled' | 'zIndex' | 'opacity' | 'fadeFactor' | 'blendMode' | 'visualizerConfig' | 'audioMod'>
  >,
  frames: Record<string, VisualizerSyncFrame> | undefined,
  opts: {
    blackout: boolean;
    masterOpacity: number;
    audioFrame?: AudioModSignalFrame | null;
    transitionType?: TransitionType;
  }
): NativeVisualizerLayerPayload[] {
  if (opts.blackout) return [];
  const masterOp = Number.isFinite(opts.masterOpacity)
    ? Math.max(0, Math.min(100, opts.masterOpacity)) / 100
    : 0;
  if (masterOp <= 0.001) return [];

  let out: NativeVisualizerLayerPayload[] | null = null;
  for (const layer of layers) {
    if (!layer.enabled || layer.mediaType !== 'audio') continue;
    const rawOp = Number.isFinite(layer.opacity) ? Math.max(0, Math.min(100, layer.opacity)) / 100 : 0;
    const rawFade = Number.isFinite(layer.fadeFactor) ? Math.max(0, Math.min(1, layer.fadeFactor)) : 0;
    const effFade = computeEffectiveFade(rawFade, opts.transitionType);
    const baseOpacity = Math.max(0, Math.min(1, rawOp * masterOp * effFade));
    if (baseOpacity <= 0.001) continue;
    const modFrame = opts.audioFrame ?? null;
    const effOpacity =
      modFrame && hasActiveAudioMod(layer.audioMod)
        ? Math.max(
            0,
            Math.min(
              1,
              computeAudioModulatedParams(
                { opacity: baseOpacity * 100, scaleX: 1, scaleY: 1, rotationDeg: 0, hueShiftDeg: 0, rgbSplit: 0 },
                layer.audioMod,
                modFrame
              ).opacity / 100
            )
          )
        : baseOpacity;
    if (effOpacity <= 0.001) continue;

    const cfg = normalizeVisualizerConfig(layer.visualizerConfig);
    const frame = frames?.[layer.id];
    const bins = frame && Array.isArray(frame.bins) ? frame.bins : SILENT_VISUALIZER_FRAME.bins;
    const wave = frame && Array.isArray(frame.wave) ? frame.wave : SILENT_VISUALIZER_FRAME.wave;
    const payload: NativeVisualizerLayerPayload = {
      layer_id: layer.id,
      z_index: layer.zIndex,
      opacity: effOpacity,
      blend_mode: computeEffectiveBlendMode(layer.blendMode, rawFade, opts.transitionType),
      config: {
        mode: cfg.mode,
        primary_color: cfg.primaryColor,
        secondary_color: cfg.secondaryColor,
        sensitivity: cfg.sensitivity,
        smoothing: cfg.smoothing,
        thickness: cfg.thickness,
        glow: cfg.glow,
        offset_x: typeof cfg.offsetX === 'number' && Number.isFinite(cfg.offsetX) ? cfg.offsetX : 0,
        offset_y: typeof cfg.offsetY === 'number' && Number.isFinite(cfg.offsetY) ? cfg.offsetY : 0,
        scale: typeof cfg.scale === 'number' && Number.isFinite(cfg.scale) ? cfg.scale : 1,
      },
      frame: {
        bins,
        wave,
        bass: typeof frame?.bass === 'number' && Number.isFinite(frame.bass) ? frame.bass : 0,
        mid: typeof frame?.mid === 'number' && Number.isFinite(frame.mid) ? frame.mid : 0,
        high: typeof frame?.high === 'number' && Number.isFinite(frame.high) ? frame.high : 0,
      },
    };
    if (!out) out = [];
    out.push(payload);
  }
  if (!out) return [];
  out.sort((a, b) => a.z_index - b.z_index || a.layer_id.localeCompare(b.layer_id));
  return out;
}

/**
 * Returns true when the native D3D11 compositor must use its 3-cursor multi-layer
 * path (rather than the single-video fast path) to keep videos, images, audio
 * visualizers, and text overlays in exact `zIndex` order.
 */
export function shouldUseNativeMultiLayer(
  activeVideoLayers: ReadonlyArray<Pick<LayerState, 'zIndex'>>,
  activeNativeImageLayers: ReadonlyArray<unknown>,
  allLayers: ReadonlyArray<
    Pick<LayerState, 'enabled' | 'mediaType' | 'opacity' | 'fadeFactor' | 'zIndex' | 'textConfig'>
  >
): boolean {
  if (activeVideoLayers.length >= 2 || activeNativeImageLayers.length > 0) {
    return true;
  }
  if (activeVideoLayers.length === 1) {
    const videoZ = activeVideoLayers[0].zIndex;
    return allLayers.some(
      (l) =>
        l.enabled &&
        l.opacity > 0.001 &&
        l.fadeFactor > 0.001 &&
        l.zIndex <= videoZ &&
        (l.mediaType === 'audio' ||
          (l.mediaType === 'text' && Boolean(normalizeTextConfig(l.textConfig).text.trim())))
    );
  }
  return false;
}

/**
 * Converts layer effects into the single-layer D3D11 shader payload.
 * NDC Y points up while UI Y points down, so `offsetY` and `rotationDeg` are negated
 * to match Canvas2D and WebGL visually.
 */
export function buildD3d11EffectsPayload(
  layer: Pick<LayerState, 'effects' | 'blendMode' | 'audioMod' | 'fadeFactor'> | null | undefined,
  effOpacity: number,
  audioFrame?: AudioModSignalFrame | null,
  audioPulse?: number,
  transitionType?: TransitionType
): D3d11EffectsPayload {
  const fx = normalizeLayerEffects(layer?.effects);
  const safeOp = Number.isFinite(effOpacity) ? Math.max(0, Math.min(1, effOpacity)) : 0;
  const modulated =
    audioFrame && hasActiveAudioMod(layer?.audioMod)
      ? computeAudioModulatedParams(
          {
            opacity: safeOp * 100,
            scaleX: fx.scaleX ?? 1,
            scaleY: fx.scaleY ?? 1,
            rotationDeg: fx.rotationDeg ?? 0,
            hueShiftDeg: fx.hueShiftDeg ?? 0,
            rgbSplit: fx.rgbSplit ?? 0,
          },
          layer?.audioMod,
          audioFrame
        )
      : null;
  const finalOpacity = modulated ? Math.max(0, Math.min(1, modulated.opacity / 100)) : safeOp;
  const pulsed = applyAudioPulseToEffects(
    modulated ? modulated.scaleX : (fx.scaleX ?? 1),
    modulated ? modulated.scaleY : (fx.scaleY ?? 1),
    fx.brightness / 100,
    audioPulse
  );
  const finalRotationDeg = modulated ? modulated.rotationDeg : (fx.rotationDeg ?? 0);
  const finalHueShiftDeg = modulated ? modulated.hueShiftDeg : (fx.hueShiftDeg ?? 0);
  const finalRgbSplit = modulated ? modulated.rgbSplit : (fx.rgbSplit ?? 0);
  const totalHueDeg = Math.max(-360, Math.min(360, fx.hue + finalHueShiftDeg));
  const rawFade = typeof layer?.fadeFactor === 'number' ? layer.fadeFactor : 1;
  return {
    opacity: finalOpacity,
    brightness: pulsed.brightness01,
    contrast: fx.contrast / 100,
    saturation: fx.saturation / 100,
    invert: fx.invert,
    mirrorX: fx.mirror,
    blendMode: computeEffectiveBlendMode(layer?.blendMode ?? 'normal', rawFade, transitionType),
    hueShiftRad: (totalHueDeg * Math.PI) / 180,
    vignette: Math.max(0, Math.min(1, (fx.vignette ?? 0) / 100)),
    rgbSplit: Math.max(0, Math.min(1, finalRgbSplit / 100)) * 0.05,
    offsetX: ((fx.offsetX ?? 0) / 100) * 2,
    offsetY: -((fx.offsetY ?? 0) / 100) * 2,
    scaleX: pulsed.scaleX,
    scaleY: pulsed.scaleY,
    rotationRad: -(finalRotationDeg * Math.PI) / 180,
  };
}

/**
 * Converts a `LayerState` into the multi-layer D3D11 IPC payload (`NativeLayerState`).
 */
export function buildNativeMultiLayerState(
  layer: LayerState,
  audioFrame?: AudioModSignalFrame | null,
  audioPulse?: number,
  transitionType?: TransitionType
): NativeMultiLayerState {
  const fx = normalizeLayerEffects(layer.effects);
  const modulated =
    audioFrame && hasActiveAudioMod(layer.audioMod)
      ? computeAudioModulatedParams(
          {
            opacity: layer.opacity,
            scaleX: fx.scaleX ?? 1,
            scaleY: fx.scaleY ?? 1,
            rotationDeg: fx.rotationDeg ?? 0,
            hueShiftDeg: fx.hueShiftDeg ?? 0,
            rgbSplit: fx.rgbSplit ?? 0,
          },
          layer.audioMod,
          audioFrame
        )
      : null;
  const finalOpacity = modulated ? modulated.opacity : layer.opacity;
  const pulsed = applyAudioPulseToEffects(
    modulated ? modulated.scaleX : (fx.scaleX ?? 1),
    modulated ? modulated.scaleY : (fx.scaleY ?? 1),
    fx.brightness / 100,
    audioPulse
  );
  const finalRotationDeg = modulated ? modulated.rotationDeg : (fx.rotationDeg ?? 0);
  const finalHueShiftDeg = modulated ? modulated.hueShiftDeg : (fx.hueShiftDeg ?? 0);
  const finalRgbSplit = modulated ? modulated.rgbSplit : (fx.rgbSplit ?? 0);
  const totalHueDeg = Math.max(-360, Math.min(360, fx.hue + finalHueShiftDeg));
  const effFade = computeEffectiveFade(layer.fadeFactor, transitionType);
  const effBlendMode = computeEffectiveBlendMode(layer.blendMode, layer.fadeFactor, transitionType);
  const rawSpeed = layer.speed ?? 1;
  const safeSpeed = Number.isFinite(rawSpeed) ? Math.max(0.25, Math.min(4, rawSpeed)) : 1;
  const safePosMs = Number.isFinite(layer.positionMs) ? Math.max(0, Math.round(layer.positionMs)) : 0;
  return {
    id: layer.id,
    name: layer.name,
    media_type: layer.mediaType,
    path: layer.path,
    z_index: layer.zIndex,
    enabled: layer.enabled,
    playing: layer.playing,
    opacity: finalOpacity,
    fade_factor: effFade,
    blend_mode: effBlendMode,
    volume: layer.volume,
    mute: layer.mute,
    loop_enabled: layer.loop,
    offset_x: fx.offsetX ?? 0,
    offset_y: fx.offsetY ?? 0,
    scale_x: pulsed.scaleX,
    scale_y: pulsed.scaleY,
    rotation_deg: finalRotationDeg,
    brightness: pulsed.brightness01 * 100,
    contrast: fx.contrast,
    saturation: fx.saturation,
    hue_shift_deg: totalHueDeg,
    vignette: fx.vignette ?? 0,
    rgb_split: finalRgbSplit,
    invert: fx.invert,
    mirror_x: fx.mirror,
    position_ms: safePosMs,
    speed: safeSpeed,
  };
}

const DEFAULT_NATIVE_TEXT_FONT_FAMILY = 'Plus Jakarta Sans';

/**
 * Parses CSS `#RGB`, `#RRGGBB`, or `#RRGGBBAA` hex color strings into straight RGBA `[0..1]`.
 * Matches `text_overlay_dwrite::parse_css_hex_rgba`.
 */
export function parseCssHexToRgba01(
  raw: string | null | undefined,
  fallback: [number, number, number, number] = [1, 1, 1, 1]
): [number, number, number, number] {
  if (typeof raw !== 'string') return fallback;
  const hex = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    const r = parseInt(hex[0] + hex[0], 16) / 255;
    const g = parseInt(hex[1] + hex[1], 16) / 255;
    const b = parseInt(hex[2] + hex[2], 16) / 255;
    return [r, g, b, 1];
  }
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;
    return [r, g, b, 1];
  }
  if (/^[0-9a-fA-F]{8}$/.test(hex)) {
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;
    const a = parseInt(hex.slice(6, 8), 16) / 255;
    return [r, g, b, a];
  }
  return fallback;
}

/** Returns `true` if any enabled text layer contains non-whitespace characters. */
export function hasVisibleTextLayer(
  layers: ReadonlyArray<Pick<LayerState, 'enabled' | 'mediaType' | 'textConfig'>>
): boolean {
  return layers.some(
    (l) => l.enabled && l.mediaType === 'text' && Boolean(normalizeTextConfig(l.textConfig).text.trim())
  );
}

/**
 * Converts active text layers into `NativeTextOverlayLayerPayload[]` for DirectWrite
 * rasterization inside the D3D11 presenter.
 *
 * Units match both `drawTextOverlay` (`src/lib/media.ts`) and `text_overlay_dwrite.rs`:
 * - `offsetX` / `offsetY`: percentage of viewport `[-100..100]`
 * - `bgColorRgba[3]`: `0` when `bgOpacity === 0` (transparent, no background box)
 * - `opacity`: normalized `[0..1]` including layer opacity, fade factor, master opacity, blackout
 * - Unicode / Arabic RTL text is passed verbatim to DirectWrite
 */
export function buildNativeTextPayloads(
  layers: ReadonlyArray<LayerState>,
  master: {
    blackout: boolean;
    masterOpacity: number;
    audioFrame?: AudioModSignalFrame | null;
    transitionType?: TransitionType;
  }
): NativeTextOverlayLayerPayload[] {
  if (master.blackout) return [];
  const masterOp = Number.isFinite(master.masterOpacity)
    ? Math.max(0, Math.min(1, master.masterOpacity / 100))
    : 0;
  if (masterOp <= 0.001) return [];

  const out: NativeTextOverlayLayerPayload[] = [];
  for (const layer of layers) {
    if (!layer.enabled || layer.mediaType !== 'text') continue;
    const cfg = normalizeTextConfig(layer.textConfig);
    if (!cfg.text.trim()) continue;
    const layerOp = Number.isFinite(layer.opacity) ? Math.max(0, Math.min(1, layer.opacity / 100)) : 0;
    const rawFade = Number.isFinite(layer.fadeFactor) ? Math.max(0, Math.min(1, layer.fadeFactor)) : 0;
    const fadeOp = computeEffectiveFade(rawFade, master.transitionType);
    const baseOpacity = layerOp * fadeOp * masterOp;
    if (baseOpacity <= 0.001) continue;
    const modFrame = master.audioFrame ?? null;
    const opacity =
      modFrame && hasActiveAudioMod(layer.audioMod)
        ? Math.max(
            0,
            Math.min(
              1,
              computeAudioModulatedParams(
                { opacity: baseOpacity * 100, scaleX: 1, scaleY: 1, rotationDeg: 0, hueShiftDeg: 0, rgbSplit: 0 },
                layer.audioMod,
                modFrame
              ).opacity / 100
            )
          )
        : baseOpacity;
    if (opacity <= 0.001) continue;

    const colorRgba = parseCssHexToRgba01(cfg.color, [1, 1, 1, 1]);
    const bgRgb = parseCssHexToRgba01(cfg.bgColor, [0.04, 0.05, 0.08, 1]);
    const bgAlpha = Math.max(0, Math.min(1, cfg.bgOpacity / 100));
    const offsetX =
      typeof cfg.offsetX === 'number' && Number.isFinite(cfg.offsetX)
        ? Math.max(-100, Math.min(100, cfg.offsetX))
        : 0;
    const offsetY =
      typeof cfg.offsetY === 'number' && Number.isFinite(cfg.offsetY)
        ? Math.max(-100, Math.min(100, cfg.offsetY))
        : 0;

    out.push({
      layerId: layer.id,
      zIndex: layer.zIndex,
      blendMode: computeEffectiveBlendMode(layer.blendMode, rawFade, master.transitionType),
      spec: {
        layerId: layer.id,
        text: cfg.text,
        fontFamily: DEFAULT_NATIVE_TEXT_FONT_FAMILY,
        fontSizePx: cfg.fontSize,
        colorRgba,
        bgColorRgba: [bgRgb[0], bgRgb[1], bgRgb[2], bgAlpha],
        align: cfg.align,
        position: cfg.position,
        offsetX,
        offsetY,
        opacity,
      },
    });
  }

  out.sort((a, b) => a.zIndex - b.zIndex || a.layerId.localeCompare(b.layerId));
  return out;
}

/** Builds a compact deterministic signature for deduplicating text-layer IPC calls. */
export function buildNativeTextSyncSignature(
  payloads: ReadonlyArray<NativeTextOverlayLayerPayload>
): string {
  if (payloads.length === 0) return '';
  return JSON.stringify(
    payloads.map((p) => [
      p.layerId,
      p.zIndex,
      p.blendMode,
      p.spec.text,
      p.spec.fontFamily,
      Math.round(p.spec.fontSizePx * 10),
      p.spec.colorRgba.map((c) => Math.round(c * 255)),
      p.spec.bgColorRgba.map((c) => Math.round(c * 255)),
      p.spec.align,
      p.spec.position,
      Math.round(p.spec.offsetX * 10),
      Math.round(p.spec.offsetY * 10),
      Math.round(p.spec.opacity * 1000),
    ])
  );
}


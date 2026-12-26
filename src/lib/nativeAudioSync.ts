import type { LayerState } from '../types';

export interface NativeAudioSyncState {
  /** Layer ID currently confirmed active on the native WASAPI backend. */
  activeLayerId: string | null;
  /** Disk path currently open on the native WASAPI backend. */
  activePath: string | null;
  /** Last seek sequence sent to the native backend for the active layer. */
  lastSeekSeq: number;
  /** Last playing state pushed. */
  lastPlaying: boolean | null;
  /** Last loop state pushed. */
  lastLoop: boolean | null;
  /** Last effective mix signature pushed. */
  lastMixSig: string;
  /** Tracks that failed on native WASAPI and should stay on WebView2 fallback until changed. */
  failedPathKey: string | null;
}

export interface NativeAudioControlCommand {
  playing: boolean;
  loopEnabled: boolean;
  seekMs: number | null;
  layerVolume: number;
  layerMute: boolean;
  masterVolume: number;
  masterMute: boolean;
  blackout: boolean;
}

export interface NativeAudioSyncPlan {
  kind: 'noop' | 'open' | 'control' | 'stop';
  targetLayerId: string | null;
  targetPath: string | null;
  open?: {
    path: string;
    autoplay: boolean;
    loopEnabled: boolean;
    startMs: number;
    mix: NativeAudioControlCommand;
  };
  control?: NativeAudioControlCommand;
  /** Layer ID whose WebView2 `<audio>` element must be muted (null = unsuppress all). */
  suppressedWebviewLayerId: string | null;
}

export interface NativeAudioMixInputs {
  masterVolume: number;
  masterMute: boolean;
  blackout: boolean;
}

const SUPPORTED_NATIVE_AUDIO_EXTS = new Set([
  'mp3',
  'wav',
  'flac',
  'ogg',
  'm4a',
  'aac',
  'opus',
  'alac',
]);

export function createNativeAudioSyncState(): NativeAudioSyncState {
  return {
    activeLayerId: null,
    activePath: null,
    lastSeekSeq: 0,
    lastPlaying: null,
    lastLoop: null,
    lastMixSig: '',
    failedPathKey: null,
  };
}

/**
 * Returns `true` only when `rawPath` is a local filesystem audio path supported by
 * the native Symphonia/WASAPI backend (never remote HTTP/blob/data/mic streams).
 */
export function isLocalNativeAudioPath(rawPath: string | null | undefined): boolean {
  if (typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('blob:') ||
    lower.startsWith('data:') ||
    lower.startsWith('mic:') ||
    lower.startsWith('camera:') ||
    lower.startsWith('asset://')
  ) {
    return false;
  }
  const clean = trimmed.split('?')[0].split('#')[0];
  const dot = clean.lastIndexOf('.');
  if (dot < 0 || dot === clean.length - 1) return false;
  const ext = clean.slice(dot + 1).toLowerCase();
  return SUPPORTED_NATIVE_AUDIO_EXTS.has(ext);
}

/**
 * Picks the single highest-priority local audio layer to route through the native
 * WASAPI engine. Mic visualizers, remote URLs, and disabled layers stay on WebView2.
 */
export function selectNativeAudioTrack(
  layers: ReadonlyArray<LayerState>,
  enabled: boolean
): LayerState | null {
  if (!enabled) return null;
  let best: LayerState | null = null;
  for (const layer of layers) {
    if (!layer.enabled || layer.mediaType !== 'audio') continue;
    if (layer.visualizerConfig?.source === 'mic') continue;
    if (!isLocalNativeAudioPath(layer.path)) continue;
    if (
      !best ||
      (layer.playing && !best.playing) ||
      (layer.playing === best.playing &&
        (layer.zIndex > best.zIndex ||
          (layer.zIndex === best.zIndex && layer.id.localeCompare(best.id) < 0)))
    ) {
      best = layer;
    }
  }
  return best;
}

function clampPct(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, value));
}

function buildMixPayload(
  layer: LayerState,
  mix: NativeAudioMixInputs,
  seekMs: number | null
): { command: NativeAudioControlCommand; sig: string } {
  // Match PlaybackEngine.computeEffectiveVolume math: layer volume scaled by fadeFactor.
  const fade = Number.isFinite(layer.fadeFactor) ? Math.max(0, Math.min(1, layer.fadeFactor)) : 1;
  const layerVolume = clampPct(layer.volume * fade, 100);
  const masterVolume = clampPct(mix.masterVolume, 100);
  const layerMute = Boolean(layer.mute || !layer.enabled);
  const masterMute = Boolean(mix.masterMute);
  const blackout = Boolean(mix.blackout);
  const command: NativeAudioControlCommand = {
    playing: Boolean(layer.playing),
    loopEnabled: Boolean(layer.loop),
    seekMs,
    layerVolume,
    layerMute,
    masterVolume,
    masterMute,
    blackout,
  };
  const sig = [
    command.playing ? 1 : 0,
    command.loopEnabled ? 1 : 0,
    Math.round(command.layerVolume * 10),
    command.layerMute ? 1 : 0,
    Math.round(command.masterVolume * 10),
    command.masterMute ? 1 : 0,
    command.blackout ? 1 : 0,
  ].join('|');
  return { command, sig };
}

/**
 * Computes the next native WASAPI action and anti-double-playback suppression target.
 *
 * Critical invariant: `suppressedWebviewLayerId` is non-null ONLY when the native
 * backend is already confirmed open (`state.activeLayerId === target.id && state.activePath === target.path`).
 * On initial `open` or any fallback/error, `<audio>` stays unsuppressed until native open succeeds.
 */
export function planNativeAudioSync(
  state: NativeAudioSyncState,
  layers: ReadonlyArray<LayerState>,
  mix: NativeAudioMixInputs,
  enabled: boolean,
  getSeekSeq?: (layerId: string) => number
): NativeAudioSyncPlan {
  const target = selectNativeAudioTrack(layers, enabled);
  if (!target) {
    if (state.activeLayerId !== null || state.activePath !== null) {
      return {
        kind: 'stop',
        targetLayerId: null,
        targetPath: null,
        suppressedWebviewLayerId: null,
      };
    }
    return {
      kind: 'noop',
      targetLayerId: null,
      targetPath: null,
      suppressedWebviewLayerId: null,
    };
  }

  const pathKey = `${target.id}::${target.path}`;
  if (state.failedPathKey === pathKey) {
    // Stay transparently on WebView2 fallback until the track changes.
    if (state.activeLayerId !== null || state.activePath !== null) {
      return {
        kind: 'stop',
        targetLayerId: null,
        targetPath: null,
        suppressedWebviewLayerId: null,
      };
    }
    return {
      kind: 'noop',
      targetLayerId: target.id,
      targetPath: target.path,
      suppressedWebviewLayerId: null,
    };
  }

  const isSameActive =
    state.activeLayerId === target.id && state.activePath === target.path;

  if (!isSameActive) {
    // Only open once playback is requested (or if replacing an already-active native track).
    if (!target.playing && state.activeLayerId === null) {
      return {
        kind: 'noop',
        targetLayerId: target.id,
        targetPath: target.path,
        suppressedWebviewLayerId: null,
      };
    }
    const { command } = buildMixPayload(target, mix, null);
    return {
      kind: 'open',
      targetLayerId: target.id,
      targetPath: target.path,
      open: {
        path: target.path,
        autoplay: Boolean(target.playing),
        loopEnabled: Boolean(target.loop),
        startMs: Number.isFinite(target.positionMs) ? Math.max(0, Math.round(target.positionMs)) : 0,
        mix: command,
      },
      // Do NOT mute WebView2 until nativeAudioOpen resolves healthy!
      suppressedWebviewLayerId: null,
    };
  }

  const currentSeekSeq = getSeekSeq ? getSeekSeq(target.id) : state.lastSeekSeq;
  const seekTriggered = currentSeekSeq !== state.lastSeekSeq;
  const seekMs = seekTriggered
    ? Math.max(0, Math.round(Number.isFinite(target.positionMs) ? target.positionMs : 0))
    : null;
  const { command, sig } = buildMixPayload(target, mix, seekMs);

  if (
    !seekTriggered &&
    sig === state.lastMixSig &&
    state.lastPlaying === command.playing &&
    state.lastLoop === command.loopEnabled
  ) {
    return {
      kind: 'noop',
      targetLayerId: target.id,
      targetPath: target.path,
      suppressedWebviewLayerId: target.id,
    };
  }

  return {
    kind: 'control',
    targetLayerId: target.id,
    targetPath: target.path,
    control: command,
    suppressedWebviewLayerId: target.id,
  };
}

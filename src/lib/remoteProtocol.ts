import type { BlendMode, FitMode, TransitionType } from '../types';

export const REMOTE_DEFAULT_PORT = 8787;
export const REMOTE_PROTOCOL_VERSION = 1;

export type RemoteConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'auth-error'
  | 'error';

export interface RemoteServerStatus {
  running: boolean;
  port: number;
  hostIps: string[];
  primaryIp: string | null;
  pin: string;
  wsUrl: string | null;
  clientCount: number;
  error: string | null;
}

export interface RemoteLayerSummary {
  id: string;
  name: string;
  mediaType: 'video' | 'image' | 'text' | 'camera' | 'audio';
  enabled: boolean;
  playing: boolean;
  opacity: number;
  blendMode: BlendMode;
  zIndex: number;
}

export interface RemoteClipSummary {
  id: string;
  name: string;
  deckId: string;
  mediaType: 'video' | 'image' | 'text' | 'camera' | 'audio';
  thumbnail?: string;
  active?: boolean;
}

export interface RemoteDeckSummary {
  id: string;
  name: string;
  clips: RemoteClipSummary[];
}

export interface RemoteStateSnapshot {
  protocol: number;
  appVersion: string;
  outputWidth: number;
  outputHeight: number;
  fitMode: FitMode;
  blackout: boolean;
  flashActive: boolean;
  masterMute: boolean;
  masterOpacity: number;
  masterVolume: number;
  parallel: boolean;
  transitionType: TransitionType;
  transitionMs: number;
  bpm: number;
  audioReactEnabled: boolean;
  outputLive: boolean;
  activeDeckId: string | null;
  layers: RemoteLayerSummary[];
  decks: RemoteDeckSummary[];
}

export type RemoteCommand =
  | { type: 'REQUEST_STATE' }
  | { type: 'PING' }
  | { type: 'SET_BLACKOUT'; value: boolean }
  | { type: 'SET_FLASH'; value: boolean }
  | { type: 'SET_MASTER_MUTE'; value: boolean }
  | { type: 'SET_MASTER_OPACITY'; value: number }
  | { type: 'SET_MASTER_VOLUME'; value: number }
  | { type: 'SET_PARALLEL'; value: boolean }
  | { type: 'SET_TRANSITION_TYPE'; value: TransitionType }
  | { type: 'SET_TRANSITION_MS'; value: number }
  | { type: 'SET_FIT_MODE'; value: FitMode }
  | { type: 'SET_AUDIO_REACT'; value: boolean }
  | { type: 'TAP_BPM' }
  | { type: 'TRIGGER_CLIP'; deckId: string; clipId: string }
  | { type: 'STOP_ALL_LAYERS' }
  | { type: 'TOGGLE_LAYER'; layerId: string; enabled: boolean }
  | { type: 'SET_LAYER_OPACITY'; layerId: string; opacity: number }
  | { type: 'SET_LAYER_BLEND'; layerId: string; blendMode: BlendMode }
  | { type: 'REMOVE_LAYER'; layerId: string };

export type RemoteServerMessage =
  | { type: 'STATE'; payload: RemoteStateSnapshot }
  | { type: 'PREVIEW_FRAME'; dataUrl: string; width: number; height: number }
  | { type: 'PONG' }
  | { type: 'AUTH_ERROR'; message: string };

export interface RemoteClientEnvelope {
  type: 'COMMAND';
  command: RemoteCommand;
}

const VALID_TRANSITIONS: ReadonlySet<string> = new Set([
  'crossfade',
  'dip-to-black',
  'additive',
  'wipe',
]);

const VALID_BLENDS: ReadonlySet<string> = new Set([
  'normal',
  'screen',
  'add',
  'multiply',
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampRange(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function sanitizeRemoteCommand(raw: unknown): RemoteCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const type = typeof obj.type === 'string' ? obj.type : '';

  switch (type) {
    case 'REQUEST_STATE':
      return { type: 'REQUEST_STATE' };
    case 'PING':
      return { type: 'PING' };
    case 'TAP_BPM':
      return { type: 'TAP_BPM' };
    case 'STOP_ALL_LAYERS':
      return { type: 'STOP_ALL_LAYERS' };
    case 'SET_BLACKOUT':
      return typeof obj.value === 'boolean' ? { type: 'SET_BLACKOUT', value: obj.value } : null;
    case 'SET_FLASH':
      return typeof obj.value === 'boolean' ? { type: 'SET_FLASH', value: obj.value } : null;
    case 'SET_MASTER_MUTE':
      return typeof obj.value === 'boolean' ? { type: 'SET_MASTER_MUTE', value: obj.value } : null;
    case 'SET_PARALLEL':
      return typeof obj.value === 'boolean' ? { type: 'SET_PARALLEL', value: obj.value } : null;
    case 'SET_AUDIO_REACT':
      return typeof obj.value === 'boolean' ? { type: 'SET_AUDIO_REACT', value: obj.value } : null;
    case 'SET_MASTER_OPACITY':
      return isFiniteNumber(obj.value)
        ? { type: 'SET_MASTER_OPACITY', value: Math.round(clampRange(obj.value, 0, 100)) }
        : null;
    case 'SET_MASTER_VOLUME':
      return isFiniteNumber(obj.value)
        ? { type: 'SET_MASTER_VOLUME', value: Math.round(clampRange(obj.value, 0, 100)) }
        : null;
    case 'SET_TRANSITION_MS':
      return isFiniteNumber(obj.value)
        ? { type: 'SET_TRANSITION_MS', value: Math.round(clampRange(obj.value, 0, 5000)) }
        : null;
    case 'SET_TRANSITION_TYPE':
      return typeof obj.value === 'string' && VALID_TRANSITIONS.has(obj.value)
        ? { type: 'SET_TRANSITION_TYPE', value: obj.value as TransitionType }
        : null;
    case 'SET_FIT_MODE':
      return obj.value === 'contain' || obj.value === 'cover'
        ? { type: 'SET_FIT_MODE', value: obj.value }
        : null;
    case 'TRIGGER_CLIP':
      return typeof obj.deckId === 'string' &&
        typeof obj.clipId === 'string' &&
        obj.deckId.length > 0 &&
        obj.clipId.length > 0
        ? { type: 'TRIGGER_CLIP', deckId: obj.deckId, clipId: obj.clipId }
        : null;
    case 'TOGGLE_LAYER':
      return typeof obj.layerId === 'string' &&
        obj.layerId.length > 0 &&
        typeof obj.enabled === 'boolean'
        ? { type: 'TOGGLE_LAYER', layerId: obj.layerId, enabled: obj.enabled }
        : null;
    case 'SET_LAYER_OPACITY':
      return typeof obj.layerId === 'string' &&
        obj.layerId.length > 0 &&
        isFiniteNumber(obj.opacity)
        ? {
            type: 'SET_LAYER_OPACITY',
            layerId: obj.layerId,
            opacity: Math.round(clampRange(obj.opacity, 0, 100)),
          }
        : null;
    case 'SET_LAYER_BLEND':
      return typeof obj.layerId === 'string' &&
        obj.layerId.length > 0 &&
        typeof obj.blendMode === 'string' &&
        VALID_BLENDS.has(obj.blendMode)
        ? {
            type: 'SET_LAYER_BLEND',
            layerId: obj.layerId,
            blendMode: obj.blendMode as BlendMode,
          }
        : null;
    case 'REMOVE_LAYER':
      return typeof obj.layerId === 'string' && obj.layerId.length > 0
        ? { type: 'REMOVE_LAYER', layerId: obj.layerId }
        : null;
    default:
      return null;
  }
}

export function buildRemoteWsUrl(host: string, port: number, pin: string): string {
  const cleanHost = host
    .trim()
    .replace(/^wss?:\/\//i, '')
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .trim();
  const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : REMOTE_DEFAULT_PORT;
  const cleanPin = pin.replace(/[^0-9]/g, '').slice(0, 8);
  const hostWithPort = cleanHost.includes(':') ? cleanHost : `${cleanHost}:${safePort}`;
  return `ws://${hostWithPort}/ws?token=${encodeURIComponent(cleanPin)}`;
}

export function parseRemoteConnectionString(
  raw: string,
  fallbackPort = REMOTE_DEFAULT_PORT
): { host: string; port: number; pin: string } | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const normalized = /^(ws|http)s?:\/\//i.test(text) ? text : `ws://${text}`;
    const url = new URL(normalized);
    const host = url.hostname;
    if (!host) return null;
    const port = url.port ? Number(url.port) : fallbackPort;
    const pin = (url.searchParams.get('token') ?? url.searchParams.get('pin') ?? '').replace(
      /[^0-9]/g,
      ''
    );
    return {
      host,
      port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : fallbackPort,
      pin,
    };
  } catch {
    return null;
  }
}

export function isValidRemotePreviewDataUrl(url: unknown): url is string {
  return (
    typeof url === 'string' &&
    url.length < 512_000 &&
    /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url)
  );
}

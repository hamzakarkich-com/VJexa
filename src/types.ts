export type MediaType = 'video' | 'image';

export type FitMode = 'contain' | 'cover';

export type ShortcutActionName =
  | 'Play / pause layer'
  | 'Import media'
  | 'Save project'
  | 'Save project as'
  | 'Open project'
  | 'New project'
  | 'Remove clip'
  | 'Exit fullscreen output'
  | 'Toggle fullscreen output'
  | 'Blackout output'
  | 'New deck'
  | 'Stop all layers'
  | 'Pause all'
  | 'Resume all'
  | 'Master mute';

export interface MediaAsset {
  id: string;
  /** File path (native path on Tauri, relative/name in browser) */
  path: string;
  name: string;
  folder: string;
  mediaType: MediaType;
  extension: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  duration: string;
  durationSec: number;
  thumbnail?: string;
  /** Live URL (Object URL in browser or asset protocol URL in Tauri) */
  url?: string;
  /** Whether the underlying file is currently accessible for playback */
  available: boolean;
  fav?: boolean;
}

export interface Clip {
  id: string;
  assetId: string;
  path: string;
  name: string;
  folder: string;
  mediaType: MediaType;
  extension: string;
  width?: number;
  height?: number;
  duration: string;
  durationSec: number;
  volume: number;
  opacity: number;
  loop: boolean;
  mute: boolean;
  fav?: boolean;
  thumbnail?: string;
}

export interface Deck {
  id: string;
  name: string;
  clips: Clip[];
}

export interface LayerState {
  id: string;
  name: string;
  clipId: string | null;
  assetId: string | null;
  path: string;
  mediaType: MediaType;
  sourceUrl: string;
  zIndex: number;
  enabled: boolean;
  playing: boolean;
  volume: number;
  opacity: number;
  /** Transition fade envelope (0..1) */
  fadeFactor: number;
  loop: boolean;
  mute: boolean;
  positionMs: number;
  durationMs: number;
  error?: string;
}

export interface OutputSettings {
  width: number;
  height: number;
  fitMode: FitMode;
  defaultTransitionMs: number;
  selectedMonitorId: string;
  maxLayers: number;
  confirmDeletes: boolean;
}

export interface MonitorInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  scaleFactor: number;
  isPrimary: boolean;
}

export interface ProjectData {
  version: 2;
  name: string;
  savedAt: string;
  parallel: boolean;
  masterOpacity: number;
  masterMute: boolean;
  settings: OutputSettings;
  media: Array<{
    id: string;
    path: string;
    name: string;
    folder: string;
    mediaType: MediaType;
    extension: string;
    width?: number;
    height?: number;
    duration: string;
    durationSec: number;
    fav?: boolean;
  }>;
  decks: Array<{
    id: string;
    name: string;
    clips: Array<{
      id: string;
      assetId: string;
      path: string;
      name: string;
      folder: string;
      mediaType: MediaType;
      extension: string;
      width?: number;
      height?: number;
      duration: string;
      durationSec: number;
      volume: number;
      opacity: number;
      loop: boolean;
      mute: boolean;
      fav?: boolean;
    }>;
  }>;
  layers: Array<{
    id: string;
    name: string;
    clipId: string | null;
    path: string;
    mediaType: MediaType;
    zIndex: number;
    enabled: boolean;
    volume: number;
    opacity: number;
    loop: boolean;
    mute: boolean;
  }>;
}

export interface SceneSyncMessage {
  type: 'STATE_SNAPSHOT' | 'REQUEST_SNAPSHOT';
  layers?: Array<{
    id: string;
    name: string;
    mediaType: MediaType;
    sourceUrl: string;
    zIndex: number;
    enabled: boolean;
    playing: boolean;
    opacity: number;
    fadeFactor: number;
    loop: boolean;
    positionMs: number;
  }>;
  blackout?: boolean;
  masterOpacity?: number;
  outputWidth?: number;
  outputHeight?: number;
  fitMode?: FitMode;
}

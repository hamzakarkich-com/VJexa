export interface Clip {
  id: string;
  /** Original filename or virtual path saved in project JSON */
  path: string;
  name: string;
  duration: string;
  durationSec: number;
  volume: number;
  opacity: number;
  loop: boolean;
  mute: boolean;
  fav?: boolean;
  /** Generated thumbnail data URL (in-memory, not serialized to huge JSON) */
  thumbnail?: string;
}

export interface Deck {
  id: string;
  name: string;
  clips: Clip[];
}

export interface ProjectData {
  parallel: boolean;
  decks: Array<{
    name: string;
    clips: Array<{
      path: string;
      name: string;
      duration?: string;
      volume?: number;
      opacity?: number;
      loop?: boolean;
      mute?: boolean;
      fav?: boolean;
    }>;
  }>;
}

export interface LayerState {
  id: string;
  clipId: string;
  clipName: string;
  path: string;
  objectUrl: string;
  z: number;
  enabled: boolean;
  playing: boolean;
  volume: number;
  opacity: number;
  /** Effective animated opacity factor (0..1) for fade transitions */
  fadeFactor: number;
  loop: boolean;
  mute: boolean;
  positionMs: number;
  durationMs: number;
}

export interface RecentItem {
  name: string;
  path: string;
}

export type ShortcutActionName =
  | 'Play / pause layer'
  | 'Close output'
  | 'Toggle fullscreen output'
  | 'Blackout'
  | 'Resume from blackout'
  | 'Stop all'
  | 'Pause all'
  | 'Resume all'
  | 'Master mute'
  | 'Show / hide output'
  | 'Remove clip'
  | 'Save'
  | 'Open'
  | 'New'
  | 'Save as'
  | 'Import videos'
  | 'New deck';

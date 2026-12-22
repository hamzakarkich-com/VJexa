import type { Clip, Deck, ProjectData, RecentItem } from '../types';

export const VIDEO_EXTS = new Set([
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.wmv',
  '.mpeg',
  '.mpg',
  '.m4v',
  '.webm',
]);

export const MAX_RECENT = 15;
const RECENT_STORAGE_KEY = 'vjexa_recent_files';

export function uid(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export function getExt(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

export function stripExt(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx > 0 ? filename.slice(0, idx) : filename;
}

export function isSupportedVideo(fileName: string): boolean {
  return VIDEO_EXTS.has(getExt(fileName));
}

export function formatTimeMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatTimeSec(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return '0:00';
  const s = Math.floor(secs);
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
}

export function createClip(path: string, overrides?: Partial<Clip>): Clip {
  const baseName = path.split(/[/\\]/).pop() ?? path;
  return {
    id: uid(),
    path,
    name: stripExt(baseName),
    duration: '',
    durationSec: 0,
    volume: 100,
    opacity: 100,
    loop: true,
    mute: false,
    fav: false,
    ...overrides,
  };
}

export function createDeck(name: string, clips: Clip[] = []): Deck {
  return { id: uid(), name, clips };
}

/**
 * Generates a 240x135 thumbnail data URL and duration string from a local video Blob URL
 * using an offscreen HTMLVideoElement + Canvas (browser replacement for OpenCV thumb worker).
 */
export function generateThumbnailAndDuration(
  objectUrl: string
): Promise<{ thumbnail: string; duration: string; durationSec: number }> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = objectUrl;

    let settled = false;
    const finish = (thumbnail: string, durationSec: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      resolve({
        thumbnail,
        durationSec: Number.isFinite(durationSec) ? durationSec : 0,
        duration: durationSec > 0 ? formatTimeSec(durationSec) : '',
      });
    };

    const timer = window.setTimeout(() => {
      finish('', Number.isFinite(video.duration) ? video.duration : 0);
    }, 5000);

    video.onerror = () => finish('', 0);

    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      const targetTime = dur > 0 ? Math.min(dur * 0.1, dur) : 0;
      if (targetTime === 0) {
        tryCapture(dur);
      } else {
        video.currentTime = targetTime;
      }
    };

    const tryCapture = (dur: number) => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 240;
        canvas.height = 135;
        const ctx = canvas.getContext('2d');
        if (ctx && video.videoWidth > 0 && video.videoHeight > 0) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const scale = Math.min(
            canvas.width / video.videoWidth,
            canvas.height / video.videoHeight
          );
          const w = video.videoWidth * scale;
          const h = video.videoHeight * scale;
          ctx.drawImage(
            video,
            (canvas.width - w) / 2,
            (canvas.height - h) / 2,
            w,
            h
          );
          finish(canvas.toDataURL('image/jpeg', 0.8), dur);
          return;
        }
      } catch {
        // Canvas tainted or unsupported codec
      }
      finish('', dur);
    };

    video.onseeked = () => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      tryCapture(dur);
    };
  });
}

export function loadRecent(): RecentItem[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((x) => x && typeof x.name === 'string' && typeof x.path === 'string')
        .slice(0, MAX_RECENT);
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

export function saveRecent(items: RecentItem[]): void {
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_RECENT)));
  } catch {
    // ignore storage errors
  }
}

export function serializeProject(decks: Deck[], parallel: boolean): ProjectData {
  return {
    parallel,
    decks: decks.map((d) => ({
      name: d.name,
      clips: d.clips.map((c) => ({
        path: c.path,
        name: c.name,
        duration: c.duration,
        volume: c.volume,
        opacity: c.opacity,
        loop: c.loop,
        mute: c.mute,
        fav: Boolean(c.fav),
      })),
    })),
  };
}

export function snapshotDecks(decks: Deck[]): string {
  return JSON.stringify(
    decks.map((d) => ({
      name: d.name,
      clips: d.clips.map((c) => ({
        path: c.path,
        name: c.name,
        volume: c.volume,
        opacity: c.opacity,
        loop: c.loop,
        mute: c.mute,
        fav: Boolean(c.fav),
      })),
    }))
  );
}

export function downloadProjectFile(data: ProjectData, filename = 'show.json'): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.json') ? filename : `${filename}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function parseProjectFile(text: string): ProjectData {
  const data = JSON.parse(text) as ProjectData;
  if (!data || !Array.isArray(data.decks) || data.decks.length === 0) {
    throw new Error('This is not a Mini Resolume / VJexa project.');
  }
  return data;
}

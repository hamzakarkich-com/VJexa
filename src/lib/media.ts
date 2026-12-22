import type {
  Clip,
  Deck,
  LayerState,
  MediaAsset,
  MediaType,
  OutputSettings,
  ProjectData,
} from '../types';

export const VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm', '.wmv']);
export const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif']);
export const ALL_MEDIA_EXTS = new Set([...VIDEO_EXTS, ...IMAGE_EXTS]);

export const ACCEPT_MEDIA_ATTR = [...ALL_MEDIA_EXTS].join(',') + ',video/*,image/*';

export const RESOLUTION_PRESETS: Array<{ label: string; width: number; height: number }> = [
  { label: '1280 × 720 (HD 16:9)', width: 1280, height: 720 },
  { label: '1920 × 1080 (Full HD 16:9)', width: 1920, height: 1080 },
  { label: '2560 × 1440 (QHD 16:9)', width: 2560, height: 1440 },
  { label: '3840 × 2160 (4K UHD 16:9)', width: 3840, height: 2160 },
  { label: '1080 × 1080 (Square 1:1)', width: 1080, height: 1080 },
  { label: '1080 × 1920 (Portrait 9:16)', width: 1080, height: 1920 },
];

export const DEFAULT_OUTPUT_SETTINGS: OutputSettings = {
  width: 1920,
  height: 1080,
  fitMode: 'contain',
  defaultTransitionMs: 0,
  selectedMonitorId: 'primary',
  maxLayers: 8,
  confirmDeletes: true,
};

const PREFS_KEY = 'vjexa_preferences_v2';

export function uid(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export function getExtension(pathOrName: string): string {
  const idx = pathOrName.lastIndexOf('.');
  return idx >= 0 ? pathOrName.slice(idx).toLowerCase() : '';
}

export function getFileName(pathOrName: string): string {
  return pathOrName.split(/[/\\]/).pop() ?? pathOrName;
}

export function getFolderName(pathOrName: string): string {
  const normalized = pathOrName.replace(/\\/g, '/');
  const parts = normalized.split('/');
  if (parts.length > 1) {
    return parts.slice(0, -1).join('/');
  }
  return 'Imported';
}

export function stripExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx > 0 ? fileName.slice(0, idx) : fileName;
}

export function detectMediaType(pathOrName: string): MediaType | null {
  const ext = getExtension(pathOrName);
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (IMAGE_EXTS.has(ext)) return 'image';
  return null;
}

export function formatTimeMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatTimeSec(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return '0:00';
  const s = Math.floor(secs);
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function createDeck(name: string, clips: Clip[] = []): Deck {
  return { id: uid(), name, clips };
}

export function assetToClip(asset: MediaAsset): Clip {
  return {
    id: uid(),
    assetId: asset.id,
    path: asset.path,
    name: asset.name,
    folder: asset.folder,
    mediaType: asset.mediaType,
    extension: asset.extension,
    width: asset.width,
    height: asset.height,
    duration: asset.duration,
    durationSec: asset.durationSec,
    volume: asset.mediaType === 'video' ? 100 : 0,
    opacity: 100,
    loop: asset.mediaType === 'video',
    mute: false,
    fav: Boolean(asset.fav),
    thumbnail: asset.thumbnail,
  };
}

/**
 * Generates real 320x180 JPEG thumbnail and extracts dimensions/duration
 * for either video or image media URLs.
 */
export function probeAndThumbnail(
  url: string,
  mediaType: MediaType
): Promise<{
  thumbnail: string;
  duration: string;
  durationSec: number;
  width?: number;
  height?: number;
}> {
  if (mediaType === 'image') {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const finish = (ok: boolean) => {
        if (!ok || img.naturalWidth === 0) {
          resolve({ thumbnail: url, duration: 'Still', durationSec: 0 });
          return;
        }
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = 180;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#090a0e';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            const scale = Math.min(
              canvas.width / img.naturalWidth,
              canvas.height / img.naturalHeight
            );
            const w = img.naturalWidth * scale;
            const h = img.naturalHeight * scale;
            ctx.drawImage(
              img,
              (canvas.width - w) / 2,
              (canvas.height - h) / 2,
              w,
              h
            );
            resolve({
              thumbnail: canvas.toDataURL('image/jpeg', 0.82),
              duration: 'Still',
              durationSec: 0,
              width: img.naturalWidth,
              height: img.naturalHeight,
            });
            return;
          }
        } catch {
          // Canvas security fallback: use live URL directly
        }
        resolve({
          thumbnail: url,
          duration: 'Still',
          durationSec: 0,
          width: img.naturalWidth,
          height: img.naturalHeight,
        });
      };
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = url;
    });
  }

  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = url;

    let settled = false;
    const finish = (thumbnail: string, durationSec: number, width?: number, height?: number) => {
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
        width,
        height,
      });
    };

    const timer = window.setTimeout(() => {
      finish('', Number.isFinite(video.duration) ? video.duration : 0);
    }, 6000);

    video.onerror = () => finish('', 0);

    const capture = (dur: number) => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        if (ctx && video.videoWidth > 0 && video.videoHeight > 0) {
          ctx.fillStyle = '#090a0e';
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
          finish(canvas.toDataURL('image/jpeg', 0.82), dur, video.videoWidth, video.videoHeight);
          return;
        }
      } catch {
        // Fallback when codec cannot be painted
      }
      finish('', dur, video.videoWidth || undefined, video.videoHeight || undefined);
    };

    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      const seekTime = dur > 0 ? Math.min(dur * 0.1, dur) : 0;
      if (seekTime === 0) {
        capture(dur);
      } else {
        video.currentTime = seekTime;
      }
    };

    video.onseeked = () => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      capture(dur);
    };
  });
}

export function loadLocalPreferences(): OutputSettings {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_OUTPUT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<OutputSettings>;
    return {
      ...DEFAULT_OUTPUT_SETTINGS,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_OUTPUT_SETTINGS };
  }
}

export function saveLocalPreferences(settings: OutputSettings): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(settings));
  } catch {
    // ignore quota errors
  }
}

export function serializeProject(
  name: string,
  media: MediaAsset[],
  decks: Deck[],
  layers: LayerState[],
  parallel: boolean,
  masterOpacity: number,
  masterMute: boolean,
  settings: OutputSettings
): ProjectData {
  return {
    version: 2,
    name,
    savedAt: new Date().toISOString(),
    parallel,
    masterOpacity,
    masterMute,
    settings,
    media: media.map((m) => ({
      id: m.id,
      path: m.path,
      name: m.name,
      folder: m.folder,
      mediaType: m.mediaType,
      extension: m.extension,
      width: m.width,
      height: m.height,
      duration: m.duration,
      durationSec: m.durationSec,
      fav: Boolean(m.fav),
    })),
    decks: decks.map((d) => ({
      id: d.id,
      name: d.name,
      clips: d.clips.map((c) => ({
        id: c.id,
        assetId: c.assetId,
        path: c.path,
        name: c.name,
        folder: c.folder,
        mediaType: c.mediaType,
        extension: c.extension,
        width: c.width,
        height: c.height,
        duration: c.duration,
        durationSec: c.durationSec,
        volume: c.volume,
        opacity: c.opacity,
        loop: c.loop,
        mute: c.mute,
        fav: Boolean(c.fav),
      })),
    })),
    layers: layers.map((l) => ({
      id: l.id,
      name: l.name,
      clipId: l.clipId,
      path: l.path,
      mediaType: l.mediaType,
      zIndex: l.zIndex,
      enabled: l.enabled,
      volume: l.volume,
      opacity: l.opacity,
      loop: l.loop,
      mute: l.mute,
    })),
  };
}

export function snapshotProjectState(
  media: MediaAsset[],
  decks: Deck[],
  settings: OutputSettings
): string {
  return JSON.stringify({
    media: media.map((m) => ({ path: m.path, name: m.name, fav: Boolean(m.fav) })),
    decks: decks.map((d) => ({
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
    })),
    settings,
  });
}

export function downloadJsonFile(data: ProjectData, filename: string): void {
  const safeName = filename.endsWith('.json') ? filename : `${filename}.json`;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Parses both VJexa v2 projects and legacy v1/Mini Resolume JSON projects cleanly.
 */
export function parseProjectJson(text: string): ProjectData {
  const raw = JSON.parse(text) as Partial<ProjectData> & {
    decks?: Array<{
      id?: string;
      name: string;
      clips?: Array<Record<string, unknown>>;
    }>;
  };
  if (!raw || !Array.isArray(raw.decks) || raw.decks.length === 0) {
    throw new Error('This file is not a valid VJexa project.');
  }

  const decks: ProjectData['decks'] = raw.decks.map((d) => ({
    id: d.id || uid(),
    name: d.name || 'Deck',
    clips: (d.clips || []).map((c) => {
      const path = String(c.path || '');
      const inferredType: MediaType =
        c.mediaType === 'image' || detectMediaType(path) === 'image' ? 'image' : 'video';
      return {
        id: String(c.id || uid()),
        assetId: String(c.assetId || uid()),
        path,
        name: String(c.name || stripExtension(getFileName(path))),
        folder: String(c.folder || getFolderName(path)),
        mediaType: inferredType,
        extension: String(c.extension || getExtension(path)),
        width: typeof c.width === 'number' ? c.width : undefined,
        height: typeof c.height === 'number' ? c.height : undefined,
        duration: String(c.duration || (inferredType === 'image' ? 'Still' : '')),
        durationSec: typeof c.durationSec === 'number' ? c.durationSec : 0,
        volume: typeof c.volume === 'number' ? c.volume : inferredType === 'video' ? 100 : 0,
        opacity: typeof c.opacity === 'number' ? c.opacity : 100,
        loop: typeof c.loop === 'boolean' ? c.loop : inferredType === 'video',
        mute: Boolean(c.mute),
        fav: Boolean(c.fav),
      };
    }),
  }));

  const media: ProjectData['media'] = Array.isArray(raw.media)
    ? raw.media
    : decks.flatMap((d) =>
        d.clips.map((c) => ({
          id: c.assetId,
          path: c.path,
          name: c.name,
          folder: c.folder,
          mediaType: c.mediaType,
          extension: c.extension,
          width: c.width,
          height: c.height,
          duration: c.duration,
          durationSec: c.durationSec,
          fav: c.fav,
        }))
      );

  // Deduplicate media by path
  const seen = new Set<string>();
  const dedupedMedia = media.filter((m) => {
    if (seen.has(m.path)) return false;
    seen.add(m.path);
    return true;
  });

  return {
    version: 2,
    name: raw.name || 'show.json',
    savedAt: raw.savedAt || new Date().toISOString(),
    parallel: Boolean(raw.parallel),
    masterOpacity: typeof raw.masterOpacity === 'number' ? raw.masterOpacity : 100,
    masterMute: Boolean(raw.masterMute),
    settings: {
      ...DEFAULT_OUTPUT_SETTINGS,
      ...(raw.settings || {}),
    },
    media: dedupedMedia,
    decks,
    layers: Array.isArray(raw.layers) ? raw.layers : [],
  };
}

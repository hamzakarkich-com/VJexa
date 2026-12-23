import type {
  EngineCapabilities,
  MonitorInfo,
  OutputSettings,
  ProjectData,
  SceneSyncMessage,
} from '../types';

/**
 * Runtime-safe bridge between the React frontend and Tauri v2's Rust backend.
 * In browser preview, cleanly uses web APIs / BroadcastChannel.
 * In the packaged Windows Tauri app, invokes real native Rust commands and dialogs.
 */

interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  convertFileSrc?: (filePath: string, protocol?: string) => string;
}

interface TauriEventModule {
  emit: (event: string, payload?: unknown) => Promise<void>;
  listen: <T = unknown>(
    event: string,
    handler: (event: { payload: T }) => void
  ) => Promise<() => void>;
}

function getTauriInternals(): TauriInternals | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return w.__TAURI_INTERNALS__ ?? null;
}

function getTauriEvent(): TauriEventModule | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { __TAURI__?: { event?: TauriEventModule } };
  return w.__TAURI__?.event ?? null;
}

export function isTauriRuntime(): boolean {
  return getTauriInternals() !== null;
}

export function isOutputWindow(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    __VJEXA_WINDOW__?: string;
    __TAURI_INTERNALS__?: {
      metadata?: {
        currentWindow?: { label?: string };
      };
    };
  };
  if (w.__VJEXA_WINDOW__ === 'output') return true;
  if (w.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'output') return true;
  const params = new URLSearchParams(window.location.search);
  if (params.get('window') === 'output') return true;
  if (window.location.hash.includes('window=output')) return true;
  return false;
}

export function resolveLocalMediaUrl(path: string): string {
  const internals = getTauriInternals();
  if (internals?.convertFileSrc && path && !/^(blob:|data:|https?:|asset:)/i.test(path)) {
    return internals.convertFileSrc(path, 'asset');
  }
  return path;
}

export interface NativeMediaEntry {
  path: string;
  name: string;
  folder: string;
  extension: string;
  media_type: 'video' | 'image';
  size_bytes: number;
}

export interface NativeProbeResult {
  width: number;
  height: number;
  duration_sec: number;
  codec?: string;
  has_audio?: boolean;
}

export async function nativeCheckEngineCapabilities(): Promise<EngineCapabilities> {
  const internals = getTauriInternals();
  if (internals) {
    try {
      const res = await internals.invoke<{
        ffmpeg_available: boolean;
        ffmpeg_version: string | null;
        ffprobe_available: boolean;
        ffprobe_version: string | null;
      }>('check_engine_capabilities');
      const notes = [
        'Active video compositor: WebView2 HTML5 multi-layer canvas engine.',
        res.ffmpeg_available
          ? `FFmpeg detected (${res.ffmpeg_version ?? 'available'}) for fast native thumbnail extraction.`
          : 'FFmpeg not found on PATH — falling back to WebView2 metadata thumbnailing.',
        res.ffprobe_available
          ? `ffprobe detected (${res.ffprobe_version ?? 'available'}) for accurate codec/duration probing.`
          : 'ffprobe not found on PATH — codec and audio stream probing unavailable.',
        'Native libmpv / FFmpeg GPU compositor integration is planned for a future release; hardware acceleration status is NOT verified.',
      ];
      return {
        runtime: 'tauri-desktop',
        mediaEngine: 'webview2-html5',
        ffmpegAvailable: res.ffmpeg_available,
        ffmpegVersion: res.ffmpeg_version,
        ffprobeAvailable: res.ffprobe_available,
        ffprobeVersion: res.ffprobe_version,
        nativeHardwareAccelVerified: false,
        notes,
      };
    } catch {
      // fall through
    }
  }

  return {
    runtime: isTauriRuntime() ? 'tauri-desktop' : 'web-browser',
    mediaEngine: isTauriRuntime() ? 'webview2-html5' : 'browser-html5',
    ffmpegAvailable: false,
    ffmpegVersion: null,
    ffprobeAvailable: false,
    ffprobeVersion: null,
    nativeHardwareAccelVerified: false,
    notes: [
      'Running in browser HTML5 multi-layer canvas preview mode.',
      'Codecs supported depend on the host browser/WebView2 build (H.264/AAC MP4, VP8/VP9/AV1 WebM recommended).',
      'Local file access requires selecting or dropping files; native folder scanning, ffprobe/ffmpeg, and secondary monitor windows require the Windows desktop app.',
      'Browser canvas compositing is NOT a substitute for a dedicated native FFmpeg/libmpv GPU VJ engine.',
    ],
  };
}

export async function nativeListMonitors(): Promise<MonitorInfo[]> {
  const internals = getTauriInternals();
  if (internals) {
    try {
      return await internals.invoke<MonitorInfo[]>('list_monitors');
    } catch {
      // fall through to browser screen detection
    }
  }
  return [
    {
      id: 'primary',
      name: 'Primary Display',
      width: (typeof window !== 'undefined' && window.screen?.width) || 1920,
      height: (typeof window !== 'undefined' && window.screen?.height) || 1080,
      x: 0,
      y: 0,
      scaleFactor: (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
      isPrimary: true,
    },
  ];
}

export async function nativePickMediaFolder(): Promise<string | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    const result = await internals.invoke<string | null>('plugin:dialog|open', {
      options: { directory: true, multiple: false, title: 'Select media folder' },
    });
    return typeof result === 'string' && result ? result : null;
  } catch {
    return null;
  }
}

export async function nativePickMediaFiles(): Promise<string[] | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    const result = await internals.invoke<string[] | string | null>('plugin:dialog|open', {
      options: {
        directory: false,
        multiple: true,
        title: 'Import media files',
        filters: [
          {
            name: 'Video & Image Media',
            extensions: ['mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'm4v', 'jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'],
          },
        ],
      },
    });
    if (Array.isArray(result)) return result;
    if (typeof result === 'string' && result) return [result];
    return null;
  } catch {
    return null;
  }
}

export async function nativePickOpenProjectPath(): Promise<string | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    const result = await internals.invoke<string | null>('plugin:dialog|open', {
      options: {
        directory: false,
        multiple: false,
        title: 'Open VJexa project',
        filters: [{ name: 'VJexa Project', extensions: ['json'] }],
      },
    });
    return typeof result === 'string' && result ? result : null;
  } catch {
    return null;
  }
}

export async function nativePickSaveProjectPath(defaultPath?: string): Promise<string | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    const result = await internals.invoke<string | null>('plugin:dialog|save', {
      options: {
        title: 'Save VJexa project',
        defaultPath: defaultPath || 'Untitled Show.json',
        filters: [{ name: 'VJexa Project', extensions: ['json'] }],
      },
    });
    return typeof result === 'string' && result ? result : null;
  } catch {
    return null;
  }
}

export async function nativeScanMediaFolder(folderPath: string): Promise<NativeMediaEntry[]> {
  const internals = getTauriInternals();
  if (!internals) return [];
  return internals.invoke<NativeMediaEntry[]>('scan_media_folder', { folderPath });
}

export async function nativeProbeMedia(filePath: string): Promise<NativeProbeResult | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<NativeProbeResult>('probe_media', { filePath });
  } catch {
    return null;
  }
}

export async function nativeGenerateThumbnail(filePath: string): Promise<string | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<string>('generate_thumbnail', { filePath });
  } catch {
    return null;
  }
}

export async function nativeCheckFilesExist(paths: string[]): Promise<Record<string, boolean>> {
  const internals = getTauriInternals();
  if (!internals || paths.length === 0) return {};
  try {
    return await internals.invoke<Record<string, boolean>>('check_files_exist', { paths });
  } catch {
    return {};
  }
}

export async function nativeOpenOutputWindow(
  monitorId: string,
  width: number,
  height: number,
  fullscreen: boolean
): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  await internals.invoke('open_output_window', {
    monitorId,
    width,
    height,
    fullscreen,
  });
  return true;
}

export async function nativeCloseOutputWindow(): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  await internals.invoke('close_output_window');
  return true;
}

export async function nativeSaveProjectFile(
  filePath: string,
  data: ProjectData
): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  await internals.invoke('save_project_file', {
    filePath,
    contents: JSON.stringify(data, null, 2),
  });
  return true;
}

export async function nativeLoadProjectFile(filePath: string): Promise<string | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  return internals.invoke<string>('load_project_file', { filePath });
}

export async function nativeSavePreferences(settings: OutputSettings): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('save_preferences', {
      contents: JSON.stringify(settings, null, 2),
    });
  } catch {
    // ignore preference write failure
  }
}

export async function nativeLoadPreferences(): Promise<OutputSettings | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    const raw = await internals.invoke<string | null>('load_preferences');
    return raw ? (JSON.parse(raw) as OutputSettings) : null;
  } catch {
    return null;
  }
}

// Unified event name shared with Rust src-tauri/src/lib.rs
const CHANNEL_NAME = 'vjexa-scene-sync';
let broadcastChannel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!broadcastChannel) {
    broadcastChannel = new BroadcastChannel(CHANNEL_NAME);
  }
  return broadcastChannel;
}

export function broadcastSceneSync(message: SceneSyncMessage): void {
  const eventMod = getTauriEvent();
  if (eventMod) {
    eventMod.emit(CHANNEL_NAME, message).catch(() => {
      getChannel()?.postMessage(message);
    });
  } else {
    getChannel()?.postMessage(message);
  }
}

export function subscribeSceneSync(
  handler: (message: SceneSyncMessage) => void
): () => void {
  const cleanups: Array<() => void> = [];
  const eventMod = getTauriEvent();

  if (eventMod) {
    let active = true;
    eventMod
      .listen<SceneSyncMessage>(CHANNEL_NAME, (ev) => {
        if (active && ev.payload) handler(ev.payload);
      })
      .then((unlisten) => {
        if (!active) unlisten();
        else cleanups.push(unlisten);
      })
      .catch(() => {
        if (!active) return;
        const ch = getChannel();
        if (ch) {
          const onMsg = (ev: MessageEvent<SceneSyncMessage>) => {
            if (ev.data && typeof ev.data === 'object') handler(ev.data);
          };
          ch.addEventListener('message', onMsg);
          cleanups.push(() => ch.removeEventListener('message', onMsg));
        }
      });
    cleanups.push(() => {
      active = false;
    });
  } else {
    const ch = getChannel();
    if (ch) {
      const onMsg = (ev: MessageEvent<SceneSyncMessage>) => {
        if (ev.data && typeof ev.data === 'object') handler(ev.data);
      };
      ch.addEventListener('message', onMsg);
      cleanups.push(() => ch.removeEventListener('message', onMsg));
    }
  }

  return () => {
    cleanups.forEach((fn) => fn());
  };
}

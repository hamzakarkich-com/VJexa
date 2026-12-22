import type { MonitorInfo, OutputSettings, ProjectData, SceneSyncMessage } from '../types';

/**
 * Runtime-safe bridge between the React frontend and Tauri v2's Rust backend.
 * In browser preview (Google AI Studio), cleanly uses web APIs / BroadcastChannel.
 * In the packaged Windows Tauri app, invokes real native Rust commands.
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
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return w.__TAURI_INTERNALS__ ?? null;
}

function getTauriEvent(): TauriEventModule | null {
  const w = window as unknown as { __TAURI__?: { event?: TauriEventModule } };
  return w.__TAURI__?.event ?? null;
}

export function isTauriRuntime(): boolean {
  return getTauriInternals() !== null;
}

export function resolveLocalMediaUrl(path: string): string {
  const internals = getTauriInternals();
  if (internals?.convertFileSrc) {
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
      width: window.screen?.width || 1920,
      height: window.screen?.height || 1080,
      x: 0,
      y: 0,
      scaleFactor: window.devicePixelRatio || 1,
      isPrimary: true,
    },
  ];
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
  if (!internals) return {};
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
    eventMod.emit(CHANNEL_NAME, message).catch(() => {});
  }
  getChannel()?.postMessage(message);
}

export function subscribeSceneSync(
  handler: (message: SceneSyncMessage) => void
): () => void {
  const cleanups: Array<() => void> = [];

  const ch = getChannel();
  if (ch) {
    const onMsg = (ev: MessageEvent<SceneSyncMessage>) => {
      if (ev.data && typeof ev.data === 'object') handler(ev.data);
    };
    ch.addEventListener('message', onMsg);
    cleanups.push(() => ch.removeEventListener('message', onMsg));
  }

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
      .catch(() => {});
    cleanups.push(() => {
      active = false;
    });
  }

  return () => {
    cleanups.forEach((fn) => fn());
  };
}

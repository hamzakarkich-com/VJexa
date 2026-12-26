import type {
  BinarySource,
  EngineCapabilities,
  FfmpegInstallProgress,
  MonitorInfo,
  NativeRendererDiagnostics,
  OutputSettings,
  ProjectData,
  SceneSyncMessage,
  VisualizerSyncFrame,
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

export function formatBinarySourceLabel(source?: BinarySource): string {
  switch (source) {
    case 'bundled-resource':
      return 'Bundled';
    case 'app-managed':
      return 'Auto-installed';
    case 'system-path':
      return 'System PATH';
    case 'env-override':
      return 'Env Override';
    default:
      return 'Missing';
  }
}

export function buildCapabilityNotes(input: {
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  ffmpegSource?: BinarySource;
  ffprobeAvailable: boolean;
  ffprobeVersion: string | null;
  ffprobeSource?: BinarySource;
  nativeRenderer?: NativeRendererDiagnostics | null;
}): string[] {
  const notes: string[] = [
    'Default output on Windows: Native Direct3D 11 (with automatic WebView2 HTML5 fallback when unavailable).',
  ];

  if (input.ffmpegAvailable) {
    const srcLabel = formatBinarySourceLabel(input.ffmpegSource);
    notes.push(
      `FFmpeg ready (${srcLabel}${input.ffmpegVersion ? ` — ${input.ffmpegVersion}` : ''}) for thumbnailing and native decoding.`
    );
  } else {
    notes.push(
      'FFmpeg not detected yet — WebView2 metadata thumbnailing is active. Use "Install FFmpeg Runtime" on Windows to enable zero-setup native tools.'
    );
  }

  if (input.ffprobeAvailable) {
    const srcLabel = formatBinarySourceLabel(input.ffprobeSource);
    notes.push(
      `ffprobe ready (${srcLabel}${input.ffprobeVersion ? ` — ${input.ffprobeVersion}` : ''}) for accurate codec and duration probing.`
    );
  } else {
    notes.push('ffprobe not detected yet — detailed codec and audio stream probing is unavailable.');
  }

  const r = input.nativeRenderer;
  if (r) {
    if (!r.d3d11Compiled) {
      notes.push('Native Direct3D 11 output is only compiled on Windows desktop builds.');
    } else if (r.deviceCreated && r.swapchainActive) {
      const mode = r.isHardwareAdapter ? 'Hardware GPU' : 'WARP software';
      notes.push(
        `Native Direct3D 11 output active on ${r.adapterName ?? 'Unknown adapter'} (${mode}), ${r.presentedFrames} frames presented.`
      );
    } else if (r.lastError) {
      notes.push(`Native Direct3D 11 status: ${r.lastError}`);
    } else {
      notes.push(
        'Native Direct3D 11 output is compiled and selected by default under Settings -> Output (falls back automatically to WebView2 if unavailable or on error).'
      );
    }
  } else {
    notes.push(
      'Native Direct3D 11 hardware decode acceleration is NOT verified until a live output device and frame probe succeed.'
    );
  }

  return notes;
}

interface RawNativeRendererStatus {
  d3d11_compiled: boolean;
  device_created: boolean;
  adapter_name: string | null;
  gpu_class: string | null;
  is_hardware_adapter: boolean;
  nv12_srv_supported: boolean;
  swapchain_active: boolean;
  output_hwnd_active: boolean;
  width: number;
  height: number;
  presented_frames: number;
  presented_fps?: number;
  decoder_fps?: number;
  clock_drift_ms?: number;
  dropped_late_frames: number;
  device_lost_recoveries: number;
  last_frame_format: string | null;
  visualizer_shader_ready?: boolean;
  visualizer_error?: string | null;
  text_rasterizer_ready?: boolean;
  text_error?: string | null;
  spout_active?: boolean;
  spout_error?: string | null;
  ndi_active?: boolean;
  ndi_error?: string | null;
  last_error: string | null;
}

function mapNativeRendererStatus(raw: RawNativeRendererStatus): NativeRendererDiagnostics {
  return {
    d3d11Compiled: Boolean(raw.d3d11_compiled),
    deviceCreated: Boolean(raw.device_created),
    adapterName: raw.adapter_name ?? null,
    gpuClass: raw.gpu_class ?? null,
    isHardwareAdapter: Boolean(raw.is_hardware_adapter),
    nv12SrvSupported: Boolean(raw.nv12_srv_supported),
    swapchainActive: Boolean(raw.swapchain_active),
    outputHwndActive: Boolean(raw.output_hwnd_active),
    width: raw.width ?? 0,
    height: raw.height ?? 0,
    presentedFrames: raw.presented_frames ?? 0,
    presentedFps: raw.presented_fps ?? 0,
    decoderFps: raw.decoder_fps ?? 0,
    clockDriftMs: raw.clock_drift_ms ?? 0,
    droppedLateFrames: raw.dropped_late_frames ?? 0,
    deviceLostRecoveries: raw.device_lost_recoveries ?? 0,
    lastFrameFormat: raw.last_frame_format ?? null,
    visualizerShaderReady: Boolean(raw.visualizer_shader_ready),
    visualizerError: raw.visualizer_error ?? null,
    textRasterizerReady: Boolean(raw.text_rasterizer_ready),
    textError: raw.text_error ?? null,
    spoutActive: Boolean(raw.spout_active),
    spoutError: raw.spout_error ?? null,
    ndiActive: Boolean(raw.ndi_active),
    ndiError: raw.ndi_error ?? null,
    lastError: raw.last_error ?? null,
  };
}

export async function nativeGetRendererStatus(): Promise<NativeRendererDiagnostics | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    const raw = await internals.invoke<RawNativeRendererStatus>('native_renderer_status');
    return mapNativeRendererStatus(raw);
  } catch {
    return null;
  }
}

export async function nativeCheckEngineCapabilities(): Promise<EngineCapabilities> {
  const internals = getTauriInternals();
  if (internals) {
    try {
      const [res, renderer] = await Promise.all([
        internals.invoke<{
          ffmpeg_available: boolean;
          ffmpeg_version: string | null;
          ffmpeg_source?: BinarySource;
          ffmpeg_path?: string | null;
          ffprobe_available: boolean;
          ffprobe_version: string | null;
          ffprobe_source?: BinarySource;
          ffprobe_path?: string | null;
          app_managed_dir?: string | null;
          can_auto_install?: boolean;
        }>('check_engine_capabilities'),
        nativeGetRendererStatus(),
      ]);
      const ffmpegSource: BinarySource = res.ffmpeg_source ?? (res.ffmpeg_available ? 'system-path' : 'missing');
      const ffprobeSource: BinarySource = res.ffprobe_source ?? (res.ffprobe_available ? 'system-path' : 'missing');
      const notes = buildCapabilityNotes({
        ffmpegAvailable: res.ffmpeg_available,
        ffmpegVersion: res.ffmpeg_version,
        ffmpegSource,
        ffprobeAvailable: res.ffprobe_available,
        ffprobeVersion: res.ffprobe_version,
        ffprobeSource,
        nativeRenderer: renderer,
      });
      return {
        runtime: 'tauri-desktop',
        mediaEngine: 'webview2-html5',
        ffmpegAvailable: res.ffmpeg_available,
        ffmpegVersion: res.ffmpeg_version,
        ffmpegSource,
        ffmpegPath: res.ffmpeg_path ?? null,
        ffprobeAvailable: res.ffprobe_available,
        ffprobeVersion: res.ffprobe_version,
        ffprobeSource,
        ffprobePath: res.ffprobe_path ?? null,
        appManagedDir: res.app_managed_dir ?? null,
        canAutoInstall: Boolean(res.can_auto_install),
        nativeRenderer: renderer,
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
    ffmpegSource: 'missing',
    ffmpegPath: null,
    ffprobeAvailable: false,
    ffprobeVersion: null,
    ffprobeSource: 'missing',
    ffprobePath: null,
    appManagedDir: null,
    canAutoInstall: false,
    nativeRenderer: null,
    nativeHardwareAccelVerified: false,
    notes: [
      'Running in browser HTML5 multi-layer canvas preview mode.',
      'Codecs supported depend on the host browser/WebView2 build (H.264/AAC MP4, VP8/VP9/AV1 WebM recommended).',
      'Local file access requires selecting or dropping files; native folder scanning, ffprobe/ffmpeg, and Direct3D 11 output require the Windows desktop app.',
      'Browser canvas compositing is NOT a substitute for a dedicated native FFmpeg/Direct3D 11 GPU VJ engine.',
    ],
  };
}

export async function nativeInstallFfmpegRuntime(): Promise<{
  installed: boolean;
  ffmpegPath: string;
  ffprobePath: string;
  archiveName: string;
  sha256: string;
  licenseNote: string;
}> {
  const internals = getTauriInternals();
  if (!internals) {
    throw new Error('FFmpeg runtime installer is only available in the Windows desktop app.');
  }
  const res = await internals.invoke<{
    installed: boolean;
    ffmpeg_path: string;
    ffprobe_path: string;
    archive_name: string;
    sha256: string;
    license_note: string;
  }>('install_ffmpeg_runtime');
  return {
    installed: res.installed,
    ffmpegPath: res.ffmpeg_path,
    ffprobePath: res.ffprobe_path,
    archiveName: res.archive_name,
    sha256: res.sha256,
    licenseNote: res.license_note,
  };
}

export const FFMPEG_INSTALL_PROGRESS_EVENT = 'vjexa-ffmpeg-install-progress';

export function subscribeFfmpegInstallProgress(
  handler: (progress: FfmpegInstallProgress) => void
): () => void {
  const eventMod = getTauriEvent();
  if (!eventMod) return () => {};
  let active = true;
  let unlistenFn: (() => void) | null = null;
  eventMod
    .listen<FfmpegInstallProgress>(FFMPEG_INSTALL_PROGRESS_EVENT, (ev) => {
      if (active && ev.payload) handler(ev.payload);
    })
    .then((fn) => {
      if (!active) fn();
      else unlistenFn = fn;
    })
    .catch(() => {});
  return () => {
    active = false;
    unlistenFn?.();
  };
}

export async function nativeRendererOpenOutput(
  monitorId: string,
  width: number,
  height: number,
  fullscreen: boolean,
  alwaysOnTop = true
): Promise<NativeRendererDiagnostics | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  const raw = await internals.invoke<RawNativeRendererStatus>('native_renderer_open_output', {
    monitorId,
    width,
    height,
    fullscreen,
    alwaysOnTop,
  });
  return mapNativeRendererStatus(raw);
}

export async function nativeRendererCloseOutput(): Promise<NativeRendererDiagnostics | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  const raw = await internals.invoke<RawNativeRendererStatus>('native_renderer_close_output');
  return mapNativeRendererStatus(raw);
}

export async function nativeRendererSetBlackout(enabled: boolean): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('native_renderer_set_blackout', { enabled });
  } catch {
    // non-fatal sync error
  }
}

export async function nativeRendererSetFlash(enabled: boolean): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('native_renderer_set_flash', { enabled });
  } catch {
    // non-fatal sync error
  }
}

export async function nativeRendererSetFit(cover: boolean): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('native_renderer_set_fit', { cover });
  } catch {
    // non-fatal sync error
  }
}

export async function nativeRendererSetEffects(params: {
  opacity: number;
  brightness: number;
  contrast: number;
  saturation: number;
  invert: boolean;
  mirrorX: boolean;
  blendMode: string;
  hueShiftRad?: number;
  vignette?: number;
  rgbSplit?: number;
  offsetX?: number;
  offsetY?: number;
  scaleX?: number;
  scaleY?: number;
  rotationRad?: number;
}): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('native_renderer_set_effects', {
      opacity: params.opacity,
      brightness: params.brightness,
      contrast: params.contrast,
      saturation: params.saturation,
      invert: params.invert,
      mirrorX: params.mirrorX,
      blendMode: params.blendMode,
      hueShiftRad: params.hueShiftRad ?? 0,
      vignette: params.vignette ?? 0,
      rgbSplit: params.rgbSplit ?? 0,
      offsetX: params.offsetX ?? 0,
      offsetY: params.offsetY ?? 0,
      scaleX: params.scaleX ?? 1,
      scaleY: params.scaleY ?? 1,
      rotationRad: params.rotationRad ?? 0,
    });
  } catch {
    // non-fatal sync error
  }
}

export async function nativeRendererSetOutputMapping(
  mapping: import('./outputMapping').OutputMappingConfig
): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('native_renderer_set_output_mapping', { mapping });
  } catch {
    // non-fatal sync error
  }
}

export async function nativeSetComputeMode(mode: 'auto' | 'gpu' | 'cpu'): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  try {
    await internals.invoke('set_native_compute_mode', { mode });
    return true;
  } catch {
    return false;
  }
}

export async function nativeRendererSyncClock(
  positionMs: number,
  playing: boolean,
  speed: number
): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('native_renderer_sync_clock', {
      positionMs: Math.max(0, Math.round(positionMs)),
      playing,
      speed,
    });
  } catch {
    // non-fatal clock sync error
  }
}

export interface NativeVisualizerConfigPayload {
  mode: 'waveform' | 'bars' | 'circle' | 'mirror-bars';
  primary_color: string;
  secondary_color: string;
  sensitivity: number;
  smoothing: number;
  thickness: number;
  glow: boolean;
  offset_x: number;
  offset_y: number;
  scale: number;
}

export interface NativeVisualizerLayerPayload {
  layer_id: string;
  z_index: number;
  opacity: number;
  blend_mode: string;
  config: NativeVisualizerConfigPayload;
  frame: {
    bins: number[];
    wave: number[];
    bass: number;
    mid: number;
    high: number;
  };
}

export async function nativeRendererSyncVisualizers(
  layers: NativeVisualizerLayerPayload[]
): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  try {
    return await internals.invoke<boolean>('native_renderer_sync_visualizers', { layers });
  } catch {
    return false;
  }
}

export type NativeDecoderCommand =
  | {
      type: 'open';
      path: string;
      prefer_hw: boolean;
      autoplay?: boolean;
      loop_enabled?: boolean;
      start_ms?: number;
    }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'seek'; position_ms: number }
  | { type: 'set_loop'; enabled: boolean }
  | { type: 'set_speed'; speed: number }
  | { type: 'stop' }
  | { type: 'shutdown' };

export async function nativeEngineOpen(
  path: string,
  preferHw: boolean,
  autoplay: boolean,
  loopEnabled: boolean,
  startMs = 0
): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  try {
    await internals.invoke('native_engine_open', {
      path,
      preferHw,
      autoplay,
      loopEnabled,
      startMs: Math.max(0, Math.round(startMs)),
    });
    return true;
  } catch {
    return false;
  }
}

export async function nativeEngineControl(command: NativeDecoderCommand): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  try {
    await internals.invoke('native_engine_control', { command });
    return true;
  } catch {
    return false;
  }
}

export interface NativeMultiLayerState {
  id: string;
  name: string;
  media_type: string;
  path: string;
  z_index: number;
  enabled: boolean;
  playing: boolean;
  opacity: number;
  fade_factor: number;
  blend_mode: string;
  volume: number;
  mute: boolean;
  loop_enabled: boolean;
  offset_x?: number;
  offset_y?: number;
  scale_x?: number;
  scale_y?: number;
  rotation_deg?: number;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  hue_shift_deg?: number;
  vignette?: number;
  rgb_split?: number;
  invert?: boolean;
  mirror_x?: boolean;
  position_ms?: number;
  speed?: number;
}

export interface NativeMultiLayerSnapshot {
  layers: NativeMultiLayerState[];
  blackout: boolean;
  master_opacity: number;
  master_volume: number;
  master_mute: boolean;
  output_width: number;
  output_height: number;
  fit_mode: 'contain' | 'cover';
}

export interface NativeLayerSummary {
  layer_id: string;
  path: string;
  z_index: number;
  playing: boolean;
  loop_enabled: boolean;
  opacity: number;
  blend_mode: string;
  shared_source: boolean;
}

export interface MultiLayerPoolStatus {
  max_decoders: number;
  active_decoders: number;
  active_video_layers: number;
  active_image_layers?: number;
  active_text_layers?: number;
  active_audio_layers?: number;
  cached_images?: number;
  cached_image_bytes?: number;
  deduplicated_layers: number;
  skipped_over_budget: number;
  evicted_decoders: number;
  requires_webview2_overlay: boolean;
  fallback_reason: string | null;
  layers: NativeLayerSummary[];
}

export async function nativeSetPreferredMediaBackend(
  backend: 'webview2-html5' | 'native-ffmpeg-d3d11'
): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  try {
    await internals.invoke('set_preferred_media_backend', { backend });
    return true;
  } catch {
    return false;
  }
}

export async function nativeSyncMultiLayers(
  snapshot: NativeMultiLayerSnapshot
): Promise<MultiLayerPoolStatus | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<MultiLayerPoolStatus>('native_engine_sync_layers', {
      snapshot,
    });
  } catch {
    return null;
  }
}

export async function nativeMultiLayerStatus(): Promise<MultiLayerPoolStatus | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<MultiLayerPoolStatus>('native_engine_multi_layer_status');
  } catch {
    return null;
  }
}

export async function nativeStopMultiLayers(): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('native_engine_stop_layers');
  } catch {
    // non-fatal cleanup error
  }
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
            name: 'Video, Image & Audio Media',
            extensions: [
              'mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'm4v',
              'jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif',
              'mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac',
            ],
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

export async function nativeExpandMediaPaths(paths: string[]): Promise<string[]> {
  const internals = getTauriInternals();
  if (!internals) return paths;
  try {
    return await internals.invoke<string[]>('expand_media_paths', { paths });
  } catch {
    return paths;
  }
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
  fullscreen: boolean,
  alwaysOnTop = true
): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  await internals.invoke('open_output_window', {
    monitorId,
    width,
    height,
    fullscreen,
    alwaysOnTop,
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
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as OutputSettings)
      : null;
  } catch {
    return null;
  }
}

export const PERMISSION_REQUEST_EVENT = 'vjexa-permission-request';

export type MediaPermissionPolicy = 'ask' | 'allow' | 'deny';
export type NativePermissionKind = 'camera' | 'microphone' | 'midi';

export interface NativePermissionRequest {
  id: number;
  kind: 'camera' | 'mic' | 'midi';
}

export function toNativePermissionKind(kind: 'camera' | 'mic' | 'midi'): NativePermissionKind {
  if (kind === 'mic') return 'microphone';
  if (kind === 'midi') return 'midi';
  return 'camera';
}

export async function nativeSetMediaPermissionPolicy(
  kind: 'camera' | 'mic' | 'midi',
  policy: MediaPermissionPolicy
): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('set_media_permission_policy', {
      kind: toNativePermissionKind(kind),
      policy,
    });
  } catch {
    // non-fatal when running outside Windows WebView2 or on older builds
  }
}

export async function nativeResolveMediaPermissionRequest(
  requestId: number,
  allow: boolean,
  remember: boolean
): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('resolve_media_permission_request', {
      requestId,
      allow,
      remember,
    });
  } catch {
    // non-fatal if request was already cleared or timed out
  }
}

/**
 * Deterministic ordering helper ensuring Rust WebView2 policy is updated and
 * any deferred PermissionRequested event is resolved BEFORE getUserMedia or
 * requestMIDIAccess fires.
 */
export async function executePermissionDecisionFlow(input: {
  kind: 'camera' | 'mic' | 'midi';
  allow: boolean;
  remember: boolean;
  nativeRequestId?: number;
  setPolicy: (kind: 'camera' | 'mic' | 'midi', policy: MediaPermissionPolicy) => Promise<void>;
  resolveNativeRequest: (requestId: number, allow: boolean, remember: boolean) => Promise<void>;
  onProceed: (allowed: boolean) => void;
}): Promise<void> {
  const policy: MediaPermissionPolicy = input.allow ? 'allow' : 'deny';
  const shouldSetPolicy =
    input.remember || (input.allow && input.nativeRequestId === undefined);
  if (shouldSetPolicy) {
    await input.setPolicy(input.kind, policy);
  }
  if (input.nativeRequestId !== undefined) {
    await input.resolveNativeRequest(input.nativeRequestId, input.allow, input.remember);
  }
  input.onProceed(input.allow);
}

export function subscribeMediaPermissionRequests(
  handler: (request: NativePermissionRequest) => void
): () => void {
  const eventMod = getTauriEvent();
  if (!eventMod) return () => {};
  let active = true;
  let unlistenFn: (() => void) | null = null;
  eventMod
    .listen<{ id?: unknown; kind?: unknown }>(PERMISSION_REQUEST_EVENT, (ev) => {
      if (!active || !ev.payload) return;
      const id = ev.payload.id;
      const rawKind = ev.payload.kind;
      if (typeof id !== 'number' || !Number.isFinite(id)) return;
      if (rawKind === 'camera' || rawKind === 'mic' || rawKind === 'microphone') {
        handler({ id, kind: rawKind === 'microphone' ? 'mic' : rawKind });
      } else if (rawKind === 'midi' || rawKind === 'midi_sysex' || rawKind === 'midi-sysex') {
        handler({ id, kind: 'midi' });
      }
    })
    .then((fn) => {
      if (!active) fn();
      else unlistenFn = fn;
    })
    .catch(() => {});
  return () => {
    active = false;
    unlistenFn?.();
  };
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

export interface NativeFileDropHandlers {
  onEnter?: (paths: string[]) => void;
  onLeave?: () => void;
  onDrop: (paths: string[]) => void;
}

export function extractDragDropPaths(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const raw = (payload as { paths?: unknown }).paths;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

/**
 * Subscribes to Tauri v2 native OS drag-and-drop events (`tauri://drag-*`)
 * so Windows Explorer file/folder drops deliver real disk paths even when
 * `dragDropEnabled` is enabled (the Tauri v2 default).
 */
export function subscribeNativeFileDrop(handlers: NativeFileDropHandlers): () => void {
  const eventMod = getTauriEvent();
  if (!eventMod) return () => {};

  let active = true;
  const cleanups: Array<() => void> = [];

  const register = (eventName: string, cb: (payload: unknown) => void) => {
    eventMod
      .listen<unknown>(eventName, (ev) => {
        if (!active) return;
        cb(ev.payload);
      })
      .then((unlisten) => {
        if (!active) {
          unlisten();
        } else {
          cleanups.push(unlisten);
        }
      })
      .catch(() => {
        // Ignore when running outside Tauri or permission is unavailable.
      });
  };

  register('tauri://drag-enter', (payload) => {
    handlers.onEnter?.(extractDragDropPaths(payload));
  });
  register('tauri://drag-leave', () => {
    handlers.onLeave?.();
  });
  register('tauri://drag-drop', (payload) => {
    handlers.onLeave?.();
    const paths = extractDragDropPaths(payload);
    if (paths.length > 0) {
      handlers.onDrop(paths);
    }
  });

  return () => {
    active = false;
    cleanups.forEach((fn) => fn());
  };
}

export interface ExternalVideoIoConfigPayload {
  spout_sender_enabled: boolean;
  spout_sender_name: string;
  ndi_sender_enabled: boolean;
  ndi_sender_name: string;
}

export interface ExternalVideoIoStatusPayload {
  spout_compiled: boolean;
  spout_active: boolean;
  spout_sender_name: string;
  spout_error?: string | null;
  ndi_compiled: boolean;
  ndi_runtime_found: boolean;
  ndi_runtime_path: string | null;
  ndi_active: boolean;
  ndi_sender_name: string;
  ndi_error?: string | null;
}

export interface NativeAudioStatusPayload {
  compiledWithNativeAudio: boolean;
  available: boolean;
  backend: string;
  activePath: string | null;
  playing: boolean;
  loopEnabled: boolean;
  positionMs: number;
  durationMs: number;
  sampleRateHz: number;
  volume: number;
  mute: boolean;
  blackout: boolean;
  lastError: string | null;
}

export async function nativeGetExternalVideoIoStatus(): Promise<ExternalVideoIoStatusPayload | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<ExternalVideoIoStatusPayload>('get_external_video_io_status');
  } catch {
    return null;
  }
}

export async function nativeSetExternalVideoIoConfig(
  config: ExternalVideoIoConfigPayload
): Promise<ExternalVideoIoStatusPayload | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<ExternalVideoIoStatusPayload>('set_external_video_io_config', {
      config,
    });
  } catch {
    return null;
  }
}

export async function nativeAudioStatus(): Promise<NativeAudioStatusPayload | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<NativeAudioStatusPayload>('native_audio_status');
  } catch {
    return null;
  }
}

export async function nativeAudioOpen(
  path: string,
  autoplay: boolean,
  loopEnabled: boolean,
  startMs = 0
): Promise<NativeAudioStatusPayload | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<NativeAudioStatusPayload>('native_audio_open', {
      path,
      autoplay,
      loopEnabled,
      startMs: Math.max(0, Math.round(startMs)),
    });
  } catch {
    return null;
  }
}

export async function nativeAudioStop(): Promise<NativeAudioStatusPayload | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<NativeAudioStatusPayload>('native_audio_stop');
  } catch {
    return null;
  }
}

export interface NativeAudioControlParams {
  playing?: boolean;
  loopEnabled?: boolean;
  seekMs?: number | null;
  layerVolume?: number;
  layerMute?: boolean;
  masterVolume?: number;
  masterMute?: boolean;
  blackout?: boolean;
}

export async function nativeAudioControl(
  params: NativeAudioControlParams
): Promise<NativeAudioStatusPayload | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<NativeAudioStatusPayload>('native_audio_control', {
      playing: params.playing ?? null,
      loopEnabled: params.loopEnabled ?? null,
      seekMs:
        typeof params.seekMs === 'number' && Number.isFinite(params.seekMs)
          ? Math.max(0, Math.round(params.seekMs))
          : null,
      layerVolume:
        typeof params.layerVolume === 'number' && Number.isFinite(params.layerVolume)
          ? params.layerVolume
          : null,
      layerMute: params.layerMute ?? null,
      masterVolume:
        typeof params.masterVolume === 'number' && Number.isFinite(params.masterVolume)
          ? params.masterVolume
          : null,
      masterMute: params.masterMute ?? null,
      blackout: params.blackout ?? null,
    });
  } catch {
    return null;
  }
}

export async function nativeAudioVisualizerFrame(): Promise<VisualizerSyncFrame | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<VisualizerSyncFrame>('native_audio_visualizer_frame');
  } catch {
    return null;
  }
}

export interface NativeTextOverlaySpecPayload {
  layerId: string;
  text: string;
  fontFamily: string;
  fontSizePx: number;
  colorRgba: [number, number, number, number];
  bgColorRgba: [number, number, number, number];
  align: string;
  position: string;
  offsetX: number;
  offsetY: number;
  opacity: number;
}

export interface NativeTextOverlayLayerPayload {
  layerId: string;
  zIndex: number;
  blendMode: string;
  spec: NativeTextOverlaySpecPayload;
}

export async function nativeRendererSyncTextLayers(
  layers: NativeTextOverlayLayerPayload[]
): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals) return false;
  try {
    return await internals.invoke<boolean>('native_renderer_sync_text_layers', { layers });
  } catch {
    return false;
  }
}

/* ============================================================================
 * Capacitor Android Detection & Desktop Mobile Remote Bridge
 * ========================================================================== */

export function isCapacitorRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  };
  if (typeof w.Capacitor?.isNativePlatform === 'function') {
    return w.Capacitor.isNativePlatform();
  }
  const platform = w.Capacitor?.getPlatform?.();
  return platform === 'android' || platform === 'ios';
}

export async function nativeStartRemoteServer(
  port?: number
): Promise<import('./remoteProtocol').RemoteServerStatus | null> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<import('./remoteProtocol').RemoteServerStatus>(
      'start_remote_server',
      { port: port ?? null }
    );
  } catch (err) {
    return {
      running: false,
      port: port ?? 8787,
      hostIps: [],
      primaryIp: null,
      pin: '',
      wsUrl: null,
      clientCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function nativeStopRemoteServer(): Promise<
  import('./remoteProtocol').RemoteServerStatus | null
> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<import('./remoteProtocol').RemoteServerStatus>(
      'stop_remote_server'
    );
  } catch {
    return null;
  }
}

export async function nativeGetRemoteServerStatus(): Promise<
  import('./remoteProtocol').RemoteServerStatus | null
> {
  const internals = getTauriInternals();
  if (!internals) return null;
  try {
    return await internals.invoke<import('./remoteProtocol').RemoteServerStatus>(
      'get_remote_server_status'
    );
  } catch {
    return null;
  }
}

export async function nativeBroadcastRemoteState(
  state: import('./remoteProtocol').RemoteStateSnapshot
): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('broadcast_remote_state', {
      payloadJson: JSON.stringify({ type: 'STATE', payload: state }),
    });
  } catch {
    // ignore when remote server is stopped
  }
}

export async function nativeBroadcastRemotePreview(
  dataUrl: string,
  width: number,
  height: number
): Promise<void> {
  const internals = getTauriInternals();
  if (!internals) return;
  try {
    await internals.invoke('broadcast_remote_preview', {
      payloadJson: JSON.stringify({ type: 'PREVIEW_FRAME', dataUrl, width, height }),
    });
  } catch {
    // ignore when remote server is stopped
  }
}

export function subscribeRemoteCommands(
  handler: (rawCommand: unknown) => void
): () => void {
  const tauriEvent = getTauriEvent();
  if (!tauriEvent) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;
  tauriEvent
    .listen<string>('vjexa-remote-command', (ev) => {
      try {
        const parsed = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : ev.payload;
        handler(parsed);
      } catch {
        // ignore malformed remote command
      }
    })
    .then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    })
    .catch(() => {});
  return () => {
    disposed = true;
    if (unlisten) unlisten();
  };
}



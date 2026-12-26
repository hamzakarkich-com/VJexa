export type MediaType = 'video' | 'image' | 'text' | 'camera' | 'audio';

export type VisualizerMode = 'waveform' | 'bars' | 'circle' | 'mirror-bars';

export type VisualizerSource = 'clip' | 'mic';

export type PermissionChoice = 'ask' | 'allow' | 'deny';

export interface MediaPermissions {
  mic: PermissionChoice;
  camera: PermissionChoice;
  midi: PermissionChoice;
}

export interface VisualizerConfig {
  mode: VisualizerMode;
  source: VisualizerSource;
  primaryColor: string;
  secondaryColor: string;
  /** 0.2..3.0 (default 1.0) */
  sensitivity: number;
  /** 0.1..0.95 (default 0.72) */
  smoothing: number;
  /** 1..8 (default 3) */
  thickness: number;
  glow: boolean;
  /** Horizontal offset as percentage of canvas width (-100..100, default 0) */
  offsetX?: number;
  /** Vertical offset as percentage of canvas height (-100..100, default 0) */
  offsetY?: number;
  /** Uniform scale multiplier (0.2..2.5, default 1.0) */
  scale?: number;
}

export interface VisualizerSyncFrame {
  /** Downsampled frequency bins (0..255, typically 32 elements) */
  bins: number[];
  /** Downsampled time-domain waveform (0..255, 128 = silence, typically 32 elements) */
  wave: number[];
  bass: number;
  mid: number;
  high: number;
}

export type FitMode = 'contain' | 'cover';

export type OutputEngineMode = 'webview2' | 'd3d11';

export type BinarySource =
  | 'env-override'
  | 'bundled-resource'
  | 'app-managed'
  | 'system-path'
  | 'missing';

export type BlendMode = 'normal' | 'screen' | 'add' | 'multiply';

export type TransitionType = 'crossfade' | 'dip-to-black' | 'additive' | 'wipe';

export type ColorTag = 'none' | 'cyan' | 'amber' | 'emerald' | 'rose' | 'violet';

export type GridSize = 'compact' | 'normal' | 'large';

export interface LayerEffects {
  /** 0..200 (default 100) */
  brightness: number;
  /** 0..200 (default 100) */
  contrast: number;
  /** 0..200 (default 100) */
  saturation: number;
  /** 0..360 deg (default 0) */
  hue: number;
  /** 0..20 px (default 0) */
  blur: number;
  invert: boolean;
  mirror: boolean;
  /** Horizontal position offset percentage (-100..100, default 0) */
  offsetX?: number;
  /** Vertical position offset percentage (-100..100, default 0) */
  offsetY?: number;
  /** Horizontal scale multiplier (0.1..4, default 1) */
  scaleX?: number;
  /** Vertical scale multiplier (0.1..4, default 1) */
  scaleY?: number;
  /** Clockwise rotation in degrees (-360..360, default 0) */
  rotationDeg?: number;
  /** Relative hue shift in degrees (-180..180, default 0) */
  hueShiftDeg?: number;
  /** Radial vignette darkening strength (0..100, default 0) */
  vignette?: number;
  /** Horizontal RGB chromatic aberration split (0..100, default 0) */
  rgbSplit?: number;
}

export type AudioModSource = 'bass' | 'mid' | 'high' | 'energy' | 'beat';

export interface AudioModConfig {
  enabled: boolean;
  source: AudioModSource;
  /** 0..1 opacity envelope depth (default 0) */
  opacityAmount: number;
  /** 0..1 additive scale boost depth (default 0) */
  scaleAmount: number;
  /** -90..90 deg rotation swing (default 0) */
  rotationDegAmount: number;
  /** -180..180 deg hue shift swing (default 0) */
  hueShiftDegAmount: number;
  /** 0..1 additive RGB split depth (default 0) */
  rgbSplitAmount: number;
}

export interface TextLayerConfig {
  text: string;
  /** Font size scaled relative to 1080p output height */
  fontSize: number;
  color: string;
  bgColor: string;
  /** 0..100 */
  bgOpacity: number;
  align: 'left' | 'center' | 'right';
  position: 'top' | 'center' | 'bottom';
  /** Horizontal offset percentage (-100..100, 0 = centered/aligned) */
  offsetX?: number;
  /** Vertical offset percentage (-100..100, 0 = default anchor) */
  offsetY?: number;
}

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
  codec?: string;
  hasAudio?: boolean;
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
  codec?: string;
  hasAudio?: boolean;
  duration: string;
  durationSec: number;
  volume: number;
  opacity: number;
  blendMode: BlendMode;
  loop: boolean;
  mute: boolean;
  /** Video playback rate (0.25..2.0, default 1.0) */
  speed?: number;
  /** Optional loop start time in seconds */
  inPointSec?: number;
  /** Optional loop end time in seconds */
  outPointSec?: number;
  effects?: LayerEffects;
  audioMod?: AudioModConfig;
  colorTag?: ColorTag;
  textConfig?: TextLayerConfig;
  visualizerConfig?: VisualizerConfig;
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
  /** True when a non-looping video has finished and is holding its final frame */
  ended?: boolean;
  volume: number;
  opacity: number;
  blendMode: BlendMode;
  /** Transition fade envelope (0..1) */
  fadeFactor: number;
  /** True while transitioning out to be stopped */
  fadingOut?: boolean;
  loop: boolean;
  mute: boolean;
  speed?: number;
  inPointSec?: number;
  outPointSec?: number;
  effects?: LayerEffects;
  audioMod?: AudioModConfig;
  textConfig?: TextLayerConfig;
  visualizerConfig?: VisualizerConfig;
  positionMs: number;
  durationMs: number;
  error?: string;
}

export type ComputeMode = 'auto' | 'gpu' | 'cpu';

export type PerformanceMode = 'auto' | 'low-end' | 'high';

export interface OutputSettings {
  width: number;
  height: number;
  fitMode: FitMode;
  defaultTransitionMs: number;
  selectedMonitorId: string;
  maxLayers: number;
  confirmDeletes: boolean;
  gridSize: GridSize;
  autosaveEnabled: boolean;
  outputEngine?: OutputEngineMode;
  computeMode?: ComputeMode;
  performanceMode?: PerformanceMode;
  outputAlwaysOnTop?: boolean;
  ecoPreviewWhileOutputOpen?: boolean;
  permissions?: MediaPermissions;
  audioInputDeviceId?: string;
  /** 0.2..3.0 (default 1.0) */
  audioInputSensitivity?: number;
  askAudioDeviceOnStart?: boolean;
  outputMapping?: import('./lib/outputMapping').OutputMappingConfig;
  spoutEnabled?: boolean;
  spoutSenderName?: string;
  ndiEnabled?: boolean;
  ndiSenderName?: string;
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

export interface NativeRendererDiagnostics {
  d3d11Compiled: boolean;
  deviceCreated: boolean;
  adapterName: string | null;
  gpuClass: string | null;
  isHardwareAdapter: boolean;
  nv12SrvSupported: boolean;
  swapchainActive: boolean;
  outputHwndActive: boolean;
  width: number;
  height: number;
  presentedFrames: number;
  presentedFps: number;
  decoderFps: number;
  clockDriftMs: number;
  droppedLateFrames: number;
  deviceLostRecoveries: number;
  lastFrameFormat: string | null;
  visualizerShaderReady?: boolean;
  visualizerError?: string | null;
  textRasterizerReady?: boolean;
  textError?: string | null;
  spoutActive?: boolean;
  spoutError?: string | null;
  ndiActive?: boolean;
  ndiError?: string | null;
  lastError: string | null;
}

export interface FfmpegInstallProgress {
  stage: string;
  percent: number;
  message: string;
}

export interface EngineCapabilities {
  runtime: 'tauri-desktop' | 'web-browser';
  mediaEngine: 'webview2-html5' | 'browser-html5';
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  ffmpegSource?: BinarySource;
  ffmpegPath?: string | null;
  ffprobeAvailable: boolean;
  ffprobeVersion: string | null;
  ffprobeSource?: BinarySource;
  ffprobePath?: string | null;
  appManagedDir?: string | null;
  canAutoInstall?: boolean;
  nativeRenderer?: NativeRendererDiagnostics | null;
  nativeHardwareAccelVerified: boolean;
  notes: string[];
}

export type CompositorBackend = 'webgl' | 'canvas2d' | 'direct-zero-copy' | 'd3d11';

export interface OutputMetricsPayload {
  compositorBackend: CompositorBackend;
  visibleLayers: number;
  culledLayers: number;
  lastRenderMs: number;
}

export interface EngineMetrics {
  activeLayers: number;
  playingVideos: number;
  fadingLayers: number;
  imageLayers: number;
  totalErrors: number;
  lastRenderMs: number;
  compositorBackend: CompositorBackend;
  visibleLayers: number;
  culledLayers: number;
  decoderWarning: string | null;
}

export interface RecentProject {
  name: string;
  path?: string;
  savedAt: string;
  deckCount: number;
  clipCount: number;
}

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  parallel: boolean;
  defaultTransitionMs: number;
  deckNames: string[];
}

export interface ProjectData {
  version: 2;
  appVersion?: string;
  name: string;
  savedAt: string;
  parallel: boolean;
  masterOpacity: number;
  masterVolume: number;
  masterMute: boolean;
  fadeMs?: number;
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
    codec?: string;
    hasAudio?: boolean;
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
      codec?: string;
      hasAudio?: boolean;
      duration: string;
      durationSec: number;
      volume: number;
      opacity: number;
      blendMode?: BlendMode;
      loop: boolean;
      mute: boolean;
      speed?: number;
      inPointSec?: number;
      outPointSec?: number;
      effects?: LayerEffects;
      audioMod?: AudioModConfig;
      colorTag?: ColorTag;
      textConfig?: TextLayerConfig;
      visualizerConfig?: VisualizerConfig;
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
    blendMode?: BlendMode;
    loop: boolean;
    mute: boolean;
    speed?: number;
    effects?: LayerEffects;
    audioMod?: AudioModConfig;
    textConfig?: TextLayerConfig;
    visualizerConfig?: VisualizerConfig;
  }>;
}

export interface AutosaveRecord {
  savedAt: string;
  projectName: string;
  projectPath?: string;
  data: ProjectData;
}

export interface SceneSyncMessage {
  type: 'STATE_SNAPSHOT' | 'REQUEST_SNAPSHOT' | 'OUTPUT_CLOSED' | 'OUTPUT_METRICS';
  outputMetrics?: OutputMetricsPayload;
  layers?: Array<{
    id: string;
    name: string;
    mediaType: MediaType;
    sourceUrl: string;
    zIndex: number;
    enabled: boolean;
    playing: boolean;
    ended?: boolean;
    opacity: number;
    blendMode: BlendMode;
    fadeFactor: number;
    fadingOut?: boolean;
    loop: boolean;
    speed?: number;
    effects?: LayerEffects;
    audioMod?: AudioModConfig;
    textConfig?: TextLayerConfig;
    visualizerConfig?: VisualizerConfig;
    positionMs: number;
    seekSeq?: number;
  }>;
  visualizerFrames?: Record<string, VisualizerSyncFrame>;
  audioModFrame?: {
    bass?: number;
    mid?: number;
    high?: number;
    energy?: number;
    beat?: number;
  };
  blackout?: boolean;
  flashActive?: boolean;
  audioPulse?: number;
  transitionType?: TransitionType;
  masterOpacity?: number;
  outputWidth?: number;
  outputHeight?: number;
  fitMode?: FitMode;
  performanceMode?: PerformanceMode;
  outputMapping?: import('./lib/outputMapping').OutputMappingConfig;
}

export type AnnouncementSeverity = 'info' | 'feature' | 'warning' | 'maintenance';

export type ReleaseSeverity = 'optional' | 'recommended' | 'critical';

export interface RemoteAnnouncement {
  id: string;
  title: string;
  message: string;
  date: string;
  severity: AnnouncementSeverity;
  active: boolean;
  linkUrl?: string;
  linkLabel?: string;
  minVersion?: string;
  maxVersion?: string;
}

export interface CriticalVersionRule {
  version: string;
  reason: string;
  allowSkip: boolean;
}

export interface ReleaseNoteOverride {
  title?: string;
  notes: string;
  severity?: ReleaseSeverity;
}

export interface RemoteUpdatePolicy {
  recommendedVersion: string | null;
  minimumSafeVersion: string | null;
  disabledVersions: string[];
  criticalVersions: CriticalVersionRule[];
  releaseNotesOverrides: Record<string, ReleaseNoteOverride>;
  updateManifestUrl?: string;
}

export interface RemoteConfig {
  schemaVersion: 1;
  updatedAt: string;
  updatePolicy: RemoteUpdatePolicy;
  announcements: RemoteAnnouncement[];
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'restarting'
  | 'error'
  | 'offline'
  | 'disabled-by-policy'
  | 'not-configured';

export interface AvailableUpdateInfo {
  version: string;
  currentVersion: string;
  date?: string;
  notes: string;
  severity: ReleaseSeverity;
  allowSkip: boolean;
  criticalReason?: string;
  canInstallInApp: boolean;
  releaseUrl?: string;
}

export interface UpdatePreferences {
  autoCheckUpdates: boolean;
  lastCheckedAt: string | null;
  snoozedVersion: string | null;
  snoozeUntil: string | null;
}

export interface UpdaterStatusInfo {
  configured: boolean;
  endpoint: string | null;
  currentVersion: string;
  reason: string | null;
}


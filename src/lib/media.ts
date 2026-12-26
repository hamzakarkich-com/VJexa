import type {
  AudioModConfig,
  AudioModSource,
  AutosaveRecord,
  BlendMode,
  Clip,
  ColorTag,
  Deck,
  GridSize,
  LayerEffects,
  LayerState,
  MediaAsset,
  MediaPermissions,
  MediaType,
  OutputSettings,
  PermissionChoice,
  ProjectData,
  ProjectTemplate,
  RecentProject,
  TextLayerConfig,
  TransitionType,
  VisualizerConfig,
  VisualizerMode,
  VisualizerSource,
  VisualizerSyncFrame,
} from '../types';
import { DEFAULT_OUTPUT_MAPPING, normalizeOutputMapping } from './outputMapping';
import { VJEXA_THEME } from './theme';

export const APP_VERSION = '0.2.2';

export function formatDisplayVersion(
  baseVersion: string,
  buildNumber?: string | number | null
): string {
  const raw = String(buildNumber ?? '').trim();
  if (!/^\d+$/.test(raw)) return baseVersion;
  const parts = baseVersion.split('.');
  if (parts.length < 2) return baseVersion;
  return `${parts[0]}.${parts[1]}.${raw}`;
}

export const APP_BUILD_NUMBER: string | null = (() => {
  try {
    const raw = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_APP_BUILD_NUMBER;
    return raw && /^\d+$/.test(raw.trim()) ? raw.trim() : null;
  } catch {
    return null;
  }
})();

export const APP_DISPLAY_VERSION = formatDisplayVersion(APP_VERSION, APP_BUILD_NUMBER);

export function extractReleaseDisplayVersion(
  releaseName: string | null | undefined,
  fallback: string = APP_DISPLAY_VERSION
): string {
  if (!releaseName) return fallback;
  const match = releaseName.match(/\b(\d+\.\d+\.\d+)\b/);
  return match ? match[1] : fallback;
}

export const VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm', '.wmv', '.m4v']);
export const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif']);
export const AUDIO_EXTS = new Set(['.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac']);
export const ALL_MEDIA_EXTS = new Set([...VIDEO_EXTS, ...IMAGE_EXTS, ...AUDIO_EXTS]);

export const ACCEPT_MEDIA_ATTR = [...ALL_MEDIA_EXTS].join(',') + ',video/*,image/*,audio/*';

export const BLEND_MODES: Array<{ value: BlendMode; label: string; compositeOp: GlobalCompositeOperation }> = [
  { value: 'normal', label: 'Normal', compositeOp: 'source-over' },
  { value: 'screen', label: 'Screen', compositeOp: 'screen' },
  { value: 'add', label: 'Add', compositeOp: 'lighter' },
  { value: 'multiply', label: 'Multiply', compositeOp: 'multiply' },
];

export const TRANSITION_TYPES: Array<{ value: TransitionType; label: string }> = [
  { value: 'crossfade', label: 'Crossfade' },
  { value: 'dip-to-black', label: 'Dip to Black' },
  { value: 'additive', label: 'Additive Fade' },
  { value: 'wipe', label: 'Horizontal Wipe' },
];

export const COLOR_TAGS: Array<{ value: ColorTag; label: string; swatch: string; border: string }> = [
  { value: 'none', label: 'None', swatch: 'transparent', border: '' },
  { value: 'cyan', label: 'Cyan', swatch: '#2fc4d9', border: '#2fc4d9' },
  { value: 'amber', label: 'Amber', swatch: '#f0a43a', border: '#f0a43a' },
  { value: 'emerald', label: 'Emerald', swatch: '#22c55e', border: '#22c55e' },
  { value: 'rose', label: 'Rose', swatch: '#f43f5e', border: '#f43f5e' },
  { value: 'violet', label: 'Violet', swatch: '#a78bfa', border: '#a78bfa' },
];

export const DEFAULT_LAYER_EFFECTS: LayerEffects = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  hue: 0,
  blur: 0,
  invert: false,
  mirror: false,
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  rotationDeg: 0,
  hueShiftDeg: 0,
  vignette: 0,
  rgbSplit: 0,
};

export const DEFAULT_AUDIO_MOD: AudioModConfig = {
  enabled: false,
  source: 'bass',
  opacityAmount: 0,
  scaleAmount: 0,
  rotationDegAmount: 0,
  hueShiftDegAmount: 0,
  rgbSplitAmount: 0,
};

export const DEFAULT_TEXT_CONFIG: TextLayerConfig = {
  text: 'VJexa Live',
  fontSize: 72,
  color: '#ffffff',
  bgColor: '#000000',
  bgOpacity: 0,
  align: 'center',
  position: 'bottom',
  offsetX: 0,
  offsetY: 0,
};

export const DEFAULT_VISUALIZER_CONFIG: VisualizerConfig = {
  mode: 'bars',
  source: 'clip',
  primaryColor: VJEXA_THEME.primary,
  secondaryColor: VJEXA_THEME.secondary,
  sensitivity: 1.0,
  smoothing: 0.72,
  thickness: 3,
  glow: true,
  offsetX: 0,
  offsetY: 0,
  scale: 1,
};

export const DEFAULT_PERMISSIONS: MediaPermissions = {
  mic: 'ask',
  camera: 'ask',
  midi: 'ask',
};

export const RESOLUTION_PRESETS: Array<{ label: string; width: number; height: number }> = [
  { label: '1280 × 720 (HD 16:9)', width: 1280, height: 720 },
  { label: '1920 × 1080 (Full HD 16:9)', width: 1920, height: 1080 },
  { label: '2560 × 1440 (QHD 16:9)', width: 2560, height: 1440 },
  { label: '3840 × 2160 (4K UHD 16:9)', width: 3840, height: 2160 },
  { label: '1080 × 1080 (Square 1:1)', width: 1080, height: 1080 },
  { label: '1080 × 1920 (Portrait 9:16)', width: 1080, height: 1920 },
];

export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  {
    id: 'blank',
    name: 'Blank Show',
    description: 'Single empty deck in single-layer mode with cut transitions.',
    parallel: false,
    defaultTransitionMs: 0,
    deckNames: ['Deck 1'],
  },
  {
    id: 'dual-deck',
    name: 'Dual-Deck Live Set',
    description: 'Separate Backgrounds and Overlays decks configured for smooth 0.5 s crossfades.',
    parallel: true,
    defaultTransitionMs: 500,
    deckNames: ['Backgrounds', 'Overlays'],
  },
  {
    id: 'club-set',
    name: 'Club Performance (4 Decks)',
    description: 'Warmup, Peak, Visuals, and Stingers decks with 1.0 s fades for long live sets.',
    parallel: true,
    defaultTransitionMs: 1000,
    deckNames: ['Warmup', 'Peak', 'Visuals', 'Stingers'],
  },
  {
    id: 'single-switcher',
    name: 'Single-Layer Switcher',
    description: 'Classic A/B switcher where triggering any clip replaces the current output with a fade.',
    parallel: false,
    defaultTransitionMs: 1000,
    deckNames: ['Main Program', 'B-Roll'],
  },
];

export const DEFAULT_OUTPUT_SETTINGS: OutputSettings = {
  width: 1920,
  height: 1080,
  fitMode: 'contain',
  defaultTransitionMs: 0,
  selectedMonitorId: 'primary',
  maxLayers: 8,
  confirmDeletes: true,
  gridSize: 'normal',
  autosaveEnabled: true,
  outputEngine: 'd3d11',
  computeMode: 'auto',
  performanceMode: 'auto',
  outputAlwaysOnTop: true,
  ecoPreviewWhileOutputOpen: true,
  permissions: { ...DEFAULT_PERMISSIONS },
  audioInputDeviceId: 'default',
  audioInputSensitivity: 1.0,
  askAudioDeviceOnStart: true,
  outputMapping: { ...DEFAULT_OUTPUT_MAPPING },
  spoutEnabled: false,
  spoutSenderName: 'VJexa Output',
  ndiEnabled: false,
  ndiSenderName: 'VJexa Output',
};

const PREFS_KEY = 'vjexa_preferences_v2';
const RECENT_KEY = 'vjexa_recent_projects_v1';
const AUTOSAVE_KEY = 'vjexa_autosave_v1';
const MAX_RECENT_PROJECTS = 8;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function safeFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

export function normalizeBlendMode(value: unknown): BlendMode {
  if (value === 'screen' || value === 'add' || value === 'multiply') return value;
  return 'normal';
}

export function normalizeTransitionType(value: unknown): TransitionType {
  if (value === 'dip-to-black' || value === 'additive' || value === 'wipe') return value;
  return 'crossfade';
}

export function normalizeColorTag(value: unknown): ColorTag {
  if (
    value === 'cyan' ||
    value === 'amber' ||
    value === 'emerald' ||
    value === 'rose' ||
    value === 'violet'
  ) {
    return value;
  }
  return 'none';
}

export function normalizeSpeed(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.round(clamp(n, 0.25, 2) * 100) / 100;
}

export function normalizeLayerEffects(input?: Partial<LayerEffects> | null): LayerEffects {
  const e = input && typeof input === 'object' ? input : {};
  return {
    brightness: Math.round(clamp(safeFiniteNumber(e.brightness, 100), 0, 200)),
    contrast: Math.round(clamp(safeFiniteNumber(e.contrast, 100), 0, 200)),
    saturation: Math.round(clamp(safeFiniteNumber(e.saturation, 100), 0, 200)),
    hue: Math.round(clamp(safeFiniteNumber(e.hue, 0), 0, 360)),
    blur: Math.round(clamp(safeFiniteNumber(e.blur, 0), 0, 20) * 10) / 10,
    invert: Boolean(e.invert),
    mirror: Boolean(e.mirror),
    offsetX: Math.round(clamp(safeFiniteNumber(e.offsetX, 0), -100, 100) * 10) / 10,
    offsetY: Math.round(clamp(safeFiniteNumber(e.offsetY, 0), -100, 100) * 10) / 10,
    scaleX: Math.round(clamp(safeFiniteNumber(e.scaleX, 1), 0.1, 4) * 100) / 100,
    scaleY: Math.round(clamp(safeFiniteNumber(e.scaleY, 1), 0.1, 4) * 100) / 100,
    rotationDeg: Math.round(clamp(safeFiniteNumber(e.rotationDeg, 0), -360, 360) * 10) / 10,
    hueShiftDeg: Math.round(clamp(safeFiniteNumber(e.hueShiftDeg, 0), -180, 180)),
    vignette: Math.round(clamp(safeFiniteNumber(e.vignette, 0), 0, 100)),
    rgbSplit: Math.round(clamp(safeFiniteNumber(e.rgbSplit, 0), 0, 100)),
  };
}

export function normalizeAudioMod(input?: Partial<AudioModConfig> | null): AudioModConfig {
  const m = input && typeof input === 'object' ? input : {};
  const rawSource = m.source;
  const source: AudioModSource =
    rawSource === 'mid' || rawSource === 'high' || rawSource === 'energy' || rawSource === 'beat'
      ? rawSource
      : 'bass';
  return {
    enabled: Boolean(m.enabled),
    source,
    opacityAmount: Math.round(clamp(safeFiniteNumber(m.opacityAmount, 0), 0, 1) * 100) / 100,
    scaleAmount: Math.round(clamp(safeFiniteNumber(m.scaleAmount, 0), 0, 1) * 100) / 100,
    rotationDegAmount: Math.round(clamp(safeFiniteNumber(m.rotationDegAmount, 0), -90, 90)),
    hueShiftDegAmount: Math.round(clamp(safeFiniteNumber(m.hueShiftDegAmount, 0), -180, 180)),
    rgbSplitAmount: Math.round(clamp(safeFiniteNumber(m.rgbSplitAmount, 0), 0, 1) * 100) / 100,
  };
}

export function hasActiveAudioMod(mod?: Partial<AudioModConfig> | null): boolean {
  if (!mod || !mod.enabled) return false;
  const m = normalizeAudioMod(mod);
  return (
    m.opacityAmount !== 0 ||
    m.scaleAmount !== 0 ||
    m.rotationDegAmount !== 0 ||
    m.hueShiftDegAmount !== 0 ||
    m.rgbSplitAmount !== 0
  );
}

export interface ModulatedLayerParams {
  opacity: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  hueShiftDeg: number;
  rgbSplit: number;
}

export type AudioModSignalFrame = Partial<VisualizerSyncFrame> & {
  energy?: number;
  beat?: number;
};

function clamp01Finite(v: unknown): number {
  const n = typeof v === 'number' ? v : 0;
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/**
 * Computes audio-reactive modulated layer parameters from base values, an
 * `AudioModConfig`, and a live `VisualizerSyncFrame`. Exact no-op when disabled,
 * when `frame` is missing, or when the selected band signal is `0`.
 */
export function computeAudioModulatedParams(
  base: ModulatedLayerParams,
  mod?: Partial<AudioModConfig> | null,
  frame?: AudioModSignalFrame | null
): ModulatedLayerParams {
  const safeBase: ModulatedLayerParams = {
    opacity: clamp(safeFiniteNumber(base.opacity, 100), 0, 100),
    scaleX: clamp(safeFiniteNumber(base.scaleX, 1), 0.1, 4),
    scaleY: clamp(safeFiniteNumber(base.scaleY, 1), 0.1, 4),
    rotationDeg: clamp(safeFiniteNumber(base.rotationDeg, 0), -360, 360),
    hueShiftDeg: clamp(safeFiniteNumber(base.hueShiftDeg, 0), -180, 180),
    rgbSplit: clamp(safeFiniteNumber(base.rgbSplit, 0), 0, 100),
  };
  if (!mod || !mod.enabled || !frame) {
    return safeBase;
  }
  const m = normalizeAudioMod(mod);
  if (!hasActiveAudioMod(m)) {
    return safeBase;
  }

  let signal = 0;
  const bass = clamp01Finite(frame.bass);
  const mid = clamp01Finite(frame.mid);
  const high = clamp01Finite(frame.high);
  switch (m.source) {
    case 'mid':
      signal = mid;
      break;
    case 'high':
      signal = high;
      break;
    case 'energy':
      signal =
        frame.energy !== undefined
          ? clamp01Finite(frame.energy)
          : clamp01Finite(bass * 0.5 + mid * 0.35 + high * 0.15);
      break;
    case 'beat':
      signal =
        frame.beat !== undefined
          ? clamp01Finite(frame.beat)
          : bass > 0.65
            ? clamp01Finite((bass - 0.65) / 0.35)
            : 0;
      break;
    default:
      signal = bass;
      break;
  }

  if (signal <= 0.0001) {
    return safeBase;
  }

  return {
    opacity: clamp(safeBase.opacity * (1 - m.opacityAmount * (1 - signal)), 0, 100),
    scaleX: clamp(safeBase.scaleX * (1 + m.scaleAmount * signal * 0.5), 0.1, 4),
    scaleY: clamp(safeBase.scaleY * (1 + m.scaleAmount * signal * 0.5), 0.1, 4),
    rotationDeg: clamp(safeBase.rotationDeg + m.rotationDegAmount * signal, -360, 360),
    hueShiftDeg: clamp(safeBase.hueShiftDeg + m.hueShiftDegAmount * signal, -180, 180),
    rgbSplit: clamp(safeBase.rgbSplit + m.rgbSplitAmount * signal * 100, 0, 100),
  };
}

function normalizePermissionChoice(value: unknown): PermissionChoice {
  if (value === 'allow' || value === 'deny') return value;
  return 'ask';
}

export function normalizePermissions(input?: Partial<MediaPermissions> | null): MediaPermissions {
  return {
    mic: normalizePermissionChoice(input?.mic),
    camera: normalizePermissionChoice(input?.camera),
    midi: normalizePermissionChoice(input?.midi),
  };
}

function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return fallback;
}

export function normalizeVisualizerConfig(
  input?: Partial<VisualizerConfig> | null
): VisualizerConfig {
  const rawMode = input?.mode;
  const mode: VisualizerMode =
    rawMode === 'waveform' || rawMode === 'circle' || rawMode === 'mirror-bars' ? rawMode : 'bars';
  const source: VisualizerSource = input?.source === 'mic' ? 'mic' : 'clip';
  return {
    mode,
    source,
    primaryColor: normalizeHexColor(input?.primaryColor, DEFAULT_VISUALIZER_CONFIG.primaryColor),
    secondaryColor: normalizeHexColor(
      input?.secondaryColor,
      DEFAULT_VISUALIZER_CONFIG.secondaryColor
    ),
    sensitivity: clamp(
      typeof input?.sensitivity === 'number'
        ? input.sensitivity
        : DEFAULT_VISUALIZER_CONFIG.sensitivity,
      0.2,
      3.0
    ),
    smoothing: clamp(
      typeof input?.smoothing === 'number' ? input.smoothing : DEFAULT_VISUALIZER_CONFIG.smoothing,
      0.1,
      0.95
    ),
    thickness: Math.round(
      clamp(
        typeof input?.thickness === 'number' ? input.thickness : DEFAULT_VISUALIZER_CONFIG.thickness,
        1,
        8
      )
    ),
    glow: typeof input?.glow === 'boolean' ? input.glow : DEFAULT_VISUALIZER_CONFIG.glow,
    offsetX:
      typeof input?.offsetX === 'number' && Number.isFinite(input.offsetX)
        ? clamp(Math.round(input.offsetX), -100, 100)
        : 0,
    offsetY:
      typeof input?.offsetY === 'number' && Number.isFinite(input.offsetY)
        ? clamp(Math.round(input.offsetY), -100, 100)
        : 0,
    scale:
      typeof input?.scale === 'number' && Number.isFinite(input.scale)
        ? clamp(Math.round(input.scale * 100) / 100, 0.2, 2.5)
        : 1,
  };
}

export function normalizeTextConfig(input?: Partial<TextLayerConfig> | null): TextLayerConfig {
  const t = input && typeof input === 'object' ? input : {};
  return {
    text: typeof t.text === 'string' ? t.text : DEFAULT_TEXT_CONFIG.text,
    fontSize: Math.round(
      clamp(safeFiniteNumber(t.fontSize, DEFAULT_TEXT_CONFIG.fontSize), 18, 220)
    ),
    color: typeof t.color === 'string' && t.color ? t.color : DEFAULT_TEXT_CONFIG.color,
    bgColor: typeof t.bgColor === 'string' && t.bgColor ? t.bgColor : DEFAULT_TEXT_CONFIG.bgColor,
    bgOpacity: Math.round(
      clamp(safeFiniteNumber(t.bgOpacity, DEFAULT_TEXT_CONFIG.bgOpacity), 0, 100)
    ),
    align: t.align === 'left' || t.align === 'right' ? t.align : 'center',
    position: t.position === 'top' || t.position === 'center' ? t.position : 'bottom',
    offsetX: Math.round(clamp(safeFiniteNumber(t.offsetX, 0), -100, 100)),
    offsetY: Math.round(clamp(safeFiniteNumber(t.offsetY, 0), -100, 100)),
  };
}

export function hasActiveTransform(effects?: Partial<LayerEffects> | null): boolean {
  if (!effects) return false;
  const e = normalizeLayerEffects(effects);
  return (
    (e.offsetX ?? 0) !== 0 ||
    (e.offsetY ?? 0) !== 0 ||
    (e.scaleX ?? 1) !== 1 ||
    (e.scaleY ?? 1) !== 1 ||
    (e.rotationDeg ?? 0) !== 0
  );
}

export function hasActiveColorEffects(effects?: Partial<LayerEffects> | null): boolean {
  if (!effects) return false;
  const e = normalizeLayerEffects(effects);
  return (
    e.brightness !== 100 ||
    e.contrast !== 100 ||
    e.saturation !== 100 ||
    e.hue !== 0 ||
    (e.hueShiftDeg ?? 0) !== 0 ||
    e.blur !== 0 ||
    (e.vignette ?? 0) !== 0 ||
    (e.rgbSplit ?? 0) !== 0 ||
    e.invert ||
    e.mirror
  );
}

export function hasActiveEffects(effects?: Partial<LayerEffects> | null): boolean {
  if (!effects) return false;
  return hasActiveColorEffects(effects) || hasActiveTransform(effects);
}

/**
 * Builds a CanvasRenderingContext2D.filter string for layer visual effects
 * plus optional live audio-reactive brightness pulse (0..1).
 */
export function buildCanvasFilter(
  effects?: Partial<LayerEffects> | null,
  audioPulse = 0,
  maxBlurPx?: number
): string {
  const e = normalizeLayerEffects(effects);
  const parts: string[] = [];
  const boost = audioPulse > 0.01 ? Math.round(audioPulse * 35) : 0;
  if (e.brightness + boost !== 100) parts.push(`brightness(${e.brightness + boost}%)`);
  if (e.contrast !== 100) parts.push(`contrast(${e.contrast}%)`);
  if (e.saturation !== 100) parts.push(`saturate(${e.saturation}%)`);
  const totalHue = e.hue + (e.hueShiftDeg ?? 0);
  if (totalHue !== 0) parts.push(`hue-rotate(${totalHue}deg)`);
  const blurPx =
    typeof maxBlurPx === 'number' && Number.isFinite(maxBlurPx) && maxBlurPx >= 0
      ? Math.min(e.blur, maxBlurPx)
      : e.blur;
  if (blurPx > 0) parts.push(`blur(${blurPx}px)`);
  if (e.invert) parts.push('invert(100%)');
  return parts.length > 0 ? parts.join(' ') : 'none';
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return `rgba(0, 0, 0, ${clamp(alpha, 0, 1)})`;
  }
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1)})`;
}

/**
 * Shared live text/lower-third renderer used by both Preview and Remote Output canvases.
 */
export function drawTextOverlay(
  ctx: CanvasRenderingContext2D,
  cw: number,
  ch: number,
  rawConfig?: Partial<TextLayerConfig> | null
): void {
  const cfg = normalizeTextConfig(rawConfig);
  const lines = cfg.text.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length === 0) return;

  const scale = ch / 1080;
  const fontPx = Math.max(12, Math.round(cfg.fontSize * scale));
  const lineHeight = Math.round(fontPx * 1.24);
  const padX = Math.round(fontPx * 0.55);
  const padY = Math.round(fontPx * 0.3);
  const marginX = Math.round(cw * 0.06);
  const marginY = Math.round(ch * 0.08);

  ctx.font = `700 ${fontPx}px "Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = cfg.align;

  const maxLineW = lines.reduce((acc, line) => Math.max(acc, ctx.measureText(line).width), 0);
  const blockW = Math.min(cw - marginX, maxLineW + padX * 2);
  const blockH = lines.length * lineHeight + padY * 2;

  const tx = ((cfg.offsetX ?? 0) / 100) * cw;
  const ty = ((cfg.offsetY ?? 0) / 100) * ch;

  const boxX =
    (cfg.align === 'left'
      ? marginX
      : cfg.align === 'right'
      ? cw - marginX - blockW
      : (cw - blockW) / 2) + tx;

  const boxY =
    (cfg.position === 'top'
      ? marginY
      : cfg.position === 'center'
      ? (ch - blockH) / 2
      : ch - marginY - blockH) + ty;

  if (cfg.bgOpacity > 0) {
    ctx.fillStyle = hexToRgba(cfg.bgColor, cfg.bgOpacity / 100);
    const radius = Math.max(4, Math.round(fontPx * 0.16));
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, blockW, blockH, radius);
      ctx.fill();
    } else {
      ctx.fillRect(boxX, boxY, blockW, blockH);
    }
  }

  ctx.fillStyle = cfg.color;
  const textX =
    cfg.align === 'left'
      ? boxX + padX
      : cfg.align === 'right'
      ? boxX + blockW - padX
      : boxX + blockW / 2;

  lines.forEach((line, idx) => {
    const lineY = boxY + padY + lineHeight * (idx + 0.5);
    ctx.fillText(line, textX, lineY, Math.max(10, blockW - padX * 2));
  });
}

export function normalizeGridSize(value: unknown): GridSize {
  if (value === 'compact' || value === 'large') return value;
  return 'normal';
}

export function blendModeToCompositeOp(mode: BlendMode): GlobalCompositeOperation {
  switch (mode) {
    case 'screen':
      return 'screen';
    case 'add':
      return 'lighter';
    case 'multiply':
      return 'multiply';
    default:
      return 'source-over';
  }
}

export function isCrossOriginHttpUrl(url: string): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  try {
    const base = typeof window !== 'undefined' ? window.location?.href : 'http://tauri.localhost';
    const parsed = new URL(url, base);
    // Never set crossOrigin="anonymous" on Tauri's local asset protocol hosts
    if (
      parsed.hostname === 'asset.localhost' ||
      parsed.hostname === 'tauri.localhost' ||
      parsed.hostname.endsWith('.asset.localhost')
    ) {
      return false;
    }
    if (typeof window === 'undefined' || !window.location?.origin) return false;
    return parsed.origin !== window.location.origin;
  } catch {
    return false;
  }
}

export function isTauriAssetProtocolUrl(url: string): boolean {
  if (!url) return false;
  if (/^asset:\/\//i.test(url)) return true;
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === 'asset.localhost' ||
      parsed.hostname.endsWith('.asset.localhost')
    );
  } catch {
    return false;
  }
}

export function resolveValidDeckId(
  decks: ReadonlyArray<{ id: string }>,
  preferredId: string
): string {
  if (decks.some((d) => d.id === preferredId)) return preferredId;
  return decks[0]?.id ?? preferredId;
}

export function uid(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export function getExtension(pathOrName: string): string {
  const file = getFileName(pathOrName);
  const idx = file.lastIndexOf('.');
  return idx >= 0 ? file.slice(idx).toLowerCase() : '';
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

export function formatProjectDisplayName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'Untitled Show';
  return trimmed.replace(/\.(json|vjexa)$/i, '') || trimmed;
}

export function detectMediaType(pathOrName: string): MediaType | null {
  const ext = getExtension(pathOrName);
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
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
    codec: asset.codec,
    hasAudio: asset.hasAudio,
    duration: asset.duration,
    durationSec: asset.durationSec,
    volume: asset.mediaType === 'video' || asset.mediaType === 'audio' ? 100 : 0,
    opacity: 100,
    blendMode: 'normal',
    loop: false,
    mute: false,
    speed: 1,
    colorTag: 'none',
    effects: { ...DEFAULT_LAYER_EFFECTS },
    visualizerConfig:
      asset.mediaType === 'audio'
        ? { ...DEFAULT_VISUALIZER_CONFIG, source: 'clip' }
        : undefined,
    fav: Boolean(asset.fav),
    thumbnail: asset.thumbnail,
  };
}

/**
 * Captures a crisp 320x180 JPEG thumbnail from an already-decoded video or image element.
 * Returns an empty string if the element is not ready or canvas readback is blocked.
 */
export function captureLiveThumbnail(el: HTMLVideoElement | HTMLImageElement): string {
  try {
    let mediaW = 0;
    let mediaH = 0;
    if (typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement) {
      if (el.readyState < 2 || el.videoWidth === 0 || el.videoHeight === 0) return '';
      mediaW = el.videoWidth;
      mediaH = el.videoHeight;
    } else if (typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement) {
      if (!el.complete || el.naturalWidth === 0 || el.naturalHeight === 0) return '';
      mediaW = el.naturalWidth;
      mediaH = el.naturalHeight;
    } else {
      return '';
    }
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.fillStyle = '#090a0e';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / mediaW, canvas.height / mediaH);
    const w = mediaW * scale;
    const h = mediaH * scale;
    ctx.drawImage(el, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    return canvas.toDataURL('image/jpeg', 0.82);
  } catch {
    return '';
  }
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
  error?: string;
}> {
  if (mediaType === 'image') {
    return new Promise((resolve) => {
      let settled = false;
      const img = new Image();
      if (isCrossOriginHttpUrl(url)) {
        img.crossOrigin = 'anonymous';
      }
      const timeout = setTimeout(() => finish(false, 'Image probe timed out'), 8000);
      const finish = (ok: boolean, errorMsg?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        img.onload = null;
        img.onerror = null;
        if (!ok || img.naturalWidth === 0) {
          img.removeAttribute('src');
          resolve({
            thumbnail: url,
            duration: 'Still',
            durationSec: 0,
            error: ok ? undefined : errorMsg || 'Image failed to load',
          });
          return;
        }
        const liveThumb = captureLiveThumbnail(img);
        resolve({
          thumbnail: liveThumb || url,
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

  if (mediaType === 'audio') {
    return new Promise((resolve) => {
      let settled = false;
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      if (isCrossOriginHttpUrl(url)) {
        audio.crossOrigin = 'anonymous';
      }
      const timeout = setTimeout(() => finish(0, 'Audio probe timed out'), 8000);
      const finish = (durationSec: number, errorMsg?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        audio.onloadedmetadata = null;
        audio.onerror = null;
        audio.removeAttribute('src');
        audio.load();
        resolve({
          thumbnail: '',
          duration: durationSec > 0 ? formatTimeSec(durationSec) : '',
          durationSec,
          error: errorMsg,
        });
      };
      audio.onloadedmetadata = () => {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
        finish(dur);
      };
      audio.onerror = () => finish(0, 'Audio file failed to load');
      audio.src = url;
    });
  }

  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    if (isCrossOriginHttpUrl(url)) {
      video.crossOrigin = 'anonymous';
    }

    let settled = false;
    let sought = false;
    const finish = (
      thumbnail: string,
      durationSec: number,
      width?: number,
      height?: number,
      error?: string
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.remove();
      resolve({
        thumbnail,
        durationSec: Number.isFinite(durationSec) ? durationSec : 0,
        duration: durationSec > 0 ? formatTimeSec(durationSec) : '',
        width,
        height,
        error,
      });
    };

    const captureNow = (dur: number) => {
      const thumb = captureLiveThumbnail(video);
      finish(thumb, dur, video.videoWidth || undefined, video.videoHeight || undefined);
    };

    const timer = setTimeout(() => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      captureNow(dur);
    }, 8000);

    video.onerror = () => finish('', 0, undefined, undefined, 'Unsupported codec or unreadable video file');

    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      const seekTime = dur > 0 ? Math.min(dur * 0.1, 1.0) : 0;
      if (seekTime > 0.01) {
        try {
          sought = true;
          video.currentTime = seekTime;
          return;
        } catch {
          sought = false;
        }
      }
      if (video.readyState >= 2 && video.videoWidth > 0) {
        captureNow(dur);
      }
    };

    video.onloadeddata = () => {
      if (!sought && video.videoWidth > 0) {
        const dur = Number.isFinite(video.duration) ? video.duration : 0;
        captureNow(dur);
      }
    };

    video.onseeked = () => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      captureNow(dur);
    };

    video.src = url;
  });
}

export function normalizeComputeMode(raw?: unknown): 'auto' | 'gpu' | 'cpu' {
  if (raw === 'gpu' || raw === 'cpu' || raw === 'auto') return raw;
  return 'auto';
}

export function computeModePreferHw(mode?: 'auto' | 'gpu' | 'cpu'): boolean {
  return normalizeComputeMode(mode) !== 'cpu';
}

export function sanitizeOutputSettings(input?: Partial<OutputSettings> | null): OutputSettings {
  const s = input && typeof input === 'object' ? input : {};
  return {
    width: Math.round(clamp(safeFiniteNumber(s.width, DEFAULT_OUTPUT_SETTINGS.width), 320, 7680)),
    height: Math.round(clamp(safeFiniteNumber(s.height, DEFAULT_OUTPUT_SETTINGS.height), 180, 4320)),
    fitMode: s.fitMode === 'cover' ? 'cover' : 'contain',
    defaultTransitionMs: Math.round(
      clamp(
        safeFiniteNumber(s.defaultTransitionMs, DEFAULT_OUTPUT_SETTINGS.defaultTransitionMs),
        0,
        10000
      )
    ),
    selectedMonitorId:
      typeof s.selectedMonitorId === 'string' && s.selectedMonitorId
        ? s.selectedMonitorId
        : 'primary',
    maxLayers: Math.round(
      clamp(safeFiniteNumber(s.maxLayers, DEFAULT_OUTPUT_SETTINGS.maxLayers), 1, 16)
    ),
    confirmDeletes: typeof s.confirmDeletes === 'boolean' ? s.confirmDeletes : true,
    gridSize: normalizeGridSize(s.gridSize),
    autosaveEnabled: typeof s.autosaveEnabled === 'boolean' ? s.autosaveEnabled : true,
    outputEngine: s.outputEngine === 'webview2' ? 'webview2' : 'd3d11',
    computeMode: normalizeComputeMode(s.computeMode),
    performanceMode:
      s.performanceMode === 'low-end' || s.performanceMode === 'high' || s.performanceMode === 'auto'
        ? s.performanceMode
        : 'auto',
    outputAlwaysOnTop: typeof s.outputAlwaysOnTop === 'boolean' ? s.outputAlwaysOnTop : true,
    ecoPreviewWhileOutputOpen:
      typeof s.ecoPreviewWhileOutputOpen === 'boolean' ? s.ecoPreviewWhileOutputOpen : true,
    permissions: normalizePermissions(s.permissions),
    audioInputDeviceId:
      typeof s.audioInputDeviceId === 'string' && s.audioInputDeviceId.trim()
        ? s.audioInputDeviceId.trim()
        : 'default',
    audioInputSensitivity:
      Math.round(clamp(safeFiniteNumber(s.audioInputSensitivity, 1.0), 0.2, 3.0) * 100) / 100,
    askAudioDeviceOnStart:
      typeof s.askAudioDeviceOnStart === 'boolean' ? s.askAudioDeviceOnStart : true,
    outputMapping: normalizeOutputMapping(s.outputMapping),
    spoutEnabled: Boolean(s.spoutEnabled),
    spoutSenderName:
      typeof s.spoutSenderName === 'string' && s.spoutSenderName.trim()
        ? s.spoutSenderName.trim().slice(0, 64)
        : 'VJexa Output',
    ndiEnabled: Boolean(s.ndiEnabled),
    ndiSenderName:
      typeof s.ndiSenderName === 'string' && s.ndiSenderName.trim()
        ? s.ndiSenderName.trim().slice(0, 64)
        : 'VJexa Output',
  };
}

export function loadLocalPreferences(): OutputSettings {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_OUTPUT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<OutputSettings>;
    return sanitizeOutputSettings(parsed);
  } catch {
    return { ...DEFAULT_OUTPUT_SETTINGS };
  }
}

export function saveLocalPreferences(settings: OutputSettings): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(sanitizeOutputSettings(settings)));
  } catch {
    // ignore quota errors
  }
}

export function loadRecentProjects(): RecentProject[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is RecentProject => Boolean(item && typeof item.name === 'string'))
      .slice(0, MAX_RECENT_PROJECTS);
  } catch {
    return [];
  }
}

export function saveRecentProject(entry: RecentProject): RecentProject[] {
  const existing = loadRecentProjects();
  const deduped = existing.filter((item) => {
    if (entry.path && item.path) return item.path !== entry.path;
    return item.name !== entry.name;
  });
  const next = [entry, ...deduped].slice(0, MAX_RECENT_PROJECTS);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function removeRecentProject(target: { name: string; path?: string }): RecentProject[] {
  const next = loadRecentProjects().filter((item) => {
    if (target.path && item.path) return item.path !== target.path;
    return item.name !== target.name;
  });
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function saveAutosave(record: AutosaveRecord): void {
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(record));
  } catch {
    // ignore storage quota errors
  }
}

export function loadAutosave(): AutosaveRecord | null {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AutosaveRecord>;
    if (
      !parsed ||
      !parsed.data ||
      typeof parsed.projectName !== 'string' ||
      !parsed.projectName.trim() ||
      typeof parsed.savedAt !== 'string' ||
      !parsed.savedAt.trim()
    ) {
      return null;
    }
    const data = parseProjectJson(JSON.stringify(parsed.data));
    return {
      savedAt: parsed.savedAt,
      projectName: parsed.projectName,
      projectPath: typeof parsed.projectPath === 'string' ? parsed.projectPath : undefined,
      data,
    };
  } catch {
    return null;
  }
}

export function clearAutosave(): void {
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function serializeProject(
  name: string,
  media: MediaAsset[],
  decks: Deck[],
  layers: LayerState[],
  parallel: boolean,
  masterOpacity: number,
  masterVolume: number,
  masterMute: boolean,
  fadeMs: number,
  settings: OutputSettings
): ProjectData {
  return {
    version: 2,
    appVersion: APP_VERSION,
    name,
    savedAt: new Date().toISOString(),
    parallel,
    masterOpacity: clamp(masterOpacity, 0, 100),
    masterVolume: clamp(masterVolume, 0, 100),
    masterMute,
    fadeMs: Math.round(clamp(fadeMs, 0, 10000)),
    settings: sanitizeOutputSettings(settings),
    media: media.map((m) => ({
      id: m.id,
      path: m.path,
      name: m.name,
      folder: m.folder,
      mediaType: m.mediaType,
      extension: m.extension,
      width: m.width,
      height: m.height,
      codec: m.codec,
      hasAudio: m.hasAudio,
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
        codec: c.codec,
        hasAudio: c.hasAudio,
        duration: c.duration,
        durationSec: c.durationSec,
        volume: clamp(c.volume, 0, 100),
        opacity: clamp(c.opacity, 0, 100),
        blendMode: normalizeBlendMode(c.blendMode),
        loop: c.loop,
        mute: c.mute,
        speed: normalizeSpeed(c.speed),
        inPointSec: c.inPointSec,
        outPointSec: c.outPointSec,
        effects: c.effects ? normalizeLayerEffects(c.effects) : undefined,
        audioMod: c.audioMod ? normalizeAudioMod(c.audioMod) : undefined,
        colorTag: c.colorTag && c.colorTag !== 'none' ? c.colorTag : undefined,
        textConfig: c.textConfig ? normalizeTextConfig(c.textConfig) : undefined,
        visualizerConfig: c.visualizerConfig
          ? normalizeVisualizerConfig(c.visualizerConfig)
          : undefined,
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
      volume: clamp(l.volume, 0, 100),
      opacity: clamp(l.opacity, 0, 100),
      blendMode: normalizeBlendMode(l.blendMode),
      loop: l.loop,
      mute: l.mute,
      speed: normalizeSpeed(l.speed),
      effects: l.effects ? normalizeLayerEffects(l.effects) : undefined,
      audioMod: l.audioMod ? normalizeAudioMod(l.audioMod) : undefined,
      textConfig: l.textConfig ? normalizeTextConfig(l.textConfig) : undefined,
      visualizerConfig: l.visualizerConfig
        ? normalizeVisualizerConfig(l.visualizerConfig)
        : undefined,
    })),
  };
}

export function snapshotProjectState(
  media: MediaAsset[],
  decks: Deck[],
  settings: OutputSettings,
  mix?: {
    parallel: boolean;
    masterOpacity: number;
    masterVolume: number;
    masterMute: boolean;
    fadeMs: number;
  }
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
        blendMode: normalizeBlendMode(c.blendMode),
        loop: c.loop,
        mute: c.mute,
        speed: normalizeSpeed(c.speed),
        inPointSec: c.inPointSec,
        outPointSec: c.outPointSec,
        effects: c.effects ? normalizeLayerEffects(c.effects) : undefined,
        audioMod: c.audioMod ? normalizeAudioMod(c.audioMod) : undefined,
        colorTag: c.colorTag && c.colorTag !== 'none' ? normalizeColorTag(c.colorTag) : 'none',
        textConfig: c.textConfig ? normalizeTextConfig(c.textConfig) : undefined,
        visualizerConfig: c.visualizerConfig
          ? normalizeVisualizerConfig(c.visualizerConfig)
          : undefined,
        fav: Boolean(c.fav),
      })),
    })),
    settings: sanitizeOutputSettings(settings),
    mix: mix
      ? {
          parallel: mix.parallel,
          masterOpacity: mix.masterOpacity,
          masterVolume: mix.masterVolume,
          masterMute: mix.masterMute,
          fadeMs: mix.fadeMs,
        }
      : undefined,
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
 * Parses both VJexa v2 projects and legacy v1 JSON projects cleanly.
 */
export function parseProjectJson(text: string): ProjectData {
  const raw = JSON.parse(text) as Partial<ProjectData> & {
    decks?: Array<{
      id?: string;
      name: string;
      clips?: Array<Record<string, unknown>>;
    }>;
  };
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.decks) || raw.decks.length === 0) {
    throw new Error('This file is not a valid VJexa project.');
  }

  const rawDecks = (raw.decks as unknown[]).filter(
    (d): d is { id?: unknown; name?: unknown; clips?: unknown } =>
      Boolean(d && typeof d === 'object' && !Array.isArray(d))
  );
  if (rawDecks.length === 0) {
    throw new Error('This file is not a valid VJexa project.');
  }

  const inferProjectMediaType = (value: unknown, path: string): MediaType => {
    if (value === 'video' || value === 'image' || value === 'text' || value === 'camera' || value === 'audio') {
      return value;
    }
    return detectMediaType(path) ?? 'video';
  };

  const decks: ProjectData['decks'] = rawDecks.map((d, dIdx) => ({
    id: typeof d.id === 'string' && d.id ? d.id : uid(),
    name: typeof d.name === 'string' && d.name.trim() ? d.name : `Deck ${dIdx + 1}`,
    clips: (Array.isArray(d.clips) ? (d.clips as unknown[]) : [])
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object' && !Array.isArray(c)))
      .map((c) => {
        const path = typeof c.path === 'string' ? c.path : '';
        const inferredType = inferProjectMediaType(c.mediaType, path);
        return {
          id: typeof c.id === 'string' && c.id ? c.id : uid(),
          assetId: typeof c.assetId === 'string' && c.assetId ? c.assetId : uid(),
          path,
          name:
            typeof c.name === 'string' && c.name
              ? c.name
              : stripExtension(getFileName(path)) || 'Untitled Clip',
          folder: typeof c.folder === 'string' && c.folder ? c.folder : getFolderName(path),
          mediaType: inferredType,
          extension:
            typeof c.extension === 'string' && c.extension ? c.extension : getExtension(path),
          width:
            typeof c.width === 'number' && Number.isFinite(c.width) && c.width > 0
              ? c.width
              : undefined,
          height:
            typeof c.height === 'number' && Number.isFinite(c.height) && c.height > 0
              ? c.height
              : undefined,
          codec: typeof c.codec === 'string' ? c.codec : undefined,
          hasAudio:
            typeof c.hasAudio === 'boolean'
              ? c.hasAudio
              : inferredType === 'audio'
                ? true
                : undefined,
          duration: typeof c.duration === 'string' ? c.duration : inferredType === 'image' ? 'Still' : '',
          durationSec:
            typeof c.durationSec === 'number' && Number.isFinite(c.durationSec) && c.durationSec >= 0
              ? c.durationSec
              : 0,
          volume: clamp(
            safeFiniteNumber(c.volume, inferredType === 'video' || inferredType === 'audio' ? 100 : 0),
            0,
            100
          ),
          opacity: clamp(safeFiniteNumber(c.opacity, 100), 0, 100),
          blendMode: normalizeBlendMode(c.blendMode),
          loop: typeof c.loop === 'boolean' ? c.loop : false,
          mute: Boolean(c.mute),
          speed: normalizeSpeed(c.speed),
          inPointSec:
            typeof c.inPointSec === 'number' && Number.isFinite(c.inPointSec) && c.inPointSec >= 0
              ? c.inPointSec
              : undefined,
          outPointSec:
            typeof c.outPointSec === 'number' && Number.isFinite(c.outPointSec) && c.outPointSec > 0
              ? c.outPointSec
              : undefined,
          effects:
            c.effects && typeof c.effects === 'object'
              ? normalizeLayerEffects(c.effects as Partial<LayerEffects>)
              : undefined,
          audioMod:
            c.audioMod && typeof c.audioMod === 'object'
              ? normalizeAudioMod(c.audioMod as Partial<AudioModConfig>)
              : undefined,
          colorTag: normalizeColorTag(c.colorTag),
          textConfig:
            c.textConfig && typeof c.textConfig === 'object'
              ? normalizeTextConfig(c.textConfig as Partial<TextLayerConfig>)
              : undefined,
          visualizerConfig:
            c.visualizerConfig && typeof c.visualizerConfig === 'object'
              ? normalizeVisualizerConfig(c.visualizerConfig as Partial<VisualizerConfig>)
              : inferredType === 'audio'
                ? { ...DEFAULT_VISUALIZER_CONFIG, source: 'clip' }
                : undefined,
          fav: Boolean(c.fav),
        };
      }),
  }));

  const media: ProjectData['media'] = Array.isArray(raw.media)
    ? raw.media
        .filter((m): m is MediaAsset => Boolean(m && typeof m === 'object' && !Array.isArray(m)))
        .map((m) => {
          const mPath = typeof m.path === 'string' ? m.path : '';
          const inferredType = inferProjectMediaType(m.mediaType, mPath);
          return {
            id: typeof m.id === 'string' && m.id ? m.id : uid(),
            path: mPath,
            name:
              typeof m.name === 'string' && m.name ? m.name : stripExtension(getFileName(mPath)),
            folder: typeof m.folder === 'string' && m.folder ? m.folder : getFolderName(mPath),
            mediaType: inferredType,
            extension:
              typeof m.extension === 'string' && m.extension ? m.extension : getExtension(mPath),
            width:
              typeof m.width === 'number' && Number.isFinite(m.width) && m.width > 0
                ? m.width
                : undefined,
            height:
              typeof m.height === 'number' && Number.isFinite(m.height) && m.height > 0
                ? m.height
                : undefined,
            codec: typeof m.codec === 'string' ? m.codec : undefined,
            hasAudio:
              typeof m.hasAudio === 'boolean'
                ? m.hasAudio
                : inferredType === 'audio'
                  ? true
                  : undefined,
            duration: typeof m.duration === 'string' ? m.duration : '',
            durationSec:
              typeof m.durationSec === 'number' && Number.isFinite(m.durationSec) && m.durationSec >= 0
                ? m.durationSec
                : 0,
            fav: Boolean(m.fav),
          };
        })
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
          codec: c.codec,
          hasAudio: c.hasAudio,
          duration: c.duration,
          durationSec: c.durationSec,
          fav: c.fav,
        }))
      );

  // Deduplicate media by path and drop empty paths
  const seen = new Set<string>();
  const dedupedMedia = media.filter((m) => {
    if (!m.path || seen.has(m.path)) return false;
    seen.add(m.path);
    return true;
  });

  const sanitizedSettings = sanitizeOutputSettings(raw.settings);

  return {
    version: 2,
    appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : undefined,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : 'show.json',
    savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : new Date().toISOString(),
    parallel: raw.parallel !== undefined ? Boolean(raw.parallel) : false,
    masterOpacity: clamp(safeFiniteNumber(raw.masterOpacity, 100), 0, 100),
    masterVolume: clamp(safeFiniteNumber(raw.masterVolume, 100), 0, 100),
    masterMute: Boolean(raw.masterMute),
    fadeMs: Math.round(
      clamp(safeFiniteNumber(raw.fadeMs, sanitizedSettings.defaultTransitionMs), 0, 10000)
    ),
    settings: sanitizedSettings,
    media: dedupedMedia,
    decks,
    layers: Array.isArray(raw.layers)
      ? raw.layers
          .filter((l): l is LayerState => Boolean(l && typeof l === 'object' && !Array.isArray(l)))
          .map((l, idx) => {
            const path = typeof l.path === 'string' ? l.path : '';
            const mediaType = inferProjectMediaType(l.mediaType, path);
            return {
              id: typeof l.id === 'string' && l.id ? l.id : uid(),
              name: typeof l.name === 'string' && l.name.trim() ? l.name : `Layer ${idx + 1}`,
              clipId: typeof l.clipId === 'string' ? l.clipId : null,
              assetId: typeof l.assetId === 'string' ? l.assetId : null,
              path,
              mediaType,
              sourceUrl: typeof l.sourceUrl === 'string' ? l.sourceUrl : '',
              zIndex: Math.round(safeFiniteNumber(l.zIndex, idx)),
              enabled: typeof l.enabled === 'boolean' ? l.enabled : true,
              playing: Boolean(l.playing),
              ended: typeof l.ended === 'boolean' ? l.ended : undefined,
              fadeFactor: clamp(safeFiniteNumber(l.fadeFactor, 1), 0, 1),
              fadingOut: typeof l.fadingOut === 'boolean' ? l.fadingOut : undefined,
              loop: typeof l.loop === 'boolean' ? l.loop : false,
              mute: Boolean(l.mute),
              speed: normalizeSpeed(l.speed),
              inPointSec:
                typeof l.inPointSec === 'number' && Number.isFinite(l.inPointSec) && l.inPointSec >= 0
                  ? l.inPointSec
                  : undefined,
              outPointSec:
                typeof l.outPointSec === 'number' && Number.isFinite(l.outPointSec) && l.outPointSec > 0
                  ? l.outPointSec
                  : undefined,
              volume: clamp(safeFiniteNumber(l.volume, 100), 0, 100),
              opacity: clamp(safeFiniteNumber(l.opacity, 100), 0, 100),
              blendMode: normalizeBlendMode(l.blendMode),
              effects:
                l.effects && typeof l.effects === 'object'
                  ? normalizeLayerEffects(l.effects)
                  : undefined,
              audioMod:
                l.audioMod && typeof l.audioMod === 'object'
                  ? normalizeAudioMod(l.audioMod)
                  : undefined,
              textConfig:
                l.textConfig && typeof l.textConfig === 'object'
                  ? normalizeTextConfig(l.textConfig)
                  : undefined,
              visualizerConfig:
                l.visualizerConfig && typeof l.visualizerConfig === 'object'
                  ? normalizeVisualizerConfig(l.visualizerConfig)
                  : mediaType === 'audio'
                    ? { ...DEFAULT_VISUALIZER_CONFIG, source: 'clip' }
                    : undefined,
              positionMs: Math.max(0, Math.round(safeFiniteNumber(l.positionMs, 0))),
              durationMs: Math.max(0, Math.round(safeFiniteNumber(l.durationMs, 0))),
              error: typeof l.error === 'string' ? l.error : undefined,
            };
          })
      : [],
  };
}

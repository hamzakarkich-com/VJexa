import type { PerformanceMode } from '../types';

export type ResolvedPerformanceTier = 'low-end' | 'high';

export interface HardwareHints {
  hardwareConcurrency?: number | null;
  deviceMemory?: number | null;
  gpuClass?: string | null;
  gpuRenderer?: string | null;
}

export interface PerformanceProfile {
  mode: PerformanceMode;
  tier: ResolvedPerformanceTier;
  maxOutputCanvasWidth: number;
  maxOutputCanvasHeight: number;
  smoothingQuality: 'low' | 'medium' | 'high';
  previewFpsCap: number | undefined;
  outputFpsCap: number;
  maxBlurPx: number;
  disableHeavyCss: boolean;
  imageCacheMaxEntries: number;
  imageCacheMaxBytes: number;
  reason: string;
}

export interface WindowTopmostFlags {
  alwaysOnTop: boolean;
  noActivate: boolean;
  showWindow: boolean;
  skipTaskbar: boolean;
}

const LOW_END_GPU_RE =
  /\b(intel\b.*\b(hd|uhd|iris|graphics)|integratedintel|software|swiftshader|llvmpipe|microsoft basic|warp)\b/i;

export function normalizePerformanceMode(raw?: unknown): PerformanceMode {
  if (raw === 'low-end' || raw === 'high' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

export function readBrowserHardwareHints(): HardwareHints {
  const hints: HardwareHints = {};
  if (typeof navigator !== 'undefined') {
    if (typeof navigator.hardwareConcurrency === 'number' && Number.isFinite(navigator.hardwareConcurrency)) {
      hints.hardwareConcurrency = navigator.hardwareConcurrency;
    }
    const navWithMem = navigator as Navigator & { deviceMemory?: number };
    if (typeof navWithMem.deviceMemory === 'number' && Number.isFinite(navWithMem.deviceMemory)) {
      hints.deviceMemory = navWithMem.deviceMemory;
    }
  }
  return hints;
}

export function detectHardwarePerformanceTier(hints?: HardwareHints): {
  tier: ResolvedPerformanceTier;
  reason: string;
} {
  const h = hints ?? readBrowserHardwareHints();
  const cores = typeof h.hardwareConcurrency === 'number' && h.hardwareConcurrency > 0 ? h.hardwareConcurrency : null;
  const memoryGb = typeof h.deviceMemory === 'number' && h.deviceMemory > 0 ? h.deviceMemory : null;
  const gpuText = `${h.gpuClass ?? ''} ${h.gpuRenderer ?? ''}`.trim();

  if (gpuText && /\b(software|swiftshader|llvmpipe|microsoft basic|warp)\b/i.test(gpuText)) {
    return { tier: 'low-end', reason: 'Software renderer detected' };
  }
  if (gpuText && LOW_END_GPU_RE.test(gpuText)) {
    return { tier: 'low-end', reason: 'Integrated Intel/basic GPU detected' };
  }
  if (cores !== null && cores <= 4) {
    return { tier: 'low-end', reason: `${cores} CPU threads detected` };
  }
  if (memoryGb !== null && memoryGb <= 4) {
    return { tier: 'low-end', reason: `${memoryGb} GB RAM detected` };
  }
  return { tier: 'high', reason: 'Standard/dedicated hardware detected' };
}

export function resolvePerformanceProfile(
  mode?: PerformanceMode | string | null,
  hints?: HardwareHints
): PerformanceProfile {
  const normalized = normalizePerformanceMode(mode);
  const auto = detectHardwarePerformanceTier(hints);
  const tier: ResolvedPerformanceTier = normalized === 'auto' ? auto.tier : normalized;
  const reason =
    normalized === 'auto'
      ? `Auto (${auto.reason})`
      : normalized === 'low-end'
        ? 'Forced Low-End mode'
        : 'Forced High Quality mode';

  if (tier === 'low-end') {
    return {
      mode: normalized,
      tier: 'low-end',
      maxOutputCanvasWidth: 1280,
      maxOutputCanvasHeight: 720,
      smoothingQuality: 'low',
      previewFpsCap: 15,
      outputFpsCap: 30,
      maxBlurPx: 4,
      disableHeavyCss: true,
      imageCacheMaxEntries: 6,
      imageCacheMaxBytes: 32 * 1024 * 1024,
      reason,
    };
  }

  return {
    mode: normalized,
    tier: 'high',
    maxOutputCanvasWidth: 3840,
    maxOutputCanvasHeight: 2160,
    smoothingQuality: 'high',
    previewFpsCap: undefined,
    outputFpsCap: 60,
    maxBlurPx: 20,
    disableHeavyCss: false,
    imageCacheMaxEntries: 12,
    imageCacheMaxBytes: 64 * 1024 * 1024,
    reason,
  };
}

/**
 * Computes Canvas2D backing dimensions capped by the performance profile while preserving
 * aspect ratio and never upscaling smaller configured resolutions.
 */
export function computeOutputCanvasDimensions(
  width: number,
  height: number,
  profile: Pick<PerformanceProfile, 'maxOutputCanvasWidth' | 'maxOutputCanvasHeight'>
): { width: number; height: number } {
  const safeW = Number.isFinite(width) && width > 0 ? width : 1920;
  const safeH = Number.isFinite(height) && height > 0 ? height : 1080;
  const maxW = Math.max(320, profile.maxOutputCanvasWidth);
  const maxH = Math.max(180, profile.maxOutputCanvasHeight);
  const scale = Math.min(1, maxW / safeW, maxH / safeH);
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

/**
 * Focus-safe topmost window ordering policy shared across WebView2 and native D3D11 outputs.
 */
export function resolveWindowTopmostFlags(alwaysOnTop?: boolean | null): WindowTopmostFlags {
  return {
    alwaysOnTop: alwaysOnTop !== false,
    noActivate: true,
    showWindow: true,
    skipTaskbar: true,
  };
}

/**
 * Resolves preview canvas backing resolution and FPS cap.
 * When Screen 2 output is open and eco preview is enabled, caps preview to
 * 15 FPS at up to 960x540 to leave GPU/CPU headroom for the live output.
 */
export function resolvePreviewConfig(input: {
  outputOpen: boolean;
  ecoPreviewWhileOutputOpen?: boolean;
  width: number;
  height: number;
  profile: Pick<PerformanceProfile, 'previewFpsCap'>;
}): { width: number; height: number; fpsCap: number | undefined } {
  const ecoActive = input.outputOpen && input.ecoPreviewWhileOutputOpen !== false;
  return {
    width: Math.min(ecoActive ? 960 : 1280, input.width),
    height: Math.min(ecoActive ? 540 : 720, input.height),
    fpsCap: ecoActive ? 15 : input.profile.previewFpsCap,
  };
}


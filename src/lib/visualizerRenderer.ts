import type { VisualizerConfig, VisualizerSyncFrame } from '../types';
import { clamp, normalizeVisualizerConfig } from './media';

export { normalizeVisualizerConfig };

export interface VisualizerRenderData {
  bins: ArrayLike<number>;
  wave: ArrayLike<number>;
  bass?: number;
  mid?: number;
  high?: number;
}

const SILENT_DATA: VisualizerSyncFrame = {
  bins: [],
  wave: [],
  bass: 0,
  mid: 0,
  high: 0,
};

function readScaledBin(bins: ArrayLike<number>, index: number, total: number, sensitivity: number): number {
  const len = bins.length;
  if (len === 0) return 0;
  // Use lower 78% of FFT bins so musical frequencies fill the whole width.
  const usable = Math.max(1, Math.floor(len * 0.78));
  const pos = Math.min(usable - 1, Math.floor((index / Math.max(1, total)) * usable));
  const raw = Number(bins[pos] ?? 0);
  if (!Number.isFinite(raw)) return 0;
  return clamp((raw / 255) * sensitivity, 0, 1);
}

function readWaveSample(wave: ArrayLike<number>, index: number, total: number, sensitivity: number): number {
  const len = wave.length;
  if (len === 0) return 0;
  const pos = Math.min(len - 1, Math.floor((index / Math.max(1, total)) * len));
  const raw = Number(wave[pos] ?? 128);
  if (!Number.isFinite(raw)) return 0;
  return clamp(((raw - 128) / 128) * sensitivity, -1, 1);
}

const gradientCache = new WeakMap<
  CanvasRenderingContext2D,
  Map<string, CanvasGradient | string>
>();

function makeLinearGradient(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  primary: string,
  secondary: string
): CanvasGradient | string {
  if (typeof ctx.createLinearGradient !== 'function') return primary;
  const key = `${Math.round(x0)}|${Math.round(y0)}|${Math.round(x1)}|${Math.round(y1)}|${primary}|${secondary}`;
  let perCtx = gradientCache.get(ctx);
  if (!perCtx) {
    perCtx = new Map();
    gradientCache.set(ctx, perCtx);
  }
  const cached = perCtx.get(key);
  if (cached !== undefined) return cached;
  const grad = ctx.createLinearGradient(x0, y0, x1, y1);
  grad.addColorStop(0, primary);
  grad.addColorStop(1, secondary);
  if (perCtx.size >= 16) {
    const oldest = perCtx.keys().next().value;
    if (oldest !== undefined) perCtx.delete(oldest);
  }
  perCtx.set(key, grad);
  return grad;
}

/**
 * Computes a fast, zero-allocation cache signature covering visualizer config
 * plus every FFT bin and waveform sample (FNV-1a 32-bit hash) so mid/high band
 * or waveform updates always invalidate cached WebGL overlay textures.
 */
export function computeVisualizerFrameSignature(
  cfg: VisualizerConfig,
  rawData?: VisualizerRenderData | null
): string {
  const base = `${cfg.mode}|${cfg.primaryColor}|${cfg.secondaryColor}|${cfg.sensitivity}|${cfg.smoothing}|${cfg.thickness}|${cfg.glow ? 1 : 0}|${cfg.offsetX ?? 0}|${cfg.offsetY ?? 0}|${cfg.scale ?? 1}`;
  if (!rawData) return `${base}|idle`;

  let hash = 0x811c9dc5;
  const mix = (value: number) => {
    const v = Number.isFinite(value) ? (value | 0) : 0;
    hash ^= v & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (v >>> 8) & 0xff;
    hash = Math.imul(hash, 0x01000193);
  };

  mix(Math.round((rawData.bass ?? 0) * 255));
  mix(Math.round((rawData.mid ?? 0) * 255));
  mix(Math.round((rawData.high ?? 0) * 255));

  const bins = rawData.bins ?? [];
  mix(bins.length);
  for (let i = 0; i < bins.length; i += 1) {
    mix(bins[i]);
  }

  const wave = rawData.wave ?? [];
  mix(wave.length);
  for (let i = 0; i < wave.length; i += 1) {
    mix(wave[i]);
  }

  return `${base}|${(hash >>> 0).toString(16)}`;
}

/**
 * Draws a crisp, lag-free real-time audio visualizer onto any Canvas2D context.
 * Supports `waveform`, `bars`, `circle`, and `mirror-bars`, renders safely on
 * empty/silent data, batches circle spokes into a single path, caches gradients,
 * and uses a fast 2-pass glow instead of expensive per-primitive `shadowBlur`.
 */
export function drawAudioVisualizer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  rawConfig?: Partial<VisualizerConfig> | null,
  rawData?: VisualizerRenderData | null
): void {
  if (width <= 0 || height <= 0) return;
  const cfg = normalizeVisualizerConfig(rawConfig);
  const data = rawData ?? SILENT_DATA;
  const bins = data.bins ?? [];
  const wave = data.wave ?? [];
  const scaleUnit = Math.min(width, height) / 1080;
  const lineWidth = Math.max(1, cfg.thickness * Math.max(0.75, scaleUnit));

  ctx.save();
  const offsetX = cfg.offsetX ?? 0;
  const offsetY = cfg.offsetY ?? 0;
  const scale = cfg.scale ?? 1;
  if (offsetX !== 0 || offsetY !== 0 || scale !== 1) {
    const pivotX = width * 0.5;
    const pivotY = cfg.mode === 'bars' ? height * 0.88 : height * 0.5;
    const tx = (offsetX / 100) * width;
    const ty = (offsetY / 100) * height;
    if (typeof ctx.translate === 'function') {
      ctx.translate(pivotX + tx, pivotY + ty);
      if (typeof ctx.scale === 'function' && scale !== 1) {
        ctx.scale(scale, scale);
      }
      ctx.translate(-pivotX, -pivotY);
    }
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowBlur = 0;

  const prevAlpha = typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1;
  const glowPad = Math.max(2, Math.round(4 * Math.max(0.7, scaleUnit)));

  switch (cfg.mode) {
    case 'waveform': {
      const points = 64;
      const padX = width * 0.06;
      const spanW = width - padX * 2;
      const centerY = height * 0.5;
      const amp = height * 0.34;
      const stroke = makeLinearGradient(
        ctx,
        padX,
        centerY,
        padX + spanW,
        centerY,
        cfg.primaryColor,
        cfg.secondaryColor
      );
      ctx.strokeStyle = stroke;
      ctx.beginPath();
      for (let i = 0; i < points; i += 1) {
        const t = i / (points - 1);
        const x = padX + t * spanW;
        const y = centerY + readWaveSample(wave, i, points, cfg.sensitivity) * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      if (cfg.glow) {
        ctx.globalAlpha = prevAlpha * 0.28;
        ctx.lineWidth = lineWidth * 3.2;
        ctx.stroke();
        ctx.globalAlpha = prevAlpha;
      }
      ctx.lineWidth = lineWidth;
      ctx.stroke();
      break;
    }

    case 'bars': {
      const barCount = 32;
      const padX = width * 0.08;
      const baseY = height * 0.88;
      const maxH = height * 0.7;
      const totalW = width - padX * 2;
      const slotW = totalW / barCount;
      const barW = Math.max(2, slotW * 0.68);
      const fill = makeLinearGradient(
        ctx,
        0,
        baseY,
        0,
        baseY - maxH,
        cfg.primaryColor,
        cfg.secondaryColor
      );
      const barX = new Float32Array(barCount);
      const barH = new Float32Array(barCount);
      for (let i = 0; i < barCount; i += 1) {
        const v = readScaledBin(bins, i, barCount, cfg.sensitivity);
        barH[i] = Math.max(3, v * maxH);
        barX[i] = padX + i * slotW + (slotW - barW) * 0.5;
      }
      ctx.fillStyle = fill;
      if (cfg.glow) {
        ctx.globalAlpha = prevAlpha * 0.22;
        for (let i = 0; i < barCount; i += 1) {
          ctx.fillRect(
            barX[i] - glowPad,
            baseY - barH[i] - glowPad,
            barW + glowPad * 2,
            barH[i] + glowPad
          );
        }
        ctx.globalAlpha = prevAlpha;
      }
      for (let i = 0; i < barCount; i += 1) {
        ctx.fillRect(barX[i], baseY - barH[i], barW, barH[i]);
      }
      break;
    }

    case 'mirror-bars': {
      const barCount = 32;
      const padX = width * 0.08;
      const centerY = height * 0.5;
      const maxHalfH = height * 0.36;
      const totalW = width - padX * 2;
      const slotW = totalW / barCount;
      const barW = Math.max(2, slotW * 0.66);
      const fill = makeLinearGradient(
        ctx,
        padX,
        centerY - maxHalfH,
        padX + totalW,
        centerY + maxHalfH,
        cfg.primaryColor,
        cfg.secondaryColor
      );
      const barX = new Float32Array(barCount);
      const barHalf = new Float32Array(barCount);
      for (let i = 0; i < barCount; i += 1) {
        const v = readScaledBin(bins, i, barCount, cfg.sensitivity);
        barHalf[i] = Math.max(2, v * maxHalfH);
        barX[i] = padX + i * slotW + (slotW - barW) * 0.5;
      }
      ctx.fillStyle = fill;
      if (cfg.glow) {
        ctx.globalAlpha = prevAlpha * 0.22;
        for (let i = 0; i < barCount; i += 1) {
          ctx.fillRect(
            barX[i] - glowPad,
            centerY - barHalf[i] - glowPad,
            barW + glowPad * 2,
            (barHalf[i] + glowPad) * 2
          );
        }
        ctx.globalAlpha = prevAlpha;
      }
      for (let i = 0; i < barCount; i += 1) {
        ctx.fillRect(barX[i], centerY - barHalf[i], barW, barHalf[i] * 2);
      }
      break;
    }

    case 'circle': {
      const spokes = 48;
      const cx = width * 0.5;
      const cy = height * 0.5;
      const bassBoost = clamp((data.bass ?? 0) * cfg.sensitivity * 0.14, 0, 0.2);
      const baseRadius = Math.min(width, height) * (0.2 + bassBoost);
      const maxOut = Math.min(width, height) * 0.22;
      const stroke = makeLinearGradient(
        ctx,
        cx - baseRadius,
        cy - baseRadius,
        cx + baseRadius,
        cy + baseRadius,
        cfg.primaryColor,
        cfg.secondaryColor
      );
      ctx.strokeStyle = stroke;

      const r0 = baseRadius + 4 * Math.max(0.7, scaleUnit);
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius, 0, Math.PI * 2);
      if (cfg.glow) {
        ctx.globalAlpha = prevAlpha * 0.26;
        ctx.lineWidth = Math.max(3, lineWidth * 2.8);
        ctx.stroke();
        ctx.globalAlpha = prevAlpha;
      }
      ctx.lineWidth = Math.max(1.5, lineWidth * 0.9);
      ctx.stroke();

      // Batch all 48 radial spokes into a single beginPath() + stroke() draw call.
      ctx.beginPath();
      for (let i = 0; i < spokes; i += 1) {
        const v = readScaledBin(bins, i, spokes, cfg.sensitivity);
        const angle = (i / spokes) * Math.PI * 2 - Math.PI / 2;
        const r1 = r0 + Math.max(3, v * maxOut);
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        ctx.moveTo(cx + cosA * r0, cy + sinA * r0);
        ctx.lineTo(cx + cosA * r1, cy + sinA * r1);
      }
      if (cfg.glow) {
        ctx.globalAlpha = prevAlpha * 0.26;
        ctx.lineWidth = Math.max(3, lineWidth * 2.8);
        ctx.stroke();
        ctx.globalAlpha = prevAlpha;
      }
      ctx.lineWidth = Math.max(1.5, lineWidth);
      ctx.stroke();
      break;
    }
  }

  ctx.globalAlpha = prevAlpha;
  ctx.shadowBlur = 0;
  ctx.restore();
}

export interface Point2D {
  x: number;
  y: number;
}

export interface SourceCropRect {
  /** Normalized left edge [0..1]. */
  x: number;
  /** Normalized top edge [0..1]. */
  y: number;
  /** Normalized width (0.01..1]. */
  w: number;
  /** Normalized height (0.01..1]. */
  h: number;
}

export interface OutputSliceConfig {
  id: string;
  name: string;
  enabled: boolean;
  bypass?: boolean;
  srcRect: SourceCropRect;
  topLeft: Point2D;
  topRight: Point2D;
  bottomRight: Point2D;
  bottomLeft: Point2D;
  softEdgeLeft?: number;
  softEdgeRight?: number;
  softEdgeTop?: number;
  softEdgeBottom?: number;
  /** Edge-blend gamma curve (0.5..3.0, default 2.0). */
  softEdgeGamma?: number;
  /** Per-slice brightness multiplier (0..2.0, default 1.0). */
  brightness?: number;
  flipX?: boolean;
  flipY?: boolean;
}

export interface OutputMappingConfig {
  enabled: boolean;
  /** Normalized [0..1] quad corners in top-left-origin screen space (legacy single-quad fallback). */
  topLeft: Point2D;
  topRight: Point2D;
  bottomRight: Point2D;
  bottomLeft: Point2D;
  /** Optional edge-softness blend margins (0..0.4, default 0). */
  softEdgeLeft?: number;
  softEdgeRight?: number;
  softEdgeTop?: number;
  softEdgeBottom?: number;
  /** Edge-blend gamma curve for single-quad mode (0.5..3.0, default 2.0). */
  softEdgeGamma?: number;
  /** Built-in alignment grid test pattern overlay toggle. */
  testPattern?: boolean;
  /** Optional multi-slice output mapping list (empty/omitted = legacy single quad). */
  slices?: OutputSliceConfig[];
}

export const MAX_OUTPUT_SLICES = 8;

/** Row-major 3x3 matrix tuple. */
export type Matrix3x3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

export const IDENTITY_MAT3: Matrix3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export const DEFAULT_SOURCE_RECT: SourceCropRect = { x: 0, y: 0, w: 1, h: 1 };

export const DEFAULT_OUTPUT_MAPPING: OutputMappingConfig = {
  enabled: false,
  topLeft: { x: 0, y: 0 },
  topRight: { x: 1, y: 0 },
  bottomRight: { x: 1, y: 1 },
  bottomLeft: { x: 0, y: 1 },
  softEdgeLeft: 0,
  softEdgeRight: 0,
  softEdgeTop: 0,
  softEdgeBottom: 0,
  softEdgeGamma: 2.0,
  testPattern: false,
  slices: [],
};

function clampRange(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function normalizeCorner(input: unknown, fallback: Point2D): Point2D {
  if (!input || typeof input !== 'object') return { ...fallback };
  const p = input as { x?: unknown; y?: unknown };
  return {
    x: round4(clampRange(p.x, -0.5, 1.5, fallback.x)),
    y: round4(clampRange(p.y, -0.5, 1.5, fallback.y)),
  };
}

export function normalizeSourceRect(input?: Partial<SourceCropRect> | null): SourceCropRect {
  const raw = input && typeof input === 'object' ? input : {};
  const x = round4(clampRange(raw.x, 0, 0.99, 0));
  const y = round4(clampRange(raw.y, 0, 0.99, 0));
  const maxW = Math.max(0.01, 1 - x);
  const maxH = Math.max(0.01, 1 - y);
  const w = round4(clampRange(raw.w, 0.01, maxW, maxW));
  const h = round4(clampRange(raw.h, 0.01, maxH, maxH));
  return { x, y, w, h };
}

export function createDefaultOutputSlice(
  index = 0,
  override?: Partial<OutputSliceConfig>
): OutputSliceConfig {
  return normalizeOutputSlice({
    id: override?.id ?? `slice-${index + 1}`,
    name: override?.name ?? `Slice ${index + 1}`,
    enabled: override?.enabled ?? true,
    bypass: override?.bypass ?? false,
    srcRect: override?.srcRect ?? { ...DEFAULT_SOURCE_RECT },
    topLeft: override?.topLeft ?? { ...DEFAULT_OUTPUT_MAPPING.topLeft },
    topRight: override?.topRight ?? { ...DEFAULT_OUTPUT_MAPPING.topRight },
    bottomRight: override?.bottomRight ?? { ...DEFAULT_OUTPUT_MAPPING.bottomRight },
    bottomLeft: override?.bottomLeft ?? { ...DEFAULT_OUTPUT_MAPPING.bottomLeft },
    softEdgeLeft: override?.softEdgeLeft ?? 0,
    softEdgeRight: override?.softEdgeRight ?? 0,
    softEdgeTop: override?.softEdgeTop ?? 0,
    softEdgeBottom: override?.softEdgeBottom ?? 0,
    softEdgeGamma: override?.softEdgeGamma ?? 2.0,
    brightness: override?.brightness ?? 1.0,
    flipX: override?.flipX ?? false,
    flipY: override?.flipY ?? false,
  });
}

export function normalizeOutputSlice(
  input?: Partial<OutputSliceConfig> | null,
  fallbackIndex = 0
): OutputSliceConfig {
  const raw = input && typeof input === 'object' ? input : {};
  const idStr = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : `slice-${fallbackIndex + 1}`;
  const nameStr = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 64) : `Slice ${fallbackIndex + 1}`;
  return {
    id: idStr,
    name: nameStr,
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
    bypass: Boolean(raw.bypass),
    srcRect: normalizeSourceRect(raw.srcRect),
    topLeft: normalizeCorner(raw.topLeft, DEFAULT_OUTPUT_MAPPING.topLeft),
    topRight: normalizeCorner(raw.topRight, DEFAULT_OUTPUT_MAPPING.topRight),
    bottomRight: normalizeCorner(raw.bottomRight, DEFAULT_OUTPUT_MAPPING.bottomRight),
    bottomLeft: normalizeCorner(raw.bottomLeft, DEFAULT_OUTPUT_MAPPING.bottomLeft),
    softEdgeLeft: round3(clampRange(raw.softEdgeLeft, 0, 0.4, 0)),
    softEdgeRight: round3(clampRange(raw.softEdgeRight, 0, 0.4, 0)),
    softEdgeTop: round3(clampRange(raw.softEdgeTop, 0, 0.4, 0)),
    softEdgeBottom: round3(clampRange(raw.softEdgeBottom, 0, 0.4, 0)),
    softEdgeGamma: round3(clampRange(raw.softEdgeGamma, 0.5, 3.0, 2.0)),
    brightness: round3(clampRange(raw.brightness, 0, 2.0, 1.0)),
    flipX: Boolean(raw.flipX),
    flipY: Boolean(raw.flipY),
  };
}

export function normalizeOutputMapping(
  input?: Partial<OutputMappingConfig> | null
): OutputMappingConfig {
  const raw = input && typeof input === 'object' ? input : {};
  const rawSlices = Array.isArray(raw.slices) ? raw.slices.slice(0, MAX_OUTPUT_SLICES) : [];
  const slices = rawSlices.map((s, idx) => normalizeOutputSlice(s, idx));
  return {
    enabled: Boolean(raw.enabled),
    topLeft: normalizeCorner(raw.topLeft, DEFAULT_OUTPUT_MAPPING.topLeft),
    topRight: normalizeCorner(raw.topRight, DEFAULT_OUTPUT_MAPPING.topRight),
    bottomRight: normalizeCorner(raw.bottomRight, DEFAULT_OUTPUT_MAPPING.bottomRight),
    bottomLeft: normalizeCorner(raw.bottomLeft, DEFAULT_OUTPUT_MAPPING.bottomLeft),
    softEdgeLeft: round3(clampRange(raw.softEdgeLeft, 0, 0.4, 0)),
    softEdgeRight: round3(clampRange(raw.softEdgeRight, 0, 0.4, 0)),
    softEdgeTop: round3(clampRange(raw.softEdgeTop, 0, 0.4, 0)),
    softEdgeBottom: round3(clampRange(raw.softEdgeBottom, 0, 0.4, 0)),
    softEdgeGamma: round3(clampRange(raw.softEdgeGamma, 0.5, 3.0, 2.0)),
    testPattern: Boolean(raw.testPattern),
    slices,
  };
}

export function isIdentitySlice(slice: OutputSliceConfig): boolean {
  const eps = 1e-4;
  if (slice.bypass || !slice.enabled) return true;
  return (
    Math.abs(slice.srcRect.x) <= eps &&
    Math.abs(slice.srcRect.y) <= eps &&
    Math.abs(slice.srcRect.w - 1) <= eps &&
    Math.abs(slice.srcRect.h - 1) <= eps &&
    Math.abs(slice.topLeft.x - 0) <= eps &&
    Math.abs(slice.topLeft.y - 0) <= eps &&
    Math.abs(slice.topRight.x - 1) <= eps &&
    Math.abs(slice.topRight.y - 0) <= eps &&
    Math.abs(slice.bottomRight.x - 1) <= eps &&
    Math.abs(slice.bottomRight.y - 1) <= eps &&
    Math.abs(slice.bottomLeft.x - 0) <= eps &&
    Math.abs(slice.bottomLeft.y - 1) <= eps &&
    (slice.softEdgeLeft ?? 0) <= eps &&
    (slice.softEdgeRight ?? 0) <= eps &&
    (slice.softEdgeTop ?? 0) <= eps &&
    (slice.softEdgeBottom ?? 0) <= eps &&
    Math.abs((slice.brightness ?? 1) - 1) <= eps &&
    !slice.flipX &&
    !slice.flipY
  );
}

/**
 * Resolves the active renderable slices list.
 * When `slices` is empty/undefined, synthesizes a single legacy slice from the top-level quad.
 */
export function resolveActiveSlices(cfg?: Partial<OutputMappingConfig> | null): OutputSliceConfig[] {
  const m = normalizeOutputMapping(cfg);
  if (m.slices && m.slices.length > 0) {
    return m.slices.filter((s) => s.enabled);
  }
  return [
    normalizeOutputSlice({
      id: 'default',
      name: 'Main',
      enabled: true,
      bypass: false,
      srcRect: DEFAULT_SOURCE_RECT,
      topLeft: m.topLeft,
      topRight: m.topRight,
      bottomRight: m.bottomRight,
      bottomLeft: m.bottomLeft,
      softEdgeLeft: m.softEdgeLeft,
      softEdgeRight: m.softEdgeRight,
      softEdgeTop: m.softEdgeTop,
      softEdgeBottom: m.softEdgeBottom,
      softEdgeGamma: m.softEdgeGamma,
      brightness: 1,
      flipX: false,
      flipY: false,
    }),
  ];
}

export function isIdentityOutputMapping(cfg?: Partial<OutputMappingConfig> | null): boolean {
  if (!cfg || !cfg.enabled) return true;
  const m = normalizeOutputMapping(cfg);
  if (m.testPattern) return false;
  if (m.slices && m.slices.length > 0) {
    // Non-empty slice list engages multi-slice pass whenever any slice is non-identity or disabled/bypassed.
    if (m.slices.length !== 1) return false;
    return isIdentitySlice(m.slices[0]);
  }
  const eps = 1e-4;
  return (
    Math.abs(m.topLeft.x - 0) <= eps &&
    Math.abs(m.topLeft.y - 0) <= eps &&
    Math.abs(m.topRight.x - 1) <= eps &&
    Math.abs(m.topRight.y - 0) <= eps &&
    Math.abs(m.bottomRight.x - 1) <= eps &&
    Math.abs(m.bottomRight.y - 1) <= eps &&
    Math.abs(m.bottomLeft.x - 0) <= eps &&
    Math.abs(m.bottomLeft.y - 1) <= eps &&
    (m.softEdgeLeft ?? 0) <= eps &&
    (m.softEdgeRight ?? 0) <= eps &&
    (m.softEdgeTop ?? 0) <= eps &&
    (m.softEdgeBottom ?? 0) <= eps
  );
}

function cross2d(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function isConvexPositiveQuad(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D): boolean {
  const pts = [p0, p1, p2, p3];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  }
  let area2 = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const turn = cross2d(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y);
    if (turn <= 1e-6) return false;
    area2 += cross2d(a.x, a.y, b.x, b.y);
  }
  return Math.abs(area2) * 0.5 > 1e-4;
}

export function invertMat3(m: Matrix3x3): Matrix3x3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-7) return null;
  const invDet = 1 / det;
  const out: Matrix3x3 = [
    A * invDet, D * invDet, G * invDet,
    B * invDet, E * invDet, H * invDet,
    C * invDet, F * invDet, I * invDet,
  ];
  for (let k = 0; k < 9; k += 1) {
    if (!Number.isFinite(out[k])) return null;
  }
  if (Math.abs(out[8]) > 1e-6) {
    const s = 1 / out[8];
    for (let k = 0; k < 9; k += 1) out[k] *= s;
  }
  return out;
}

export function projectPoint(m: Matrix3x3, p: Point2D): Point2D | null {
  const w = m[6] * p.x + m[7] * p.y + m[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-6) return null;
  const x = (m[0] * p.x + m[1] * p.y + m[2]) / w;
  const y = (m[3] * p.x + m[4] * p.y + m[5]) / w;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

export function solveQuadHomography(
  topLeft: Point2D,
  topRight: Point2D,
  bottomRight: Point2D,
  bottomLeft: Point2D
): {
  forward: Matrix3x3;
  inverse: Matrix3x3;
  valid: boolean;
} {
  const p0 = topLeft;
  const p1 = topRight;
  const p2 = bottomRight;
  const p3 = bottomLeft;

  const eps = 1e-4;
  if (
    Math.abs(p0.x - 0) <= eps &&
    Math.abs(p0.y - 0) <= eps &&
    Math.abs(p1.x - 1) <= eps &&
    Math.abs(p1.y - 0) <= eps &&
    Math.abs(p2.x - 1) <= eps &&
    Math.abs(p2.y - 1) <= eps &&
    Math.abs(p3.x - 0) <= eps &&
    Math.abs(p3.y - 1) <= eps
  ) {
    return { forward: [...IDENTITY_MAT3], inverse: [...IDENTITY_MAT3], valid: true };
  }

  if (!isConvexPositiveQuad(p0, p1, p2, p3)) {
    return { forward: [...IDENTITY_MAT3], inverse: [...IDENTITY_MAT3], valid: false };
  }

  const dx1 = p1.x - p2.x;
  const dy1 = p1.y - p2.y;
  const dx2 = p3.x - p2.x;
  const dy2 = p3.y - p2.y;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;

  const det = dx1 * dy2 - dx2 * dy1;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-6) {
    return { forward: [...IDENTITY_MAT3], inverse: [...IDENTITY_MAT3], valid: false };
  }

  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  if (
    !Number.isFinite(g) ||
    !Number.isFinite(h) ||
    Math.abs(g + 1) < 1e-5 ||
    Math.abs(h + 1) < 1e-5 ||
    Math.abs(g + h + 1) < 1e-5
  ) {
    return { forward: [...IDENTITY_MAT3], inverse: [...IDENTITY_MAT3], valid: false };
  }

  const a = p1.x - p0.x + g * p1.x;
  const b = p3.x - p0.x + h * p3.x;
  const c = p0.x;
  const d = p1.y - p0.y + g * p1.y;
  const e = p3.y - p0.y + h * p3.y;
  const f = p0.y;

  const forward: Matrix3x3 = [a, b, c, d, e, f, g, h, 1];
  const inverse = invertMat3(forward);
  if (!inverse) {
    return { forward: [...IDENTITY_MAT3], inverse: [...IDENTITY_MAT3], valid: false };
  }
  return { forward, inverse, valid: true };
}

/**
 * Solves the 3x3 projective homography mapping the unit square [0..1]^2 onto
 * the configured target quad, plus its inverse matrix for GPU fragment warps.
 * Falls back cleanly to identity on disabled, degenerate, collinear, or concave quads.
 */
export function solveHomography(cfg?: Partial<OutputMappingConfig> | null): {
  forward: Matrix3x3;
  inverse: Matrix3x3;
  valid: boolean;
} {
  if (!cfg || !cfg.enabled || isIdentityOutputMapping(cfg)) {
    return { forward: [...IDENTITY_MAT3], inverse: [...IDENTITY_MAT3], valid: true };
  }
  const m = normalizeOutputMapping(cfg);
  return solveQuadHomography(m.topLeft, m.topRight, m.bottomRight, m.bottomLeft);
}

/**
 * Converts a normalized [0..1] homography into a CSS `matrix3d(...)` string
 * suitable for hardware-accelerated WebView2/DOM corner-pin fallback.
 */
export function buildCssMatrix3d(
  cfg: Partial<OutputMappingConfig> | null | undefined,
  widthPx: number,
  heightPx: number
): string | null {
  if (!cfg || !cfg.enabled || widthPx <= 0 || heightPx <= 0 || isIdentityOutputMapping(cfg)) {
    return null;
  }
  const m = normalizeOutputMapping(cfg);
  if (m.slices && m.slices.length > 0) return null; // Multi-slice uses per-slice CSS or overlay wrapper.
  const { forward, valid } = solveQuadHomography(m.topLeft, m.topRight, m.bottomRight, m.bottomLeft);
  if (!valid) return null;
  const [a, b, c, d, e, f, g, h, i] = forward;
  const m00 = a;
  const m01 = (b * widthPx) / heightPx;
  const m03 = c * widthPx;
  const m10 = (d * heightPx) / widthPx;
  const m11 = e;
  const m13 = f * heightPx;
  const m30 = g / widthPx;
  const m31 = h / heightPx;
  const m33 = i;
  const colMajor = [
    m00, m10, 0, m30,
    m01, m11, 0, m31,
    0, 0, 1, 0,
    m03, m13, 0, m33,
  ];
  return `matrix3d(${colMajor.map((n) => Number(n.toFixed(7))).join(',')})`;
}

/**
 * Builds a CSS `matrix3d(...)` string for a single normalized slice quad.
 */
export function buildSliceCssMatrix3d(
  slice: OutputSliceConfig,
  widthPx: number,
  heightPx: number
): string | null {
  if (!slice.enabled || slice.bypass || widthPx <= 0 || heightPx <= 0) return null;
  const { forward, valid } = solveQuadHomography(
    slice.topLeft,
    slice.topRight,
    slice.bottomRight,
    slice.bottomLeft
  );
  if (!valid) return null;
  const [a, b, c, d, e, f, g, h, i] = forward;
  const colMajor = [
    a, (d * heightPx) / widthPx, 0, g / widthPx,
    (b * widthPx) / heightPx, e, 0, h / heightPx,
    0, 0, 1, 0,
    c * widthPx, f * heightPx, 0, i,
  ];
  return `matrix3d(${colMajor.map((n) => Number(n.toFixed(7))).join(',')})`;
}

/**
 * Builds a CSS `mask-image` string approximating soft-edge blending (with gamma midpoint)
 * for the WebView2 fallback window. Returns `null` when disabled or all margins are 0.
 */
export function buildSoftEdgeCssMask(
  cfg?: Partial<OutputMappingConfig> | null,
  activeSlice?: OutputSliceConfig | null
): string | null {
  if (!cfg || !cfg.enabled) return null;
  const src = activeSlice ?? normalizeOutputMapping(cfg);
  const left = clampRange(src.softEdgeLeft, 0, 0.4, 0);
  const right = clampRange(src.softEdgeRight, 0, 0.4, 0);
  const top = clampRange(src.softEdgeTop, 0, 0.4, 0);
  const bottom = clampRange(src.softEdgeBottom, 0, 0.4, 0);
  if (left <= 1e-4 && right <= 1e-4 && top <= 1e-4 && bottom <= 1e-4) {
    return null;
  }
  const gamma = clampRange(src.softEdgeGamma, 0.5, 3.0, 2.0);
  const midAlpha = Number(Math.pow(0.5, gamma).toFixed(3));
  const pct = (v: number) => `${Number((v * 100).toFixed(2))}%`;

  const layers: string[] = [];
  if (left > 1e-4 || right > 1e-4) {
    const stops: string[] = [];
    if (left > 1e-4) {
      stops.push(`rgba(0,0,0,0) 0%`, `rgba(0,0,0,${midAlpha}) ${pct(left * 0.5)}`, `rgba(0,0,0,1) ${pct(left)}`);
    } else {
      stops.push(`rgba(0,0,0,1) 0%`);
    }
    if (right > 1e-4) {
      stops.push(
        `rgba(0,0,0,1) ${pct(1 - right)}`,
        `rgba(0,0,0,${midAlpha}) ${pct(1 - right * 0.5)}`,
        `rgba(0,0,0,0) 100%`
      );
    } else {
      stops.push(`rgba(0,0,0,1) 100%`);
    }
    layers.push(`linear-gradient(to right, ${stops.join(', ')})`);
  }
  if (top > 1e-4 || bottom > 1e-4) {
    const stops: string[] = [];
    if (top > 1e-4) {
      stops.push(`rgba(0,0,0,0) 0%`, `rgba(0,0,0,${midAlpha}) ${pct(top * 0.5)}`, `rgba(0,0,0,1) ${pct(top)}`);
    } else {
      stops.push(`rgba(0,0,0,1) 0%`);
    }
    if (bottom > 1e-4) {
      stops.push(
        `rgba(0,0,0,1) ${pct(1 - bottom)}`,
        `rgba(0,0,0,${midAlpha}) ${pct(1 - bottom * 0.5)}`,
        `rgba(0,0,0,0) 100%`
      );
    } else {
      stops.push(`rgba(0,0,0,1) 100%`);
    }
    layers.push(`linear-gradient(to bottom, ${stops.join(', ')})`);
  }
  return layers.join(', ');
}


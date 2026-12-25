export interface Point2D {
  x: number;
  y: number;
}

export interface OutputMappingConfig {
  enabled: boolean;
  /** Normalized [0..1] quad corners in top-left-origin screen space. */
  topLeft: Point2D;
  topRight: Point2D;
  bottomRight: Point2D;
  bottomLeft: Point2D;
  /** Optional edge-softness blend margins (0..0.4, default 0). */
  softEdgeLeft?: number;
  softEdgeRight?: number;
  softEdgeTop?: number;
  softEdgeBottom?: number;
}

/** Row-major 3x3 matrix tuple. */
export type Matrix3x3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

export const IDENTITY_MAT3: Matrix3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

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
};

function clampRange(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeCorner(input: unknown, fallback: Point2D): Point2D {
  if (!input || typeof input !== 'object') return { ...fallback };
  const p = input as { x?: unknown; y?: unknown };
  return {
    x: Math.round(clampRange(p.x, -0.5, 1.5, fallback.x) * 10000) / 10000,
    y: Math.round(clampRange(p.y, -0.5, 1.5, fallback.y) * 10000) / 10000,
  };
}

export function normalizeOutputMapping(
  input?: Partial<OutputMappingConfig> | null
): OutputMappingConfig {
  const raw = input && typeof input === 'object' ? input : {};
  return {
    enabled: Boolean(raw.enabled),
    topLeft: normalizeCorner(raw.topLeft, DEFAULT_OUTPUT_MAPPING.topLeft),
    topRight: normalizeCorner(raw.topRight, DEFAULT_OUTPUT_MAPPING.topRight),
    bottomRight: normalizeCorner(raw.bottomRight, DEFAULT_OUTPUT_MAPPING.bottomRight),
    bottomLeft: normalizeCorner(raw.bottomLeft, DEFAULT_OUTPUT_MAPPING.bottomLeft),
    softEdgeLeft: Math.round(clampRange(raw.softEdgeLeft, 0, 0.4, 0) * 1000) / 1000,
    softEdgeRight: Math.round(clampRange(raw.softEdgeRight, 0, 0.4, 0) * 1000) / 1000,
    softEdgeTop: Math.round(clampRange(raw.softEdgeTop, 0, 0.4, 0) * 1000) / 1000,
    softEdgeBottom: Math.round(clampRange(raw.softEdgeBottom, 0, 0.4, 0) * 1000) / 1000,
  };
}

export function isIdentityOutputMapping(cfg?: Partial<OutputMappingConfig> | null): boolean {
  if (!cfg || !cfg.enabled) return true;
  const m = normalizeOutputMapping(cfg);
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
  const p0 = m.topLeft;
  const p1 = m.topRight;
  const p2 = m.bottomRight;
  const p3 = m.bottomLeft;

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
  const { forward, valid } = solveHomography(cfg);
  if (!valid) return null;
  const [a, b, c, d, e, f, g, h, i] = forward;
  // Scale domain from [0..w, 0..h] -> [0..1]^2 and codomain back to [0..w, 0..h].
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

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OUTPUT_MAPPING,
  IDENTITY_MAT3,
  buildCssMatrix3d,
  invertMat3,
  isIdentityOutputMapping,
  normalizeOutputMapping,
  projectPoint,
  solveHomography,
} from '../src/lib/outputMapping';
import { DEFAULT_OUTPUT_SETTINGS, sanitizeOutputSettings } from '../src/lib/media';

describe('outputMapping homography solver', () => {
  it('treats disabled and default corner-pin configs as exact identity', () => {
    expect(isIdentityOutputMapping(undefined)).toBe(true);
    expect(isIdentityOutputMapping(DEFAULT_OUTPUT_MAPPING)).toBe(true);
    expect(isIdentityOutputMapping({ ...DEFAULT_OUTPUT_MAPPING, enabled: true })).toBe(true);
    expect(buildCssMatrix3d(DEFAULT_OUTPUT_MAPPING, 1920, 1080)).toBeNull();
    expect(buildCssMatrix3d({ ...DEFAULT_OUTPUT_MAPPING, enabled: true }, 1920, 1080)).toBeNull();

    const sol = solveHomography({ ...DEFAULT_OUTPUT_MAPPING, enabled: true });
    expect(sol.valid).toBe(true);
    expect(sol.forward).toEqual(IDENTITY_MAT3);
    expect(sol.inverse).toEqual(IDENTITY_MAT3);
  });

  it('solves translation and scale accurately and round-trips through inverse', () => {
    const cfg = {
      enabled: true,
      topLeft: { x: 0.1, y: 0.2 },
      topRight: { x: 0.9, y: 0.2 },
      bottomRight: { x: 0.9, y: 0.8 },
      bottomLeft: { x: 0.1, y: 0.8 },
    };
    const sol = solveHomography(cfg);
    expect(sol.valid).toBe(true);
    const center = projectPoint(sol.forward, { x: 0.5, y: 0.5 });
    expect(center?.x).toBeCloseTo(0.5, 5);
    expect(center?.y).toBeCloseTo(0.5, 5);
    const back = projectPoint(sol.inverse, center!);
    expect(back?.x).toBeCloseTo(0.5, 5);
    expect(back?.y).toBeCloseTo(0.5, 5);
    expect(buildCssMatrix3d(cfg, 1920, 1080)).toMatch(/^matrix3d\(/);
  });

  it('maps all 4 corners of a perspective trapezoid accurately', () => {
    const cfg = {
      enabled: true,
      topLeft: { x: 0.18, y: 0.08 },
      topRight: { x: 0.82, y: 0.14 },
      bottomRight: { x: 0.96, y: 0.94 },
      bottomLeft: { x: 0.04, y: 0.9 },
    };
    const sol = solveHomography(cfg);
    expect(sol.valid).toBe(true);

    const pairs = [
      { src: { x: 0, y: 0 }, dst: cfg.topLeft },
      { src: { x: 1, y: 0 }, dst: cfg.topRight },
      { src: { x: 1, y: 1 }, dst: cfg.bottomRight },
      { src: { x: 0, y: 1 }, dst: cfg.bottomLeft },
    ];
    for (const pair of pairs) {
      const mapped = projectPoint(sol.forward, pair.src);
      expect(mapped).not.toBeNull();
      expect(mapped!.x).toBeCloseTo(pair.dst.x, 4);
      expect(mapped!.y).toBeCloseTo(pair.dst.y, 4);

      const inverted = projectPoint(sol.inverse, mapped!);
      expect(inverted).not.toBeNull();
      expect(inverted!.x).toBeCloseTo(pair.src.x, 4);
      expect(inverted!.y).toBeCloseTo(pair.src.y, 4);
    }
  });

  it('falls back cleanly to identity on collinear, concave, singular, and NaN quads', () => {
    const collinear = solveHomography({
      enabled: true,
      topLeft: { x: 0, y: 0 },
      topRight: { x: 0.5, y: 0.5 },
      bottomRight: { x: 1, y: 1 },
      bottomLeft: { x: 0, y: 1 },
    });
    expect(collinear.valid).toBe(false);
    expect(collinear.forward).toEqual(IDENTITY_MAT3);
    expect(collinear.inverse).toEqual(IDENTITY_MAT3);

    const concave = solveHomography({
      enabled: true,
      topLeft: { x: 0, y: 0 },
      topRight: { x: 1, y: 0 },
      bottomRight: { x: 0.35, y: 0.35 },
      bottomLeft: { x: 0, y: 1 },
    });
    expect(concave.valid).toBe(false);
    expect(buildCssMatrix3d({
      enabled: true,
      topLeft: { x: 0, y: 0 },
      topRight: { x: 1, y: 0 },
      bottomRight: { x: 0.35, y: 0.35 },
      bottomLeft: { x: 0, y: 1 },
    }, 1920, 1080)).toBeNull();

    const nanNormalized = normalizeOutputMapping({
      enabled: true,
      topLeft: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
      softEdgeLeft: 99,
      softEdgeRight: -1,
    });
    expect(nanNormalized.topLeft).toEqual({ x: 0, y: 0 });
    expect(nanNormalized.softEdgeLeft).toBe(0.4);
    expect(nanNormalized.softEdgeRight).toBe(0);

    expect(invertMat3([1, 0, 0, 1, 0, 0, 0, 0, 1])).toBeNull();
  });

  it('persists and clamps outputMapping safely through sanitizeOutputSettings', () => {
    const sanitized = sanitizeOutputSettings({
      ...DEFAULT_OUTPUT_SETTINGS,
      outputMapping: {
        enabled: true,
        topLeft: { x: 0.05, y: 0.1 },
        topRight: { x: 0.95, y: 0.05 },
        bottomRight: { x: 1.0, y: 0.95 },
        bottomLeft: { x: 0.0, y: 1.0 },
        softEdgeLeft: 0.12,
        softEdgeRight: 0.08,
        softEdgeTop: 0,
        softEdgeBottom: 0.25,
      },
    });
    expect(sanitized.outputMapping?.enabled).toBe(true);
    expect(sanitized.outputMapping?.topLeft).toEqual({ x: 0.05, y: 0.1 });
    expect(sanitized.outputMapping?.softEdgeLeft).toBe(0.12);
    expect(sanitized.outputMapping?.softEdgeBottom).toBe(0.25);

    const legacy = sanitizeOutputSettings({
      width: 1920,
      height: 1080,
    });
    expect(legacy.outputMapping).toEqual(DEFAULT_OUTPUT_MAPPING);
  });
});

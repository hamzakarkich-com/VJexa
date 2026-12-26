import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OUTPUT_MAPPING,
  IDENTITY_MAT3,
  MAX_OUTPUT_SLICES,
  buildCssMatrix3d,
  buildSliceCssMatrix3d,
  buildSoftEdgeCssMask,
  createDefaultOutputSlice,
  invertMat3,
  isIdentityOutputMapping,
  isIdentitySlice,
  normalizeOutputMapping,
  normalizeSourceRect,
  projectPoint,
  resolveActiveSlices,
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
        softEdgeGamma: 2.4,
        testPattern: true,
      },
    });
    expect(sanitized.outputMapping?.enabled).toBe(true);
    expect(sanitized.outputMapping?.topLeft).toEqual({ x: 0.05, y: 0.1 });
    expect(sanitized.outputMapping?.softEdgeLeft).toBe(0.12);
    expect(sanitized.outputMapping?.softEdgeBottom).toBe(0.25);
    expect(sanitized.outputMapping?.softEdgeGamma).toBe(2.4);
    expect(sanitized.outputMapping?.testPattern).toBe(true);

    const legacy = sanitizeOutputSettings({
      width: 1920,
      height: 1080,
    });
    expect(legacy.outputMapping).toEqual(DEFAULT_OUTPUT_MAPPING);
  });

  it('normalizes multi-slice configs, caps at MAX_OUTPUT_SLICES, and preserves legacy synthesis', () => {
    expect(normalizeSourceRect({ x: 0.8, y: 0.7, w: 0.9, h: 0.9 })).toEqual({
      x: 0.8,
      y: 0.7,
      w: 0.2,
      h: 0.3,
    });
    expect(normalizeSourceRect({ x: Number.NaN, y: -2, w: 0, h: 5 })).toEqual({
      x: 0,
      y: 0,
      w: 0.01,
      h: 1,
    });

    const defaultSlice = createDefaultOutputSlice(0);
    expect(isIdentitySlice(defaultSlice)).toBe(true);
    expect(isIdentityOutputMapping({ ...DEFAULT_OUTPUT_MAPPING, enabled: true, testPattern: true })).toBe(false);

    const legacyActive = resolveActiveSlices({
      ...DEFAULT_OUTPUT_MAPPING,
      enabled: true,
      softEdgeRight: 0.15,
      softEdgeGamma: 1.8,
    });
    expect(legacyActive).toHaveLength(1);
    expect(legacyActive[0].id).toBe('default');
    expect(legacyActive[0].softEdgeRight).toBe(0.15);
    expect(legacyActive[0].softEdgeGamma).toBe(1.8);

    const tooMany = Array.from({ length: MAX_OUTPUT_SLICES + 4 }, (_, i) =>
      createDefaultOutputSlice(i, {
        enabled: i % 2 === 0,
        srcRect: { x: 0, y: 0, w: 0.5, h: 1 },
        brightness: 3.5,
        softEdgeGamma: 0.1,
        flipX: i === 0,
        flipY: i === 2,
      })
    );
    const normalized = normalizeOutputMapping({
      enabled: true,
      slices: tooMany,
    });
    expect(normalized.slices).toHaveLength(MAX_OUTPUT_SLICES);
    expect(normalized.slices![0].brightness).toBe(2);
    expect(normalized.slices![0].softEdgeGamma).toBe(0.5);
    expect(normalized.slices![0].flipX).toBe(true);
    expect(isIdentityOutputMapping(normalized)).toBe(false);

    const active = resolveActiveSlices(normalized);
    expect(active).toHaveLength(MAX_OUTPUT_SLICES / 2);

    const bypassed = createDefaultOutputSlice(1, {
      bypass: true,
      flipX: true,
      brightness: 0.5,
    });
    expect(isIdentitySlice(bypassed)).toBe(true);
    expect(buildSliceCssMatrix3d(bypassed, 1920, 1080)).toBeNull();

    const warpedSlice = createDefaultOutputSlice(2, {
      topLeft: { x: 0.05, y: 0.05 },
      topRight: { x: 0.55, y: 0.0 },
      bottomRight: { x: 0.55, y: 1.0 },
      bottomLeft: { x: 0.05, y: 0.95 },
    });
    expect(buildSliceCssMatrix3d(warpedSlice, 1920, 1080)).toMatch(/^matrix3d\(/);
    expect(buildCssMatrix3d({ enabled: true, slices: [warpedSlice] }, 1920, 1080)).toBeNull();

    const persistedMulti = sanitizeOutputSettings({
      ...DEFAULT_OUTPUT_SETTINGS,
      outputMapping: normalized,
    });
    expect(persistedMulti.outputMapping?.slices).toHaveLength(MAX_OUTPUT_SLICES);

    expect(buildSoftEdgeCssMask(DEFAULT_OUTPUT_MAPPING)).toBeNull();
    expect(buildSoftEdgeCssMask({ ...DEFAULT_OUTPUT_MAPPING, enabled: true })).toBeNull();
    const mask = buildSoftEdgeCssMask({
      ...DEFAULT_OUTPUT_MAPPING,
      enabled: true,
      softEdgeLeft: 0.2,
      softEdgeBottom: 0.1,
      softEdgeGamma: 2.0,
    });
    expect(mask).toContain('linear-gradient(to right');
    expect(mask).toContain('linear-gradient(to bottom');
    expect(mask).toContain('rgba(0,0,0,0.25)');
  });
});

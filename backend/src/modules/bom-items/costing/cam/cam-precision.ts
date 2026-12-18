import { TIGHT_TOLERANCE_REAM_THRESHOLD_MM } from '../shared/core/default-rates.constants';

export interface CamPrecision {
  ra_um?: number;
  tightest_mm?: number;
  holes: { diameter: number; span: number }[];
  ream_smallest: boolean;
}

const positive = (v: unknown): number | undefined => {
  const n = Number(v);
  return v != null && Number.isFinite(n) && n > 0 ? n : undefined;
};

export function toleratedHolesOf(
  drawingIntelligence: unknown,
): { diameter: number; span: number }[] {
  const holes = (drawingIntelligence as { clearanceHoles?: unknown } | null | undefined)
    ?.clearanceHoles;
  if (!Array.isArray(holes)) return [];
  return holes
    .flatMap((h) => {
      const d = positive((h as Record<string, unknown>)?.['diameterMm']);
      const plus =
        Math.abs(Number((h as Record<string, unknown>)?.['tolerancePlus'] ?? 0)) || 0;
      const minus =
        Math.abs(Number((h as Record<string, unknown>)?.['toleranceMinus'] ?? 0)) || 0;
      return d != null && d <= 2000 && plus + minus > 0 && plus + minus <= 10
        ? [{ diameter: d, span: Math.round((plus + minus) * 1e4) / 1e4 }]
        : [];
    })
    .slice(0, 500);
}

export function camPrecisionOf(
  item: {
    surfaceFinishRa?: number | null;
    tightestToleranceMm?: number | null;
    drawingIntelligence?: unknown;
  },
  jigBoreLimitMm: number | null,
): CamPrecision | null {
  const ra = positive(item.surfaceFinishRa);
  const tightest = positive(item.tightestToleranceMm);
  const holes = toleratedHolesOf(item.drawingIntelligence);
  if (ra == null && tightest == null && holes.length === 0) return null;
  return {
    ...(ra != null && ra <= 100 ? { ra_um: ra } : {}),
    ...(tightest != null && tightest <= 10 ? { tightest_mm: tightest } : {}),
    holes,
    ream_smallest:
      tightest != null &&
      tightest > (jigBoreLimitMm ?? 0) &&
      tightest <= TIGHT_TOLERANCE_REAM_THRESHOLD_MM,
  };
}

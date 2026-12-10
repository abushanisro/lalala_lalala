/**
 * What a part's drawing asks of its machining, as the CAD engine's generation takes it (cad-engine cam/generate.py `precision`; fix 8 of
 * the CAM precision audit, user decision 2026-12-10). Read from what the costing reads, so the programs and the quote hold one view:
 *   ra_um          the part's finish (bom_items.surface_finish_ra): the 3D surfaces are finished to it, walls and floors semi-finished
 *                  first at Ra 1.6 or finer, a finer finish than milling holds is said to be ground
 *   tightest_mm    its tightest tolerance (bom_items.tightest_tolerance_mm): 0.025 or tighter semi-finishes walls and floors
 *   holes          the holes its drawing tolerances to a band (drawing_intelligence.clearanceHoles): 0.05 or tighter are drilled
 *                  undersize and reamed, or fine bored when wider than a reamer
 *   ream_smallest  the costing's Reaming rule (cost-machining-engine.ts): a tightest tolerance above the jig-boring limit and within
 *                  TIGHT_TOLERANCE_REAM_THRESHOLD_MM reams the smallest plain holes when no hole states its own
 * Null when the part's drawing gave none of these: the generation then finishes to its defaults and says no drawing was read.
 */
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

/** The holes a read drawing tolerances to a band: each one's diameter and its whole band (plus and minus, however the minus is signed). */
export function toleratedHolesOf(drawingIntelligence: unknown): { diameter: number; span: number }[] {
  const holes = (drawingIntelligence as { clearanceHoles?: unknown } | null | undefined)?.clearanceHoles;
  if (!Array.isArray(holes)) return [];
  return holes.flatMap((h) => {
    const d = positive((h as Record<string, unknown>)?.['diameterMm']);
    const plus = Math.abs(Number((h as Record<string, unknown>)?.['tolerancePlus'] ?? 0)) || 0;
    const minus = Math.abs(Number((h as Record<string, unknown>)?.['toleranceMinus'] ?? 0)) || 0;
    return d != null && d <= 2000 && plus + minus > 0 && plus + minus <= 10 ? [{ diameter: d, span: Math.round((plus + minus) * 1e4) / 1e4 }] : [];
  }).slice(0, 500);
}

export function camPrecisionOf(
  item: { surfaceFinishRa?: number | null; tightestToleranceMm?: number | null; drawingIntelligence?: unknown },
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
    ream_smallest: tightest != null && tightest > (jigBoreLimitMm ?? 0) && tightest <= TIGHT_TOLERANCE_REAM_THRESHOLD_MM,
  };
}

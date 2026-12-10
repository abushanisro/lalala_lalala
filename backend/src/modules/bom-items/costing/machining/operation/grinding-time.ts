/**
 * Grinding time the way a grinder's own cycle runs it (user decisions 2026-12-09, "CAM for every machine" and "Mid values, editable"):
 * the passes the stock takes, each pass's strokes, the overtravel past the part and the spark-out passes at the end, where the reference
 * calculators count rough passes rounded to the nearest, one finish pass, no spark-out and no overtravel.
 *
 * Surface (reciprocating, peripheral wheel; Machinery's Handbook 31st ed. Table 3 p. 1329, Uddeholm "Grinding of tool steels" 2022):
 *   levels  = ceil((stock - finish stock) / rough downfeed) + ceil(finish stock / finish downfeed) + spark-out passes
 *   strokes = ceil((face width + wheel width) / crossfeed): the wheel starts and ends clear of the face
 *   stroke  = (face length + 2 x overtravel) / table speed
 * Cylindrical and internal (traverse; Machinery's Handbook p. 1426: t = strokes x distance / (feed per rev x work rpm)):
 *   passes  = ceil((stock - finish stock) / rough infeed) rough, ceil(finish stock / finish infeed) finish, then spark-out passes
 *   pass    = ground length / (axial feed per rev x work rpm), work rpm = work speed / (pi D)
 * Research digest: ~/emithran-backups/research/cam-edm-grinding-2026-12-09.md, section 2 and 3. Pure: every figure comes in as data.
 */

/** The grinding values that are not in the reference workbook (machining_reference_data variables, migration 1246). */
export interface GrindingCamRules {
  /** Stock a side the grinding removes (mm): surface and internal 0.2, cylindrical 0.15 (0.3 on diameter). */
  surfaceStockMm: number;
  internalStockMm: number;
  cylindricalStockMm: number;
  /** How far the table runs past each end of a face (mm). */
  overtravelMm: number;
  /** Passes at zero infeed after the last finish pass. */
  sparkOutPasses: number;
}

export interface PassPlan {
  finishStockMm: number;
  roughPasses: number;
  finishPasses: number;
  sparkOutPasses: number;
}

/** The passes a stock takes: rough to the finish stock, finish passes through it, then spark-out. */
export function passPlan(stockMm: number, roughCutMm: number, finishCutMm: number, sparkOutPasses: number): PassPlan {
  const finishStockMm = Math.min(finishCutMm, stockMm);
  // A hair over a whole pass is a whole pass: 1e-9 keeps 0.15 / 0.05 at 3 passes, not 4.
  const roughPasses = Math.max(0, Math.ceil((stockMm - finishStockMm) / roughCutMm - 1e-9));
  const finishPasses = finishStockMm > 0 ? Math.max(1, Math.ceil(finishStockMm / finishCutMm - 1e-9)) : 0;
  return { finishStockMm, roughPasses, finishPasses, sparkOutPasses };
}

export interface SurfaceGrindInput {
  lengthMm: number;
  widthMm: number;
  stockMm: number;
  roughDownfeedMm: number;
  finishDownfeedMm: number;
  crossfeedMm: number;
  tableSpeedMMin: number;
  /** The wheel's width (tblGrinding); null when the table gives none: the strokes then cover the face alone. */
  wheelWidthMm: number | null;
  overtravelMm: number;
  sparkOutPasses: number;
}

export interface SurfaceGrindTime {
  plan: PassPlan;
  levels: number;
  strokes: number;
  strokeS: number;
  /** One face (s). */
  eachS: number;
}

export function surfaceGrindTime(g: SurfaceGrindInput): SurfaceGrindTime {
  const plan = passPlan(g.stockMm, g.roughDownfeedMm, g.finishDownfeedMm, g.sparkOutPasses);
  const levels = plan.roughPasses + plan.finishPasses + plan.sparkOutPasses;
  const strokes = Math.ceil((g.widthMm + (g.wheelWidthMm ?? 0)) / g.crossfeedMm - 1e-9);
  const strokeS = (g.lengthMm + 2 * g.overtravelMm) / (g.tableSpeedMMin * 1000 / 60);
  return { plan, levels, strokes, strokeS, eachS: levels * strokes * strokeS };
}

export interface TraverseGrindInput {
  diameterMm: number;
  lengthMm: number;
  stockMm: number;
  roughInfeedMm: number;
  finishInfeedMm: number;
  roughAxialFeedMmRev: number;
  finishAxialFeedMmRev: number;
  workSpeedMMin: number;
  sparkOutPasses: number;
}

export interface TraverseGrindTime {
  plan: PassPlan;
  rpm: number;
  roughPassS: number;
  finishPassS: number;
  /** One surface (s). */
  eachS: number;
}

export function traverseGrindTime(g: TraverseGrindInput): TraverseGrindTime {
  const plan = passPlan(g.stockMm, g.roughInfeedMm, g.finishInfeedMm, g.sparkOutPasses);
  const rpm = (g.workSpeedMMin * 1000) / (Math.PI * g.diameterMm);
  const roughPassS = (g.lengthMm / (rpm * g.roughAxialFeedMmRev)) * 60;
  const finishPassS = (g.lengthMm / (rpm * g.finishAxialFeedMmRev)) * 60;
  return { plan, rpm, roughPassS, finishPassS, eachS: plan.roughPasses * roughPassS + (plan.finishPasses + plan.sparkOutPasses) * finishPassS };
}

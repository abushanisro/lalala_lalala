export interface GrindingCamRules {
  surfaceStockMm: number;
  internalStockMm: number;
  cylindricalStockMm: number;
  overtravelMm: number;
  sparkOutPasses: number;
}

export interface PassPlan {
  finishStockMm: number;
  roughPasses: number;
  finishPasses: number;
  sparkOutPasses: number;
}

export function passPlan(
  stockMm: number,
  roughCutMm: number,
  finishCutMm: number,
  sparkOutPasses: number,
): PassPlan {
  const finishStockMm = Math.min(finishCutMm, stockMm);
  const roughPasses = Math.max(
    0,
    Math.ceil((stockMm - finishStockMm) / roughCutMm - 1e-9),
  );
  const finishPasses =
    finishStockMm > 0 ? Math.max(1, Math.ceil(finishStockMm / finishCutMm - 1e-9)) : 0;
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
  wheelWidthMm: number | null;
  overtravelMm: number;
  sparkOutPasses: number;
}

export interface SurfaceGrindTime {
  plan: PassPlan;
  levels: number;
  strokes: number;
  strokeS: number;
  eachS: number;
}

export function surfaceGrindTime(g: SurfaceGrindInput): SurfaceGrindTime {
  const plan = passPlan(
    g.stockMm,
    g.roughDownfeedMm,
    g.finishDownfeedMm,
    g.sparkOutPasses,
  );
  const levels = plan.roughPasses + plan.finishPasses + plan.sparkOutPasses;
  const strokes = Math.ceil((g.widthMm + (g.wheelWidthMm ?? 0)) / g.crossfeedMm - 1e-9);
  const strokeS = (g.lengthMm + 2 * g.overtravelMm) / ((g.tableSpeedMMin * 1000) / 60);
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
  eachS: number;
}

export function traverseGrindTime(g: TraverseGrindInput): TraverseGrindTime {
  const plan = passPlan(g.stockMm, g.roughInfeedMm, g.finishInfeedMm, g.sparkOutPasses);
  const rpm = (g.workSpeedMMin * 1000) / (Math.PI * g.diameterMm);
  const roughPassS = (g.lengthMm / (rpm * g.roughAxialFeedMmRev)) * 60;
  const finishPassS = (g.lengthMm / (rpm * g.finishAxialFeedMmRev)) * 60;
  return {
    plan,
    rpm,
    roughPassS,
    finishPassS,
    eachS:
      plan.roughPasses * roughPassS +
      (plan.finishPasses + plan.sparkOutPasses) * finishPassS,
  };
}

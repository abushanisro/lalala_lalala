export interface WorkflowRouteStep {
  key: string;
  process: string;
  machineClass: string;
  machineName: string | null;
  hourlyRate: number;
  cycleTimeMin: number;
  totalCost: number | null;
  isReal: boolean;
  processGroup?: string;
  processRoute?: string;
}

export interface RouteChainTotals {
  processCost: number;
  cycleTimeMin: number;
  unpricedStepCount: number;
  materialCost: number | null;
  total: number | null;
  isPartial: boolean;
}

export function computeChainTotals(
  steps: readonly WorkflowRouteStep[],
  materialCost: number | null,
): RouteChainTotals {
  let processCost = 0;
  let cycleTimeMin = 0;
  let unpricedStepCount = 0;

  for (const step of steps) {
    if (step.totalCost === null || !Number.isFinite(step.totalCost))
      unpricedStepCount += 1;
    else processCost += step.totalCost;
    if (Number.isFinite(step.cycleTimeMin)) cycleTimeMin += step.cycleTimeMin;
  }

  const hasMaterial = materialCost !== null && Number.isFinite(materialCost);
  return {
    processCost,
    cycleTimeMin,
    unpricedStepCount,
    materialCost: hasMaterial ? materialCost : null,
    total: hasMaterial ? materialCost + processCost : null,
    isPartial: unpricedStepCount > 0,
  };
}

export function chainCostDelta(
  totals: RouteChainTotals,
  baselineTotal: number | null,
): number | null {
  if (totals.total === null || baselineTotal === null || !Number.isFinite(baselineTotal))
    return null;
  if (totals.isPartial) return null;
  const delta = totals.total - baselineTotal;
  return Math.abs(delta) < 0.005 ? 0 : delta;
}

import type { CostSummaryResponseDto } from '../../../dto/cost-breakdown.dto';
import type { RouteResultDto } from '../../../dto/route-comparison.dto';
import { findRouteDataGaps, unpricedReason } from '../../shared/core/engine-kernel';

export const SAND_CASTING_ROUTE_ID = 'sand-casting';

export function sandCastingRoute(summary: CostSummaryResponseDto): RouteResultDto {
  const moulding = summary.sandCasting?.mouldingProcess;
  const unpriced = unpricedReason(summary);
  const feasible = !unpriced && summary.totalCost != null;
  const gaps = findRouteDataGaps(summary.processLines);
  const why =
    summary.sandCasting?.complete === false
      ? 'the sand route is incomplete: a step has no capable machine or data'
      : (!summary.sandCasting && gaps[0]?.reason) || 'the part could not be costed';
  return {
    routeId: SAND_CASTING_ROUTE_ID,
    routeLabel: moulding ? `Sand casting · ${moulding}` : 'Sand casting',
    processFamily: 'cutting',
    toolingVolumeNote: null,
    autoRoutable: true,
    processLines: summary.processLines,
    materialCost: summary.materialCost,
    abrasiveCost: 0,
    totalProcessCost: summary.totalProcessCost,
    totalCost: feasible ? summary.totalCost : null,
    isFeasible: feasible,
    dataComplete: gaps.length === 0,
    dataGaps: gaps,
    cycleTimes: {
      cuttingMin: 0,
      pressBrakeMin: 0,
      tappingMin: 0,
      deburrMin: 0,
      totalMin: summary.cycleTimes.totalMin,
    },
    badges: { lowestCost: feasible, fastest: false, bestQuality: false },
    capability: {
      cuttingCapable: feasible,
      pressBrakeCapable: feasible,
      overallCapable: feasible,
      confidence: 'high',
      estimatedTonnage: null,
      reasonCodes: unpriced ? ['INPUT_MISSING'] : [],
      warnings: feasible ? [] : [unpriced ?? why],
    },
    warnings: summary.warnings,
    ratesSource: summary.ratesSource,
  };
}

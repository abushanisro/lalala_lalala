import type { CostSummaryResponseDto } from '../../dto/cost-breakdown.dto';
import type { RouteResultDto } from '../../dto/route-comparison.dto';
import { findRouteDataGaps, unpricedReason } from '../shared/core/engine-kernel';
import { COMPOSITES_ROUTES, type CompositesRouteKey } from './composites-route';

export const compositesRouteId = (key: string) => `composites-${key}`;
export const COMPOSITES_ROUTE_IDS: readonly string[] = COMPOSITES_ROUTES.map((r) =>
  compositesRouteId(r.key),
);

export function compositesRouteFor(
  key: CompositesRouteKey,
  summary: CostSummaryResponseDto,
): RouteResultDto {
  const composites = summary.composites;
  const label = COMPOSITES_ROUTES.find((r) => r.key === key)!.label;
  const isThis = composites?.route === key;
  const unpriced = unpricedReason(summary);
  const feasible =
    !unpriced && isThis && composites!.complete && summary.totalCost != null;
  const gaps = isThis ? findRouteDataGaps(summary.processLines) : [];
  const option = composites?.options.find((o) => o.route === key);
  const why = !composites
    ? (gaps[0]?.reason ??
      summary.warnings.find((w) => w.startsWith('Composites cannot be costed')) ??
      'the part could not be costed')
    : !isThis
      ? (option?.reason ?? 'not a route for this part')
      : 'the layup route is incomplete: a step has no capable machine or data';
  return {
    routeId: compositesRouteId(key),
    routeLabel:
      isThis && composites ? `${label} · ${composites.plies.length} plies` : label,
    processFamily: 'cutting',
    toolingVolumeNote: null,
    autoRoutable: true,
    processLines: isThis ? summary.processLines : [],
    materialCost: isThis ? summary.materialCost : 0,
    abrasiveCost: 0,
    totalProcessCost: isThis ? summary.totalProcessCost : 0,
    totalCost: feasible ? summary.totalCost : null,
    isFeasible: feasible,
    dataComplete: isThis && gaps.length === 0,
    dataGaps: gaps,
    cycleTimes: {
      cuttingMin: 0,
      pressBrakeMin: 0,
      tappingMin: 0,
      deburrMin: 0,
      totalMin: isThis ? summary.cycleTimes.totalMin : 0,
    },
    badges: { lowestCost: false, fastest: false, bestQuality: false },
    capability: {
      cuttingCapable: feasible,
      pressBrakeCapable: feasible,
      overallCapable: feasible,
      confidence: 'high',
      estimatedTonnage: null,
      reasonCodes: unpriced ? ['INPUT_MISSING'] : [],
      warnings: feasible ? [] : [unpriced ?? why],
    },
    warnings: isThis ? summary.warnings : [],
    ratesSource: summary.ratesSource,
  };
}

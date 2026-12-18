import { VACUUM_CASTING_ROUTE_ID } from './vacuum-casting/vacuum-casting-route';

import type { CostSummaryDto, ToolingCostDto } from '../../dto/cost-breakdown.dto';
import type { RouteResultDto } from '../../dto/route-comparison.dto';

export const OTHER_MOLDING_ROUTE_IDS = [
  'im-structural-foam-molding',
  'im-compression-molding',
  'im-reaction-injection-molding',
  VACUUM_CASTING_ROUTE_ID,
] as const;
export type OtherMoldingRouteId = (typeof OTHER_MOLDING_ROUTE_IDS)[number];

export const isOtherMoldingRouteId = (
  id: string | null | undefined,
): id is OtherMoldingRouteId =>
  !!id && (OTHER_MOLDING_ROUTE_IDS as readonly string[]).includes(id);

export function appliedOtherMoldingRouteId(
  notes: ReadonlyArray<string | null | undefined>,
): OtherMoldingRouteId | null {
  for (const n of notes) {
    const m = /^auto_fill_from_route:(.+)$/.exec(n ?? '');
    if (m && isOtherMoldingRouteId(m[1])) return m[1];
  }
  return null;
}

const NO_TOOLING_MODEL: Partial<Record<OtherMoldingRouteId, string>> = {
  'im-compression-molding':
    'Compression molding has no staged mold-cost model: its tooling is not priced.',
  'im-reaction-injection-molding':
    'Reaction injection molding has no staged mold-cost model: its tooling is not priced.',
};

export function projectMoldingRoute<T extends CostSummaryDto>(
  summary: T,
  route: RouteResultDto | undefined,
  routeId: OtherMoldingRouteId,
): T {
  if (!route || !route.isFeasible || route.totalCost == null) {
    const why =
      route?.capability.warnings[0] ??
      route?.warnings[0] ??
      'the route could not be priced';
    summary.warnings.push(
      `The applied route (${route?.routeLabel ?? routeId}) cannot be priced now (${why}): the injection molding price is shown.`,
    );
    return summary;
  }
  const out = summary as T & { injectionMolding?: unknown; tooling?: ToolingCostDto };
  out.processLines = route.processLines;
  out.materialCost = route.materialCost;
  out.totalProcessCost = route.totalProcessCost;
  out.totalCost = route.totalCost;
  out.cycleTimes = {
    laserMin: route.cycleTimes.cuttingMin,
    pressBrakeMin: route.cycleTimes.pressBrakeMin,
    tappingMin: route.cycleTimes.tappingMin,
    deburrMin: route.cycleTimes.deburrMin,
    totalMin: route.cycleTimes.totalMin,
  };
  delete out.injectionMolding;
  delete (out as { driverImpacts?: unknown }).driverImpacts;
  if (route.tooling) out.tooling = route.tooling;
  else delete out.tooling;
  if (route.vacuumCasting) {
    out.vacuumCasting = route.vacuumCasting;
    out.vacuumCastingTooling = route.vacuumCasting.tooling;
  }
  out.warnings.push(`Priced as ${route.routeLabel}, the applied route.`);
  const noTooling = NO_TOOLING_MODEL[routeId];
  if (noTooling) out.warnings.push(noTooling);
  return summary;
}

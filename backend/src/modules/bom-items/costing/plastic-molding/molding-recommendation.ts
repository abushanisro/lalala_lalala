import {
  rankedWithTooling,
  recommendableRoutes,
  selectRecommendedRoute,
  type RankableRoute,
} from '../shared/core/engine-kernel';

export type MoldingRankingBasis = 'with_tooling' | 'piece_cost' | 'chosen';

export interface MoldingRecommendation {
  routeId: string | null;
  basis: MoldingRankingBasis | undefined;
  note: string | null;
}

type Route = RankableRoute & {
  routeLabel: string;
  capability: { overallCapable: boolean; warnings?: string[] };
  warnings?: string[];
};

export function moldingRecommendation(
  routes: readonly Route[],
  chosenRouteId: string | null,
): MoldingRecommendation {
  const eligible = recommendableRoutes(routes);
  const chosen = chosenRouteId
    ? routes.find((r) => r.routeId === chosenRouteId)
    : undefined;
  if (chosen && eligible.includes(chosen)) {
    return {
      routeId: chosen.routeId,
      basis: 'chosen',
      note: `${chosen.routeLabel} is the route set for this part (Cost Guide), so it is recommended whatever costs least.`,
    };
  }
  const cheapest = selectRecommendedRoute(routes);
  const unmet = chosenRouteId
    ? chosen
      ? `${chosen.routeLabel} is the route set for this part (Cost Guide) but cannot be priced now (${chosen.capability.warnings?.[0] ?? chosen.warnings?.[0] ?? 'it could not be priced'}): the route that costs least is recommended instead.`
      : `The route set for this part (Cost Guide: ${chosenRouteId}) is not one of its routes: the route that costs least is recommended instead.`
    : null;
  if (!cheapest) return { routeId: null, basis: undefined, note: unmet };
  if (rankedWithTooling(eligible))
    return { routeId: cheapest.routeId, basis: 'with_tooling', note: unmet };
  const stating = eligible.filter((r) => typeof r.costPerPartWithTooling === 'number');
  const silent = eligible
    .filter((r) => typeof r.costPerPartWithTooling !== 'number')
    .map((r) => r.routeLabel);
  const mixed =
    stating.length > 0
      ? `The routes are compared on material and process cost a part, without tooling: ${silent.join(', ')} ${silent.length === 1 ? 'states' : 'state'} no tooling cost a part (an injection mold is priced only with a yearly quantity). Give the yearly quantity to compare the routes with their tooling.`
      : null;
  return {
    routeId: cheapest.routeId,
    basis: 'piece_cost',
    note: [unmet, mixed].filter(Boolean).join(' ') || null,
  };
}

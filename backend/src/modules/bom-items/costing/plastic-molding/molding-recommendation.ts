// The route a molded part is recommended, and what was weighed to choose it. Pure.
//
// A plain molded part is quoted on the route that costs least. Its routes differ greatly in tooling (a steel injection mold against a
// silicone mould), so the cheapest is the one that costs least a part WITH its tooling spread over the quantity, whenever every route the
// choice is made from states that cost. When one states none (the injection mold is priced only with a yearly quantity; compression and
// reaction injection have no mold-cost model) the tooling cannot be weighed, material and process are compared as before, and the
// comparison says so. A route set for the part (Cost Guide moldingRoute: the request named the process) is recommended instead of the
// cheapest for as long as it can be priced.
import { rankedWithTooling, recommendableRoutes, selectRecommendedRoute, type RankableRoute } from '../shared/core/engine-kernel';

export type MoldingRankingBasis = 'with_tooling' | 'piece_cost' | 'chosen';

export interface MoldingRecommendation {
  routeId: string | null;
  /** What was weighed; undefined when there is no route to recommend. */
  basis: MoldingRankingBasis | undefined;
  /** What the person should know about the choice, or null when there is nothing to add. */
  note: string | null;
}

type Route = RankableRoute & { routeLabel: string; capability: { overallCapable: boolean; warnings?: string[] }; warnings?: string[] };

export function moldingRecommendation(routes: readonly Route[], chosenRouteId: string | null): MoldingRecommendation {
  const eligible = recommendableRoutes(routes);
  const chosen = chosenRouteId ? routes.find((r) => r.routeId === chosenRouteId) : undefined;
  if (chosen && eligible.includes(chosen)) {
    return { routeId: chosen.routeId, basis: 'chosen', note: `${chosen.routeLabel} is the route set for this part (Cost Guide), so it is recommended whatever costs least.` };
  }
  const cheapest = selectRecommendedRoute(routes);
  // The route set for the part that cannot be priced now: said, never silently replaced.
  const unmet = chosenRouteId
    ? chosen
      ? `${chosen.routeLabel} is the route set for this part (Cost Guide) but cannot be priced now (${chosen.capability.warnings?.[0] ?? chosen.warnings?.[0] ?? 'it could not be priced'}): the route that costs least is recommended instead.`
      : `The route set for this part (Cost Guide: ${chosenRouteId}) is not one of its routes: the route that costs least is recommended instead.`
    : null;
  if (!cheapest) return { routeId: null, basis: undefined, note: unmet };
  if (rankedWithTooling(eligible)) return { routeId: cheapest.routeId, basis: 'with_tooling', note: unmet };
  // Some state their tooling and some do not: say which do not, so the person can give what is missing.
  const stating = eligible.filter((r) => typeof r.costPerPartWithTooling === 'number');
  const silent = eligible.filter((r) => typeof r.costPerPartWithTooling !== 'number').map((r) => r.routeLabel);
  const mixed = stating.length > 0
    ? `The routes are compared on material and process cost a part, without tooling: ${silent.join(', ')} ${silent.length === 1 ? 'states' : 'state'} no tooling cost a part (an injection mold is priced only with a yearly quantity). Give the yearly quantity to compare the routes with their tooling.`
    : null;
  return { routeId: cheapest.routeId, basis: 'piece_cost', note: [unmet, mixed].filter(Boolean).join(' ') || null };
}

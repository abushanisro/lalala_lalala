import { setupsOf } from '../copilot/part-reads';

import type {
  RouteComparisonDto,
  RouteResultDto,
} from '../bom-items/dto/route-comparison.dto';

export interface RouteOperation {
  name: string;
  group: string;
  cycleMinutes: number | null;
  setup: number | null;
  run: number | null;
  cost: number | null;
}

export interface RouteCost {
  id: string;
  name: string;
  applied: boolean;
  recommended: boolean;
  canMake: boolean;
  notes: string[];
  fullyCosted: boolean;
  costPerPart: number | null;
  costPerPartWithTooling: number | null;
  material: number | null;
  process: number | null;
  cycleMinutes: number | null;
  setups: number | null;
  machines: { machine: string; setups: number }[];
  operations: RouteOperation[];
  toolingInvestment: number | null;
  toolingPerPart: number | null;
}

export interface PricedRoutes {
  currency: string;
  symbol: string;
  routes: RouteCost[];
  note: string | null;
}

const MAX_NOTES = 6;
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const words = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

export function canMake(
  route: Pick<RouteResultDto, 'isFeasible' | 'capability' | 'compatibility'>,
): boolean {
  return (
    route.isFeasible &&
    route.capability.overallCapable &&
    route.compatibility?.status !== 'incompatible'
  );
}

function routeCost(
  route: RouteResultDto,
  comparison: Pick<RouteComparisonDto, 'recommendedRouteId' | 'usdToDisplayRate'>,
  appliedRouteId: string | null,
): RouteCost {
  const fromUsd = finite(comparison.usdToDisplayRate) ?? 1;
  const tooling = route.tooling;
  const notes = [
    ...new Set(
      [
        ...route.capability.warnings,
        ...(route.machineCapabilityWarnings ?? []),
        ...route.warnings,
        ...(route.compatibility?.warnings ?? []),
        ...route.dataGaps.map((gap) => words(gap.reason)),
      ]
        .map(words)
        .filter(Boolean),
    ),
  ].slice(0, MAX_NOTES);
  return {
    id: route.routeId,
    name: route.routeLabel,
    applied: route.routeId === appliedRouteId,
    recommended: route.routeId === comparison.recommendedRouteId,
    canMake: canMake(route),
    notes,
    fullyCosted: route.dataComplete,
    costPerPart: finite(route.totalCost),
    costPerPartWithTooling: finite(route.costPerPartWithTooling),
    material: finite(route.materialCost),
    process: finite(route.totalProcessCost),
    cycleMinutes: finite(route.cycleTimes.totalMin),
    setups: finite(route.setupCount),
    machines: setupsOf(route).setupsByMachine ?? [],
    operations: route.processLines.map((line) => ({
      name: words(line.operation) || words(line.process),
      group: words(line.processGroup),
      cycleMinutes: finite(line.cycleTimeMin),
      setup: finite(line.setupCost),
      run: finite(line.runCost),
      cost: finite(line.totalCost),
    })),
    toolingInvestment:
      tooling && finite(tooling.moldCostUsd) !== null
        ? tooling.moldCostUsd * fromUsd
        : null,
    toolingPerPart:
      tooling && finite(tooling.moldCostPerPartUsd) !== null
        ? tooling.moldCostPerPartUsd * fromUsd
        : null,
  };
}

export function pricedRoutes(
  comparison: RouteComparisonDto,
  appliedRouteId: string | null,
): PricedRoutes {
  return {
    currency: comparison.currency || 'USD',
    symbol: comparison.currencySymbol ?? '$',
    routes: comparison.routes.map((route) =>
      routeCost(route, comparison, appliedRouteId),
    ),
    note: words(comparison.noCompatibleProcessMessage) || null,
  };
}

export function findRoute(
  routes: readonly RouteCost[],
  asked: string,
): { route: RouteCost } | { error: string } {
  const wanted = asked.trim().toLowerCase();
  const names = routes.map((r) => `${r.name} (${r.id})`).join('; ');
  if (wanted === '') return { error: `Name a route. The part's routes are: ${names}.` };
  const exact = routes.filter(
    (r) => r.id.toLowerCase() === wanted || r.name.toLowerCase() === wanted,
  );
  const found =
    exact.length > 0
      ? exact
      : routes.filter((r) => r.name.toLowerCase().includes(wanted));
  if (found.length === 1 && found[0]) return { route: found[0] };
  return {
    error:
      found.length === 0
        ? `The part has no route called "${asked.trim().slice(0, 80)}". Its routes are: ${names}.`
        : `Several routes match "${asked.trim().slice(0, 80)}": ${found.map((r) => `${r.name} (${r.id})`).join('; ')}. Name one by its id.`,
  };
}

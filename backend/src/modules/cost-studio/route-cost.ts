/**
 * A part as the cost engines price it on each of its routes: what the chat says of a route, and what the panel beside the chat draws
 * of one. It is read from the engines' route comparison, which already holds every route in full (its operations, its material, its
 * tooling, and whether the route can make the part); nothing here is costed or worked out.
 *
 * Money is in the comparison's own currency (the one the part's scenario shows), except the tooling, which the engines keep in USD:
 * it is brought to that currency with the comparison's own rate.
 *
 * Pure: no engine, no database.
 */
import { setupsOf } from '../copilot/part-reads';

import type { RouteComparisonDto, RouteResultDto } from '../bom-items/dto/route-comparison.dto';

export interface RouteOperation {
  name: string;
  /** The process group the operation belongs to; empty when the engine names none. */
  group: string;
  cycleMinutes: number | null;
  /** Per part: its amortized setup, its run cost, and the two together. */
  setup: number | null;
  run: number | null;
  cost: number | null;
}

export interface RouteCost {
  id: string;
  name: string;
  /** The route the part's applied cost is on, and the one the engine recommends. */
  applied: boolean;
  recommended: boolean;
  /** The engines' own verdict: the route's machine can make the part, and its process suits it. */
  canMake: boolean;
  /** Why it cannot, and what else the engines warn of, in their words. */
  notes: string[];
  /** False: an operation of the route has no rate or time on file, so its cost is not whole. */
  fullyCosted: boolean;
  /** Per part, without the route's tooling. Null when the engines price no cost for it. */
  costPerPart: number | null;
  /** Per part with its tooling spread over the parts made, where the engines give it. */
  costPerPartWithTooling: number | null;
  material: number | null;
  process: number | null;
  cycleMinutes: number | null;
  setups: number | null;
  /** The route's machines in the order they work, each with the setups it takes; empty where the engines give none (one machine, or not a milled route). */
  machines: { machine: string; setups: number }[];
  operations: RouteOperation[];
  /** The tool the route needs: what it costs to buy, and per part. Null where the route needs none or the engines price none. */
  toolingInvestment: number | null;
  toolingPerPart: number | null;
}

export interface PricedRoutes {
  /** The currency every figure is in, and its sign. */
  currency: string;
  symbol: string;
  routes: RouteCost[];
  /** What the engines say of the comparison as a whole (no process suits the material, ...), or null. */
  note: string | null;
}

const MAX_NOTES = 6;
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const words = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

/** True when the engines say the route can make the part: its machine can, and its process is not ruled out for the part. */
export function canMake(route: Pick<RouteResultDto, 'isFeasible' | 'capability' | 'compatibility'>): boolean {
  return route.isFeasible && route.capability.overallCapable && route.compatibility?.status !== 'incompatible';
}

function routeCost(route: RouteResultDto, comparison: Pick<RouteComparisonDto, 'recommendedRouteId' | 'usdToDisplayRate'>, appliedRouteId: string | null): RouteCost {
  const fromUsd = finite(comparison.usdToDisplayRate) ?? 1;
  const tooling = route.tooling;
  const notes = [...new Set([
    ...route.capability.warnings, ...(route.machineCapabilityWarnings ?? []), ...route.warnings,
    ...(route.compatibility?.warnings ?? []),
    ...route.dataGaps.map(gap => words(gap.reason)),
  ].map(words).filter(Boolean))].slice(0, MAX_NOTES);
  return {
    id: route.routeId, name: route.routeLabel,
    applied: route.routeId === appliedRouteId, recommended: route.routeId === comparison.recommendedRouteId,
    canMake: canMake(route), notes, fullyCosted: route.dataComplete,
    costPerPart: finite(route.totalCost), costPerPartWithTooling: finite(route.costPerPartWithTooling),
    material: finite(route.materialCost), process: finite(route.totalProcessCost),
    cycleMinutes: finite(route.cycleTimes.totalMin), setups: finite(route.setupCount), machines: setupsOf(route).setupsByMachine ?? [],
    operations: route.processLines.map(line => ({
      name: words(line.operation) || words(line.process), group: words(line.processGroup),
      cycleMinutes: finite(line.cycleTimeMin), setup: finite(line.setupCost), run: finite(line.runCost), cost: finite(line.totalCost),
    })),
    toolingInvestment: tooling && finite(tooling.moldCostUsd) !== null ? tooling.moldCostUsd * fromUsd : null,
    toolingPerPart: tooling && finite(tooling.moldCostPerPartUsd) !== null ? tooling.moldCostPerPartUsd * fromUsd : null,
  };
}

/** Every route of the part's process as the engines price it now, with the one applied and the one recommended marked. */
export function pricedRoutes(comparison: RouteComparisonDto, appliedRouteId: string | null): PricedRoutes {
  return {
    currency: comparison.currency || 'USD', symbol: comparison.currencySymbol ?? '$',
    routes: comparison.routes.map(route => routeCost(route, comparison, appliedRouteId)),
    note: words(comparison.noCompatibleProcessMessage) || null,
  };
}

/**
 * The route a person or the model named: by its id, or by its name as the comparison writes it (the whole name, or the one route whose
 * name holds the words, so "3 axis mill" finds "3 Axis Mill — Haas VF-2"). Several matches, or none: the names to choose from.
 */
export function findRoute(routes: readonly RouteCost[], asked: string): { route: RouteCost } | { error: string } {
  const wanted = asked.trim().toLowerCase();
  const names = routes.map(r => `${r.name} (${r.id})`).join('; ');
  if (wanted === '') return { error: `Name a route. The part's routes are: ${names}.` };
  const exact = routes.filter(r => r.id.toLowerCase() === wanted || r.name.toLowerCase() === wanted);
  const found = exact.length > 0 ? exact : routes.filter(r => r.name.toLowerCase().includes(wanted));
  if (found.length === 1 && found[0]) return { route: found[0] };
  return { error: found.length === 0 ? `The part has no route called "${asked.trim().slice(0, 80)}". Its routes are: ${names}.` : `Several routes match "${asked.trim().slice(0, 80)}": ${found.map(r => `${r.name} (${r.id})`).join('; ')}. Name one by its id.` };
}

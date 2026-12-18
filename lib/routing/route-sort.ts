import type { RouteNode } from './route-tree';

export type RouteSortMode = 'recommended' | 'cost' | 'time';

export interface RankableRoute {
  routeId: string;
  totalCost: number | null;
  cycleTimes: { totalMin: number };
  capability: { overallCapable: boolean };
  dataComplete: boolean;
  isFeasible: boolean;
  producesBlank?: boolean;
  compatibility?: { status: 'compatible' | 'incompatible' } | null;
}

function rankEligible<T extends RankableRoute>(routes: readonly T[]): T[] {
  const eligible = routes.filter(
    (r) =>
      r.capability.overallCapable &&
      r.isFeasible &&
      r.producesBlank !== false &&
      r.compatibility?.status !== 'incompatible' &&
      r.dataComplete &&
      typeof r.totalCost === 'number',
  );
  return [...eligible].sort((a, b) => {
    const costDiff = (a.totalCost as number) - (b.totalCost as number);
    if (costDiff !== 0) return costDiff;
    const timeDiff = a.cycleTimes.totalMin - b.cycleTimes.totalMin;
    if (timeDiff !== 0) return timeDiff;
    return a.routeId < b.routeId ? -1 : a.routeId > b.routeId ? 1 : 0;
  });
}

export function selectTopRoutes<T extends RankableRoute>(
  routes: readonly T[],
  n: number,
): T[] {
  return rankEligible(routes).slice(0, n);
}

export const ROUTE_SORT_MODES: { id: RouteSortMode; label: string }[] = [
  { id: 'recommended', label: 'Recommended' },
  { id: 'cost', label: 'Cost' },
  { id: 'time', label: 'Cycle time' },
];

export interface RouteGroup {
  family: 'cutting' | 'forming';
  title: string;
  description: string;
  nodes: RouteNode[];
}

function ascWithNullsLast(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

export function sortRouteNodes(
  nodes: RouteNode[],
  mode: RouteSortMode,
  recommendedIds: readonly string[],
): RouteNode[] {
  const indexOf = new Map(nodes.map((n, i) => [n.id, i] as const));
  const rankOf = new Map(recommendedIds.map((id, i) => [id, i] as const));
  return [...nodes].sort((a, b) => {
    if (a.feasible !== b.feasible) return a.feasible ? -1 : 1;

    if (mode === 'cost') {
      const byCost = ascWithNullsLast(a.cost, b.cost);
      if (byCost !== 0) return byCost;
    } else if (mode === 'time') {
      const byTime = ascWithNullsLast(a.cycleTimeMin, b.cycleTimeMin);
      if (byTime !== 0) return byTime;
    } else {
      const rankA = rankOf.get(a.id);
      const rankB = rankOf.get(b.id);
      if (rankA !== undefined || rankB !== undefined) {
        if (rankA === undefined) return 1;
        if (rankB === undefined) return -1;
        if (rankA !== rankB) return rankA - rankB;
      }
    }

    return (indexOf.get(a.id) ?? 0) - (indexOf.get(b.id) ?? 0);
  });
}

export function groupRouteNodes(
  nodes: RouteNode[],
  cuttingMetaOverride?: { title: string; description: string },
  formingMetaOverride?: { title: string; description: string },
): RouteGroup[] {
  const meta: Record<RouteGroup['family'], { title: string; description: string }> = {
    cutting: cuttingMetaOverride ?? {
      title: 'Cut, then form and finish',
      description: 'Alternative cutting methods for the same downstream chain. Pick one.',
    },
    forming: formingMetaOverride ?? {
      title: 'Single-operation forming',
      description:
        'Produces the finished part in one press or roll — bending happens in-process, so there is no separate Press Brake step.',
    },
  };

  const groups: RouteGroup[] = [];
  for (const node of nodes) {
    let group = groups.find((g) => g.family === node.processFamily);
    if (!group) {
      group = { family: node.processFamily, ...meta[node.processFamily], nodes: [] };
      groups.push(group);
    }
    group.nodes.push(node);
  }
  return groups;
}

export function maxRouteCost(nodes: RouteNode[]): number | null {
  const costs = nodes
    .map((n) => n.cost)
    .filter((c): c is number => c !== null && Number.isFinite(c));
  return costs.length > 0 ? Math.max(...costs) : null;
}

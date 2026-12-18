export function appliedRouteForTree<
  R extends { routeId: string; processLines: readonly unknown[] },
>(
  routes: readonly R[] | null | undefined,
  appliedRouteId: string | null | undefined,
): R | null {
  if (!appliedRouteId) return null;
  const route = routes?.find((r) => r.routeId === appliedRouteId);
  return route && route.processLines.length > 0 ? route : null;
}

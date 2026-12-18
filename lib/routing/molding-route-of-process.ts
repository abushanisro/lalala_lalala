export const MOLDING_ROUTE_KEY = 'moldingRoute';

const PLASTIC_MOLDING = 'Plastic Molding';

const ROUTE_OF_PROCESS: Readonly<Record<string, string>> = {
  'vacuum casting': 'im-vacuum-casting',
  'structural foam molding': 'im-structural-foam-molding',
  'compression molding': 'im-compression-molding',
  'reaction injection molding': 'im-reaction-injection-molding',
};

export function moldingRouteOf(
  processGroup: string | null | undefined,
  process: string | null | undefined,
): string | null {
  if (processGroup !== PLASTIC_MOLDING || !process) return null;
  return ROUTE_OF_PROCESS[process.trim().toLowerCase()] ?? null;
}

export function moldingRoutePatch(
  processGroup: string | null | undefined,
  process: string | null | undefined,
): Record<string, unknown> {
  const route = moldingRouteOf(processGroup, process);
  return route ? { [MOLDING_ROUTE_KEY]: route } : {};
}

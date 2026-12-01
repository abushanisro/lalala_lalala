// The molding route a named process means, as a part's scenario stores its chosen route (the Cost Guide key `moldingRoute`, which the
// backend's recommendation honours while that route can be priced). A plan that names a process of Plastic Molding ("Vacuum Casting")
// is costed by that process whatever costs least. Injection Molding names no route: the cost engine chooses its press. Pure.

/** The Cost Guide key a molded part's chosen route is kept under (backend scenario-overrides.ts MOLDING_ROUTE_KEY). */
export const MOLDING_ROUTE_KEY = 'moldingRoute'

const PLASTIC_MOLDING = 'Plastic Molding'

/** Each process of Plastic Molding that is a route of its own, as the process catalogue names it -> its route id (backend molding-route-projection.ts). */
const ROUTE_OF_PROCESS: Readonly<Record<string, string>> = {
  'vacuum casting': 'im-vacuum-casting',
  'structural foam molding': 'im-structural-foam-molding',
  'compression molding': 'im-compression-molding',
  'reaction injection molding': 'im-reaction-injection-molding',
}

/** The route id of a process of a process group, or null when the process names none (no process, another group, Injection Molding). */
export function moldingRouteOf(processGroup: string | null | undefined, process: string | null | undefined): string | null {
  if (processGroup !== PLASTIC_MOLDING || !process) return null
  return ROUTE_OF_PROCESS[process.trim().toLowerCase()] ?? null
}

/** What a part's scenario is given for its plan's process: its chosen route, or nothing. */
export function moldingRoutePatch(processGroup: string | null | undefined, process: string | null | undefined): Record<string, unknown> {
  const route = moldingRouteOf(processGroup, process)
  return route ? { [MOLDING_ROUTE_KEY]: route } : {}
}

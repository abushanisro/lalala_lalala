const PREFIX = 'pcb-';

export function pcbRouteKeyOf(routeId: string): string | undefined {
  return routeId.startsWith(PREFIX) && routeId.length > PREFIX.length
    ? routeId.slice(PREFIX.length)
    : undefined;
}

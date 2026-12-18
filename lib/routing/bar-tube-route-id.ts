const PREFIX = 'bar-tube-';

export function barTubeRouteKeyOf(routeId: string): string | undefined {
  return routeId.startsWith(PREFIX) && routeId.length > PREFIX.length
    ? routeId.slice(PREFIX.length)
    : undefined;
}

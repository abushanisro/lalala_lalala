const PREFIX = 'assembly-';

export function assemblyRouteKeyOf(routeId: string): string | undefined {
  return routeId.startsWith(PREFIX) && routeId.length > PREFIX.length
    ? routeId.slice(PREFIX.length)
    : undefined;
}

const PREFIX = 'composites-';

export function compositesRouteKeyOf(routeId: string): string | undefined {
  return routeId.startsWith(PREFIX) && routeId.length > PREFIX.length
    ? routeId.slice(PREFIX.length)
    : undefined;
}

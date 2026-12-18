const PREFIX = 'im-insert-';

export function insertMoldingRouteKeyOf(routeId: string): string | undefined {
  return routeId.startsWith(PREFIX) && routeId.length > PREFIX.length
    ? routeId.slice(PREFIX.length).replace('-', '_')
    : undefined;
}

const PREFIX = 'partassembly-';

export function partAssemblyRouteKeyOf(routeId: string): string | undefined {
  return routeId.startsWith(PREFIX) && routeId.length > PREFIX.length
    ? routeId.slice(PREFIX.length)
    : undefined;
}

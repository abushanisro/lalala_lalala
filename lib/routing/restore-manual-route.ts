export function restoredManualRouteId(
  records: readonly { notes?: string | null }[],
  savedRouting: unknown,
  offeredRouteIds: readonly string[],
): string | null {
  if (savedRouting !== 'manual') return null;
  for (const r of records) {
    const id = /^auto_fill_from_route:(.+)$/.exec(r.notes ?? '')?.[1];
    if (id) return offeredRouteIds.includes(id) ? id : null;
  }
  return null;
}

/**
 * The operations a person removed from a part's cost (backend modules/bom-items/excluded-operations.ts): one of the part's scenario
 * settings, a list of operation names. A removed operation is left out of every costing until it is put back.
 */
export const REMOVED_OPERATIONS_KEY = 'excludedOperations';

/** The operations removed from the part, as its scenario settings keep them. */
export function removedOperationsOf(overrides: unknown): string[] {
  const kept = (overrides as Record<string, unknown> | null | undefined)?.[REMOVED_OPERATIONS_KEY];
  return Array.isArray(kept) ? kept.filter((name): name is string => typeof name === 'string' && name.trim() !== '') : [];
}

/**
 * Whether a saved cost line is one the cost engines wrote from the part's route (its notes name the route). Such a line comes back
 * with the next costing when it is only deleted, so removing it is kept with the part. A line a person added by hand, or one of a
 * route built by hand, is theirs: deleting it is enough.
 */
export function isEngineLine(line: { notes?: string | null; operation?: string | null }): boolean {
  return (line.notes ?? '').startsWith('auto_fill_from_route:') && (line.operation ?? '').trim() !== '';
}

/** Why a removal or a return is made, as the change keeps it (its checkpoint and its audit event). */
export function removalReason(operation: string, excluded: boolean): string {
  return excluded ? `Removed ${operation} from the part's cost` : `Put ${operation} back in the part's cost`;
}

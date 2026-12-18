export const REMOVED_OPERATIONS_KEY = 'excludedOperations';

export function removedOperationsOf(overrides: unknown): string[] {
  const kept = (overrides as Record<string, unknown> | null | undefined)?.[
    REMOVED_OPERATIONS_KEY
  ];
  return Array.isArray(kept)
    ? kept.filter(
        (name): name is string => typeof name === 'string' && name.trim() !== '',
      )
    : [];
}

export function isEngineLine(line: {
  notes?: string | null;
  operation?: string | null;
}): boolean {
  return (
    (line.notes ?? '').startsWith('auto_fill_from_route:') &&
    (line.operation ?? '').trim() !== ''
  );
}

export function removalReason(operation: string, excluded: boolean): string {
  return excluded
    ? `Removed ${operation} from the part's cost`
    : `Put ${operation} back in the part's cost`;
}

export const EXCLUDED_OPERATIONS_KEY = 'excludedOperations';
export const MAX_EXCLUDED_OPERATIONS = 50;
export const MAX_OPERATION_NAME = 255;

export const operationKey = (name: string): string =>
  name.trim().replace(/\s+/g, ' ').toLowerCase();

export function excludedOperationsOf(overrides: unknown): string[] {
  const kept = (overrides as Record<string, unknown> | null | undefined)?.[
    EXCLUDED_OPERATIONS_KEY
  ];
  if (!Array.isArray(kept)) return [];
  const seen = new Set<string>();
  return kept.flatMap((name): string[] => {
    if (
      typeof name !== 'string' ||
      operationKey(name) === '' ||
      seen.has(operationKey(name))
    )
      return [];
    seen.add(operationKey(name));
    return [name.trim().replace(/\s+/g, ' ')];
  });
}

export interface OperationChange {
  operation: string;
  excluded: boolean;
}

export function withOperationChanges(
  current: readonly string[],
  changes: readonly OperationChange[],
): string[] {
  let list = excludedOperationsOf({ [EXCLUDED_OPERATIONS_KEY]: current });
  for (const change of changes) {
    const key = operationKey(change.operation);
    if (key === '') continue;
    const has = list.some((name) => operationKey(name) === key);
    if (change.excluded && !has)
      list = [...list, change.operation.trim().replace(/\s+/g, ' ')];
    if (!change.excluded && has) list = list.filter((name) => operationKey(name) !== key);
  }
  return list;
}

export function withoutExcluded<T extends { process: string }>(
  lines: readonly T[],
  excluded: readonly string[],
): { kept: T[]; leftOut: string[] } {
  const keys = new Set(excluded.map(operationKey));
  if (keys.size === 0) return { kept: [...lines], leftOut: [] };
  const kept = lines.filter((line) => !keys.has(operationKey(line.process)));
  return {
    kept,
    leftOut: [
      ...new Set(
        lines
          .filter((line) => keys.has(operationKey(line.process)))
          .map((line) => line.process),
      ),
    ],
  };
}

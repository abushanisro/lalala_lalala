/**
 * The operations a person removed from a part's cost. They are one of the part's scenario settings (bom_items.scenario_overrides,
 * `excludedOperations`): a list of operation names as the cost engines name them ("Tapping").
 *
 * Every Apply writes the part's cost lines from its route (route-application.service.ts, writeProcessLinesAsRecords). A line a person
 * deleted there came back with the next Apply, since the engines derive the route from the part again. With the setting, the one place
 * that writes the lines leaves the removed operations out, so they stay removed through a refresh, a recalculation and a restart, and
 * return only when a person restores them.
 *
 * The setting is changed like every other input of the cost: through CostChangeService (a checkpoint, the Apply, an audit event, an
 * undo), from the chat and from the part's page alike.
 *
 * Pure: no database.
 */
export const EXCLUDED_OPERATIONS_KEY = 'excludedOperations';
/** More removed operations than a route has lines is not a list a person made. */
export const MAX_EXCLUDED_OPERATIONS = 50;
/** process_cost_records.operation is VARCHAR(255). */
export const MAX_OPERATION_NAME = 255;

/** An operation's name as two spellings of it are told to be the same: case and spacing do not make another operation. */
export const operationKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** The operations removed from the part, as its scenario settings keep them: names, each once. */
export function excludedOperationsOf(overrides: unknown): string[] {
  const kept = (overrides as Record<string, unknown> | null | undefined)?.[EXCLUDED_OPERATIONS_KEY];
  if (!Array.isArray(kept)) return [];
  const seen = new Set<string>();
  return kept.flatMap((name): string[] => {
    if (typeof name !== 'string' || operationKey(name) === '' || seen.has(operationKey(name))) return [];
    seen.add(operationKey(name));
    return [name.trim().replace(/\s+/g, ' ')];
  });
}

export interface OperationChange { operation: string; excluded: boolean }

/**
 * The list after the changes, in the order the operations were removed. Removing one that is removed, or restoring one that is not,
 * changes nothing: the same request made twice leaves the same list.
 */
export function withOperationChanges(current: readonly string[], changes: readonly OperationChange[]): string[] {
  let list = excludedOperationsOf({ [EXCLUDED_OPERATIONS_KEY]: current });
  for (const change of changes) {
    const key = operationKey(change.operation);
    if (key === '') continue;
    const has = list.some(name => operationKey(name) === key);
    if (change.excluded && !has) list = [...list, change.operation.trim().replace(/\s+/g, ' ')];
    if (!change.excluded && has) list = list.filter(name => operationKey(name) !== key);
  }
  return list;
}

/** A route's lines without the operations removed from the part, and the names of those left out (as the route names them). */
export function withoutExcluded<T extends { process: string }>(lines: readonly T[], excluded: readonly string[]): { kept: T[]; leftOut: string[] } {
  const keys = new Set(excluded.map(operationKey));
  if (keys.size === 0) return { kept: [...lines], leftOut: [] };
  const kept = lines.filter(line => !keys.has(operationKey(line.process)));
  return { kept, leftOut: [...new Set(lines.filter(line => keys.has(operationKey(line.process))).map(line => line.process))] };
}

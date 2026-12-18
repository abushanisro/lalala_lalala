export interface CatalogOperationRow {
  processGroup: string;
  processRoute: string;
  operation: string;
  machineClass?: string | null;
  machineCategory?: string | null;
  isActive?: boolean;
}

export interface ProcessOperations {
  process: string;
  operations: CatalogOperationRow[];
}

export function processOperationOptions(
  rows: readonly CatalogOperationRow[],
  processGroup: string,
): ProcessOperations[] {
  const byProcess = new Map<string, CatalogOperationRow[]>();
  for (const row of rows) {
    if (row.processGroup !== processGroup || row.isActive === false || !row.machineClass)
      continue;
    const list = byProcess.get(row.processRoute) ?? [];
    if (!list.some((r) => r.operation === row.operation)) list.push(row);
    byProcess.set(row.processRoute, list);
  }
  return [...byProcess.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([process, operations]) => ({
      process,
      operations: [...operations].sort(
        (a, b) =>
          Number(b.operation === process) - Number(a.operation === process) ||
          a.operation.localeCompare(b.operation),
      ),
    }));
}

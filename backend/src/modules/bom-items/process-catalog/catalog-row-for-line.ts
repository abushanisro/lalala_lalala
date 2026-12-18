export interface CatalogRow {
  process_group: string;
  process_route: string;
  operation: string;
  is_active: boolean;
}

export function identityRows<T extends Pick<CatalogRow, 'is_active'>>(
  classRows: readonly T[],
): T[] {
  const active = classRows.filter((r) => r.is_active);
  return active.length > 0 ? active : [...classRows];
}

export function catalogRowForLine<T extends Omit<CatalogRow, 'is_active'>>(
  classRows: readonly T[],
  lineOperation: string,
): T | undefined {
  return (
    classRows.find((r) => r.operation === lineOperation) ??
    (new Set(classRows.map((r) => r.process_route)).size === 1 ? classRows[0] : undefined)
  );
}

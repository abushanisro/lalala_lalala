import type { RouteCompatibility } from '../../plastic-molding/operation/route-compatibility';

interface CatalogFeature {
  id?: string;
  feature_type?: string;
  variant?: string;
  canonical_operation?: string;
  occurrences?: unknown[];
}

export function performs(
  catalog: ReadonlySet<string>,
  compound: readonly string[],
  process: string,
  operation: string,
  featureType: string,
): boolean {
  const op = `${operation}//${featureType}`;
  return (
    catalog.has(`${process}:${op}`) ||
    catalog.has(`${process}:Mill ${op}`) ||
    catalog.has(`${process}:Setup:${op}`) ||
    compound.some((k) => k.startsWith(`${process}:`) && k.endsWith(`:${op}`))
  );
}

export function catalogGapSummary(
  process: string,
  features: readonly unknown[] | null | undefined,
  incompatibilities: RouteCompatibility['incompatibilities'],
): string {
  const operationOf = new Map(
    ((features ?? []) as CatalogFeature[])
      .filter((f) => f.id && f.canonical_operation?.includes('//'))
      .map((f) => [f.id!, f.canonical_operation!.split('//')[0]!.trim()]),
  );
  const byOperation = new Map<string, string[]>();
  for (const i of incompatibilities) {
    const operation = operationOf.get(i.featureIds[0] ?? '') ?? 'an operation';
    byOperation.set(operation, [
      ...(byOperation.get(operation) ?? []),
      `${i.count} × ${i.featureType}`,
    ]);
  }
  const gaps = [...byOperation].map(
    ([operation, needs]) => `${operation} (${needs.join(', ')})`,
  );
  return `${process} cannot make this part: the machining catalog gives it no ${gaps.join(', ')}.`;
}

export function machiningCatalogCompatibility(
  features: readonly unknown[] | null | undefined,
  catalogKeys: readonly string[] | null | undefined,
  process: string,
): RouteCompatibility | null {
  const stated = ((features ?? []) as CatalogFeature[]).filter(
    (f) => f.feature_type && f.canonical_operation?.includes('//'),
  );
  if (!catalogKeys?.length || stated.length === 0) return null;
  const catalog = new Set(catalogKeys);
  const compound = catalogKeys.filter((k) => k.indexOf('//') !== k.lastIndexOf('//'));
  const missing = new Map<string, RouteCompatibility['incompatibilities'][number]>();
  for (const f of stated) {
    const operation = f.canonical_operation!.split('//')[0]!.trim();
    if (performs(catalog, compound, process, operation, f.feature_type!)) continue;
    const reason = `${process} has no "${operation} // ${f.feature_type}" operation in the machining catalog`;
    const entry = missing.get(reason) ?? {
      featureType: f.feature_type!,
      variant: f.variant ?? 'default',
      count: 0,
      featureIds: [],
      kind: 'not_in_process_vocabulary' as const,
      reason,
    };
    entry.count += f.occurrences?.length || 1;
    if (f.id) entry.featureIds.push(f.id);
    missing.set(reason, entry);
  }
  const incompatibilities = [...missing.values()];
  return {
    status: incompatibilities.length > 0 ? 'incompatible' : 'compatible',
    incompatibilities,
    notAssessed: [],
    warnings: [],
  };
}

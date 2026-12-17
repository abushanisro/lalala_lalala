// Can a machining process make this part's features at all, read from the reference operation catalog
// (memory/Machining/operations_full__operations.csv, staged as machining_reference_data category 'operation'):
// every row is "<Process>:<Operation>//<Feature>", e.g. "3 Axis Mill:Rough Milling//PocketV2". The CAD engine
// states the operation each feature needs (feature_graph_v2 canonical_operation, "Rough Milling // PocketV2").
// A process is incompatible with a feature when its catalog has no such operation for that feature type.
// Pure: no database, no engine.
import type { RouteCompatibility } from '../../plastic-molding/operation/route-compatibility';

interface CatalogFeature {
  id?: string;
  feature_type?: string;
  variant?: string;
  canonical_operation?: string;
  occurrences?: unknown[];
}

/**
 * True when `process` performs `operation` on `featureType`. Four forms of the same catalog fact:
 *   "P:Op//F"            the operation itself;
 *   "P:Mill Op//F"       the live-tool name a turning machine's catalog gives the milled version (Mill Contouring);
 *   "P:Setup:Op//F"      the operation as a step of the machine's setup (Setup:Rough Milling//Flat);
 *   "P:...:Op//F"        the operation as a step of a compound feature (Rounding//SimpleHole:Rounding//Edge).
 */
export function performs(catalog: ReadonlySet<string>, compound: readonly string[], process: string, operation: string, featureType: string): boolean {
  const op = `${operation}//${featureType}`;
  return catalog.has(`${process}:${op}`) || catalog.has(`${process}:Mill ${op}`) || catalog.has(`${process}:Setup:${op}`)
    || compound.some((k) => k.startsWith(`${process}:`) && k.endsWith(`:${op}`));
}

/**
 * One sentence for a machine the catalog rules out: each operation it lacks, with how many of the part's features need it.
 * "2 Axis Lathe cannot make this part: the machining catalog gives it no Rounding (52 × Edge), Rough Milling (5 × PocketV2), Obround Slot Milling (1 × Keyway)."
 */
export function catalogGapSummary(process: string, features: readonly unknown[] | null | undefined, incompatibilities: RouteCompatibility['incompatibilities']): string {
  const operationOf = new Map(((features ?? []) as CatalogFeature[]).filter((f) => f.id && f.canonical_operation?.includes('//'))
    .map((f) => [f.id!, f.canonical_operation!.split('//')[0]!.trim()]));
  const byOperation = new Map<string, string[]>();
  for (const i of incompatibilities) {
    const operation = operationOf.get(i.featureIds[0] ?? '') ?? 'an operation';
    byOperation.set(operation, [...(byOperation.get(operation) ?? []), `${i.count} × ${i.featureType}`]);
  }
  const gaps = [...byOperation].map(([operation, needs]) => `${operation} (${needs.join(', ')})`);
  return `${process} cannot make this part: the machining catalog gives it no ${gaps.join(', ')}.`;
}

/**
 * The verdict for one process, or null when nothing is known (no catalog, or no feature that states its operation):
 * nothing is then held against the route.
 */
export function machiningCatalogCompatibility(
  features: readonly unknown[] | null | undefined,
  catalogKeys: readonly string[] | null | undefined,
  process: string,
): RouteCompatibility | null {
  const stated = ((features ?? []) as CatalogFeature[]).filter((f) => f.feature_type && f.canonical_operation?.includes('//'));
  if (!catalogKeys?.length || stated.length === 0) return null;
  const catalog = new Set(catalogKeys);
  const compound = catalogKeys.filter((k) => k.indexOf('//') !== k.lastIndexOf('//'));
  // One entry per (feature type, operation): the part's feature groups that need the same missing operation are counted together.
  const missing = new Map<string, RouteCompatibility['incompatibilities'][number]>();
  for (const f of stated) {
    const operation = f.canonical_operation!.split('//')[0]!.trim();
    if (performs(catalog, compound, process, operation, f.feature_type!)) continue;
    const reason = `${process} has no "${operation} // ${f.feature_type}" operation in the machining catalog`;
    const entry = missing.get(reason) ?? { featureType: f.feature_type!, variant: f.variant ?? 'default', count: 0, featureIds: [], kind: 'not_in_process_vocabulary' as const, reason };
    entry.count += f.occurrences?.length || 1;
    if (f.id) entry.featureIds.push(f.id);
    missing.set(reason, entry);
  }
  const incompatibilities = [...missing.values()];
  return { status: incompatibilities.length > 0 ? 'incompatible' : 'compatible', incompatibilities, notAssessed: [], warnings: [] };
}

/**
 * The operation names the catalog gives each process, on any feature. A row is "<Process>:<Operation>[//<Feature>]", and an operation
 * may be a step of another ("Bulk Milling:Bulk Milling Op//BulkRemoval", "Setup:Rough Milling//Flat"): every step counts. A turning
 * machine's milled version of an operation is named "Mill <Operation>" (performs): it counts as the operation.
 */
function operationsByProcess(catalogKeys: readonly string[]): Map<string, Set<string>> {
  const byProcess = new Map<string, Set<string>>();
  for (const key of catalogKeys) {
    const [process = '', ...steps] = key.split(':');
    const names = byProcess.get(process) ?? new Set<string>();
    for (const step of steps) {
      const name = (step.split('//')[0] ?? '').trim();
      names.add(name);
      if (name.startsWith('Mill ')) names.add(name.slice(5));
    }
    byProcess.set(process, names);
  }
  return byProcess;
}

/**
 * The work of the part a machine the catalog rules out can still do. Manual routing may choose such a machine (user decision
 * 2026-12-02): its route is priced on this, and what is left out is stated (the verdict's features, and `leftOut`) and applied as No
 * Cost Features, never priced as if the machine could make it.
 *
 * An operation is left out when its feature is one the verdict rules out (an operation belongs to one feature: operation-sequencer.ts
 * gives each its feature id), or when the catalog gives the machine no operation of that name: on the operation's feature type when it
 * has one, on any feature for an operation on the part as a whole or on the stock (Facing, Bulk Milling). A name the catalog gives no
 * machine is not a catalog operation and stays. A thread group loses the holes of the ruled-out features and goes when none is left,
 * or when the machine has no Tapping; a thread the drawing alone states has no feature to be ruled out by.
 */
export function workTheMachineCanMake<
  O extends { name: string; featureIds?: string[]; cadFeatureType?: string; count?: number },
  T extends { count: number; occurrences?: readonly { featureId: string }[] },
>(
  compatibility: Pick<RouteCompatibility, 'incompatibilities'>,
  catalogKeys: readonly string[],
  process: string,
  operations: readonly O[] | undefined,
  threads: readonly T[],
): { operations: O[] | undefined; threads: T[]; leftOut: string[] } {
  const unmade = new Set(compatibility.incompatibilities.flatMap((i) => i.featureIds));
  const catalog = new Set(catalogKeys);
  const compound = catalogKeys.filter((k) => k.indexOf('//') !== k.lastIndexOf('//'));
  const byProcess = operationsByProcess(catalogKeys);
  const own = byProcess.get(process) ?? new Set<string>();
  const isCatalogOperation = (name: string) => [...byProcess.values()].some((names) => names.has(name));
  const lacks = (o: O) => isCatalogOperation(o.name)
    && !(o.cadFeatureType ? performs(catalog, compound, process, o.name, o.cadFeatureType) : own.has(o.name));
  // Each operation the machine has no catalog entry for, on features the verdict did not already rule out: named once, with its count.
  const leftOut = new Map<string, number>();
  const kept = operations?.filter((o) => {
    if ((o.featureIds ?? []).some((id) => unmade.has(id))) return false;
    if (!lacks(o)) return true;
    const what = o.cadFeatureType ? `${o.name} (${o.cadFeatureType})` : o.name;
    leftOut.set(what, (leftOut.get(what) ?? 0) + (o.cadFeatureType ? o.count ?? 1 : 0));
    return false;
  });
  const taps = own.has('Tapping');
  if (!taps && threads.length > 0) leftOut.set('Tapping', threads.reduce((n, t) => n + t.count, 0));
  return {
    operations: kept,
    threads: !taps ? [] : threads.flatMap((t) => {
      const left = (t.occurrences ?? []).filter((o) => !unmade.has(o.featureId));
      const ruledOut = (t.occurrences?.length ?? 0) - left.length;
      if (ruledOut === 0) return [t];
      const count = t.count - ruledOut;
      return count > 0 ? [{ ...t, count, occurrences: left }] : [];
    }),
    leftOut: [...leftOut].map(([what, n]) => (n > 0 ? `${what} x ${n}` : what)),
  };
}

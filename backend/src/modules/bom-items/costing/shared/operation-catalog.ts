import type { DbClient } from '../../../../common/db/postgrest-client';

/**
 * The operation names of a process group's catalog (process_taxonomy_operations raw_compound_string), shown beside a route (costing does not
 * change). The rows are of two kinds: the shared ones (organization_id IS NULL), the same for everyone, kept once read; and the caller's
 * organization's own (row-level security shows a caller only its own organizations'), read on every call and never kept, so one
 * organization's rows can never reach another.
 */
export interface SharedOperationCatalog {
  /** The shared rows once read; an empty or failed read is not kept. */
  shared: string[] | null;
}

interface OperationRows {
  process_taxonomy_operations?: { raw_compound_string?: string | null }[] | null;
}

const namesOf = (rows: OperationRows[]) =>
  rows.flatMap((r) => (r.process_taxonomy_operations ?? []).map((o) => o.raw_compound_string ?? '').filter(Boolean));

export async function readOperationCatalog(args: {
  /** The shared rows are read with this client (reference data, no user context). */
  shared: () => DbClient;
  /** The caller's own client: its RLS scope decides which organization's rows come back. */
  client: DbClient;
  group: string;
  processNames?: readonly string[];
  keep: SharedOperationCatalog;
}): Promise<string[]> {
  const { group, processNames, keep } = args;
  if (!keep.shared) {
    let query = args.shared().from('process_taxonomy')
      .select('process_name, process_taxonomy_operations(raw_compound_string)')
      .eq('process_group', group).is('organization_id', null).is('process_taxonomy_operations.organization_id', null);
    if (processNames) query = query.in('process_name', [...processNames]);
    const { data, error } = await query;
    if (error) return [];
    const names = namesOf(data as OperationRows[]);
    if (names.length) keep.shared = names;
    else return [];
  }
  let own = args.client.from('process_taxonomy_operations')
    .select('raw_compound_string, process_taxonomy!inner(process_group, process_name)')
    .not('organization_id', 'is', null).eq('process_taxonomy.process_group', group);
  if (processNames) own = own.in('process_taxonomy.process_name', [...processNames]);
  const { data, error } = await own;
  const ownNames = error ? [] : ((data ?? []) as { raw_compound_string?: string | null }[]).map((o) => o.raw_compound_string ?? '').filter(Boolean);
  return [...keep.shared, ...ownNames];
}

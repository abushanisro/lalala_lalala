import type { DbClient } from '../../../../common/db/postgrest-client';

export interface SharedOperationCatalog {
  shared: string[] | null;
}

interface OperationRows {
  process_taxonomy_operations?: { raw_compound_string?: string | null }[] | null;
}

const namesOf = (rows: OperationRows[]) =>
  rows.flatMap((r) =>
    (r.process_taxonomy_operations ?? [])
      .map((o) => o.raw_compound_string ?? '')
      .filter(Boolean),
  );

export async function readOperationCatalog(args: {
  shared: () => DbClient;
  client: DbClient;
  group: string;
  processNames?: readonly string[];
  keep: SharedOperationCatalog;
}): Promise<string[]> {
  const { group, processNames, keep } = args;
  if (!keep.shared) {
    let query = args
      .shared()
      .from('process_taxonomy')
      .select('process_name, process_taxonomy_operations(raw_compound_string)')
      .eq('process_group', group)
      .is('organization_id', null)
      .is('process_taxonomy_operations.organization_id', null);
    if (processNames) query = query.in('process_name', [...processNames]);
    const { data, error } = await query;
    if (error) return [];
    const names = namesOf(data as OperationRows[]);
    if (names.length) keep.shared = names;
    else return [];
  }
  let own = args.client
    .from('process_taxonomy_operations')
    .select('raw_compound_string, process_taxonomy!inner(process_group, process_name)')
    .not('organization_id', 'is', null)
    .eq('process_taxonomy.process_group', group);
  if (processNames) own = own.in('process_taxonomy.process_name', [...processNames]);
  const { data, error } = await own;
  const ownNames = error
    ? []
    : ((data ?? []) as { raw_compound_string?: string | null }[])
        .map((o) => o.raw_compound_string ?? '')
        .filter(Boolean);
  return [...keep.shared, ...ownNames];
}

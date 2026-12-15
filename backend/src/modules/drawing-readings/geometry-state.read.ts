/**
 * A part's geometry state read from the database (geometry-state.ts has the rule): its adopted builds and the names of the people who
 * approved them, through the caller's own client (row-level security). One implementation for the two places that ask: the part's
 * page, and an Apply that writes the state with the cost it has just made.
 */
import { geometryStateOf, type AdoptedBuild, type GeometryState } from './geometry-state';

import type { DatabaseService } from '../../common/database/database.service';

type Client = ReturnType<DatabaseService['getUserClient']>;
interface Part { id: string; file2dPath?: string | null; file3dPath?: string | null; fileStepPath?: string | null; fileBoardPath?: string | null }

/** Throws when the part's builds cannot be read. A name that cannot be read is left out: the state then says "an engineer". */
export async function readGeometryState(client: Client, part: Part): Promise<GeometryState> {
  const { data, error } = await client.from('drawing_models')
    .select('id, status, drawing_path, builder_version, verifier_version, verification, step_path, approved_by, approved_at, adopted_at')
    .eq('bom_item_id', part.id).not('adopted_at', 'is', null);
  if (error) throw new Error(`The part's solids from its drawing could not be read: ${error.message}`);
  const adopted = (data ?? []) as unknown as AdoptedBuild[];
  const ids = [...new Set(adopted.flatMap(row => (row.approved_by ? [row.approved_by] : [])))];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const profiles = await client.from('user_profiles').select('user_id, display_name').in('user_id', ids);
    for (const p of (profiles.data ?? []) as { user_id: string; display_name: string | null }[]) if (p.display_name) names.set(p.user_id, p.display_name);
  }
  return geometryStateOf(part, adopted, names);
}

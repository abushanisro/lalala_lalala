import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../../../common/database/database.service';
import {
  resolveSandReference,
  SAND_CASTING_SOURCE_VERSION,
  type SandReference,
} from './sand-reference';

@Injectable()
export class SandReferenceService {
  constructor(private readonly database: DatabaseService) {}

  private cached: SandReference | null = null;

  async get(): Promise<{ reference: SandReference | null; missing: string[] }> {
    if (this.cached) return { reference: this.cached, missing: [] };
    const read = await readStagedReference(
      this.database,
      SAND_CASTING_SOURCE_VERSION,
      'Sand casting',
      853,
    );
    if (read.reference) this.cached = read.reference;
    return read;
  }
}

export const STAGED_REFERENCE_REGION = 'USA';

export function rowsForRegion<T extends { key: string; source_region?: string | null }>(
  rows: readonly T[],
  region: string | null | undefined,
): T[] {
  const own = (r: T) => region != null && r.source_region === region;
  const reference = (r: T) =>
    r.source_region == null || r.source_region === STAGED_REFERENCE_REGION;
  const byKey = new Map<string, T>();
  for (const r of rows) {
    if (!own(r) && !reference(r)) continue;
    const held = byKey.get(r.key);
    if (!held || (own(r) && !own(held))) byKey.set(r.key, r);
  }
  return [...byKey.values()];
}

export async function readStagedReference(
  database: DatabaseService,
  sourceVersion: string,
  label: string,
  stagedBy: number,
  region?: string | null,
): Promise<{ reference: SandReference | null; missing: string[] }> {
  const db = database.getPrivilegedClient(
    'reference-data: machining_reference_data, public-read',
  );
  const [variables, lookups] = await Promise.all([
    db
      .from('machining_reference_data')
      .select('key, value, unit_type, source_region')
      .eq('category', 'variable')
      .eq('source_version', sourceVersion),
    db
      .from('machining_reference_data')
      .select('key, raw, source_region')
      .eq('category', 'lookup_table')
      .eq('source_version', sourceVersion),
  ]);
  const error = variables.error ?? lookups.error;
  if (error)
    return { reference: null, missing: [`${label} reference data (${error.message})`] };
  if (!(variables.data ?? []).length && !(lookups.data ?? []).length) {
    return {
      reference: null,
      missing: [
        `${label} reference data is not staged (source version ${sourceVersion}, migration ${stagedBy})`,
      ],
    };
  }
  return {
    reference: resolveSandReference({
      variables: rowsForRegion(variables.data ?? [], region),
      lookups: rowsForRegion(lookups.data ?? [], region),
    }),
    missing: [],
  };
}

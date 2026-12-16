import { ToleranceReferenceService } from '../../../../../../modules/bom-items/costing/shared/tolerance/tolerance-reference.service';
import { fakeClient } from '../../../../../support/fake-db-client';

import type { DatabaseService } from '../../../../../../common/database/database.service';

// The staged capability tables. `missing` is shown to the person (DFM checks, the Tolerance Editor), so it names the table and the
// migration that stages it, never the database's own words.
const service = (result: { data: unknown; error: unknown }) => {
  const db = fakeClient(() => result);
  return { reference: new ToleranceReferenceService({ getPrivilegedClient: () => db.client } as unknown as DatabaseService), calls: db.calls };
};

describe('the staged tolerance reference', () => {
  it('a table that is not staged is named with the migration that stages it', async () => {
    const { missing, reference } = await service({ data: null, error: null }).reference.get();
    expect(reference).toBeNull();
    expect(missing).toEqual([
      'tblGtolProcessCapabilities (not staged, migration 747)',
      'operation_capability_process (not staged, migration 882)',
      'iso286_standard_tolerances (not staged, migration 880)',
    ]);
  });

  it('a read error is named as one, without the database\'s own words, and is asked again next time', async () => {
    const { reference, calls } = service({ data: null, error: { message: 'permission denied for table machining_reference_data' } });
    const first = await reference.get();
    expect(first.missing).toEqual([
      'tblGtolProcessCapabilities (could not be read just now)',
      'operation_capability_process (could not be read just now)',
      'iso286_standard_tolerances (could not be read just now)',
    ]);
    expect(JSON.stringify(first)).not.toMatch(/permission denied/);
    await reference.get();
    expect(calls).toHaveLength(8);
  });
});

import { invalidateMachinePools } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/pool-cache';
import { fetchMachinePool } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/selector';

// The machine pool is every machine a caller may choose from at a location: the shared reference machines and the machines of the
// caller's own organization. Row-level security decides what a caller's database client is shown, so the two kinds are read apart:
// the reference machines (the same for everyone) are cached by location, an organization's own machines never are. Cached together
// under the location alone, one organization's machines were handed to the next caller for a minute, and a machine just added was
// missing for its owner for as long.
const row = (id: string, name: string) => ({ id, machine_name: name, machine_class: '3_axis_mill', process_group: 'Machining', total_machine_hour_rate: 40 });
const REFERENCE = [row('ref-1', 'Reference mill A'), row('ref-2', 'Reference mill B')];

/** A caller's database client: it sees the reference machines and the own machines given, and counts each kind of read. */
function clientOf(own: ReturnType<typeof row>[]) {
  const reads = { own: 0, reference: 0 };
  const page = (rows: unknown[]) => ({ order: () => ({ range: (from: number) => Promise.resolve({ data: from === 0 ? rows : [], error: null }) }) });
  const client = {
    from: () => ({
      select: () => ({
        eq: () => ({
          not: () => { reads.own += 1; return page(own); },
          is: () => { reads.reference += 1; return page(REFERENCE); },
        }),
      }),
    }),
  };
  return { client: client as never, reads };
}
const names = (pool: { machineName: string | null }[]) => pool.map((c) => c.machineName);

describe('the machine pool of a caller', () => {
  beforeEach(() => {
    invalidateMachinePools();
  });

  it('holds the organization\'s own machines, marked as its own, before the reference machines', async () => {
    const pool = await fetchMachinePool(clientOf([row('own-1', 'Our own mill')]).client, 'India');
    expect(names(pool)).toEqual(['Our own mill', 'Reference mill A', 'Reference mill B']);
    expect(pool.map((c) => c.own)).toEqual([true, false, false]);
  });

  it('never hands one organization\'s machines to the next caller at the same location', async () => {
    const first = clientOf([row('own-1', 'Their mill')]);
    const second = clientOf([]);
    expect(names(await fetchMachinePool(first.client, 'India'))).toContain('Their mill');
    expect(names(await fetchMachinePool(second.client, 'India'))).toEqual(['Reference mill A', 'Reference mill B']);
  });

  it('shows a machine to its owner as soon as it is added: own machines are read on every call', async () => {
    const own = [row('own-1', 'Our first mill')];
    const caller = clientOf(own);
    await fetchMachinePool(caller.client, 'India');
    own.push(row('own-2', 'Our new 5 axis'));
    expect(names(await fetchMachinePool(caller.client, 'India'))).toEqual(['Our first mill', 'Our new 5 axis', 'Reference mill A', 'Reference mill B']);
    expect(caller.reads.own).toBe(2);
  });

  it('reads the reference machines once for all callers of a location', async () => {
    const a = clientOf([]);
    const b = clientOf([row('own-1', 'Our own mill')]);
    await fetchMachinePool(a.client, 'India');
    await fetchMachinePool(a.client, 'India');
    await fetchMachinePool(b.client, 'India');
    expect(a.reads.reference + b.reads.reference).toBe(1);
  });

  it('a failed read of the reference machines is not remembered as "no machines"', async () => {
    const failing = { from: () => ({ select: () => ({ eq: () => ({
      not: () => ({ order: () => ({ range: () => Promise.resolve({ data: [], error: null }) }) }),
      is: () => ({ order: () => ({ range: () => Promise.resolve({ data: null, error: { message: 'the database is down' } }) }) }),
    }) }) }) };
    expect(await fetchMachinePool(failing as never, 'India')).toEqual([]);
    expect(names(await fetchMachinePool(clientOf([]).client, 'India'))).toEqual(['Reference mill A', 'Reference mill B']);
  });
});

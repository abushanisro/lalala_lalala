import {
  readOperationCatalog,
  type SharedOperationCatalog,
} from '../../../../../modules/bom-items/costing/shared/operation-catalog';

function fake(answer: (table: string, filters: string[]) => unknown[]) {
  const calls: string[] = [];
  const client = {
    from: (table: string) => {
      const filters: string[] = [];
      const chain: any = {
        select: () => chain,
        eq: (c: string) => (filters.push(`eq:${c}`), chain),
        is: (c: string) => (filters.push(`is:${c}`), chain),
        not: (c: string) => (filters.push(`not:${c}`), chain),
        in: (c: string) => (filters.push(`in:${c}`), chain),
        then: (resolve: (r: unknown) => unknown) => {
          calls.push(table);
          return Promise.resolve({ data: answer(table, filters), error: null }).then(
            resolve,
          );
        },
      };
      return chain;
    },
  };
  return { client: client as never, calls };
}

const sharedRows = [
  {
    process_name: 'P',
    process_taxonomy_operations: [{ raw_compound_string: 'shared op' }],
  },
];

describe('readOperationCatalog', () => {
  it("keeps only the shared rows, so a second organization never sees the first one's own rows", async () => {
    const keep: SharedOperationCatalog = { shared: null };
    const shared = fake((_t, f) => (f.includes('is:organization_id') ? sharedRows : []));
    const orgA = fake((t) =>
      t === 'process_taxonomy_operations'
        ? [{ raw_compound_string: 'org A private op' }]
        : [],
    );
    const orgB = fake(() => []);
    const read = (client: never) =>
      readOperationCatalog({ shared: () => shared.client, client, group: 'G', keep });

    expect(await read(orgA.client)).toEqual(['shared op', 'org A private op']);
    expect(await read(orgB.client)).toEqual(['shared op']);
    expect(keep.shared).toEqual(['shared op']);
    expect(shared.calls).toHaveLength(1);
  });

  it('reads the shared rows with the organization filter on both tables, and the own rows only where organization_id is set', async () => {
    const keep: SharedOperationCatalog = { shared: null };
    const shared = fake((_t, f) => {
      expect(f).toEqual(
        expect.arrayContaining([
          'is:organization_id',
          'is:process_taxonomy_operations.organization_id',
        ]),
      );
      return sharedRows;
    });
    const own = fake((_t, f) => {
      expect(f).toContain('not:organization_id');
      return [];
    });
    await readOperationCatalog({
      shared: () => shared.client,
      client: own.client,
      group: 'G',
      processNames: ['P'],
      keep,
    });
  });

  it('keeps nothing from an empty shared read', async () => {
    const keep: SharedOperationCatalog = { shared: null };
    const empty = fake(() => []);
    expect(
      await readOperationCatalog({
        shared: () => empty.client,
        client: empty.client,
        group: 'G',
        keep,
      }),
    ).toEqual([]);
    expect(keep.shared).toBeNull();
  });
});

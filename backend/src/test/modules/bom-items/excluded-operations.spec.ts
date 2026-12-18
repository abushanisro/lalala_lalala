import {
  EXCLUDED_OPERATIONS_KEY,
  excludedOperationsOf,
  operationKey,
  withOperationChanges,
  withoutExcluded,
} from '../../../modules/bom-items/excluded-operations';
import { RouteApplicationService } from '../../../modules/bom-items/services/route-application.service';

describe('the operations removed from a part', () => {
  it('are read from the scenario settings as names, each once whatever its case or spacing', () => {
    expect(
      excludedOperationsOf({
        [EXCLUDED_OPERATIONS_KEY]: ['Tapping', ' tapping ', 'Face  Milling', '', 7, null],
      }),
    ).toEqual(['Tapping', 'Face Milling']);
    expect(excludedOperationsOf({})).toEqual([]);
    expect(excludedOperationsOf(null)).toEqual([]);
    expect(excludedOperationsOf({ [EXCLUDED_OPERATIONS_KEY]: 'Tapping' })).toEqual([]);
    expect(operationKey('  Face   Milling ')).toBe('face milling');
  });

  it('change the same way however often the same request is made', () => {
    const once = withOperationChanges([], [{ operation: 'Tapping', excluded: true }]);
    expect(once).toEqual(['Tapping']);
    expect(
      withOperationChanges(once, [{ operation: 'TAPPING', excluded: true }]),
    ).toEqual(['Tapping']);
    expect(
      withOperationChanges(once, [{ operation: 'Drilling', excluded: true }]),
    ).toEqual(['Tapping', 'Drilling']);
    const restored = withOperationChanges(
      ['Tapping', 'Drilling'],
      [{ operation: 'tapping', excluded: false }],
    );
    expect(restored).toEqual(['Drilling']);
    expect(
      withOperationChanges(restored, [{ operation: 'Tapping', excluded: false }]),
    ).toEqual(['Drilling']);
  });

  it("are left out of a route's lines, and every other line is kept in its order", () => {
    const lines = [
      { process: 'Face Milling' },
      { process: 'Drilling' },
      { process: 'Tapping' },
      { process: 'Inspection' },
    ];
    expect(withoutExcluded(lines, ['tapping'])).toEqual({
      kept: [
        { process: 'Face Milling' },
        { process: 'Drilling' },
        { process: 'Inspection' },
      ],
      leftOut: ['Tapping'],
    });
    expect(withoutExcluded(lines, [])).toEqual({ kept: lines, leftOut: [] });
    expect(withoutExcluded(lines, ['Broaching'])).toEqual({ kept: lines, leftOut: [] });
  });
});

describe("a route written as the part's cost lines", () => {
  function database(rows: Record<string, unknown>[]) {
    const written: { rows: Record<string, unknown>[] }[] = [];
    const query: Record<string, unknown> = {};
    const answer = { data: rows, error: null };
    const builder = new Proxy(query, {
      get: (_target, key) => {
        if (key === 'then')
          return (resolve: (value: typeof answer) => unknown) => resolve(answer);
        if (key === 'single' || key === 'maybeSingle')
          return () => Promise.resolve({ data: rows[0] ?? null, error: null });
        return () => builder;
      },
    });
    const client = {
      from: () => builder,
      rpc: (name: string, args: { p_rows: Record<string, unknown>[] }) => {
        if (name === 'replace_active_process_cost_records')
          written.push({ rows: args.p_rows });
        return Promise.resolve({
          data: args.p_rows.map((_row, i) => ({ id: `R${i}` })),
          error: null,
        });
      },
    };
    return { client, written };
  }
  const line = (process: string) => ({
    process,
    machineClass: 'cnc_3axis',
    hourlyRate: 60,
    cycleTimeMin: 2,
    setupTimeMin: 10,
    operators: 1,
    processGroup: 'Stock Machining',
    setupCost: 1,
    runCost: 2,
    totalCost: 3,
  });
  const write = async (scenarioOverrides: Record<string, unknown>) => {
    const { client, written } = database([
      {
        process_group: 'Stock Machining',
        process_route: 'Milling',
        operation: 'Milling',
        display_order: 1,
        is_active: true,
      },
    ]);
    const items = {
      findOne: jest.fn(() => Promise.resolve({ id: 'I1', scenarioOverrides })),
    };
    const service = new RouteApplicationService(
      items as never,
      {} as never,
      { getUserClient: () => client, getClient: () => client } as never,
      {} as never,
      { recordBestEffort: jest.fn() } as never,
      {} as never,
      {} as never,
    );
    const writer = service as unknown as {
      writeProcessLinesAsRecords: (...args: unknown[]) => Promise<string[]>;
    };
    await writer.writeProcessLinesAsRecords(
      'I1',
      [line('Face Milling'), line('Drilling'), line('Tapping')],
      100,
      'USA',
      { id: 'U1' },
      'token',
      'auto_fill_from_route:cnc-3axis',
      { lineCurrency: 'USD', localCurrency: 'USD', rateFromLocal: null },
    );
    return written.flatMap((w) =>
      w.rows.map((row) => ({
        operation: row['operation'],
        op: row['op_nbr'] ?? row['operation_number'] ?? null,
      })),
    );
  };

  it('holds every operation of the route when none was removed', async () => {
    expect((await write({ location: 'USA' })).map((r) => r.operation)).toEqual([
      'Face Milling',
      'Drilling',
      'Tapping',
    ]);
  });

  it('leaves out an operation removed from the part, on every write', async () => {
    const overrides = { location: 'USA', [EXCLUDED_OPERATIONS_KEY]: ['Tapping'] };
    expect((await write(overrides)).map((r) => r.operation)).toEqual([
      'Face Milling',
      'Drilling',
    ]);
    expect((await write(overrides)).map((r) => r.operation)).toEqual([
      'Face Milling',
      'Drilling',
    ]);
  });

  it('holds it again once it is put back', async () => {
    expect(
      (await write({ location: 'USA', [EXCLUDED_OPERATIONS_KEY]: [] })).map(
        (r) => r.operation,
      ),
    ).toEqual(['Face Milling', 'Drilling', 'Tapping']);
  });
});

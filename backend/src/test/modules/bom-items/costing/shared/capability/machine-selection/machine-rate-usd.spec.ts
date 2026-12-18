import { machineRateUsd } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/machine-rate-usd';
import { invalidateMachinePools } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/pool-cache';
import { fetchMachinePool } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/selector';
import { RateResolutionService } from '../../../../../../../modules/bom-items/services/rate-resolution.service';
import { averageMachineRateUsd } from '../../../../../../../modules/costing/location-comparison.service';

describe("a machine's rate in dollars", () => {
  it('is the stored total of a reference machine, which is in dollars for every location', () => {
    expect(machineRateUsd({ total_machine_hour_rate: 19.72, currency: 'USD' })).toBe(
      19.72,
    );
    expect(machineRateUsd({ total_machine_hour_rate: '19.72' })).toBe(19.72);
    expect(
      machineRateUsd({
        total_machine_hour_rate: 19.72,
        mhr_usd_per_hour: null,
        currency: null,
      }),
    ).toBe(19.72);
  });

  it('is the dollar figure of a machine saved in another currency: its total is rupees, not dollars', () => {
    expect(
      machineRateUsd({
        total_machine_hour_rate: 1852.3,
        mhr_usd_per_hour: 19.72,
        currency: 'INR',
      }),
    ).toBe(19.72);
  });

  it('is no rate when a machine in another currency has no dollar figure: a rupee total is never charged as dollars', () => {
    expect(machineRateUsd({ total_machine_hour_rate: 1852.3, currency: 'INR' })).toBe(0);
    expect(
      machineRateUsd({
        total_machine_hour_rate: 1852.3,
        mhr_usd_per_hour: 0,
        currency: 'inr',
      }),
    ).toBe(0);
  });

  it("keeps each reader's own rule between the total and the manual value", () => {
    const row = { total_machine_hour_rate: 40, manual_mhr_value: 55, currency: 'USD' };
    expect(machineRateUsd(row)).toBe(40);
    expect(machineRateUsd({ ...row, total_machine_hour_rate: 0 })).toBe(55);
    expect(machineRateUsd({ ...row, is_manual_entry: true }, 'manual_when_flagged')).toBe(
      55,
    );
    expect(
      machineRateUsd({ ...row, is_manual_entry: false }, 'manual_when_flagged'),
    ).toBe(40);
    expect(machineRateUsd({ total_machine_hour_rate: -3, manual_mhr_value: null })).toBe(
      0,
    );
  });
});

describe('the machine pool', () => {
  beforeEach(() => {
    invalidateMachinePools();
  });

  it('offers a machine saved in rupees at its dollar rate, beside the reference machines', async () => {
    const machine = (id: string, over: Record<string, unknown>) => ({
      id,
      machine_name: id,
      machine_class: '3_axis_mill',
      process_group: 'Machining',
      ...over,
    });
    const own = [
      machine('saved in rupees', {
        total_machine_hour_rate: 1852.3,
        mhr_usd_per_hour: 19.72,
        currency: 'INR',
      }),
      machine('rupees with no dollar figure', {
        total_machine_hour_rate: 1852.3,
        currency: 'INR',
      }),
    ];
    const reference = [
      machine('reference', { total_machine_hour_rate: 17.8, currency: 'USD' }),
    ];
    const page = (rows: unknown[]) => ({
      order: () => ({
        range: (from: number) =>
          Promise.resolve({ data: from === 0 ? rows : [], error: null }),
      }),
    });
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({ not: () => page(own), is: () => page(reference) }),
        }),
      }),
    };
    const pool = await fetchMachinePool(client as never, 'India');
    expect(pool.map((c) => [c.machineName, c.hourlyRate])).toEqual([
      ['saved in rupees', 19.72],
      ['reference', 17.8],
    ]);
  });
});

describe('the inspection resources of a sheet-metal part', () => {
  const rows = [
    {
      id: 'cmm',
      machine_name: 'CMM Machine',
      machine_class: 'cmm',
      total_machine_hour_rate: 8,
      currency: 'USD',
      commodity_code: null,
      setup_time_hr: 0.5,
    },
    {
      id: 'bench',
      machine_name: 'Manual Inspection Bench',
      machine_class: 'cmm',
      total_machine_hour_rate: 5,
      currency: 'USD',
      commodity_code: null,
      setup_time_hr: null,
    },
  ];
  interface Query {
    select: () => Query;
    eq: () => Query;
    then: (resolve: (v: unknown) => void) => void;
  }
  const list: Query = {
    select: () => list,
    eq: () => list,
    then: (resolve) => {
      resolve({ data: rows, error: null });
    },
  };
  const service = new RateResolutionService(
    { getClient: () => ({ from: () => list }) } as never,
    null as never,
    null as never,
    null as never,
  );
  const rates = {
    convertStrict: (from: string, to: string) =>
      from === 'USD' && to === 'INR' ? 93.93 : 1,
  } as never;

  it("are charged in the factory's currency, like the inspector's labour beside them: an Indian CMM is not 8 rupees an hour", async () => {
    const cmm = await service.resolveCmmSpecificRate('token', 'India', rates, []);
    expect(cmm.machineName).toBe('CMM Machine');
    expect(cmm.rate).toBeCloseTo(8 * 93.93, 6);
    const bench = await service.resolveGenericInspectionRate('token', 'India', rates, []);
    expect(bench.machineName).toBe('Manual Inspection Bench');
    expect(bench.rate).toBeCloseTo(5 * 93.93, 6);
  });

  it("are unchanged where the factory's currency is the dollar", async () => {
    expect((await service.resolveCmmSpecificRate('token', 'USA', rates, [])).rate).toBe(
      8,
    );
    expect(
      (await service.resolveGenericInspectionRate('token', 'USA', rates, [])).rate,
    ).toBe(5);
  });
});

describe('the machine rate a location comparison uses', () => {
  it("is the average of the machines' dollar rates: India is not divided by the rupee rate, and labour is not counted in", () => {
    const average = averageMachineRateUsd([
      {
        location: 'India',
        process_group: 'Machining',
        total_machine_hour_rate: 20,
        currency: 'USD',
      },
      {
        location: 'India',
        process_group: 'Machining',
        total_machine_hour_rate: 36,
        currency: 'USD',
      },
      {
        location: 'India',
        process_group: 'Machining',
        total_machine_hour_rate: 2630,
        mhr_usd_per_hour: 28,
        currency: 'INR',
      },
      {
        location: 'India',
        process_group: 'Machining',
        total_machine_hour_rate: 0,
        currency: 'USD',
      },
      {
        location: 'USA',
        process_group: 'Machining',
        total_machine_hour_rate: 49.4,
        currency: 'USD',
      },
      { location: null, process_group: 'Machining', total_machine_hour_rate: 10 },
    ]);
    expect(average.get('India||Machining')).toBeCloseTo(28, 9);
    expect(average.get('USA||Machining')).toBe(49.4);
    expect(average.size).toBe(2);
  });
});

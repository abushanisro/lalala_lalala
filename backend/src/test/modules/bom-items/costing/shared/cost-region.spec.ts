import {
  askedCostRegion,
  currentCostRegion,
  namedCostRegion,
  regionRatesByMachine,
  regionToCostIn,
  rowAtRegionRates,
  runAskingCostRegion,
  runWithCostRegion,
} from '../../../../../modules/bom-items/costing/shared/region/cost-region';
import { candidatesAtRegionRates } from '../../../../../modules/bom-items/costing/shared/capability/machine-selection/selector';

const regions = [
  { region: 'East', is_default: true },
  { region: 'North', is_default: false },
];

describe('the region a part is costed in', () => {
  it('is the one its scenario names, when that is a region of the location other than the default', () => {
    expect(regionToCostIn('Testland', 'North', regions)).toEqual({
      location: 'Testland',
      region: 'North',
    });
  });

  it('is none for the default region, an unknown name, no name and no location: the stored rates stand', () => {
    expect([
      regionToCostIn('Testland', 'East', regions),
      regionToCostIn('Testland', 'Nowhere', regions),
      regionToCostIn('Testland', null, regions),
      regionToCostIn(null, 'North', regions),
      regionToCostIn('Testland', 'North', []),
    ]).toEqual([null, null, null, null, null]);
  });

  it('reads the name from the scenario', () => {
    expect(namedCostRegion({ costRegion: ' North ' })).toBe('North');
    expect([
      namedCostRegion({ costRegion: '' }),
      namedCostRegion({ costRegion: 5 }),
      namedCostRegion({}),
      namedCostRegion(null),
      namedCostRegion('North'),
    ]).toEqual([null, null, null, null, null]);
  });

  it('is in scope for the length of one costing, for its own location only', async () => {
    expect(currentCostRegion('Testland')).toBeNull();
    await runWithCostRegion({ location: 'Testland', region: 'North' }, async () => {
      await Promise.resolve();
      expect(currentCostRegion('Testland')).toEqual({
        location: 'Testland',
        region: 'North',
      });
      expect([
        currentCostRegion('Elsewhere'),
        currentCostRegion(null),
        currentCostRegion(undefined),
      ]).toEqual([null, null, null]);
    });
    expect(currentCostRegion('Testland')).toBeNull();
    expect(runWithCostRegion(null, () => currentCostRegion('Testland'))).toBeNull();
  });

  it('keeps two costings apart that run at the same time', async () => {
    const seen = await Promise.all(
      ['North', 'South'].map((region) =>
        runWithCostRegion({ location: 'Testland', region }, async () => {
          await new Promise((r) => setTimeout(r, region === 'North' ? 5 : 1));
          return currentCostRegion('Testland')?.region;
        }),
      ),
    );
    expect(seen).toEqual(['North', 'South']);
  });
});

describe("a region's rates", () => {
  const rows = [
    {
      machine_id: 'm1',
      machine_rate: '960.00',
      labour_rate: '192.00',
      machine: { rate_fx: '96' },
    },
    {
      machine_id: 'm2',
      machine_rate: 480,
      labour_rate: null,
      machine: [{ rate_fx: 96 }],
    },
    { machine_id: 'm3', machine_rate: 480, labour_rate: 96, machine: { rate_fx: null } },
    { machine_id: 'm4', machine_rate: 0, labour_rate: 96, machine: { rate_fx: 96 } },
  ];
  const overlay = regionRatesByMachine(rows);

  it("are in dollars at the rate each machine's stored figures were worked out at", () => {
    expect(overlay.get('m1')).toEqual({ machineRateUsd: 10, labourRateUsd: 2 });
    expect(overlay.get('m2')).toEqual({ machineRateUsd: 5, labourRateUsd: null });
  });

  it('leave out a machine with no exchange rate or no rate: it keeps its stored figures', () => {
    expect([overlay.has('m3'), overlay.has('m4')]).toEqual([false, false]);
  });

  it('replace the rate columns a row was read with, and nothing else', () => {
    const row = {
      id: 'm1',
      machine_name: 'Mill',
      total_machine_hour_rate: 30,
      mhr_usd_per_hour: 30,
      manual_mhr_value: null,
      usd_lhr_total: 3,
      operators: 2,
      specs: { a: 1 },
    };
    expect(rowAtRegionRates(row, overlay)).toEqual({
      ...row,
      total_machine_hour_rate: 10,
      mhr_usd_per_hour: 10,
      usd_lhr_total: 2,
    });
    expect(
      rowAtRegionRates(
        {
          id: 'm1',
          mhr_usd_per_hour: 30,
          usd_labor_rate_per_hr: 3,
          manual_mhr_value: 30,
        },
        overlay,
      ),
    ).toEqual({
      id: 'm1',
      mhr_usd_per_hour: 10,
      usd_labor_rate_per_hr: 2,
      manual_mhr_value: 10,
    });
    expect(
      rowAtRegionRates(
        { id: 'm2', mhr_usd_per_hour: 30, usd_labor_rate_per_hr: 3 },
        overlay,
      ),
    ).toEqual({ id: 'm2', mhr_usd_per_hour: 5, usd_labor_rate_per_hr: 3 });
  });

  it('leave a machine not rated in the region, and every row when there is no overlay, as they are', () => {
    const row = { id: 'own', mhr_usd_per_hour: 30 };
    expect(rowAtRegionRates(row, overlay)).toBe(row);
    expect(rowAtRegionRates({ id: 'm1', mhr_usd_per_hour: 30 }, null)).toEqual({
      id: 'm1',
      mhr_usd_per_hour: 30,
    });
  });

  it("are laid over the selector's candidates on a copy", () => {
    const pool = [
      { machineId: 'm1', hourlyRate: 30, laborRateUsdHr: 3, machineName: 'Mill' },
      { machineId: 'm2', hourlyRate: 30, laborRateUsdHr: 3, machineName: 'Lathe' },
      { machineId: 'own', hourlyRate: 7, laborRateUsdHr: 1, machineName: 'Own machine' },
    ] as never[];
    const out = candidatesAtRegionRates(pool, overlay) as unknown as Array<{
      machineId: string;
      hourlyRate: number;
      laborRateUsdHr: number;
    }>;
    expect(out.map((c) => [c.machineId, c.hourlyRate, c.laborRateUsdHr])).toEqual([
      ['m1', 10, 2],
      ['m2', 5, 3],
      ['own', 7, 1],
    ]);
    expect((pool[0] as unknown as { hourlyRate: number }).hourlyRate).toBe(30);
    expect(candidatesAtRegionRates(pool, null)).toBe(pool);
  });
});

describe('a what-if in another region', () => {
  it('asks for its region for as long as it runs, and for the default region with null; nothing is asked outside it', async () => {
    expect(askedCostRegion()).toBeUndefined();
    await runAskingCostRegion('Hosur', async () => {
      await Promise.resolve();
      expect(askedCostRegion()).toEqual({ region: 'Hosur' });
      runAskingCostRegion(null, () => {
        expect(askedCostRegion()).toEqual({ region: null });
      });
      expect(askedCostRegion()).toEqual({ region: 'Hosur' });
    });
    expect(askedCostRegion()).toBeUndefined();
  });
});

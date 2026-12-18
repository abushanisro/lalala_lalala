import { rapidPrototypingCalculatorsByName } from '../../../../../../modules/bom-items/costing/additive/calculators/rapid-prototyping-calculator-spec';
import { vacuumCastingCalculatorsByName } from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/calculators/vacuum-casting-calculator-spec';
import { VACUUM_CASTING_ROUTE_ID } from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/vacuum-casting-route';
import {
  VacuumCastingService,
  type VacuumCastingRequest,
} from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/vacuum-casting.service';
import { realRapidPrototypingReference } from '../../additive/rapid-prototyping-test-data';
import {
  INR_PER_USD,
  insertReference,
  referenceRows,
  resinPropertyRows,
  resinRows,
  vacuumCastingMachines,
} from './vacuum-casting-test-data';

import type { RateSnapshot } from '../../../../../../common/exchange-rate/exchange-rate.service';

jest.mock(
  '../../../../../../modules/bom-items/costing/casting/sand/sand-reference.service',
  () => {
    const actual = jest.requireActual(
      '../../../../../../modules/bom-items/costing/casting/sand/sand-reference.service',
    );
    return { ...actual, readStagedReference: jest.fn() };
  },
);
const { readStagedReference } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../../../../../../modules/bom-items/costing/casting/sand/sand-reference.service') as {
    readStagedReference: jest.Mock;
  };

function fakeClient(
  over: { reference?: unknown[]; resins?: Record<string, unknown>[] } = {},
) {
  const asked: { table: string; filters: string[] }[] = [];
  const from = (table: string) => {
    const call = { table, filters: [] as string[] };
    asked.push(call);
    const result = () => {
      if (table === 'machining_reference_data')
        return { data: over.reference ?? referenceRows(), error: null };
      if (table === 'raw_materials') {
        const wanted = call.filters.find((f) => f.startsWith('or:')) ?? '';
        return {
          data: (over.resins ?? resinRows())
            .filter((r) => wanted.includes(String(r.name)))
            .slice(0, 1),
          error: null,
        };
      }
      if (table === 'raw_material_properties')
        return {
          data: resinPropertyRows(
            call.filters
              .find((f) => f.startsWith('eq:raw_material_id='))
              ?.split('=')[1] ?? '',
          ),
          error: null,
        };
      return { data: [], error: null };
    };
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        call.filters.push(`eq:${column}=${String(value)}`);
        return builder;
      },
      ilike: (column: string, value: unknown) => {
        call.filters.push(`ilike:${column}=${String(value)}`);
        return builder;
      },
      or: (filter: string) => {
        call.filters.push(`or:${filter}`);
        return builder;
      },
      limit: () => builder,
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve(result()).then(resolve),
    };
    return builder;
  };
  return { client: { from } as unknown as VacuumCastingRequest['client'], asked };
}

const rates = {
  convertOptional: (from: string, to: string) =>
    from === 'INR' && to === 'USD' ? 1 / INR_PER_USD : from === to ? 1 : null,
} as unknown as RateSnapshot;

function service(
  over: {
    calculators?: Record<string, unknown>;
    machines?: Record<string, unknown[]>;
  } = {},
) {
  const machines = {
    getMachinesByClass: jest.fn(
      async (_client: unknown, _classes: unknown, location: string) =>
        over.machines ??
        (location === 'USA' || location === 'India'
          ? vacuumCastingMachines(location)
          : {}),
    ),
  };
  const catalog = {
    loadVacuumCastingCalculators: jest.fn(
      async () => over.calculators ?? vacuumCastingCalculatorsByName(),
    ),
    loadRapidPrototypingCalculators: jest.fn(async () =>
      rapidPrototypingCalculatorsByName(),
    ),
  };
  return new VacuumCastingService({} as never, machines as never, catalog as never);
}

const request = (
  client: VacuumCastingRequest['client'],
  over: Partial<VacuumCastingRequest> = {},
): VacuumCastingRequest => ({
  client,
  accessToken: 'token',
  location: 'USA',
  item: {
    volume: 32599,
    surfaceArea: 51000,
    maxLength: 126,
    maxWidth: 95,
    maxHeight: 31,
    material: 'POLY CARBONATE (PC 2805)',
    materialGrade: 'Generic Polycarbonate',
    scenarioOverrides: null,
  },
  summary: {
    wallThicknessNominalMm: 2.3,
    wallThicknessMaxMm: 2.3,
    insertCandidateCount: 12,
  },
  grade: 'Generic Polycarbonate',
  materialType: 'Polycarbonate',
  stockForm: 'Granules',
  batchSize: 50,
  annualVolume: null,
  productionLifeYears: 1,
  usdToLocal: 1,
  rates,
  comparisonWarnings: ['a warning of the comparison'],
  ...over,
});

beforeEach(() => {
  readStagedReference.mockReset();
  readStagedReference.mockImplementation(
    async (_database: unknown, sourceVersion: string) => ({
      reference:
        sourceVersion === '2026-RapidProto'
          ? realRapidPrototypingReference()
          : sourceVersion === '2026-AssyMolding'
            ? insertReference()
            : null,
      missing: [],
    }),
  );
});

describe('the vacuum casting route of a molded part', () => {
  it('casts a polycarbonate part in the resin that imitates polycarbonate, and says a casting is polyurethane', async () => {
    const { client, asked } = fakeClient();
    const route = await service().route(request(client));
    expect(route.routeId).toBe(VACUUM_CASTING_ROUTE_ID);
    expect(route.isFeasible).toBe(true);
    expect(route.vacuumCasting?.resin).toMatchObject({
      name: 'Vacuum Casting PU, PC-like (PX 520)',
      imitates: 'Generic Polycarbonate',
    });
    expect(route.warnings[0]).toContain(
      'A vacuum casting is polyurethane, not Generic Polycarbonate.',
    );
    const resinQuery = asked.find((a) => a.table === 'raw_materials')!;
    expect(resinQuery.filters).toContain('ilike:stock_form=%vacuum casting%');
    expect(resinQuery.filters.find((f) => f.startsWith('or:'))).toContain(
      'Vacuum Casting PU, PC-like (PX 520)',
    );
    expect(route.totalCost).toBe(
      Math.round((route.materialCost + route.totalProcessCost) * 100) / 100,
    );
    expect(route.processLines.map((l) => l.process)).toEqual([
      'Insert Placing',
      'Vacuum Casting',
      'Oven Cure',
      'Demould and Trim',
    ]);
    expect(route.vacuumCasting?.tooling.map((t) => t.key)).toEqual([
      'master-pattern',
      'silicone-moulds',
    ]);
    expect(route.vacuumCasting?.costPerPartWithTooling).toBeGreaterThan(route.totalCost!);
    expect(route.costPerPartWithTooling).toBe(
      route.vacuumCasting?.costPerPartWithTooling,
    );
    expect(route.warnings).toContain('a warning of the comparison');
  });

  it('takes the flame retardant resin when the part is stated as UL 94 V-0, whatever its plastic', async () => {
    const { client } = fakeClient();
    const route = await service().route(
      request(client, {
        item: { ...request(client).item, material: 'POLYCARBONATE, UL94 V0 CERTIFIED' },
      }),
    );
    expect(route.vacuumCasting?.resin.name).toBe(
      'Vacuum Casting PU, Flame Retardant V-0 (SikaBiresin PX331)',
    );
    expect(route.vacuumCasting).toMatchObject({
      mouldComplexity: 'Complex',
      castingsPerMould: 18,
      timeInMouldMin: 75,
      cavities: 3,
      moulds: 1,
      quantity: 50,
      quantitySource: 'batch',
    });
    expect(route.vacuumCasting?.costPerPartWithTooling).toBeCloseTo(39.74, 1);
  });

  it("casts in the part's own material when that is a casting resin", async () => {
    const { client } = fakeClient();
    const own = 'Vacuum Casting PU, Clear (SikaBiresin PX522)';
    const route = await service().route(
      request(client, {
        grade: own,
        materialType: 'Polyurethane',
        stockForm: 'Liquid, two-component (vacuum casting)',
        item: { ...request(client).item, material: null, materialGrade: own },
      }),
    );
    expect(route.isFeasible).toBe(true);
    expect(route.vacuumCasting?.resin).toMatchObject({ name: own, imitates: null });
    expect(route.warnings.join(' ')).not.toContain('stands in for');
  });

  it('names every estimate the price rests on', async () => {
    const { client } = fakeClient();
    const estimates = (
      await service().route(request(client))
    ).vacuumCasting!.estimates.join(' | ');
    expect(estimates).toContain('The minutes of each manual step');
    expect(estimates).toContain('its price. Estimate: the middle of the published range');
    expect(estimates).toContain(
      'Vacuum Casting Machine, Automatic: its price is an estimate',
    );
    expect(estimates).toContain('its chamber size is an estimate');
    const india = (
      await service().route(
        request(fakeClient().client, { location: 'India', usdToLocal: INR_PER_USD }),
      )
    ).vacuumCasting!.estimates.join(' | ');
    expect(india).not.toContain('its price is an estimate');
    expect(india).not.toContain('its price. Estimate');
  });

  it('is priced in India in rupees, on the India machines, resin and silicone prices; the tooling stays in USD', async () => {
    const { client } = fakeClient();
    const route = await service().route(
      request(client, { location: 'India', usdToLocal: INR_PER_USD }),
    );
    expect(route.isFeasible).toBe(true);
    expect(route.materialCost).toBeCloseTo(
      route.vacuumCasting!.resin.perCastingKg * 3000,
      0,
    );
    expect(route.processLines.find((l) => l.process === 'Oven Cure')?.machineName).toBe(
      'Hot Air Oven, 100 L',
    );
    const moulds = route.vacuumCasting!.tooling.find((t) => t.key === 'silicone-moulds')!;
    expect(moulds.detail).toContain(
      `${Math.round((1300 / INR_PER_USD) * 100) / 100} USD/kg`,
    );
    expect(route.vacuumCasting!.costPerPartWithTooling).toBeCloseTo(
      route.totalCost! + (route.vacuumCasting!.toolingUsd! * INR_PER_USD) / 50,
      0,
    );
  });

  it('counts the moulds from the whole quantity: the yearly quantity times the years made', async () => {
    const { client } = fakeClient();
    const route = await service().route(
      request(client, { annualVolume: 200, productionLifeYears: 3 }),
    );
    expect(route.vacuumCasting).toMatchObject({
      quantity: 600,
      quantitySource: 'annual_volume',
    });
    expect(route.vacuumCasting!.tooling.every((t) => t.amortizationParts === 600)).toBe(
      true,
    );
  });
});

describe('a part that cannot be costed as a vacuum casting says why', () => {
  const reasonOf = async (
    over: Partial<VacuumCastingRequest>,
    svc = service(),
    client = fakeClient().client,
  ) => {
    const route = await svc.route(request(client, over));
    expect(route.isFeasible).toBe(false);
    expect(route.totalCost).toBeNull();
    return route.capability.warnings.join(' | ');
  };

  it('no resin imitates its plastic, or it has no material', async () => {
    expect(
      await reasonOf({
        materialType: 'PEEK',
        grade: 'Generic PEEK',
        item: {
          ...request(fakeClient().client).item,
          material: 'PEEK',
          materialGrade: 'Generic PEEK',
        },
      }),
    ).toContain('No casting resin on record imitates PEEK');
    expect(
      await reasonOf({
        materialType: null,
        grade: null,
        item: {
          ...request(fakeClient().client).item,
          material: null,
          materialGrade: null,
        },
      }),
    ).toContain('The part has no material');
  });

  it('the reference data, the calculators or the machines are not there', async () => {
    expect(await reasonOf({}, service(), fakeClient({ reference: [] }).client)).toContain(
      'not staged (source version 2026-VacuumCasting, migrations 1179 and 1181)',
    );
    expect(await reasonOf({}, service({ calculators: {} }))).toContain(
      'run migration 1182',
    );
    expect(await reasonOf({ location: 'China' })).toContain(
      'HR Rates has no vacuum casting machine for China',
    );
    expect(await reasonOf({}, service(), fakeClient({ resins: [] }).client)).toContain(
      'is not in Raw Materials (migration 1179)',
    );
  });

  it('the part is one the process cannot make', async () => {
    expect(
      await reasonOf({
        summary: { wallThicknessNominalMm: 0.6, wallThicknessMaxMm: 0.6 },
      }),
    ).toContain('thinner than the 1 mm a vacuum casting fills');
    expect(
      await reasonOf({ item: { ...request(fakeClient().client).item, maxLength: 480 } }),
    ).toContain('longer than the 500 mm mould');
  });

  it('prices the casting without its tooling when the master pattern cannot be printed', async () => {
    readStagedReference.mockImplementation(async () => ({
      reference: null,
      missing: ['not staged'],
    }));
    const route = await service().route(
      request(fakeClient().client, { summary: { wallThicknessNominalMm: 2.3 } }),
    );
    expect(route.isFeasible).toBe(true);
    expect(route.vacuumCasting).toMatchObject({
      toolingUsd: null,
      costPerPartWithTooling: null,
      cavities: 1,
    });
    expect(route.costPerPartWithTooling ?? null).toBeNull();
    expect(route.warnings.join(' ')).toContain('The master pattern is not priced');
  });
});

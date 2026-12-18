import { InspectionPlanService } from '../../../modules/inspection-plan/inspection-plan.service';
import { fakeClient } from '../../support/fake-db-client';
import { stagedRows } from '../bom-items/costing/shared/inspection/staged-instruments';

import type { DatabaseService } from '../../../common/database/database.service';
import type { FeatureToleranceService } from '../../../modules/bom-items/services/feature-tolerance.service';

const instance = (
  label: string,
  featureType: string,
  sizeMm: number | null,
  faceIds: number[] = [],
) => ({
  key: `k-${label}`,
  featureId: null,
  occurrenceIndex: 0,
  featureType,
  variant: null,
  label,
  faceIds,
  stableFaceIds: [],
  sizeMm,
  sizeSource: null,
});
const need = (category: string, value: number, source = 'manual') => ({
  category,
  value,
  source,
});
const PART = [
  {
    instance: instance('SimpleHole:1', 'SimpleHole', 50, [4, 5]),
    requirements: [
      need('diamTolerance', 0.005),
      need('positionTolerance', 0.05, 'cad_model'),
      need('roughness', 0.8),
    ],
  },
  {
    instance: instance('Ring:1', 'Ring', 40, [9]),
    requirements: [need('diamTolerance', 0.01), need('circularity', 0.005)],
  },
  {
    instance: instance('SimpleHole:2', 'SimpleHole', 50),
    requirements: [need('diamTolerance', 0.0004)],
  },
  { instance: instance('PlanarFace:1', 'PlanarFace', null), requirements: [] },
  {
    instance: instance('Bend:1', 'Bend', null),
    requirements: [need('bendAngleTolerance', 1)],
  },
];

function service(
  over: {
    instances?: unknown[];
    tables?: Record<string, unknown[] | null>;
    toleranceError?: Error;
    readError?: string;
  } = {},
) {
  const tables = over.tables ?? {
    inspection_instruments: stagedRows('inspection_instruments'),
    inspection_gauge_rule: stagedRows('inspection_gauge_rule'),
  };
  const db = fakeClient((call) => {
    const key = String(call.filters.find(([column]) => column === 'key')?.[1]);
    const rows = tables[key];
    if (over.readError) return { data: null, error: { message: over.readError } };
    return { data: rows ? { raw: { rows } } : null, error: null };
  });
  const tolerances = {
    get: jest.fn(() =>
      over.toleranceError
        ? Promise.reject(over.toleranceError)
        : Promise.resolve({ instances: over.instances ?? PART }),
    ),
  };
  return {
    plans: new InspectionPlanService(
      tolerances as unknown as FeatureToleranceService,
      { getUserClient: () => db.client } as unknown as DatabaseService,
    ),
    calls: db.calls,
    tolerances,
  };
}

describe('the inspection plan of a part', () => {
  it('names the instrument for every tolerance of every feature, each with its reason and source', async () => {
    const plan = await service().plans.plan('item-1', 'token');
    expect(plan.missing).toBeNull();
    expect(
      plan.checks.map((c) => [c.label, c.category, c.gauge.verdict, c.gauge.instrument]),
    ).toEqual([
      ['SimpleHole:1', 'diamTolerance', 'recommended', 'Air gauge'],
      [
        'SimpleHole:1',
        'positionTolerance',
        'recommended',
        'Coordinate measuring machine',
      ],
      ['SimpleHole:1', 'roughness', 'recommended', 'Surface roughness tester'],
      ['Ring:1', 'diamTolerance', 'recommended', 'Outside micrometer'],
      ['Ring:1', 'circularity', 'recommended', 'Roundness measuring machine'],
      ['SimpleHole:2', 'diamTolerance', 'none', 'Air gauge'],
      ['Bend:1', 'bendAngleTolerance', 'not_covered', null],
    ]);
    const bore = plan.checks.at(0);
    expect(bore).toMatchObject({
      featureKey: 'k-SimpleHole:1',
      faceIds: [4, 5],
      sizeMm: 50,
      value: 0.005,
      unit: 'mm',
      toleranceUm: 10,
      measures: 'inside_size',
      requirementSource: 'manual',
    });
    expect(bore?.gauge).toMatchObject({ accuracyUm: 0.5, ratio: 20 });
    expect(bore?.gauge.source).toMatch(/^https:\/\//);
    expect(plan.checks[2]).toMatchObject({ unit: 'um', toleranceUm: 0.8 });
    expect(plan.checks.at(-1)).toMatchObject({
      category: 'bendAngleTolerance',
      unit: 'deg',
      value: 1,
    });
  });

  it('lists the instruments the part needs, the one that checks the most first, and counts the verdicts', async () => {
    const plan = await service().plans.plan('item-1', 'token');
    expect(plan.instruments.map((i) => i.instrument)).toEqual([
      'Air gauge',
      'Coordinate measuring machine',
      'Outside micrometer',
      'Roundness measuring machine',
      'Surface roughness tester',
    ]);
    expect(plan.instruments.find((i) => i.instrument === 'Air gauge')).toEqual({
      instrument: 'Air gauge',
      checks: 1,
      needsStudy: 0,
    });
    expect(plan.summary).toEqual({ recommended: 5, review: 0, none: 1, notCovered: 1 });
    expect(plan.rule).toMatchObject({ recommended: 10, review: 4 });
  });

  it('an instrument that reaches only four to one is counted as needing a gauge study', async () => {
    const plan = await service({
      instances: [
        {
          instance: instance('SimpleHole:1', 'SimpleHole', 50),
          requirements: [need('diamTolerance', 0.002)],
        },
      ],
    }).plans.plan('item-1', 'token');
    expect(plan.instruments).toEqual([
      { instrument: 'Air gauge', checks: 1, needsStudy: 1 },
    ]);
    expect(plan.summary).toEqual({ recommended: 0, review: 1, none: 0, notCovered: 0 });
  });

  it('a part with no tolerance has an empty plan, never an instrument for nothing', async () => {
    const plan = await service({
      instances: [
        { instance: instance('PlanarFace:1', 'PlanarFace', null), requirements: [] },
      ],
    }).plans.plan('item-1', 'token');
    expect(plan).toMatchObject({
      checks: [],
      instruments: [],
      summary: { recommended: 0, review: 0, none: 0, notCovered: 0 },
      missing: null,
    });
  });

  it('with the catalogue or the rule not on file it says which, and recommends nothing', async () => {
    const noCatalogue = await service({
      tables: {
        inspection_instruments: null,
        inspection_gauge_rule: stagedRows('inspection_gauge_rule'),
      },
    }).plans.plan('item-1', 'token');
    expect(noCatalogue).toMatchObject({
      checks: [],
      rule: null,
      missing:
        'The instrument catalogue is not on file (inspection_instruments, migration 1204).',
    });
    const noRule = await service({
      tables: {
        inspection_instruments: stagedRows('inspection_instruments'),
        inspection_gauge_rule: [],
      },
    }).plans.plan('item-1', 'token');
    expect(noRule.missing).toBe(
      'The gauge selection rule is not on file (inspection_gauge_rule, migration 1204).',
    );
  });

  it("a catalogue that cannot be read says so, without the database's own words", async () => {
    const plan = await service({
      readError: 'permission denied for table machining_reference_data',
    }).plans.plan('item-1', 'token');
    expect(plan.missing).toBe(
      'The instrument catalogue could not be read just now (inspection_instruments, migration 1204).',
    );
    expect(JSON.stringify(plan)).not.toMatch(/permission denied/);
  });

  it('the catalogue is read once and kept; a failed read is asked again', async () => {
    const { plans, calls } = service();
    await plans.plan('item-1', 'token');
    await plans.plan('item-2', 'token');
    expect(calls.filter((c) => c.table === 'machining_reference_data')).toHaveLength(2);
    const missing = service({
      tables: { inspection_instruments: null, inspection_gauge_rule: null },
    });
    await missing.plans.plan('item-1', 'token');
    await missing.plans.plan('item-1', 'token');
    expect(
      missing.calls.filter((c) => c.table === 'machining_reference_data'),
    ).toHaveLength(4);
  });

  it('a part the person cannot see is refused as the tolerance editor refuses it, before the catalogue is read', async () => {
    const hidden = Object.assign(new Error('BOM item not found'), { status: 404 });
    const { plans, calls } = service({ toleranceError: hidden });
    await expect(plans.plan('item-9', 'token')).rejects.toBe(hidden);
    expect(calls).toHaveLength(0);
  });
});

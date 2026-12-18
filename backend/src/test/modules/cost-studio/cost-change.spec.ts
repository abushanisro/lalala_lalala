import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import { CostChangeDto } from '../../../modules/cost-studio/dto/cost-change.dto';
import {
  CHANGE_SETTINGS,
  appliedRevision,
  changedFields,
  changedRows,
  isEmpty,
  keptScenario,
  restorePlan,
  routeMoved,
  totalsOf,
  type CostInputs,
} from '../../../modules/cost-studio/cost-change';

import { USD_DISPLAY } from '../../../modules/bom-items/costing/shared/core/display-currency';

import type {
  CostRow,
  CostTable,
} from '../../../modules/bom-items/costing/shared/cost-table';

const row = (
  id: string,
  parentId: string | null,
  kind: CostRow['kind'],
  name: string,
  values: CostRow['values'],
): CostRow => ({ id, parentId, kind, name, status: 'ok', values });
const table = (
  tooling: number,
  processId = 'process:R1',
  quote: CostTable['quote'] = null,
): CostTable => ({
  currency: 'USD',
  columns: [],
  quote,
  display: USD_DISPLAY,
  rows: [
    row('part:I1', null, 'part', 'Cover', {
      pieceCost: 1.362 + tooling,
      materialCost: 0.412,
      processCost: 0.9,
      amortizedBatchSetup: 0.05,
      tooling,
    }),
    row('material:M1', 'part:I1', 'material', 'ABS, High Impact', {
      materialCost: 0.412,
      pieceCost: 0.412,
    }),
    row('group:Plastic Molding', 'part:I1', 'group', 'Plastic Molding', {
      processCost: 0.9,
      pieceCost: 0.95,
    }),
    row(processId, 'group:Plastic Molding', 'process', 'Injection Molding', {
      processCost: 0.9,
      amortizedBatchSetup: 0.05,
      pieceCost: 0.95,
    }),
    row('tooling:T1', 'part:I1', 'tooling', 'Injection mold, 1 cavity', {
      tooling,
      pieceCost: tooling,
    }),
  ],
});
const inputs = (over: Partial<CostInputs> = {}): CostInputs => ({
  annualVolume: 10_000,
  materialGrade: 'ABS, High Impact',
  materialSource: 'drawing',
  scenario: { location: 'USA', processGroup: 'Plastic Molding', productionLifeYears: 5 },
  calculatorValues: [],
  ...over,
});

describe('a change holds inputs only', () => {
  it('has no cost, price or rate among the settings it may set or the fields of its request', () => {
    const money = /cost|price|rate|usd|amount/i;
    expect(
      CHANGE_SETTINGS.filter((key) => money.test(key) && key !== 'stockScrapCredit'),
    ).toEqual([]);
    const dto = plainToInstance(CostChangeDto, {
      bomItemId: '00000000-0000-4000-8000-000000000001',
      reason: 'more parts',
      scenario: { annualVolume: 50_000 },
    });
    expect(
      Object.keys(dto)
        .concat(Object.keys(dto.scenario ?? {}))
        .filter((key) => money.test(key)),
    ).toEqual([]);
  });

  it('is refused when a field is not one of its inputs, a setting is not on the list, or a value is not a value', async () => {
    const errorsOf = async (body: Record<string, unknown>) =>
      (
        await validate(
          plainToInstance(CostChangeDto, {
            bomItemId: '00000000-0000-4000-8000-000000000001',
            reason: 'why',
            ...body,
          }),
          { whitelist: true, forbidNonWhitelisted: true },
        )
      ).length;
    expect(
      await errorsOf({
        scenario: {
          annualVolume: 50_000,
          productionLifeYears: 5,
          batchSize: null,
          location: 'India',
          materialGrade: 'PC/ABS Blend',
        },
      }),
    ).toBe(0);
    expect(
      await errorsOf({
        settings: [
          { key: 'cavityCount', value: 2 },
          { key: 'stockForm', value: null },
        ],
        calculatorInputs: [
          { calculator: 'Injection Cycle', field: 'coolingTime', value: 12 },
          { calculator: 'Injection Cycle', field: 'fillTime', value: null },
        ],
      }),
    ).toBe(0);
    for (const bad of [
      { scenario: { toolingCost: 18_000 } },
      { scenario: { annualVolume: 0 } },
      { scenario: { location: 'Atlantis' } },
      { scenario: { productionLifeYears: 500 } },
      { settings: [{ key: 'hourlyRate', value: 40 }] },
      {
        calculatorInputs: [
          { calculator: 'Injection Cycle', field: 'coolingTime', value: -1 },
        ],
      },
      { calculatorInputs: [{ calculator: '', field: 'x', value: 1 }] },
      { totalCost: 1.5 },
      { reason: 'x' },
    ]) {
      expect(await errorsOf(bad)).toBeGreaterThan(0);
    }
  });

  it('knows a change that sets nothing, and names what a change sets without its values', () => {
    expect(isEmpty({ reason: 'x' })).toBe(true);
    expect(
      isEmpty({ reason: 'x', scenario: {}, settings: [], calculatorInputs: [] }),
    ).toBe(true);
    expect(isEmpty({ reason: 'x', recalculate: true })).toBe(false);
    expect(changedFields({ reason: 'x', recalculate: true })).toEqual(['recalculate']);
    expect(isEmpty({ reason: 'x', scenario: { batchSize: null } })).toBe(false);
    expect(
      changedFields({
        reason: 'x',
        scenario: { annualVolume: 50_000, batchSize: null },
        settings: [{ key: 'cavityCount', value: 2 }],
        calculatorInputs: [
          { calculator: 'Injection Cycle', field: 'coolingTime', value: 12 },
        ],
      }),
    ).toEqual([
      'annualVolume',
      'batchSize',
      'cavityCount',
      'Injection Cycle.coolingTime',
    ]);
  });

  it("never holds a 3D model: a request with one in it is refused, as the model is the person's own CAD file", async () => {
    const model = {
      shape: { kind: 'block' as const, lengthMm: 200, widthMm: 150, heightMm: 100 },
      holes: [],
    };
    const refused = await validate(
      plainToInstance(CostChangeDto, {
        bomItemId: '00000000-0000-4000-8000-000000000001',
        reason: 'rounded',
        model,
      }),
      { whitelist: true, forbidNonWhitelisted: true },
    );
    expect(refused.length).toBeGreaterThan(0);
  });

  it('may set the process and the route: a process with a cost model, a route by its id', async () => {
    const errorsOf = async (body: Record<string, unknown>) =>
      (
        await validate(
          plainToInstance(CostChangeDto, {
            bomItemId: '00000000-0000-4000-8000-000000000001',
            reason: 'why',
            ...body,
          }),
          { whitelist: true, forbidNonWhitelisted: true },
        )
      ).length;
    expect(await errorsOf({ processGroup: 'Plastic Molding' })).toBe(0);
    expect(await errorsOf({ processGroup: 'Machining', routeId: 'cnc-3axis' })).toBe(0);
    expect(await errorsOf({ routeId: 'im-large-500t' })).toBe(0);
    for (const bad of [
      { processGroup: 'Alchemy' },
      { processGroup: '' },
      { processGroup: 12 },
      { routeId: 'a route; drop table' },
      { routeId: '' },
      { routeId: 'x'.repeat(81) },
    ])
      expect(await errorsOf(bad)).toBeGreaterThan(0);
    expect(isEmpty({ reason: 'x', processGroup: 'Machining' })).toBe(false);
    expect(isEmpty({ reason: 'x', routeId: 'cnc-3axis' })).toBe(false);
    expect(isEmpty({ reason: 'x', tolerances: [] })).toBe(true);
    expect(
      isEmpty({
        reason: 'x',
        tolerances: [
          { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: null },
        ],
      }),
    ).toBe(false);
    expect(
      changedFields({
        reason: 'x',
        tolerances: [
          { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.01 },
          { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.01 },
          { featureKey: 'PlanarFace:1', category: 'flatness', value: null },
        ],
      }),
    ).toEqual(['tolerance.diamTolerance', 'tolerance.flatness']);
    expect(
      changedFields({ reason: 'x', processGroup: 'Machining', routeId: 'cnc-3axis' }),
    ).toEqual(['processGroup', 'route']);
  });

  it('knows when the part is not costed on the route a checkpoint kept', () => {
    expect(
      routeMoved(
        { ...inputs(), routeId: 'im-standard-200t' },
        { ...inputs(), routeId: 'im-standard-200t' },
      ),
    ).toBe(false);
    expect(
      routeMoved(
        { ...inputs(), routeId: 'im-standard-200t' },
        { ...inputs(), routeId: 'im-large-500t' },
      ),
    ).toBe(true);
    expect(
      routeMoved(
        { ...inputs(), routeId: null },
        { ...inputs(), routeId: 'im-large-500t' },
      ),
    ).toBe(true);
    expect(
      routeMoved({ ...inputs(), routeId: null }, { ...inputs(), routeId: null }),
    ).toBe(false);
    expect(routeMoved(inputs(), { ...inputs(), routeId: 'im-large-500t' })).toBe(false);
  });
});

describe('what a checkpoint keeps', () => {
  it('is the scenario settings without the applied state, and the revision is read from that state', () => {
    const overrides = {
      location: 'USA',
      cavityCount: 2,
      appliedScenario: { revision: 4, status: 'applied' },
    };
    expect(keptScenario(overrides)).toEqual({ location: 'USA', cavityCount: 2 });
    expect(appliedRevision(overrides)).toBe(4);
    expect([
      appliedRevision(null),
      appliedRevision({}),
      appliedRevision({ appliedScenario: { revision: 'x' } }),
    ]).toEqual([0, 0, 0]);
  });
});

describe('restorePlan', () => {
  it('writes nothing when the inputs are as they were kept', () => {
    expect(restorePlan(inputs(), inputs())).toEqual({
      scenarioPatch: {},
      setValues: [],
      clearValues: [],
      tolerances: [],
      changed: false,
    });
  });

  it('sets back a setting that changed, removes one that was added since, and leaves the rest', () => {
    const now = inputs({
      scenario: {
        location: 'India',
        processGroup: 'Plastic Molding',
        productionLifeYears: 5,
        cavityCount: 2,
      },
    });
    expect(restorePlan(inputs(), now)).toMatchObject({
      scenarioPatch: { location: 'USA', cavityCount: null },
      changed: true,
    });
  });

  it('sets back a calculator value that changed or was cleared, and clears one that was set since', () => {
    const kept = inputs({
      calculatorValues: [
        {
          calculator: 'Injection Cycle',
          field: 'coolingTime',
          value: 18,
          reason: 'measured',
        },
        { calculator: 'Injection Cycle', field: 'fillTime', value: 2, reason: 'trial' },
      ],
    });
    const now = inputs({
      calculatorValues: [
        {
          calculator: 'Injection Cycle',
          field: 'coolingTime',
          value: 12,
          reason: 'chat',
        },
        { calculator: 'Injection Cycle', field: 'packTime', value: 4, reason: 'chat' },
      ],
    });
    const plan = restorePlan(kept, now);
    expect(plan.setValues).toEqual(kept.calculatorValues);
    expect(plan.clearValues).toEqual([
      { calculator: 'Injection Cycle', field: 'packTime' },
    ]);
    expect(plan.changed).toBe(true);
  });

  it('enters again a tolerance that changed or was returned to Auto, and returns to Auto one entered since', () => {
    const kept = inputs({
      tolerances: [
        { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.05 },
        { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.05 },
        { featureKey: 'PlanarFace:1', category: 'flatness', value: 0.1 },
      ],
    });
    const now = inputs({
      tolerances: [
        { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.01 },
        { featureKey: 'PlanarFace:1', category: 'flatness', value: 0.1 },
        { featureKey: 'SimpleHole:1', category: 'positionTolerance', value: 0.1 },
      ],
    });
    const plan = restorePlan(kept, now);
    expect(plan.tolerances).toEqual([
      { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.05 },
      { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.05 },
      { featureKey: 'SimpleHole:1', category: 'positionTolerance', value: null },
    ]);
    expect(plan.changed).toBe(true);
  });

  it('leaves the tolerances as they are for a checkpoint that kept none (made before one could be changed)', () => {
    expect(
      restorePlan(
        inputs(),
        inputs({
          tolerances: [
            { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.01 },
          ],
        }),
      ),
    ).toMatchObject({ tolerances: [], changed: false });
  });

  it('counts a change of quantity, grade or where the grade came from as a change', () => {
    expect(restorePlan(inputs(), inputs({ annualVolume: 50_000 })).changed).toBe(true);
    expect(
      restorePlan(
        inputs(),
        inputs({ materialGrade: 'PC/ABS Blend', materialSource: 'manual' }),
      ).changed,
    ).toBe(true);
  });
});

describe('the cost before and after', () => {
  it('is read from the stored cost table, and is empty for a part with no cost applied', () => {
    const totals = totalsOf(table(0.55));
    expect(totals).toMatchObject({
      material: 0.412,
      process: 0.9,
      setup: 0.05,
      tooling: 0.55,
    });
    expect(totals.total).toBeCloseTo(1.912, 9);
    expect(
      totalsOf({
        currency: 'USD',
        columns: [],
        quote: null,
        display: USD_DISPLAY,
        rows: [row('part:I1', null, 'part', 'Cover', { pieceCost: 0 })],
      }),
    ).toEqual({
      total: null,
      material: null,
      process: null,
      setup: null,
      tooling: null,
      quote: null,
    });
  });

  it("carries the ex-works quote the table states, and none where the part's factory has no quote rates on file", () => {
    expect(totalsOf(table(0.55)).quote).toBeNull();
    const quoted = {
      location: 'USA',
      source: 'default' as const,
      rates: {
        materialOverheadPct: 2,
        processOverheadPct: 3,
        rejectionPct: 2,
        sgaPct: 10,
        profitPct: 10,
        packingPct: 3,
      },
      partCost: 1.912,
      lines: [],
      additions: 0.553,
      total: 2.465,
    };
    expect(totalsOf(table(0.55, 'process:R1', quoted)).quote).toBe(2.465);
  });

  it('lists the rows whose cost moved, matched by kind and name as an Apply writes its rows anew', () => {
    expect(changedRows(table(0.55), table(0.11, 'process:R9'))).toEqual([
      {
        id: 'tooling:T1',
        name: 'Injection mold, 1 cavity',
        kind: 'tooling',
        before: 0.55,
        after: 0.11,
      },
    ]);
    expect(changedRows(table(0.55), table(0.55, 'process:R9'))).toEqual([]);
  });

  it('lists a row that is new and one that is gone', () => {
    const after = table(0.55);
    after.rows = [
      ...after.rows.filter((r) => r.kind !== 'tooling'),
      row('process:R2', 'group:Plastic Molding', 'process', 'Gate Trim', {
        pieceCost: 0.04,
      }),
    ];
    expect(changedRows(table(0.55), after)).toEqual([
      { id: 'process:R2', name: 'Gate Trim', kind: 'process', before: null, after: 0.04 },
      {
        id: 'tooling:T1',
        name: 'Injection mold, 1 cavity',
        kind: 'tooling',
        before: 0.55,
        after: null,
      },
    ]);
  });
});

describe('the currency a cost is shown in is not an input of the cost', () => {
  const rupees = {
    scenarioCurrency: 'INR',
    fxSnapshot: {
      factoryCurrency: 'USD',
      scenarioCurrency: 'INR',
      rate: 89.9,
      rateType: 'reference',
      rateDate: '2026-12-02',
    },
  };

  it('is not kept by a checkpoint, with the applied state', () => {
    expect(
      keptScenario({
        location: 'USA',
        cavityCount: 2,
        ...rupees,
        appliedScenario: { revision: 4 },
      }),
    ).toEqual({ location: 'USA', cavityCount: 2 });
  });

  it('is never put back or removed by an undo: not from a checkpoint made before it was left out, and not when it was set since', () => {
    const old = inputs({
      scenario: {
        location: 'USA',
        processGroup: 'Plastic Molding',
        productionLifeYears: 5,
        scenarioCurrency: 'USD',
        fxSnapshot: { factoryCurrency: 'USD', scenarioCurrency: 'USD', rate: 1 },
      },
    });
    const now = inputs({
      scenario: keptScenario({
        location: 'USA',
        processGroup: 'Plastic Molding',
        productionLifeYears: 7,
        ...rupees,
      }),
    });
    expect(restorePlan(old, now).scenarioPatch).toEqual({ productionLifeYears: 5 });
    expect(
      restorePlan(
        inputs(),
        inputs({
          scenario: keptScenario({
            location: 'USA',
            processGroup: 'Plastic Molding',
            productionLifeYears: 5,
            ...rupees,
          }),
        }),
      ).changed,
    ).toBe(false);
  });
});

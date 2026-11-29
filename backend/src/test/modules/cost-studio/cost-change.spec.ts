import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import { CostChangeDto } from '../../../modules/cost-studio/dto/cost-change.dto';
import {
  CHANGE_SETTINGS, appliedRevision, changedFields, changedRows, isEmpty, keptScenario, modelMoved, restorePlan, routeMoved, totalsOf, type CostInputs,
} from '../../../modules/cost-studio/cost-change';

import type { CostRow, CostTable } from '../../../modules/bom-items/costing/shared/cost-table';

const row = (id: string, parentId: string | null, kind: CostRow['kind'], name: string, values: CostRow['values']): CostRow => ({ id, parentId, kind, name, status: 'ok', values });
const table = (tooling: number, processId = 'process:R1'): CostTable => ({
  currency: 'USD', columns: [],
  rows: [
    row('part:I1', null, 'part', 'Cover', { pieceCost: 1.362 + tooling, materialCost: 0.412, processCost: 0.9, amortizedBatchSetup: 0.05, tooling }),
    row('material:M1', 'part:I1', 'material', 'ABS, High Impact', { materialCost: 0.412, pieceCost: 0.412 }),
    row('group:Plastic Molding', 'part:I1', 'group', 'Plastic Molding', { processCost: 0.9, pieceCost: 0.95 }),
    row(processId, 'group:Plastic Molding', 'process', 'Injection Molding', { processCost: 0.9, amortizedBatchSetup: 0.05, pieceCost: 0.95 }),
    row('tooling:T1', 'part:I1', 'tooling', 'Injection mold, 1 cavity', { tooling, pieceCost: tooling }),
  ],
});
const inputs = (over: Partial<CostInputs> = {}): CostInputs => ({
  annualVolume: 10_000, materialGrade: 'ABS, High Impact', materialSource: 'drawing', scenario: { location: 'USA', processGroup: 'Plastic Molding', productionLifeYears: 5 }, calculatorValues: [], ...over,
});

describe('a change holds inputs only', () => {
  it('has no cost, price or rate among the settings it may set or the fields of its request', () => {
    const money = /cost|price|rate|usd|amount/i;
    expect(CHANGE_SETTINGS.filter(key => money.test(key) && key !== 'stockScrapCredit')).toEqual([]);
    const dto = plainToInstance(CostChangeDto, { bomItemId: '00000000-0000-4000-8000-000000000001', reason: 'more parts', scenario: { annualVolume: 50_000 } });
    expect(Object.keys(dto).concat(Object.keys(dto.scenario ?? {})).filter(key => money.test(key))).toEqual([]);
  });

  it('is refused when a field is not one of its inputs, a setting is not on the list, or a value is not a value', async () => {
    const errorsOf = async (body: Record<string, unknown>) => (await validate(plainToInstance(CostChangeDto, { bomItemId: '00000000-0000-4000-8000-000000000001', reason: 'why', ...body }), { whitelist: true, forbidNonWhitelisted: true })).length;
    expect(await errorsOf({ scenario: { annualVolume: 50_000, productionLifeYears: 5, batchSize: null, location: 'India', materialGrade: 'PC/ABS Blend' } })).toBe(0);
    expect(await errorsOf({ settings: [{ key: 'cavityCount', value: 2 }, { key: 'stockForm', value: null }], calculatorInputs: [{ calculator: 'Injection Cycle', field: 'coolingTime', value: 12 }, { calculator: 'Injection Cycle', field: 'fillTime', value: null }] })).toBe(0);
    for (const bad of [{ scenario: { toolingCost: 18_000 } }, { scenario: { annualVolume: 0 } }, { scenario: { location: 'Atlantis' } }, { scenario: { productionLifeYears: 500 } }, { settings: [{ key: 'hourlyRate', value: 40 }] },
      { calculatorInputs: [{ calculator: 'Injection Cycle', field: 'coolingTime', value: -1 }] }, { calculatorInputs: [{ calculator: '', field: 'x', value: 1 }] }, { totalCost: 1.5 }, { reason: 'x' }]) {
      expect(await errorsOf(bad)).toBeGreaterThan(0);
    }
  });

  it('knows a change that sets nothing, and names what a change sets without its values', () => {
    expect(isEmpty({ reason: 'x' })).toBe(true);
    expect(isEmpty({ reason: 'x', scenario: {}, settings: [], calculatorInputs: [] })).toBe(true);
    expect(isEmpty({ reason: 'x', scenario: { batchSize: null } })).toBe(false);
    expect(changedFields({ reason: 'x', scenario: { annualVolume: 50_000, batchSize: null }, settings: [{ key: 'cavityCount', value: 2 }], calculatorInputs: [{ calculator: 'Injection Cycle', field: 'coolingTime', value: 12 }] }))
      .toEqual(['annualVolume', 'batchSize', 'cavityCount', 'Injection Cycle.coolingTime']);
  });

  it('may hold the recipe the 3D model is built again from, which the route\'s body never does', async () => {
    const model = { shape: { kind: 'shell' as const, lengthMm: 200, widthMm: 150, heightMm: 100, wallMm: 2.5 }, holes: [], form: { corners: 'rounded' as const, top: null, topEdge: null, taper: null, open: null } };
    expect(isEmpty({ reason: 'rounded', model })).toBe(false);
    expect(changedFields({ reason: 'rounded', model })).toEqual(['3D model']);
    // Only the chat builds a model again, for a model the application built: a request to the route with a model in it is refused.
    const refused = await validate(plainToInstance(CostChangeDto, { bomItemId: '00000000-0000-4000-8000-000000000001', reason: 'rounded', model }), { whitelist: true, forbidNonWhitelisted: true });
    expect(refused.length).toBeGreaterThan(0);
  });

  it('may set the process and the route: a process with a cost model, a route by its id', async () => {
    const errorsOf = async (body: Record<string, unknown>) => (await validate(plainToInstance(CostChangeDto, { bomItemId: '00000000-0000-4000-8000-000000000001', reason: 'why', ...body }), { whitelist: true, forbidNonWhitelisted: true })).length;
    expect(await errorsOf({ processGroup: 'Plastic Molding' })).toBe(0);
    expect(await errorsOf({ processGroup: 'Machining', routeId: 'cnc-3axis' })).toBe(0);
    expect(await errorsOf({ routeId: 'im-large-500t' })).toBe(0);
    for (const bad of [{ processGroup: 'Alchemy' }, { processGroup: '' }, { processGroup: 12 }, { routeId: 'a route; drop table' }, { routeId: '' }, { routeId: 'x'.repeat(81) }]) expect(await errorsOf(bad)).toBeGreaterThan(0);
    expect(isEmpty({ reason: 'x', processGroup: 'Machining' })).toBe(false);
    expect(isEmpty({ reason: 'x', routeId: 'cnc-3axis' })).toBe(false);
    expect(changedFields({ reason: 'x', processGroup: 'Machining', routeId: 'cnc-3axis' })).toEqual(['processGroup', 'route']);
  });

  it('knows when the part is not costed on the route a checkpoint kept', () => {
    expect(routeMoved({ ...inputs(), routeId: 'im-standard-200t' }, { ...inputs(), routeId: 'im-standard-200t' })).toBe(false);
    expect(routeMoved({ ...inputs(), routeId: 'im-standard-200t' }, { ...inputs(), routeId: 'im-large-500t' })).toBe(true);
    expect(routeMoved({ ...inputs(), routeId: null }, { ...inputs(), routeId: 'im-large-500t' })).toBe(true);
    expect(routeMoved({ ...inputs(), routeId: null }, { ...inputs(), routeId: null })).toBe(false);
    // A checkpoint made before a route could be changed kept none: the route is left as it is.
    expect(routeMoved(inputs(), { ...inputs(), routeId: 'im-large-500t' })).toBe(false);
  });

  it('knows when the part\'s model is not the one a checkpoint kept', () => {
    const files = (stl: string | null) => ({ file3dPath: stl, fileStepPath: stl ? stl.replace('.stl', '.step') : null });
    const kept = { ...inputs(), model: files('u/p/1_cover.stl') };
    expect(modelMoved(kept, { ...inputs(), model: files('u/p/1_cover.stl') })).toBe(false);
    expect(modelMoved(kept, { ...inputs(), model: files('u/p/2_cover.stl') })).toBe(true);
    expect(modelMoved(kept, inputs())).toBe(true);
    // A checkpoint made before a model could be changed kept no files: the model is left as it is.
    expect(modelMoved(inputs(), { ...inputs(), model: files('u/p/2_cover.stl') })).toBe(false);
  });
});

describe('what a checkpoint keeps', () => {
  it('is the scenario settings without the applied state, and the revision is read from that state', () => {
    const overrides = { location: 'USA', cavityCount: 2, appliedScenario: { revision: 4, status: 'applied' } };
    expect(keptScenario(overrides)).toEqual({ location: 'USA', cavityCount: 2 });
    expect(appliedRevision(overrides)).toBe(4);
    expect([appliedRevision(null), appliedRevision({}), appliedRevision({ appliedScenario: { revision: 'x' } })]).toEqual([0, 0, 0]);
  });
});

describe('restorePlan', () => {
  it('writes nothing when the inputs are as they were kept', () => {
    expect(restorePlan(inputs(), inputs())).toEqual({ scenarioPatch: {}, setValues: [], clearValues: [], changed: false });
  });

  it('sets back a setting that changed, removes one that was added since, and leaves the rest', () => {
    const now = inputs({ scenario: { location: 'India', processGroup: 'Plastic Molding', productionLifeYears: 5, cavityCount: 2 } });
    expect(restorePlan(inputs(), now)).toMatchObject({ scenarioPatch: { location: 'USA', cavityCount: null }, changed: true });
  });

  it('sets back a calculator value that changed or was cleared, and clears one that was set since', () => {
    const kept = inputs({ calculatorValues: [{ calculator: 'Injection Cycle', field: 'coolingTime', value: 18, reason: 'measured' }, { calculator: 'Injection Cycle', field: 'fillTime', value: 2, reason: 'trial' }] });
    const now = inputs({ calculatorValues: [{ calculator: 'Injection Cycle', field: 'coolingTime', value: 12, reason: 'chat' }, { calculator: 'Injection Cycle', field: 'packTime', value: 4, reason: 'chat' }] });
    const plan = restorePlan(kept, now);
    expect(plan.setValues).toEqual(kept.calculatorValues);
    expect(plan.clearValues).toEqual([{ calculator: 'Injection Cycle', field: 'packTime' }]);
    expect(plan.changed).toBe(true);
  });

  it('counts a change of quantity, grade or where the grade came from as a change', () => {
    expect(restorePlan(inputs(), inputs({ annualVolume: 50_000 })).changed).toBe(true);
    expect(restorePlan(inputs(), inputs({ materialGrade: 'PC/ABS Blend', materialSource: 'manual' })).changed).toBe(true);
  });
});

describe('the cost before and after', () => {
  it('is read from the stored cost table, and is empty for a part with no cost applied', () => {
    const totals = totalsOf(table(0.55));
    expect(totals).toMatchObject({ material: 0.412, process: 0.9, setup: 0.05, tooling: 0.55 });
    expect(totals.total).toBeCloseTo(1.912, 9);
    expect(totalsOf({ currency: 'USD', columns: [], rows: [row('part:I1', null, 'part', 'Cover', { pieceCost: 0 })] })).toEqual({ total: null, material: null, process: null, setup: null, tooling: null });
  });

  it('lists the rows whose cost moved, matched by kind and name as an Apply writes its rows anew', () => {
    expect(changedRows(table(0.55), table(0.11, 'process:R9'))).toEqual([{ id: 'tooling:T1', name: 'Injection mold, 1 cavity', kind: 'tooling', before: 0.55, after: 0.11 }]);
    expect(changedRows(table(0.55), table(0.55, 'process:R9'))).toEqual([]);
  });

  it('lists a row that is new and one that is gone', () => {
    const after = table(0.55);
    after.rows = [...after.rows.filter(r => r.kind !== 'tooling'), row('process:R2', 'group:Plastic Molding', 'process', 'Gate Trim', { pieceCost: 0.04 })];
    expect(changedRows(table(0.55), after)).toEqual([
      { id: 'process:R2', name: 'Gate Trim', kind: 'process', before: null, after: 0.04 },
      { id: 'tooling:T1', name: 'Injection mold, 1 cavity', kind: 'tooling', before: 0.55, after: null },
    ]);
  });
});

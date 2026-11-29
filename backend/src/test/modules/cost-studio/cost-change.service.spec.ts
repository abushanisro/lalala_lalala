import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

import { CalculatorFieldOverridesService, type CalculatorFieldOverrideRow } from '../../../modules/bom-items/services/calculator-field-overrides.service';
import { CostChangeService } from '../../../modules/cost-studio/cost-change.service';

import type { Checkpoint } from '../../../modules/cost-studio/checkpoint.store';
import type { CostInputs } from '../../../modules/cost-studio/cost-change';
import type { CostRow, CostTable } from '../../../modules/bom-items/costing/shared/cost-table';

const caller = { userId: 'user-1', organizationId: 'org-1', token: 'token' };
/** A cover built again as the person described it. */
const RECIPE = { shape: { kind: 'shell' as const, lengthMm: 200, widthMm: 150, heightMm: 100, wallMm: 2.5 }, holes: [], form: { corners: 'rounded' as const, top: 'domed' as const, topEdge: null, taper: null, open: 'bottom' as const } };
const row = (id: string, parentId: string | null, kind: CostRow['kind'], name: string, values: CostRow['values']): CostRow => ({ id, parentId, kind, name, status: 'ok', values });

/**
 * One part as the services under the change see it: its fields, its scenario settings, its own calculator values, and a stored cost
 * that follows its inputs as the engines would make it (the mold spread over the parts made in its life).
 */
function world() {
  const state = {
    item: { id: 'I1', annualVolume: 10_000 as number | null, materialGrade: 'ABS, High Impact', materialSource: 'drawing',
      file3dPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.stl' as string | null, fileStepPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.step' as string | null,
      scenarioOverrides: { location: 'USA', processGroup: 'Plastic Molding', productionLifeYears: 5, appliedScenario: { revision: 3, status: 'applied' } } as Record<string, unknown> },
    rows: [] as CalculatorFieldOverrideRow[],
    applies: [] as Record<string, unknown>[],
    audits: [] as { action: string; meta?: Record<string, unknown> }[],
    checkpoints: [] as (Checkpoint & { organizationId: string })[],
    failApply: null as Error | null,
    /** What was done to the part's model, in order. */
    models: [] as string[],
    /** The route the part's operations were written from, and whether a person built it by hand. */
    route: { routeId: 'im-standard-200t' as string | null, custom: false },
    /** What was done, in order: the process set, the part analysed, an Apply. */
    order: [] as string[],
  };
  const table = (): CostTable => {
    const life = Number(state.item.scenarioOverrides['productionLifeYears'] ?? 5), tooling = 27_500 / ((state.item.annualVolume ?? 1) * life);
    const cooling = Number(state.rows.find(r => r.field_name === 'coolingTime')?.value ?? 20), process = 0.6 + cooling * 0.015;
    return { currency: 'USD', columns: [], rows: [
      row('part:I1', null, 'part', 'Cover', { pieceCost: 0.412 + process + tooling, materialCost: 0.412, processCost: process, tooling }),
      row('material:M1', 'part:I1', 'material', state.item.materialGrade, { materialCost: 0.412, pieceCost: 0.412 }),
      row(`process:R${state.applies.length}`, 'part:I1', 'process', 'Injection Molding', { processCost: process, pieceCost: process }),
      row('tooling:T1', 'part:I1', 'tooling', 'Injection mold', { tooling, pieceCost: tooling }),
    ] };
  };
  const bomItems = {
    findOne: jest.fn((id: string) => (id === 'I1' ? Promise.resolve(structuredClone(state.item)) : Promise.reject(new NotFoundException('no such item')))),
    update: jest.fn((_id: string, patch: Record<string, unknown>) => { Object.assign(state.item, patch); return Promise.resolve(state.item); }),
    patchScenarioOverrides: jest.fn((_id: string, patch: Record<string, unknown>) => {
      state.order.push(`settings:${Object.keys(patch).join(',')}`);
      for (const [key, value] of Object.entries(patch)) { if (value === null) delete state.item.scenarioOverrides[key]; else state.item.scenarioOverrides[key] = value; }
      return Promise.resolve(state.item);
    }),
  };
  const scenarios = {
    appliedRoute: jest.fn(() => Promise.resolve({ ...state.route })),
    apply: jest.fn(({ request }: { request: Record<string, unknown> & { scenarioPatch?: Record<string, unknown>; route?: { mode: string; routeId?: string } } }) => {
      state.applies.push(request);
      state.order.push('apply');
      if (state.failApply) return Promise.reject(state.failApply);
      const revision = (state.item.scenarioOverrides['appliedScenario'] as { revision: number }).revision;
      if (request['expectedRevision'] !== revision) return Promise.reject(new ConflictException({ code: 'scenario_revision_conflict' }));
      if (request['annualVolume'] !== undefined) state.item.annualVolume = request['annualVolume'] as number;
      if (typeof request['materialGrade'] === 'string' && request['materialGrade'] !== state.item.materialGrade) { state.item.materialGrade = request['materialGrade']; state.item.materialSource = 'manual'; }
      const patch: Record<string, unknown> = { location: request['location'], ...(request['batchSize'] !== undefined ? { batchSize: request['batchSize'] } : {}),
        ...(request['productionLifeYears'] !== undefined ? { productionLifeYears: request['productionLifeYears'] } : {}), ...(request.scenarioPatch ?? {}) };
      for (const [key, value] of Object.entries(patch)) { if (value === null) delete state.item.scenarioOverrides[key]; else state.item.scenarioOverrides[key] = value; }
      state.item.scenarioOverrides['appliedScenario'] = { revision: revision + 1, status: 'applied' };
      // The route the operations are written from: the one asked for by id, or the engine's own for the part's process.
      if (request.route?.mode === 'route') state.route = { routeId: request.route.routeId ?? null, custom: false };
      if (request.route?.mode === 'auto') state.route = { routeId: state.item.scenarioOverrides['processGroup'] === 'Machining' ? 'cnc-3axis' : 'im-standard-200t', custom: false };
      return Promise.resolve({ scenario: { revision: revision + 1, status: 'applied' }, warnings: [] });
    }),
  };
  const fields = {
    set: jest.fn((_req: unknown, calculator: string, field: string, value: number, reason: string) => {
      if (field === 'noSuchField') return Promise.reject(new UnprocessableEntityException({ code: 'unknown_field' }));
      state.rows = [...state.rows.filter(r => !(r.calculator_name === calculator && r.field_name === field)), { calculator_name: calculator, field_name: field, value, reason, set_by: 'user-1', set_at: 'now' }];
      return Promise.resolve([]);
    }),
    clear: jest.fn((_req: unknown, calculator: string, field: string) => { state.rows = state.rows.filter(r => !(r.calculator_name === calculator && r.field_name === field)); return Promise.resolve([]); }),
  };
  const store = {
    insert: jest.fn((input: { bomItemId: string; organizationId: string; userId: string; summary: string; revisionBefore: number; snapshot: CostInputs }) => {
      const id = `C${state.checkpoints.length + 1}`;
      state.checkpoints.push({ id, bomItemId: input.bomItemId, organizationId: input.organizationId, createdBy: input.userId, createdAt: `2026-11-29T00:00:0${state.checkpoints.length}Z`, summary: input.summary, revisionBefore: input.revisionBefore, revisionAfter: null, snapshot: structuredClone(input.snapshot), restoredAt: null });
      return Promise.resolve(id);
    }),
    finish: jest.fn((id: string, revisionAfter: number) => { const c = state.checkpoints.find(x => x.id === id); if (c) c.revisionAfter = revisionAfter; return Promise.resolve(); }),
    discard: jest.fn((id: string) => { state.checkpoints = state.checkpoints.filter(c => c.id !== id); return Promise.resolve(); }),
    get: jest.fn((id: string) => Promise.resolve(state.checkpoints.find(c => c.id === id) ?? null)),
    list: jest.fn(() => Promise.resolve([...state.checkpoints].reverse())),
    markRestoredFrom: jest.fn((_item: string, createdAt: string) => { for (const c of state.checkpoints) if (c.createdAt >= createdAt && c.restoredAt === null) c.restoredAt = 'restored'; return Promise.resolve(); }),
  };
  const costTables = { forItem: jest.fn(() => Promise.resolve(table())) };
  const audit = { recordBestEffort: jest.fn((event: { action: string; meta?: Record<string, unknown> }) => { state.audits.push(event); return Promise.resolve(); }) };
  jest.spyOn(CalculatorFieldOverridesService, 'rows').mockImplementation(() => Promise.resolve(state.rows));
  // The model service as the change sees it: a rebuild stores new files and makes them the part's; putting files back makes those the part's.
  const models = {
    rebuild: jest.fn((_id: string, recipe: { shape: { lengthMm: number; widthMm: number; heightMm: number } }) => {
      const built = state.models.filter(m => m.startsWith('rebuild')).length + 2;
      state.item.file3dPath = `u/p/bom-items/I1/3d/${built}_cover__from_drawing_.stl`;
      state.item.fileStepPath = `u/p/bom-items/I1/3d/${built}_cover__from_drawing_.step`;
      state.models.push(`rebuild:${state.item.file3dPath}`);
      return Promise.resolve({ sizeMm: { length: recipe.shape.lengthMm, width: recipe.shape.widthMm, height: recipe.shape.heightMm }, assumptions: ['Corners rounded at 14.4 mm (assumed).'], notes: [], holesLeftOut: 0 });
    }),
    analyse: jest.fn(() => { state.order.push('analyse'); return Promise.resolve(); }),
    use: jest.fn((_id: string, files: { file3dPath: string | null; fileStepPath: string | null }) => {
      state.item.file3dPath = files.file3dPath; state.item.fileStepPath = files.fileStepPath;
      state.models.push(`use:${files.file3dPath}`);
      return Promise.resolve();
    }),
  };
  const service = new CostChangeService(bomItems as never, scenarios as never, fields as never, costTables as never, store as never, { getUserClient: () => ({}) } as never, audit as never, models as never);
  return { service, state, bomItems, scenarios, fields, store, models };
}

describe('CostChangeService.change', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('keeps the inputs first, writes through the owning services, applies once against the revision it read, and reports the stored cost before and after', async () => {
    const { service, state, scenarios, store } = world();
    const result = await service.change('I1', { reason: 'more parts, for longer', scenario: { annualVolume: 50_000, productionLifeYears: 7 }, settings: [{ key: 'cavityCount', value: 2 }] }, caller);

    expect(store.insert.mock.invocationCallOrder[0]).toBeLessThan(scenarios.apply.mock.invocationCallOrder[0] ?? 0);
    expect(state.checkpoints[0]).toMatchObject({ summary: 'more parts, for longer', revisionBefore: 3, revisionAfter: 4,
      snapshot: { annualVolume: 10_000, materialGrade: 'ABS, High Impact', materialSource: 'drawing', scenario: { location: 'USA', processGroup: 'Plastic Molding', productionLifeYears: 5 }, calculatorValues: [],
        model: { file3dPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.stl', fileStepPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.step' } } });
    expect(state.checkpoints[0]?.snapshot.scenario).not.toHaveProperty('appliedScenario');
    expect(scenarios.apply).toHaveBeenCalledTimes(1);
    expect(state.applies[0]).toEqual({ location: 'USA', expectedRevision: 3, route: { mode: 'keep' }, annualVolume: 50_000, productionLifeYears: 7, scenarioPatch: { cavityCount: 2 } });
    expect(result).toMatchObject({ checkpointId: 'C1', bomItemId: 'I1', revision: 4, warnings: [] });
    expect(result.before.tooling).toBeCloseTo(27_500 / 50_000, 9);
    expect(result.after.tooling).toBeCloseTo(27_500 / 350_000, 9);
    expect(result.rows).toEqual([{ id: 'tooling:T1', name: 'Injection mold', kind: 'tooling', before: expect.closeTo(0.55, 9) as number, after: expect.closeTo(27_500 / 350_000, 9) as number }]);
    expect(state.audits).toEqual([{ action: 'cost_studio.change_applied', targetType: 'bom_item', targetId: 'I1', organizationId: 'org-1',
      meta: { checkpointId: 'C1', revision: 4, fields: 'annualVolume, productionLifeYears, cavityCount', reason: 'more parts, for longer' } }]);
  });

  it('builds the part\'s model again from the recipe before the Apply, keeps the recipe with the settings, and says what was built', async () => {
    const { service, state, scenarios, models } = world();
    const result = await service.change('I1', { reason: 'rounded with a domed top', model: RECIPE }, caller);
    expect(models.rebuild).toHaveBeenCalledWith('I1', RECIPE, caller);
    expect(models.rebuild.mock.invocationCallOrder[0]).toBeLessThan(scenarios.apply.mock.invocationCallOrder[0] ?? 0);
    // The part's own grade goes with it: the Apply then writes the material record again, as the new model weighs something else.
    expect(state.applies[0]).toEqual({ location: 'USA', expectedRevision: 3, route: { mode: 'keep' }, materialGrade: 'ABS, High Impact', scenarioPatch: { modelRecipe: RECIPE } });
    expect(state.item.materialSource).toBe('drawing');
    expect(state.item.scenarioOverrides['modelRecipe']).toEqual(RECIPE);
    expect(result.model).toEqual({ sizeMm: { length: 200, width: 150, height: 100 }, assumptions: ['Corners rounded at 14.4 mm (assumed).'], notes: [], holesLeftOut: 0 });
    // The checkpoint keeps the files the model was in, and no recipe: there was none.
    expect(state.checkpoints[0]?.snapshot.model).toEqual({ file3dPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.stl', fileStepPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.step' });
    expect(state.checkpoints[0]?.snapshot.scenario).not.toHaveProperty('modelRecipe');
    expect(state.audits[0]?.meta).toMatchObject({ fields: '3D model' });
    // A change with no model in it leaves the model alone.
    await service.change('I1', { reason: 'more parts', scenario: { annualVolume: 20_000 } }, caller);
    expect(models.rebuild).toHaveBeenCalledTimes(1);
    expect(state.applies[1]?.['scenarioPatch']).toEqual({});
    expect(state.applies[1]).not.toHaveProperty('materialGrade');
  });

  it('puts the model the part had back when the Apply fails after the model was built, and keeps no checkpoint', async () => {
    const { service, state, models, scenarios } = world();
    scenarios.apply.mockImplementationOnce(() => Promise.reject(new ConflictException({ code: 'analysis_not_ready' })));   // only the change's own Apply
    await expect(service.change('I1', { reason: 'rounded', model: RECIPE }, caller)).rejects.toBeInstanceOf(ConflictException);
    expect(state.models[0]).toBe('rebuild:u/p/bom-items/I1/3d/2_cover__from_drawing_.stl');
    expect(models.use).toHaveBeenCalledWith('I1', { file3dPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.stl', fileStepPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.step' }, caller);
    expect(state.item.file3dPath).toBe('u/p/bom-items/I1/3d/1_cover__from_drawing_.stl');
    expect(state.checkpoints).toEqual([]);
  });

  it('changes the process: the process is set, the part analysed for it, then one Apply on the route its engine recommends, with the part\'s own grade', async () => {
    const { service, state, models } = world();
    const result = await service.change('I1', { reason: 'it is machined, not molded', processGroup: 'Machining' }, caller);
    expect(state.order).toEqual(['settings:processGroup', 'analyse', 'apply']);
    expect(models.analyse).toHaveBeenCalledWith('I1', caller);
    expect(state.applies[0]).toEqual({ location: 'USA', expectedRevision: 3, route: { mode: 'auto' }, materialGrade: 'ABS, High Impact', scenarioPatch: {} });
    expect(state.item.scenarioOverrides['processGroup']).toBe('Machining');
    expect(result.revision).toBe(4);
    // The checkpoint keeps the process and the route the part had.
    expect(state.checkpoints[0]?.snapshot).toMatchObject({ scenario: { processGroup: 'Plastic Molding' }, routeId: 'im-standard-200t' });
    expect(state.audits[0]?.meta).toMatchObject({ fields: 'processGroup' });
  });

  it('does not analyse again for the process the part already has, and builds a model once when the process changes with it', async () => {
    const same = world();
    await same.service.change('I1', { reason: 'still molded', processGroup: 'Plastic Molding', scenario: { annualVolume: 20_000 } }, caller);
    expect(same.state.order).toEqual(['apply']);
    expect(same.state.applies[0]).toMatchObject({ route: { mode: 'keep' } });
    const both = world();
    await both.service.change('I1', { reason: 'machined, and rounded', processGroup: 'Machining', model: RECIPE }, caller);
    expect(both.models.rebuild).toHaveBeenCalledTimes(1);
    expect(both.models.analyse).not.toHaveBeenCalled();           // the rebuild analyses the part itself, for the process already set
    expect(both.state.order[0]).toBe('settings:processGroup');
    expect(both.state.applies[0]).toMatchObject({ route: { mode: 'auto' }, scenarioPatch: { modelRecipe: RECIPE } });
  });

  it('costs the part on the route that was asked for', async () => {
    const { service, state } = world();
    await service.change('I1', { reason: 'the large press', routeId: 'im-large-500t' }, caller);
    expect(state.applies[0]).toEqual({ location: 'USA', expectedRevision: 3, route: { mode: 'route', routeId: 'im-large-500t' }, scenarioPatch: {} });
    expect(state.checkpoints[0]?.snapshot.routeId).toBe('im-standard-200t');
    expect(state.audits[0]?.meta).toMatchObject({ fields: 'route' });
  });

  it('never replaces a route a person built by hand in the Workflow Builder: the change is refused and nothing is written', async () => {
    const { service, state, scenarios, store } = world();
    state.route = { routeId: null, custom: true };
    await expect(service.change('I1', { reason: 'more parts', scenario: { annualVolume: 50_000 } }, caller)).rejects.toMatchObject({ response: { code: 'custom_route' } });
    expect(scenarios.apply).not.toHaveBeenCalled();
    expect(store.insert).not.toHaveBeenCalled();
    expect(state.item.annualVolume).toBe(10_000);
  });

  it('sets and clears the part\'s own calculator values with the reason, before the Apply', async () => {
    const { service, state, fields, scenarios } = world();
    state.rows = [{ calculator_name: 'Injection Cycle', field_name: 'fillTime', value: 2, reason: 'trial', set_by: 'u', set_at: 't' }];
    const result = await service.change('I1', { reason: 'cooling measured at 12 s', calculatorInputs: [{ calculator: 'Injection Cycle', field: 'coolingTime', value: 12 }, { calculator: 'Injection Cycle', field: 'fillTime', value: null }] }, caller);
    expect(fields.set).toHaveBeenCalledWith(expect.objectContaining({ bomItemId: 'I1', userId: 'user-1', organizationId: 'org-1' }), 'Injection Cycle', 'coolingTime', 12, 'cooling measured at 12 s');
    expect(fields.clear).toHaveBeenCalledWith(expect.anything(), 'Injection Cycle', 'fillTime');
    expect(fields.set.mock.invocationCallOrder[0]).toBeLessThan(scenarios.apply.mock.invocationCallOrder[0] ?? 0);
    expect(state.checkpoints[0]?.snapshot.calculatorValues).toEqual([{ calculator: 'Injection Cycle', field: 'fillTime', value: 2, reason: 'trial' }]);
    expect(result.after.process).toBeCloseTo(0.6 + 12 * 0.015, 9);
    expect(result.before.process).toBeCloseTo(0.6 + 20 * 0.015, 9);
  });

  it('refuses a change that sets nothing, a stale revision, a part with no place, and a part that is not the caller\'s, writing nothing', async () => {
    const { service, state, scenarios, store, fields } = world();
    await expect(service.change('I1', { reason: 'nothing' }, caller)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.change('I1', { reason: 'late', scenario: { annualVolume: 5 } }, caller, 2)).rejects.toMatchObject({ response: { code: 'scenario_revision_conflict' } });
    await expect(service.change('other', { reason: 'not mine', scenario: { annualVolume: 5 } }, caller)).rejects.toBeInstanceOf(NotFoundException);
    delete state.item.scenarioOverrides['location'];
    await expect(service.change('I1', { reason: 'no place', scenario: { annualVolume: 5 } }, caller)).rejects.toMatchObject({ response: { code: 'no_location' } });
    expect(store.insert).not.toHaveBeenCalled();
    expect(scenarios.apply).not.toHaveBeenCalled();
    expect(fields.set).not.toHaveBeenCalled();
    await service.change('I1', { reason: 'made in India', scenario: { location: 'India' } }, caller);       // the place can be the change itself
    expect(state.applies[0]).toMatchObject({ location: 'India' });
  });

  it('puts the inputs back and keeps no checkpoint when the Apply fails after a value was written', async () => {
    const { service, state, scenarios } = world();
    const refused = new ConflictException({ code: 'analysis_not_ready' });
    scenarios.apply.mockImplementationOnce(() => Promise.reject(refused));                  // only the change's own Apply: the one that puts the inputs back goes through
    await expect(service.change('I1', { reason: 'cooling 12', calculatorInputs: [{ calculator: 'Injection Cycle', field: 'coolingTime', value: 12 }] }, caller)).rejects.toMatchObject({ response: { code: 'analysis_not_ready' } });
    expect(state.rows).toEqual([]);                                                         // the value that was written is cleared again
    expect(state.checkpoints).toEqual([]);                                                  // nothing to undo
    expect(state.audits).toEqual([]);
  });

  it('leaves everything as it was when a calculator field does not exist: the Apply never runs', async () => {
    const { service, state, scenarios } = world();
    await expect(service.change('I1', { reason: 'typo', calculatorInputs: [{ calculator: 'Injection Cycle', field: 'noSuchField', value: 3 }] }, caller)).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(scenarios.apply).not.toHaveBeenCalled();
    expect(state.checkpoints).toEqual([]);
    expect(state.item.scenarioOverrides['appliedScenario']).toEqual({ revision: 3, status: 'applied' });
  });
});

describe('CostChangeService.restore', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('writes the kept inputs back through the same services, applies once, and the cost is the engines\' again', async () => {
    const { service, state } = world();
    await service.change('I1', { reason: 'more parts', scenario: { annualVolume: 50_000, materialGrade: 'PC/ABS Blend' }, settings: [{ key: 'cavityCount', value: 2 }], calculatorInputs: [{ calculator: 'Injection Cycle', field: 'coolingTime', value: 12 }] }, caller);
    expect(state.item).toMatchObject({ annualVolume: 50_000, materialGrade: 'PC/ABS Blend', materialSource: 'manual' });

    const undone = await service.restore('C1', caller);
    expect(state.item).toMatchObject({ annualVolume: 10_000, materialGrade: 'ABS, High Impact', materialSource: 'drawing' });
    expect(state.item.scenarioOverrides).toEqual({ location: 'USA', processGroup: 'Plastic Molding', productionLifeYears: 5, appliedScenario: { revision: 5, status: 'applied' } });   // the added setting is gone
    expect(state.rows).toEqual([]);
    expect(state.applies[1]).toMatchObject({ location: 'USA', expectedRevision: 4, route: { mode: 'keep' }, annualVolume: 10_000, materialGrade: 'ABS, High Impact', batchSize: null, productionLifeYears: 5, scenarioPatch: { cavityCount: null } });
    expect(undone).toMatchObject({ checkpointId: 'C1', revision: 5 });
    expect(undone.after.tooling).toBeCloseTo(0.55, 9);
    expect(undone.after.total).toBeCloseTo(undone.after.tooling! + 0.412 + 0.9, 9);
    expect(state.checkpoints[0]?.restoredAt).not.toBeNull();
    expect(state.audits.at(-1)).toMatchObject({ action: 'cost_studio.checkpoint_restored', meta: { checkpointId: 'C1', revision: 5, forced: false } });
  });

  it('undoing a rebuild makes the earlier files the part\'s model again, takes the recipe out of the settings, and applies once', async () => {
    const { service, state, models, scenarios } = world();
    const made = await service.change('I1', { reason: 'rounded with a domed top', model: RECIPE }, caller);
    expect(state.item.file3dPath).toBe('u/p/bom-items/I1/3d/2_cover__from_drawing_.stl');
    const applies = scenarios.apply.mock.calls.length;
    const undone = await service.restore(made.checkpointId, caller);
    expect(models.use).toHaveBeenCalledWith('I1', { file3dPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.stl', fileStepPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.step' }, caller);
    expect(models.use.mock.invocationCallOrder[0]).toBeLessThan(scenarios.apply.mock.invocationCallOrder[applies] ?? 0);
    expect(scenarios.apply).toHaveBeenCalledTimes(applies + 1);
    expect(state.applies.at(-1)).toMatchObject({ materialGrade: 'ABS, High Impact', scenarioPatch: { modelRecipe: null } });   // the material of the earlier model, written again
    expect(state.item.materialSource).toBe('drawing');
    expect(state.item.file3dPath).toBe('u/p/bom-items/I1/3d/1_cover__from_drawing_.stl');
    expect(state.item.scenarioOverrides).not.toHaveProperty('modelRecipe');
    expect(undone.revision).toBe(5);
    // Undoing a change that left the model alone does not touch the model.
    const quantity = await service.change('I1', { reason: 'more parts', scenario: { annualVolume: 20_000 } }, caller);
    models.use.mockClear();
    await service.restore(quantity.checkpointId, caller);
    expect(models.use).not.toHaveBeenCalled();
  });

  it('undoing a change of process sets the earlier process, analyses the part for it, and costs it on the route it had', async () => {
    const { service, state } = world();
    const made = await service.change('I1', { reason: 'it is machined', processGroup: 'Machining' }, caller);
    expect(state.route.routeId).toBe('cnc-3axis');
    state.order.length = 0;
    await service.restore(made.checkpointId, caller);
    expect(state.order).toEqual(['settings:processGroup', 'analyse', 'apply']);
    expect(state.applies.at(-1)).toMatchObject({ route: { mode: 'route', routeId: 'im-standard-200t' }, materialGrade: 'ABS, High Impact' });
    expect(state.applies.at(-1)?.['scenarioPatch']).not.toHaveProperty('processGroup');       // set before the analysis, not again by the Apply
    expect(state.item.scenarioOverrides['processGroup']).toBe('Plastic Molding');
    expect(state.route.routeId).toBe('im-standard-200t');
  });

  it('undoing a change of route costs the part on the route it had, without analysing it again', async () => {
    const { service, state, models } = world();
    const made = await service.change('I1', { reason: 'the large press', routeId: 'im-large-500t' }, caller);
    expect(state.route.routeId).toBe('im-large-500t');
    await service.restore(made.checkpointId, caller);
    expect(state.applies.at(-1)).toMatchObject({ route: { mode: 'route', routeId: 'im-standard-200t' } });
    expect(models.analyse).not.toHaveBeenCalled();
    expect(state.route.routeId).toBe('im-standard-200t');
    // A change that left the route alone is undone on the route as it is: nothing asks for a route by id.
    const quantity = await service.change('I1', { reason: 'more parts', scenario: { annualVolume: 20_000 } }, caller);
    await service.restore(quantity.checkpointId, caller);
    expect(state.applies.at(-1)).toMatchObject({ route: { mode: 'keep' } });
  });

  it('undoes every later change with it, and cannot be done twice', async () => {
    const { service, state } = world();
    await service.change('I1', { reason: 'first', scenario: { annualVolume: 50_000 } }, caller);
    await service.change('I1', { reason: 'second', scenario: { productionLifeYears: 7 } }, caller);
    await service.restore('C1', caller);
    expect(state.item.annualVolume).toBe(10_000);
    expect(state.item.scenarioOverrides['productionLifeYears']).toBe(5);
    expect(state.checkpoints.map(c => c.restoredAt !== null)).toEqual([true, true]);
    await expect(service.restore('C1', caller)).rejects.toMatchObject({ response: { code: 'checkpoint_already_restored' } });
    await expect(service.restore('C2', caller)).rejects.toMatchObject({ response: { code: 'checkpoint_already_restored' } });
    await expect(service.restore('C9', caller)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses when the part was changed elsewhere since, and discards that change too only when told to', async () => {
    const { service, state } = world();
    await service.change('I1', { reason: 'more parts', scenario: { annualVolume: 50_000 } }, caller);
    state.item.scenarioOverrides['appliedScenario'] = { revision: 6, status: 'applied' };   // an Apply on the part's own page, in another tab
    state.item.scenarioOverrides['location'] = 'India';
    await expect(service.restore('C1', caller)).rejects.toMatchObject({ response: { code: 'checkpoint_superseded' } });
    expect(state.item.annualVolume).toBe(50_000);
    const forced = await service.restore('C1', caller, true);
    expect(state.item.annualVolume).toBe(10_000);
    expect(state.item.scenarioOverrides['location']).toBe('USA');
    expect(forced.revision).toBe(7);
    expect(state.audits.at(-1)?.meta).toMatchObject({ forced: true });
  });
});

describe('CostChangeService.checkpoints', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('lists what can be undone, the newest first, without the kept inputs, and only for a part the caller can read', async () => {
    const { service } = world();
    await service.change('I1', { reason: 'first', scenario: { annualVolume: 50_000 } }, caller);
    await service.change('I1', { reason: 'second', scenario: { productionLifeYears: 7 } }, caller);
    const listed = await service.checkpoints('I1', caller);
    expect(listed.map(c => [c.id, c.summary, c.revisionBefore, c.revisionAfter, c.restoredAt])).toEqual([['C2', 'second', 4, 5, null], ['C1', 'first', 3, 4, null]]);
    expect(listed[0]).not.toHaveProperty('snapshot');
    await expect(service.checkpoints('other', caller)).rejects.toBeInstanceOf(NotFoundException);
  });
});

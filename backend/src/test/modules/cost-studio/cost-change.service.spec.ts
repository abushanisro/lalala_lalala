import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { costDisplayOf } from '../../../modules/bom-items/costing/shared/core/display-currency';
import {
  CalculatorFieldOverridesService,
  type CalculatorFieldOverrideRow,
} from '../../../modules/bom-items/services/calculator-field-overrides.service';
import { CostChangeService } from '../../../modules/cost-studio/cost-change.service';

import type { Checkpoint } from '../../../modules/cost-studio/checkpoint.store';
import type { CostInputs, KeptTolerance } from '../../../modules/cost-studio/cost-change';
import type {
  CostRow,
  CostTable,
} from '../../../modules/bom-items/costing/shared/cost-table';

const caller = { userId: 'user-1', organizationId: 'org-1', token: 'token' };
const row = (
  id: string,
  parentId: string | null,
  kind: CostRow['kind'],
  name: string,
  values: CostRow['values'],
): CostRow => ({ id, parentId, kind, name, status: 'ok', values });

function world() {
  const state = {
    item: {
      id: 'I1',
      annualVolume: 10_000 as number | null,
      materialGrade: 'ABS, High Impact',
      materialSource: 'drawing',
      file3dPath: 'u/p/bom-items/I1/3d/1_cover.stl' as string | null,
      fileStepPath: 'u/p/bom-items/I1/3d/1_cover.step' as string | null,
      scenarioOverrides: {
        location: 'USA',
        processGroup: 'Plastic Molding',
        productionLifeYears: 5,
        appliedScenario: { revision: 3, status: 'applied' },
      } as Record<string, unknown>,
    },
    rows: [] as CalculatorFieldOverrideRow[],
    entered: [] as KeptTolerance[],
    applies: [] as Record<string, unknown>[],
    audits: [] as { action: string; meta?: Record<string, unknown> }[],
    checkpoints: [] as (Checkpoint & { organizationId: string })[],
    failApply: null as Error | null,
    route: { routeId: 'im-standard-200t' as string | null, custom: false },
    order: [] as string[],
    noRate: false,
  };
  const budget = {
    convertStrict: (from: string, to: string) =>
      from === to ? 1 : from === 'USD' && to === 'INR' ? 83.5 : 1 / 83.5,
  };
  const table = (): CostTable => {
    const life = Number(state.item.scenarioOverrides['productionLifeYears'] ?? 5),
      tooling = 27_500 / ((state.item.annualVolume ?? 1) * life);
    const cooling = Number(
        state.rows.find((r) => r.field_name === 'coolingTime')?.value ?? 20,
      ),
      process = 0.6 + cooling * 0.015;
    const reamed = state.entered.filter(
      (t) => t.category === 'diamTolerance' && t.value < 0.02,
    ).length;
    return {
      currency: 'USD',
      columns: [],
      quote: null,
      display: costDisplayOf(state.item.scenarioOverrides, budget),
      rows: [
        row('part:I1', null, 'part', 'Cover', {
          pieceCost: 0.412 + process + reamed * 0.08 + tooling,
          materialCost: 0.412,
          processCost: process + reamed * 0.08,
          tooling,
        }),
        row('material:M1', 'part:I1', 'material', state.item.materialGrade, {
          materialCost: 0.412,
          pieceCost: 0.412,
        }),
        row(
          `process:R${state.applies.length}`,
          'part:I1',
          'process',
          'Injection Molding',
          { processCost: process, pieceCost: process },
        ),
        row('tooling:T1', 'part:I1', 'tooling', 'Injection mold', {
          tooling,
          pieceCost: tooling,
        }),
        ...(reamed > 0
          ? [
              row(`process:F${state.applies.length}`, 'part:I1', 'process', 'Reaming', {
                processCost: reamed * 0.08,
                pieceCost: reamed * 0.08,
              }),
            ]
          : []),
      ],
    };
  };
  const bomItems = {
    findOne: jest.fn((id: string) =>
      id === 'I1'
        ? Promise.resolve(structuredClone(state.item))
        : Promise.reject(new NotFoundException('no such item')),
    ),
    update: jest.fn((_id: string, patch: Record<string, unknown>) => {
      Object.assign(state.item, patch);
      return Promise.resolve(state.item);
    }),
    patchScenarioOverrides: jest.fn((_id: string, patch: Record<string, unknown>) => {
      state.order.push(`settings:${Object.keys(patch).join(',')}`);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete state.item.scenarioOverrides[key];
        else state.item.scenarioOverrides[key] = value;
      }
      return Promise.resolve(state.item);
    }),
  };
  const scenarios = {
    appliedRoute: jest.fn(() => Promise.resolve({ ...state.route })),
    apply: jest.fn(
      ({
        request,
      }: {
        request: Record<string, unknown> & {
          scenarioPatch?: Record<string, unknown>;
          route?: { mode: string; routeId?: string };
        };
      }) => {
        state.applies.push(request);
        state.order.push('apply');
        if (state.failApply) return Promise.reject(state.failApply);
        const revision = (
          state.item.scenarioOverrides['appliedScenario'] as { revision: number }
        ).revision;
        if (request['expectedRevision'] !== revision)
          return Promise.reject(
            new ConflictException({ code: 'scenario_revision_conflict' }),
          );
        if (request['annualVolume'] !== undefined)
          state.item.annualVolume = request['annualVolume'] as number;
        if (
          typeof request['materialGrade'] === 'string' &&
          request['materialGrade'] !== state.item.materialGrade
        ) {
          state.item.materialGrade = request['materialGrade'];
          state.item.materialSource = 'manual';
        }
        const patch: Record<string, unknown> = {
          location: request['location'],
          ...(request['batchSize'] !== undefined
            ? { batchSize: request['batchSize'] }
            : {}),
          ...(request['productionLifeYears'] !== undefined
            ? { productionLifeYears: request['productionLifeYears'] }
            : {}),
          ...(request.scenarioPatch ?? {}),
        };
        for (const [key, value] of Object.entries(patch)) {
          if (value === null) delete state.item.scenarioOverrides[key];
          else state.item.scenarioOverrides[key] = value;
        }
        state.item.scenarioOverrides['appliedScenario'] = {
          revision: revision + 1,
          status: 'applied',
        };
        if (request.route?.mode === 'route')
          state.route = { routeId: request.route.routeId ?? null, custom: false };
        if (request.route?.mode === 'auto')
          state.route = {
            routeId:
              state.item.scenarioOverrides['processGroup'] === 'Machining'
                ? 'cnc-3axis'
                : 'im-standard-200t',
            custom: false,
          };
        return Promise.resolve({
          scenario: { revision: revision + 1, status: 'applied' },
          warnings: [],
        });
      },
    ),
  };
  const fields = {
    set: jest.fn(
      (
        _req: unknown,
        calculator: string,
        field: string,
        value: number,
        reason: string,
      ) => {
        if (field === 'noSuchField')
          return Promise.reject(
            new UnprocessableEntityException({ code: 'unknown_field' }),
          );
        state.rows = [
          ...state.rows.filter(
            (r) => !(r.calculator_name === calculator && r.field_name === field),
          ),
          {
            calculator_name: calculator,
            field_name: field,
            value,
            reason,
            set_by: 'user-1',
            set_at: 'now',
          },
        ];
        return Promise.resolve([]);
      },
    ),
    clear: jest.fn((_req: unknown, calculator: string, field: string) => {
      state.rows = state.rows.filter(
        (r) => !(r.calculator_name === calculator && r.field_name === field),
      );
      return Promise.resolve([]);
    }),
  };
  const store = {
    insert: jest.fn(
      (input: {
        bomItemId: string;
        organizationId: string;
        userId: string;
        summary: string;
        revisionBefore: number;
        snapshot: CostInputs;
      }) => {
        const id = `C${state.checkpoints.length + 1}`;
        state.checkpoints.push({
          id,
          bomItemId: input.bomItemId,
          organizationId: input.organizationId,
          createdBy: input.userId,
          createdAt: `2026-11-29T00:00:0${state.checkpoints.length}Z`,
          summary: input.summary,
          revisionBefore: input.revisionBefore,
          revisionAfter: null,
          snapshot: structuredClone(input.snapshot),
          restoredAt: null,
        });
        return Promise.resolve(id);
      },
    ),
    finish: jest.fn((id: string, revisionAfter: number) => {
      const c = state.checkpoints.find((x) => x.id === id);
      if (c) c.revisionAfter = revisionAfter;
      return Promise.resolve();
    }),
    discard: jest.fn((id: string) => {
      state.checkpoints = state.checkpoints.filter((c) => c.id !== id);
      return Promise.resolve();
    }),
    get: jest.fn((id: string) =>
      Promise.resolve(state.checkpoints.find((c) => c.id === id) ?? null),
    ),
    list: jest.fn(() => Promise.resolve([...state.checkpoints].reverse())),
    markRestoredFrom: jest.fn((_item: string, createdAt: string) => {
      for (const c of state.checkpoints)
        if (c.createdAt >= createdAt && c.restoredAt === null) c.restoredAt = 'restored';
      return Promise.resolve();
    }),
  };
  const costTables = { forItem: jest.fn(() => Promise.resolve(table())) };
  const tolerances = {
    entered: jest.fn(() => Promise.resolve(structuredClone(state.entered))),
    setEntered: jest.fn(
      (
        _id: string,
        entries: { featureKey: string; category: string; value: number | null }[],
      ) => {
        if (entries.some((e) => e.featureKey === 'Gone:1'))
          return Promise.reject(
            new BadRequestException(
              'No feature Gone:1 on this item (re-analysed since?)',
            ),
          );
        state.order.push('tolerances');
        for (const e of entries) {
          state.entered = state.entered.filter(
            (t) => !(t.featureKey === e.featureKey && t.category === e.category),
          );
          if (e.value !== null)
            state.entered.push({
              featureKey: e.featureKey,
              category: e.category,
              value: e.value,
            });
        }
        return Promise.resolve();
      },
    ),
  };
  const audit = {
    recordBestEffort: jest.fn(
      (event: { action: string; meta?: Record<string, unknown> }) => {
        state.audits.push(event);
        return Promise.resolve();
      },
    ),
  };
  jest
    .spyOn(CalculatorFieldOverridesService, 'rows')
    .mockImplementation(() => Promise.resolve(state.rows));
  const analysis = {
    analyse: jest.fn(() => {
      state.order.push('analyse');
      return Promise.resolve();
    }),
  };
  const factoryCurrency = (location: string): string =>
    location === 'India' ? 'INR' : 'USD';
  const currency = {
    known: jest.fn((code: string) =>
      Promise.resolve(
        ['INR', 'EUR', 'USD'].includes(code.trim().toUpperCase())
          ? code.trim().toUpperCase()
          : null,
      ),
    ),
    factoryCurrency,
    settingsFor: jest.fn(
      (
        location: string,
        code: string,
        _caller: unknown,
        prefer: 'reference' | 'budget' = 'reference',
      ) => {
        if (state.noRate)
          return Promise.reject(
            new UnprocessableEntityException({ code: 'no_exchange_rate' }),
          );
        const from = factoryCurrency(location),
          rate = from === code ? 1 : from === 'USD' ? 89.9 : 1 / 89.9;
        return Promise.resolve({
          scenarioCurrency: code,
          fxSnapshot: {
            factoryCurrency: from,
            scenarioCurrency: code,
            provider: 'frankfurter',
            source: 'ECB',
            rate,
            rateDate: '2026-12-02',
            rateType: prefer,
            retrievedAt: 'now',
          },
        });
      },
    ),
  };
  const service = new CostChangeService(
    bomItems as never,
    scenarios as never,
    fields as never,
    costTables as never,
    store as never,
    { getUserClient: () => ({}) } as never,
    audit as never,
    analysis as never,
    currency as never,
    tolerances as never,
  );
  return {
    service,
    state,
    bomItems,
    scenarios,
    fields,
    store,
    analysis,
    currency,
    tolerances,
  };
}

describe('CostChangeService.change', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the inputs first, writes through the owning services, applies once against the revision it read, and reports the stored cost before and after', async () => {
    const { service, state, scenarios, store } = world();
    const result = await service.change(
      'I1',
      {
        reason: 'more parts, for longer',
        scenario: { annualVolume: 50_000, productionLifeYears: 7 },
        settings: [{ key: 'cavityCount', value: 2 }],
      },
      caller,
    );

    expect(store.insert.mock.invocationCallOrder[0]).toBeLessThan(
      scenarios.apply.mock.invocationCallOrder[0] ?? 0,
    );
    expect(state.checkpoints[0]).toMatchObject({
      summary: 'more parts, for longer',
      revisionBefore: 3,
      revisionAfter: 4,
      snapshot: {
        annualVolume: 10_000,
        materialGrade: 'ABS, High Impact',
        materialSource: 'drawing',
        scenario: {
          location: 'USA',
          processGroup: 'Plastic Molding',
          productionLifeYears: 5,
        },
        calculatorValues: [],
      },
    });
    expect(state.checkpoints[0]?.snapshot.scenario).not.toHaveProperty('appliedScenario');
    expect(scenarios.apply).toHaveBeenCalledTimes(1);
    expect(state.applies[0]).toEqual({
      location: 'USA',
      expectedRevision: 3,
      route: { mode: 'keep' },
      annualVolume: 50_000,
      productionLifeYears: 7,
      scenarioPatch: { cavityCount: 2 },
    });
    expect(result).toMatchObject({
      checkpointId: 'C1',
      bomItemId: 'I1',
      revision: 4,
      warnings: [],
    });
    expect(result.before.tooling).toBeCloseTo(27_500 / 50_000, 9);
    expect(result.after.tooling).toBeCloseTo(27_500 / 350_000, 9);
    expect(result.rows).toEqual([
      {
        id: 'tooling:T1',
        name: 'Injection mold',
        kind: 'tooling',
        before: expect.closeTo(0.55, 9) as number,
        after: expect.closeTo(27_500 / 350_000, 9) as number,
      },
    ]);
    expect(state.audits).toEqual([
      {
        action: 'cost_studio.change_applied',
        targetType: 'bom_item',
        targetId: 'I1',
        organizationId: 'org-1',
        meta: {
          checkpointId: 'C1',
          revision: 4,
          fields: 'annualVolume, productionLifeYears, cavityCount',
          reason: 'more parts, for longer',
        },
      },
    ]);
  });

  it("never touches the part's 3D model: a change keeps no model files and writes none", async () => {
    const { service, state, bomItems } = world();
    await service.change(
      'I1',
      { reason: 'more parts', scenario: { annualVolume: 20_000 } },
      caller,
    );
    expect(state.checkpoints[0]?.snapshot).not.toHaveProperty('model');
    expect(state.applies[0]?.['scenarioPatch']).toEqual({});
    expect(state.item.file3dPath).toBe('u/p/bom-items/I1/3d/1_cover.stl');
    expect(state.item.fileStepPath).toBe('u/p/bom-items/I1/3d/1_cover.step');
    expect(
      bomItems.update.mock.calls.every(
        ([, patch]: [string, Record<string, unknown>]) =>
          !('file3dPath' in patch) && !('fileStepPath' in patch),
      ),
    ).toBe(true);
  });

  it('changes the process: the process is set, the part analysed for it, then one Apply on the route its engine recommends', async () => {
    const { service, state, analysis } = world();
    const result = await service.change(
      'I1',
      { reason: 'it is machined, not molded', processGroup: 'Machining' },
      caller,
    );
    expect(state.order).toEqual(['settings:processGroup', 'analyse', 'apply']);
    expect(analysis.analyse).toHaveBeenCalledWith('I1', caller);
    expect(state.applies[0]).toEqual({
      location: 'USA',
      expectedRevision: 3,
      route: { mode: 'auto' },
      scenarioPatch: {},
    });
    expect(state.item.scenarioOverrides['processGroup']).toBe('Machining');
    expect(result.revision).toBe(4);
    expect(state.checkpoints[0]?.snapshot).toMatchObject({
      scenario: { processGroup: 'Plastic Molding' },
      routeId: 'im-standard-200t',
    });
    expect(state.audits[0]?.meta).toMatchObject({ fields: 'processGroup' });
  });

  it('does not analyse again for the process the part already has', async () => {
    const same = world();
    await same.service.change(
      'I1',
      {
        reason: 'still molded',
        processGroup: 'Plastic Molding',
        scenario: { annualVolume: 20_000 },
      },
      caller,
    );
    expect(same.state.order).toEqual(['apply']);
    expect(same.state.applies[0]).toMatchObject({ route: { mode: 'keep' } });
  });

  it('costs the part on the route that was asked for', async () => {
    const { service, state } = world();
    await service.change(
      'I1',
      { reason: 'the large press', routeId: 'im-large-500t' },
      caller,
    );
    expect(state.applies[0]).toEqual({
      location: 'USA',
      expectedRevision: 3,
      route: { mode: 'route', routeId: 'im-large-500t' },
      scenarioPatch: {},
    });
    expect(state.checkpoints[0]?.snapshot.routeId).toBe('im-standard-200t');
    expect(state.audits[0]?.meta).toMatchObject({ fields: 'route' });
  });

  it('never replaces a route a person built by hand in the Workflow Builder: the change is refused and nothing is written', async () => {
    const { service, state, scenarios, store } = world();
    state.route = { routeId: null, custom: true };
    await expect(
      service.change(
        'I1',
        { reason: 'more parts', scenario: { annualVolume: 50_000 } },
        caller,
      ),
    ).rejects.toMatchObject({ response: { code: 'custom_route' } });
    expect(scenarios.apply).not.toHaveBeenCalled();
    expect(store.insert).not.toHaveBeenCalled();
    expect(state.item.annualVolume).toBe(10_000);
  });

  it("sets and clears the part's own calculator values with the reason, before the Apply", async () => {
    const { service, state, fields, scenarios } = world();
    state.rows = [
      {
        calculator_name: 'Injection Cycle',
        field_name: 'fillTime',
        value: 2,
        reason: 'trial',
        set_by: 'u',
        set_at: 't',
      },
    ];
    const result = await service.change(
      'I1',
      {
        reason: 'cooling measured at 12 s',
        calculatorInputs: [
          { calculator: 'Injection Cycle', field: 'coolingTime', value: 12 },
          { calculator: 'Injection Cycle', field: 'fillTime', value: null },
        ],
      },
      caller,
    );
    expect(fields.set).toHaveBeenCalledWith(
      expect.objectContaining({
        bomItemId: 'I1',
        userId: 'user-1',
        organizationId: 'org-1',
      }),
      'Injection Cycle',
      'coolingTime',
      12,
      'cooling measured at 12 s',
    );
    expect(fields.clear).toHaveBeenCalledWith(
      expect.anything(),
      'Injection Cycle',
      'fillTime',
    );
    expect(fields.set.mock.invocationCallOrder[0]).toBeLessThan(
      scenarios.apply.mock.invocationCallOrder[0] ?? 0,
    );
    expect(state.checkpoints[0]?.snapshot.calculatorValues).toEqual([
      { calculator: 'Injection Cycle', field: 'fillTime', value: 2, reason: 'trial' },
    ]);
    expect(result.after.process).toBeCloseTo(0.6 + 12 * 0.015, 9);
    expect(result.before.process).toBeCloseTo(0.6 + 20 * 0.015, 9);
  });

  it("enters and returns to Auto what is required of the part's features, before the Apply, keeping what was entered", async () => {
    const { service, state, tolerances, scenarios } = world();
    state.entered = [
      { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.05 },
      { featureKey: 'PlanarFace:1', category: 'flatness', value: 0.1 },
    ];
    const result = await service.change(
      'I1',
      {
        reason: 'the bore is a bearing seat',
        tolerances: [
          { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.01 },
          { featureKey: 'PlanarFace:1', category: 'flatness', value: null },
        ],
      },
      caller,
    );
    expect(tolerances.setEntered).toHaveBeenCalledWith(
      'I1',
      [
        { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.01 },
        { featureKey: 'PlanarFace:1', category: 'flatness', value: null },
      ],
      'token',
    );
    expect(tolerances.setEntered.mock.invocationCallOrder[0]).toBeLessThan(
      scenarios.apply.mock.invocationCallOrder[0] ?? 0,
    );
    expect(state.checkpoints[0]?.snapshot.tolerances).toEqual([
      { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.05 },
      { featureKey: 'PlanarFace:1', category: 'flatness', value: 0.1 },
    ]);
    expect(state.entered).toEqual([
      { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.05 },
      { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.01 },
    ]);
    expect(state.applies[0]).toMatchObject({ route: { mode: 'keep' } });
    expect(result.rows).toEqual([
      expect.objectContaining({
        kind: 'process',
        name: 'Reaming',
        before: null,
        after: 0.08,
      }),
    ]);
    expect(state.audits[0]).toMatchObject({
      action: 'cost_studio.change_applied',
      meta: { fields: 'tolerance.diamTolerance, tolerance.flatness' },
    });
  });

  it('writes nothing and keeps no checkpoint when a tolerance names a feature the part does not have', async () => {
    const { service, state, scenarios } = world();
    state.entered = [
      { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.05 },
    ];
    await expect(
      service.change(
        'I1',
        {
          reason: 'tighter bore',
          tolerances: [
            { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.01 },
            { featureKey: 'Gone:1', category: 'flatness', value: 0.02 },
          ],
        },
        caller,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(scenarios.apply).not.toHaveBeenCalled();
    expect(state.entered).toEqual([
      { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.05 },
    ]);
    expect(state.checkpoints).toEqual([]);
  });

  it("refuses a change that sets nothing, a stale revision, a part with no place, and a part that is not the caller's, writing nothing", async () => {
    const { service, state, scenarios, store, fields } = world();
    await expect(
      service.change('I1', { reason: 'nothing' }, caller),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.change('I1', { reason: 'late', scenario: { annualVolume: 5 } }, caller, 2),
    ).rejects.toMatchObject({ response: { code: 'scenario_revision_conflict' } });
    await expect(
      service.change(
        'other',
        { reason: 'not mine', scenario: { annualVolume: 5 } },
        caller,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    delete state.item.scenarioOverrides['location'];
    await expect(
      service.change('I1', { reason: 'no place', scenario: { annualVolume: 5 } }, caller),
    ).rejects.toMatchObject({ response: { code: 'no_location' } });
    expect(store.insert).not.toHaveBeenCalled();
    expect(scenarios.apply).not.toHaveBeenCalled();
    expect(fields.set).not.toHaveBeenCalled();
    await service.change(
      'I1',
      { reason: 'made in India', scenario: { location: 'India' } },
      caller,
    );
    expect(state.applies[0]).toMatchObject({ location: 'India' });
  });

  it("writes the region with the Apply; a move to another country leaves the old country's region behind", async () => {
    const { service, state } = world();
    state.item.scenarioOverrides['location'] = 'India';
    await service.change(
      'I1',
      { reason: 'cost it in Hosur', scenario: { region: 'Hosur' } },
      caller,
    );
    expect(state.applies[0]).toMatchObject({
      location: 'India',
      route: { mode: 'keep' },
      scenarioPatch: { costRegion: 'Hosur' },
    });
    await service.change(
      'I1',
      { reason: 'the default region', scenario: { region: null } },
      caller,
    );
    expect(state.applies[1]).toMatchObject({
      location: 'India',
      scenarioPatch: { costRegion: null },
    });
    state.item.scenarioOverrides['costRegion'] = 'Hosur';
    await service.change(
      'I1',
      { reason: 'more parts', scenario: { annualVolume: 20_000 } },
      caller,
    );
    expect(state.applies[2]?.['scenarioPatch']).toEqual({});
    await service.change(
      'I1',
      { reason: 'make it in the USA', scenario: { location: 'USA' } },
      caller,
    );
    expect(state.applies[3]).toMatchObject({
      location: 'USA',
      scenarioPatch: { costRegion: null },
    });
    await service.change(
      'I1',
      {
        reason: 'make it in Chennai',
        scenario: { location: 'India', region: 'Tamil Nadu' },
      },
      caller,
    );
    expect(state.applies[4]).toMatchObject({
      location: 'India',
      scenarioPatch: { costRegion: 'Tamil Nadu' },
    });
  });

  it('puts the inputs back and keeps no checkpoint when the Apply fails after a value was written', async () => {
    const { service, state, scenarios } = world();
    const refused = new ConflictException({ code: 'analysis_not_ready' });
    scenarios.apply.mockImplementationOnce(() => Promise.reject(refused));
    await expect(
      service.change(
        'I1',
        {
          reason: 'cooling 12',
          calculatorInputs: [
            { calculator: 'Injection Cycle', field: 'coolingTime', value: 12 },
          ],
        },
        caller,
      ),
    ).rejects.toMatchObject({ response: { code: 'analysis_not_ready' } });
    expect(state.rows).toEqual([]);
    expect(state.checkpoints).toEqual([]);
    expect(state.audits).toEqual([]);
  });

  it('leaves everything as it was when a calculator field does not exist: the Apply never runs', async () => {
    const { service, state, scenarios } = world();
    await expect(
      service.change(
        'I1',
        {
          reason: 'typo',
          calculatorInputs: [
            { calculator: 'Injection Cycle', field: 'noSuchField', value: 3 },
          ],
        },
        caller,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(scenarios.apply).not.toHaveBeenCalled();
    expect(state.checkpoints).toEqual([]);
    expect(state.item.scenarioOverrides['appliedScenario']).toEqual({
      revision: 3,
      status: 'applied',
    });
  });
});

describe("removing an operation from a part's cost", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('writes the removed operation as a setting with the one Apply, keeps a checkpoint and records who asked and why', async () => {
    const { service, state, scenarios } = world();
    const result = await service.change(
      'I1',
      {
        reason: 'no threads on this part',
        operations: [{ operation: 'Injection Molding', excluded: true }],
      },
      caller,
    );

    expect(scenarios.apply).toHaveBeenCalledTimes(1);
    expect(state.applies[0]).toEqual({
      location: 'USA',
      expectedRevision: 3,
      route: { mode: 'keep' },
      scenarioPatch: { excludedOperations: ['Injection Molding'] },
    });
    expect(state.item.scenarioOverrides['excludedOperations']).toEqual([
      'Injection Molding',
    ]);
    expect(state.checkpoints[0]?.snapshot.scenario).not.toHaveProperty(
      'excludedOperations',
    );
    expect(result.revision).toBe(4);
    expect(state.audits[0]).toMatchObject({
      action: 'cost_studio.change_applied',
      meta: {
        fields: 'removed operation Injection Molding',
        reason: 'no threads on this part',
      },
    });
  });

  it('changes nothing more when the same removal is asked again, and the operation need not be in the cost any more', async () => {
    const { service, state } = world();
    state.item.scenarioOverrides['excludedOperations'] = ['Tapping'];
    await service.change(
      'I1',
      {
        reason: 'no threads on this part',
        operations: [{ operation: 'tapping', excluded: true }],
      },
      caller,
    );
    expect(state.applies[0]?.['scenarioPatch']).toEqual({
      excludedOperations: ['Tapping'],
    });
  });

  it('puts an operation back: the setting goes when nothing is left removed', async () => {
    const { service, state } = world();
    state.item.scenarioOverrides['excludedOperations'] = ['Tapping', 'Reaming'];
    await service.change(
      'I1',
      {
        reason: 'the holes are tapped after all',
        operations: [{ operation: 'Tapping', excluded: false }],
      },
      caller,
    );
    expect(state.applies[0]?.['scenarioPatch']).toEqual({
      excludedOperations: ['Reaming'],
    });
    await service.change(
      'I1',
      { reason: 'and reamed', operations: [{ operation: 'Reaming', excluded: false }] },
      caller,
    );
    expect(state.applies[1]?.['scenarioPatch']).toEqual({ excludedOperations: null });
    expect(state.item.scenarioOverrides).not.toHaveProperty('excludedOperations');
    expect(state.audits[1]).toMatchObject({
      meta: { fields: 'restored operation Reaming' },
    });
  });

  it("refuses a name that is not an operation of the part's cost, writing nothing", async () => {
    const { service, state, scenarios, store } = world();
    await expect(
      service.change(
        'I1',
        { reason: 'remove it', operations: [{ operation: 'Broaching', excluded: true }] },
        caller,
      ),
    ).rejects.toMatchObject({ response: { code: 'not_an_operation' } });
    expect(scenarios.apply).not.toHaveBeenCalled();
    expect(store.insert).not.toHaveBeenCalled();
    expect(state.item.scenarioOverrides).not.toHaveProperty('excludedOperations');
  });

  it('is undone like any other change: the operation is in the cost again', async () => {
    const { service, state } = world();
    const change = await service.change(
      'I1',
      {
        reason: 'no threads on this part',
        operations: [{ operation: 'Injection Molding', excluded: true }],
      },
      caller,
    );
    expect(state.item.scenarioOverrides['excludedOperations']).toEqual([
      'Injection Molding',
    ]);
    await service.restore(change.checkpointId, caller);
    expect(state.item.scenarioOverrides).not.toHaveProperty('excludedOperations');
  });

  it('leaves the removed operations as they are when another input is changed', async () => {
    const { service, state } = world();
    state.item.scenarioOverrides['excludedOperations'] = ['Tapping'];
    await service.change(
      'I1',
      { reason: 'more parts', scenario: { annualVolume: 50_000 } },
      caller,
    );
    expect(state.applies[0]?.['scenarioPatch']).toEqual({});
    expect(state.item.scenarioOverrides['excludedOperations']).toEqual(['Tapping']);
  });
});

describe('CostChangeService.restore', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("writes the kept inputs back through the same services, applies once, and the cost is the engines' again", async () => {
    const { service, state } = world();
    await service.change(
      'I1',
      {
        reason: 'more parts',
        scenario: { annualVolume: 50_000, materialGrade: 'PC/ABS Blend' },
        settings: [{ key: 'cavityCount', value: 2 }],
        calculatorInputs: [
          { calculator: 'Injection Cycle', field: 'coolingTime', value: 12 },
        ],
      },
      caller,
    );
    expect(state.item).toMatchObject({
      annualVolume: 50_000,
      materialGrade: 'PC/ABS Blend',
      materialSource: 'manual',
    });

    const undone = await service.restore('C1', caller);
    expect(state.item).toMatchObject({
      annualVolume: 10_000,
      materialGrade: 'ABS, High Impact',
      materialSource: 'drawing',
    });
    expect(state.item.scenarioOverrides).toEqual({
      location: 'USA',
      processGroup: 'Plastic Molding',
      productionLifeYears: 5,
      appliedScenario: { revision: 5, status: 'applied' },
    });
    expect(state.rows).toEqual([]);
    expect(state.applies[1]).toMatchObject({
      location: 'USA',
      expectedRevision: 4,
      route: { mode: 'keep' },
      annualVolume: 10_000,
      materialGrade: 'ABS, High Impact',
      batchSize: null,
      productionLifeYears: 5,
      scenarioPatch: { cavityCount: null },
    });
    expect(undone).toMatchObject({ checkpointId: 'C1', revision: 5 });
    expect(undone.after.tooling).toBeCloseTo(0.55, 9);
    expect(undone.after.total).toBeCloseTo(undone.after.tooling! + 0.412 + 0.9, 9);
    expect(state.checkpoints[0]?.restoredAt).not.toBeNull();
    expect(state.audits.at(-1)).toMatchObject({
      action: 'cost_studio.checkpoint_restored',
      meta: { checkpointId: 'C1', revision: 5, forced: false },
    });
  });

  it('undoing a change of tolerances enters what was entered before and returns the rest to Auto, then applies once', async () => {
    const { service, state } = world();
    state.entered = [
      { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.05 },
      { featureKey: 'PlanarFace:1', category: 'flatness', value: 0.1 },
    ];
    const kept = structuredClone(state.entered);
    const changed = await service.change(
      'I1',
      {
        reason: 'tighter bores',
        tolerances: [
          { featureKey: 'SimpleHole:1', category: 'diamTolerance', value: 0.01 },
          { featureKey: 'SimpleHole:2', category: 'diamTolerance', value: 0.01 },
          { featureKey: 'PlanarFace:1', category: 'flatness', value: null },
        ],
      },
      caller,
    );
    expect(changed.after.total).toBeCloseTo(changed.before.total! + 0.16, 9);

    const undone = await service.restore('C1', caller);
    expect(
      [...state.entered].sort((a, b) => a.featureKey.localeCompare(b.featureKey)),
    ).toEqual([...kept].sort((a, b) => a.featureKey.localeCompare(b.featureKey)));
    expect(state.order.slice(-2)).toEqual(['tolerances', 'apply']);
    expect(undone.after.total).toBeCloseTo(changed.before.total!, 9);
    expect(undone.rows).toEqual([
      expect.objectContaining({ name: 'Reaming', before: 0.16, after: null }),
    ]);
  });

  it('undoing a change of process sets the earlier process, analyses the part for it, and costs it on the route it had', async () => {
    const { service, state } = world();
    const made = await service.change(
      'I1',
      { reason: 'it is machined', processGroup: 'Machining' },
      caller,
    );
    expect(state.route.routeId).toBe('cnc-3axis');
    state.order.length = 0;
    await service.restore(made.checkpointId, caller);
    expect(state.order).toEqual(['settings:processGroup', 'analyse', 'apply']);
    expect(state.applies.at(-1)).toMatchObject({
      route: { mode: 'route', routeId: 'im-standard-200t' },
    });
    expect(state.applies.at(-1)).not.toHaveProperty('materialGrade');
    expect(state.applies.at(-1)?.['scenarioPatch']).not.toHaveProperty('processGroup');
    expect(state.item.scenarioOverrides['processGroup']).toBe('Plastic Molding');
    expect(state.route.routeId).toBe('im-standard-200t');
  });

  it('undoing a change of route costs the part on the route it had, without analysing it again', async () => {
    const { service, state, analysis } = world();
    const made = await service.change(
      'I1',
      { reason: 'the large press', routeId: 'im-large-500t' },
      caller,
    );
    expect(state.route.routeId).toBe('im-large-500t');
    await service.restore(made.checkpointId, caller);
    expect(state.applies.at(-1)).toMatchObject({
      route: { mode: 'route', routeId: 'im-standard-200t' },
    });
    expect(analysis.analyse).not.toHaveBeenCalled();
    expect(state.route.routeId).toBe('im-standard-200t');
    const quantity = await service.change(
      'I1',
      { reason: 'more parts', scenario: { annualVolume: 20_000 } },
      caller,
    );
    await service.restore(quantity.checkpointId, caller);
    expect(state.applies.at(-1)).toMatchObject({ route: { mode: 'keep' } });
  });

  it('undoes every later change with it, and cannot be done twice', async () => {
    const { service, state } = world();
    await service.change(
      'I1',
      { reason: 'first', scenario: { annualVolume: 50_000 } },
      caller,
    );
    await service.change(
      'I1',
      { reason: 'second', scenario: { productionLifeYears: 7 } },
      caller,
    );
    await service.restore('C1', caller);
    expect(state.item.annualVolume).toBe(10_000);
    expect(state.item.scenarioOverrides['productionLifeYears']).toBe(5);
    expect(state.checkpoints.map((c) => c.restoredAt !== null)).toEqual([true, true]);
    await expect(service.restore('C1', caller)).rejects.toMatchObject({
      response: { code: 'checkpoint_already_restored' },
    });
    await expect(service.restore('C2', caller)).rejects.toMatchObject({
      response: { code: 'checkpoint_already_restored' },
    });
    await expect(service.restore('C9', caller)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses when the part was changed elsewhere since, and discards that change too only when told to', async () => {
    const { service, state } = world();
    await service.change(
      'I1',
      { reason: 'more parts', scenario: { annualVolume: 50_000 } },
      caller,
    );
    state.item.scenarioOverrides['appliedScenario'] = { revision: 6, status: 'applied' };
    state.item.scenarioOverrides['location'] = 'India';
    await expect(service.restore('C1', caller)).rejects.toMatchObject({
      response: { code: 'checkpoint_superseded' },
    });
    expect(state.item.annualVolume).toBe(50_000);
    const forced = await service.restore('C1', caller, true);
    expect(state.item.annualVolume).toBe(10_000);
    expect(state.item.scenarioOverrides['location']).toBe('USA');
    expect(forced.revision).toBe(7);
    expect(state.audits.at(-1)?.meta).toMatchObject({ forced: true });
  });
});

describe('the currency the cost is shown in', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is set without a costing or a checkpoint: the currency and the rate taken for the factory are written, and the same stored cost is shown in it', async () => {
    const { service, state, scenarios, store, bomItems, currency } = world();
    const shown = await service.showIn('I1', 'inr', caller);
    expect(currency.settingsFor).toHaveBeenCalledWith('USA', 'INR', {
      accessToken: 'token',
      organizationId: 'org-1',
    });
    expect(bomItems.patchScenarioOverrides).toHaveBeenCalledWith(
      'I1',
      {
        scenarioCurrency: 'INR',
        fxSnapshot: expect.objectContaining({
          factoryCurrency: 'USD',
          scenarioCurrency: 'INR',
          rate: 89.9,
          rateType: 'reference',
        }),
      },
      'token',
    );
    expect(scenarios.apply).not.toHaveBeenCalled();
    expect(store.insert).not.toHaveBeenCalled();
    expect(state.item.scenarioOverrides['appliedScenario']).toEqual({
      revision: 3,
      status: 'applied',
    });
    expect(shown).toMatchObject({
      asked: 'INR',
      display: {
        currency: 'INR',
        symbol: '₹',
        fromUsd: 89.9,
        note: '1 USD = 89.90 INR, the reference rate of 2026-12-02',
      },
    });
    expect(shown.totals.total).toBeCloseTo(0.412 + 0.9 + 0.55, 9);
  });

  it('refuses a word that is no currency, and a part with no place it is made in, before anything is written', async () => {
    const { service, state, bomItems } = world();
    await expect(service.showIn('I1', 'rupees', caller)).rejects.toMatchObject({
      response: { code: 'unknown_currency' },
    });
    delete state.item.scenarioOverrides['location'];
    await expect(service.showIn('I1', 'INR', caller)).rejects.toMatchObject({
      response: { code: 'no_location' },
    });
    expect(bomItems.patchScenarioOverrides).not.toHaveBeenCalled();
  });

  it('stays when the part moves to a factory of another currency: the rate is taken again in the same Apply, and each side of the change is as it was shown', async () => {
    const { service, state, currency } = world();
    await service.showIn('I1', 'INR', caller);
    currency.settingsFor.mockClear();
    const result = await service.change(
      'I1',
      { reason: 'make it in India', scenario: { location: 'India' } },
      caller,
    );
    expect(currency.settingsFor).toHaveBeenCalledWith(
      'India',
      'INR',
      { accessToken: 'token', organizationId: 'org-1' },
      'reference',
    );
    expect(state.applies[0]).toMatchObject({
      location: 'India',
      scenarioPatch: {
        fxSnapshot: { factoryCurrency: 'INR', scenarioCurrency: 'INR', rate: 1 },
      },
    });
    expect(state.item.scenarioOverrides['scenarioCurrency']).toBe('INR');
    expect(result.display.before).toMatchObject({ currency: 'INR', fromUsd: 89.9 });
    expect(result.display.after).toMatchObject({
      currency: 'INR',
      fromUsd: 83.5,
      note: "1 USD = 83.50 INR, the organization's budget rate",
    });
    expect(state.checkpoints[0]?.snapshot.scenario).toEqual({
      location: 'USA',
      processGroup: 'Plastic Molding',
      productionLifeYears: 5,
    });
  });

  it('stays through an undo: the part is back where it was made, in the currency the person chose, at a rate taken for that factory', async () => {
    const { service, state } = world();
    await service.showIn('I1', 'INR', caller);
    const moved = await service.change(
      'I1',
      { reason: 'make it in India', scenario: { location: 'India' } },
      caller,
    );
    const undone = await service.restore(moved.checkpointId, caller);
    expect(state.item.scenarioOverrides).toMatchObject({
      location: 'USA',
      scenarioCurrency: 'INR',
      fxSnapshot: { factoryCurrency: 'USD', scenarioCurrency: 'INR', rate: 89.9 },
    });
    expect(undone.display.after).toMatchObject({ currency: 'INR', fromUsd: 89.9 });
  });

  it('is not moved by the undo of a change made before it was chosen', async () => {
    const { service, state } = world();
    const more = await service.change(
      'I1',
      { reason: 'more parts', scenario: { annualVolume: 50_000 } },
      caller,
    );
    await service.showIn('I1', 'INR', caller);
    await service.restore(more.checkpointId, caller);
    expect(state.item.annualVolume).toBe(10_000);
    expect(state.item.scenarioOverrides).toMatchObject({
      scenarioCurrency: 'INR',
      fxSnapshot: { factoryCurrency: 'USD', rate: 89.9 },
    });
  });

  it("asks for no rate where the person chose no currency, or the rate on file is the factory's", async () => {
    const { service, state, currency } = world();
    await service.change(
      'I1',
      { reason: 'make it in India', scenario: { location: 'India' } },
      caller,
    );
    expect(currency.settingsFor).not.toHaveBeenCalled();
    expect(state.applies[0]?.['scenarioPatch']).toEqual({});
    await service.showIn('I1', 'INR', caller);
    currency.settingsFor.mockClear();
    await service.change(
      'I1',
      { reason: 'more parts', scenario: { annualVolume: 50_000 } },
      caller,
    );
    expect(currency.settingsFor).not.toHaveBeenCalled();
  });

  it("needs no rate when the currency chosen is the new factory's own: rupees chosen, made in India, shown in rupees", async () => {
    const { service, state } = world();
    await service.showIn('I1', 'INR', caller);
    state.noRate = true;
    const result = await service.change(
      'I1',
      { reason: 'make it in India', scenario: { location: 'India' } },
      caller,
    );
    expect(result.warnings).toEqual([]);
    expect(result.display.after.currency).toBe('INR');
    expect(state.item.scenarioOverrides['location']).toBe('India');
  });

  it("says so when no rate can be taken for the new factory: the change is made, and the cost is shown in that factory's currency", async () => {
    const { service, state } = world();
    await service.showIn('I1', 'EUR', caller);
    state.noRate = true;
    const result = await service.change(
      'I1',
      { reason: 'make it in India', scenario: { location: 'India' } },
      caller,
    );
    expect(result.warnings).toEqual([
      "There is no exchange rate to EUR for India: the cost is shown in INR, the factory's own currency.",
    ]);
    expect(result.display.after.currency).toBe('INR');
    expect(state.item.scenarioOverrides['location']).toBe('India');
  });
});

import { ConflictException } from '@nestjs/common';

import { AUDIT_ACTIONS, type AuditAction } from '../../../common/audit/audit-actions';
import {
  drawingMaterial,
  ScenarioApplicationService,
} from '../../../modules/bom-items/services/scenario-application.service';

const READY = {
  cad: 'ready',
  drawing: 'not_required',
  casting: 'not_required',
  ready: true,
  missing: [],
};

const QUOTE = { location: 'USA', source: 'default', total: 130, partCost: 100 };

function build(
  over: {
    analysis?: object;
    files?: { file2dPath?: string; file3dPath?: string; fileStepPath?: string };
    begin?: { data?: unknown; error?: { message: string } };
    routeError?: Error;
    notes?: Array<{ notes: string | null }>;
    notesAfterRoute?: Array<{ notes: string | null }>;
    machine?: jest.Mock;
    pricedGrade?: string;
    noCostFeatures?: string[];
    children?: object[];
    materialOfParts?: boolean;
    materialNotCosted?: string;
    cam?: string;
    camError?: Error;
  } = {},
) {
  const calls: string[] = [];
  const patches: Array<Record<string, unknown>> = [];
  const bomItems = {
    update: jest.fn().mockImplementation(() => {
      calls.push('item.update');
      return Promise.resolve({});
    }),
    patchScenarioOverrides: jest
      .fn()
      .mockImplementation((_id: string, patch: Record<string, unknown>) => {
        calls.push('overrides');
        patches.push(patch);
        return Promise.resolve({});
      }),
    findOne: jest.fn().mockResolvedValue({
      id: 'i1',
      name: 'Frame',
      volume: 10,
      weight: 1,
      ...(over.files ?? {
        file3dPath: 'u/p/frame.step',
        fileStepPath: 'u/p/frame.step',
      }),
    }),
    findChildren: jest.fn().mockResolvedValue(over.children ?? []),
    getCostSummary: jest.fn().mockImplementation(() => {
      calls.push('cost-summary');
      return Promise.resolve({
        grossWeightKg: 1,
        materialGrade: over.pricedGrade ?? '',
        ...(over.materialOfParts ? { materialOfParts: true } : {}),
        ...(over.materialNotCosted ? { materialNotCosted: over.materialNotCosted } : {}),
      });
    }),
    setMachineOverride: over.machine ?? jest.fn().mockResolvedValue({}),
  };
  let routeRan = false;
  const chain = {
    select: () => chain,
    eq: () => chain,
    not: () => chain,
    in: () => chain,
    then: (r: (v: unknown) => void) =>
      r({
        data: (routeRan ? (over.notesAfterRoute ?? over.notes) : over.notes) ?? [],
        error: null,
      }),
  };
  const database = {
    getUserClient: () => ({
      rpc: jest.fn().mockImplementation(() => {
        calls.push('begin');
        return Promise.resolve(over.begin ?? { data: 3, error: null });
      }),
      from: () => chain,
    }),
  };
  const materials = {
    ensure: jest.fn().mockImplementation(() => {
      calls.push('material');
      return Promise.resolve({ action: 'replaced', recordId: 'r1', usage: null });
    }),
    retireOwnMaterial: jest.fn().mockImplementation(() => {
      calls.push('material.retire');
      return Promise.resolve(1);
    }),
  };
  const toolingCosts = {
    ensure: jest.fn().mockImplementation(() => {
      calls.push('tooling');
      return Promise.resolve({ action: 'replaced', items: ['Injection mold'] });
    }),
    retire: jest.fn().mockImplementation(() => {
      calls.push('tooling.retire');
      return Promise.resolve(['Forging dies (1 set)']);
    }),
  };
  const status = (over.analysis ?? READY) as { ready: boolean; missing: string[] };
  const routes = {
    requireAnalysis: jest.fn().mockImplementation(() => {
      calls.push('analysis');
      return status.ready
        ? Promise.resolve()
        : Promise.reject(
            new ConflictException({
              code: 'analysis_not_ready',
              missing: status.missing,
            }),
          );
    }),
    applyRoute: jest.fn().mockImplementation(() => {
      calls.push('route');
      routeRan = true;
      return over.routeError
        ? Promise.reject(over.routeError)
        : Promise.resolve({
            created: 5,
            operations: ['a'],
            routeLabel: 'Auto',
            routeId: 'im-standard-200t',
            ...(over.noCostFeatures ? { noCostFeatures: over.noCostFeatures } : {}),
          });
    }),
    applyCustomRoute: jest.fn().mockImplementation(() => {
      calls.push('custom-route');
      return Promise.resolve({
        created: 2,
        operations: ['x'],
        routeLabel: 'Custom',
        needsManualCycleTime: [],
      });
    }),
  };
  const audit = {
    recordBestEffort: jest.fn(
      async (event: { action: string; meta?: Record<string, unknown> }) => {
        const allowed: readonly string[] = AUDIT_ACTIONS[event.action as AuditAction];
        const dropped = Object.keys(event.meta ?? {}).filter(
          (key) => !allowed.includes(key),
        );
        if (dropped.length > 0)
          throw new Error(
            `${event.action} would lose ${dropped.join(', ')}: not in AUDIT_ACTIONS`,
          );
      },
    ),
  };
  const shownCosts = {
    refreshUpward: jest.fn().mockImplementation(() => {
      calls.push('shown-cost');
      return Promise.resolve();
    }),
  };
  const costTables = {
    forItem: jest.fn().mockImplementation(() => {
      calls.push('quote');
      return Promise.resolve({ quote: QUOTE });
    }),
  };
  const camStatuses = {
    forItem: jest.fn().mockResolvedValue({ cam: over.cam ?? 'not_required' }),
    costedFrom: jest.fn().mockResolvedValue('costed-from-now'),
  };
  const ncPrograms = {
    generate: jest.fn().mockImplementation(() => {
      calls.push('cam');
      return over.camError ? Promise.reject(over.camError) : Promise.resolve([]);
    }),
  };
  const svc = new ScenarioApplicationService(
    bomItems as never,
    bomItems as never,
    bomItems as never,
    database as never,
    materials as never,
    toolingCosts as never,
    routes as never,
    audit as never,
    shownCosts as never,
    costTables as never,
    camStatuses as never,
    ncPrograms as never,
  );
  return {
    svc,
    calls,
    patches,
    bomItems,
    materials,
    toolingCosts,
    routes,
    audit,
    shownCosts,
    costTables,
    ncPrograms,
  };
}
const input = (request: object) => ({
  bomItemId: 'i1',
  userId: 'u',
  organizationId: 'o',
  token: 't',
  request: { location: 'USA', route: { mode: 'auto' }, ...request } as never,
});
const stateWritten = (patches: Array<Record<string, unknown>>) =>
  patches.map((p) => p['appliedScenario']).filter(Boolean) as Array<
    Record<string, unknown>
  >;

describe('ScenarioApplicationService.keep: what was decided is kept with the part before it is analysed', () => {
  const kept = (request: object) => ({
    bomItemId: 'i1',
    userId: 'u',
    token: 't',
    request: { location: 'USA', ...request } as never,
  });

  it('writes the material, the quantity and the place to a part that is not analysed, and costs nothing', async () => {
    const { svc, calls, patches, bomItems } = build({
      analysis: { ready: false, missing: ['cad_features'] },
    });
    bomItems.findOne.mockResolvedValueOnce({ id: 'i1', name: 'Tray' }).mockResolvedValue({
      id: 'i1',
      name: 'Tray',
      materialGrade: 'Generic Aluminum, ANSI 6061',
      annualVolume: 500,
      scenarioOverrides: { location: 'USA', batchSize: 50, productionLifeYears: 5 },
    });
    const answer = await svc.keep(
      kept({
        materialGrade: ' Generic Aluminum, ANSI 6061 ',
        annualVolume: 500,
        batchSize: 50,
        productionLifeYears: 5,
        scenarioPatch: { costRegion: null },
      }),
    );

    expect(bomItems.update).toHaveBeenCalledWith(
      'i1',
      {
        annualVolume: 500,
        materialGrade: 'Generic Aluminum, ANSI 6061',
        materialSource: 'manual',
      },
      'u',
      't',
    );
    expect(patches).toEqual([
      { location: 'USA', batchSize: 50, productionLifeYears: 5, costRegion: null },
    ]);
    expect(calls).toEqual(['item.update', 'overrides']);
    expect(stateWritten(patches)).toEqual([]);
    expect(answer).toEqual({
      location: 'USA',
      materialGrade: 'Generic Aluminum, ANSI 6061',
      annualVolume: 500,
      batchSize: 50,
      productionLifeYears: 5,
    });
  });

  it('leaves the item as it is when the grade is the one it has and no quantity is named: only the place is written', async () => {
    const { svc, calls, patches, bomItems } = build();
    bomItems.findOne.mockResolvedValue({
      id: 'i1',
      name: 'Tray',
      materialGrade: 'ABS',
      annualVolume: 100,
      scenarioOverrides: { location: 'India' },
    });
    const answer = await svc.keep(kept({ location: 'India', materialGrade: 'ABS' }));
    expect(calls).toEqual(['overrides']);
    expect(patches).toEqual([{ location: 'India' }]);
    expect(answer).toMatchObject({
      location: 'India',
      materialGrade: 'ABS',
      annualVolume: 100,
      batchSize: null,
      productionLifeYears: null,
    });
  });

  it('never takes a material off the drawing: naming none keeps none (an apply decides that, and says so)', async () => {
    const { svc, bomItems } = build();
    bomItems.findOne.mockResolvedValue({
      id: 'i1',
      name: 'Tray',
      drawingIntelligence: { titleBlock: { material: 'EN8' } },
      scenarioOverrides: {},
    });
    const answer = await svc.keep(kept({}));
    expect(bomItems.update).not.toHaveBeenCalled();
    expect(answer.materialGrade).toBeNull();
  });

  it('refuses a patch of the applied scenario state, with nothing written', async () => {
    const { svc, calls } = build();
    await expect(
      svc.keep(kept({ scenarioPatch: { appliedScenario: { revision: 9 } } })),
    ).rejects.toThrow(/the apply owns it/);
    expect(calls).toEqual([]);
  });

  it('an apply writes the same fields the same way after it (one writer for both)', async () => {
    const { svc, patches, bomItems } = build();
    await svc.apply(input({ materialGrade: 'ABS', annualVolume: 500, batchSize: 50 }));
    expect(bomItems.update).toHaveBeenCalledWith(
      'i1',
      { annualVolume: 500, materialGrade: 'ABS', materialSource: 'manual' },
      'u',
      't',
    );
    expect(patches[0]).toEqual({ location: 'USA', batchSize: 50 });
  });
});

describe('ScenarioApplicationService: the applied cost against what it was worked out from', () => {
  it("keeps with the applied cost where the part's geometry came from: its own model, or its drawing alone", async () => {
    const modelled = build();
    await modelled.svc.apply(input({ materialGrade: 'ABS' }));
    expect(stateWritten(modelled.patches).at(-1)).toMatchObject({
      status: 'applied',
      geometry: { state: 'native', says: "The customer's own CAD model." },
    });

    const drawn = build({ files: { file2dPath: 'u/p/frame.pdf' } });
    await drawn.svc.apply(input({ materialGrade: 'ABS' }));
    expect(stateWritten(drawn.patches).at(-1)).toMatchObject({
      geometry: {
        state: 'drawing_only',
        says: 'No 3D model: read and costed from the drawing.',
      },
    });
    expect(drawn.audit.recordBestEffort.mock.calls.at(-1)?.[0].meta).toMatchObject({
      geometry: 'drawing_only',
    });
  });

  it('records on the applied scenario what the cost was worked out from (the analysis and CAM programs as they are after the apply)', async () => {
    const { svc, patches } = build();
    await svc.apply(input({ materialGrade: 'ABS' }));
    expect(stateWritten(patches).at(-1)).toMatchObject({
      status: 'applied',
      costedFrom: 'costed-from-now',
    });
  });

  it('reapply applies the saved scenario again as it stands: its place, the route kept, against the revision read', async () => {
    const { svc, bomItems, routes, audit } = build();
    bomItems.findOne.mockResolvedValue({
      id: 'i1',
      name: 'Frame',
      materialGrade: 'ABS',
      scenarioOverrides: {
        location: 'India',
        appliedScenario: { revision: 3, status: 'applied' },
      },
    });
    const r = await svc.reapply({
      bomItemId: 'i1',
      userId: 'u',
      organizationId: 'o',
      token: 't',
    });
    expect(r.scenario).toMatchObject({ revision: 4, status: 'applied' });
    expect(bomItems.patchScenarioOverrides.mock.calls[0][1]).toEqual({
      location: 'India',
    });
    expect(routes.applyRoute.mock.calls[0][1]).toMatchObject({ location: 'India' });
    expect(audit.recordBestEffort.mock.calls[0][0].meta).toMatchObject({
      trigger: 'analysis',
    });
  });

  it("reapply applies the route recommended for the part's new family when the analysis has just changed it, not the route kept for the old one", async () => {
    const { svc, bomItems, routes } = build();
    bomItems.findOne.mockResolvedValue({
      id: 'i1',
      name: 'Tray',
      materialGrade: 'ABS',
      scenarioOverrides: {
        location: 'India',
        appliedScenario: { revision: 1, status: 'applied' },
      },
    });
    await svc.reapply({
      bomItemId: 'i1',
      userId: 'u',
      organizationId: 'o',
      token: 't',
      familyChanged: true,
    });
    expect(routes.applyRoute.mock.calls[0][1]).toMatchObject({
      routeId: 'auto',
      location: 'India',
    });
    expect(routes.applyRoute.mock.calls[0][4]).toBeUndefined();
  });

  it('reapply refuses a part with no place it is made in: it has no saved cost to work out again', async () => {
    const { svc, bomItems, calls } = build();
    bomItems.findOne.mockResolvedValue({
      id: 'i1',
      name: 'Frame',
      scenarioOverrides: { appliedScenario: { revision: 3 } },
    });
    await expect(
      svc.reapply({ bomItemId: 'i1', userId: 'u', organizationId: 'o', token: 't' }),
    ).rejects.toThrow(/no place it is made in/);
    expect(calls).toEqual([]);
  });
});

describe('ScenarioApplicationService.apply', () => {
  it('runs the steps in order: the analysis check, begin, fields, material, route, tooling, then the applied state', async () => {
    const { svc, calls } = build();
    await svc.apply(input({ materialGrade: 'ABS', annualVolume: 5000 }));
    expect(calls).toEqual([
      'analysis',
      'begin',
      'item.update',
      'overrides',
      'cost-summary',
      'material',
      'route',
      'cost-summary',
      'tooling',
      'overrides',
      'shown-cost',
      'quote',
    ]);
  });

  it('makes the cost the BOM shows current once everything is written: the part, then the assemblies above it, as the caller', async () => {
    const { svc, shownCosts } = build();
    await svc.apply(input({ materialGrade: 'ABS' }));
    expect(shownCosts.refreshUpward).toHaveBeenCalledTimes(1);
    expect(shownCosts.refreshUpward).toHaveBeenCalledWith('i1', 'u', 't', 'o');
  });

  it("returns the ex-works quote of what was applied: the stored cost at the quote rates of the scenario's factory", async () => {
    const { svc, costTables } = build();
    const result = await svc.apply(input({ materialGrade: 'ABS' }));
    expect(costTables.forItem).toHaveBeenCalledWith('i1', 't');
    expect(result.quote).toEqual(QUOTE);
    expect(result.warnings).toEqual([]);
  });

  it('a factory with no quote rates on file applies as before, with no quote and a warning that names the factory', async () => {
    const { svc, costTables } = build();
    costTables.forItem.mockResolvedValue({ quote: null });
    const result = await svc.apply(input({ materialGrade: 'ABS' }));
    expect(result.scenario.status).toBe('applied');
    expect(result.quote).toBeNull();
    expect(result.warnings).toEqual([
      'No ex-works quote: there are no quote rates on file for USA.',
    ]);
  });

  it('still applies when the quote cannot be read, and says so', async () => {
    const { svc, costTables, patches } = build();
    costTables.forItem.mockRejectedValue(new Error('quote rates unavailable'));
    const result = await svc.apply(input({ materialGrade: 'ABS' }));
    expect(result.quote).toBeNull();
    expect(
      result.warnings.some((warning) => warning.includes('quote rates unavailable')),
    ).toBe(true);
    expect(stateWritten(patches).at(-1)).toMatchObject({ status: 'applied' });
  });

  it('still applies when that refresh fails, and says so: the costs stand in the records', async () => {
    const { svc, shownCosts, patches } = build();
    shownCosts.refreshUpward.mockRejectedValue(new Error('rates unavailable'));
    const result = await svc.apply(input({ materialGrade: 'ABS' }));
    expect(result.scenario.status).toBe('applied');
    expect(result.warnings.some((warning) => warning.includes('rates unavailable'))).toBe(
      true,
    );
    expect(stateWritten(patches).at(-1)).toMatchObject({ status: 'applied' });
  });

  it('returns the canonical result: revision + 1, the material and the route', async () => {
    const { svc } = build();
    const r = await svc.apply(input({ materialGrade: 'ABS' }));
    expect(r.scenario).toMatchObject({ revision: 4, status: 'applied' });
    expect(r.material).toEqual({ grade: 'ABS', action: 'replaced', recordId: 'r1' });
    expect(r.route).toMatchObject({
      mode: 'auto',
      routeId: 'im-standard-200t',
      created: 5,
    });
    expect(r.tooling).toEqual({ action: 'replaced', items: ['Injection mold'] });
  });

  it("a grade that is not a material of the part's process: the record holds the material the summary priced, and the result says so", async () => {
    const { svc, materials } = build({ pricedGrade: 'Aluminum, ANSI 6061' });
    const r = await svc.apply(input({ materialGrade: 'Generic PETG Copol' }));
    expect(materials.ensure).toHaveBeenCalledWith(
      expect.objectContaining({ grade: 'Aluminum, ANSI 6061' }),
    );
    expect(r.material).toEqual({
      grade: 'Aluminum, ANSI 6061',
      action: 'replaced',
      recordId: 'r1',
    });
    expect(r.warnings).toContain(
      '"Generic PETG Copol" is priced as "Aluminum, ANSI 6061", a material of the part\'s process (the cost summary says why).',
    );
  });

  it("writes the material for the grade the part is costed as when the request names none: another factory, quantity or route moves the engine's material too", async () => {
    const { svc, materials, bomItems } = build();
    bomItems.findOne.mockResolvedValue({
      id: 'i1',
      name: 'Frame',
      volume: 10,
      weight: 1,
      materialGrade: ' ABS ',
    });
    const r = await svc.apply(input({}));
    expect(materials.ensure).toHaveBeenCalledWith(
      expect.objectContaining({ grade: 'ABS', location: 'USA' }),
    );
    expect(r.material).toMatchObject({ grade: 'ABS', action: 'replaced' });
    expect(bomItems.update).not.toHaveBeenCalled();
    const none = build();
    expect((await none.svc.apply(input({}))).material).toBeNull();
    expect(none.materials.ensure).not.toHaveBeenCalled();
  });

  it('an assembly or a weldment with parts under it keeps no material record of its own: an earlier one is retired, with or without a grade', async () => {
    {
      const withGrade = build({
        children: [{ id: 'a' }, { id: 'b' }],
        materialOfParts: true,
      });
      const r = await withGrade.svc.apply(
        input({ materialGrade: 'Steel, Cold Worked, AISI 1020' }),
      );
      expect(withGrade.materials.ensure).not.toHaveBeenCalled();
      expect(withGrade.materials.retireOwnMaterial).toHaveBeenCalledWith('i1', 'u', 't');
      expect(r.material).toBeNull();
      expect(r.warnings).toContain(
        "Frame's material is its parts' (each part's is in the BOM roll-up): its own material record was retired.",
      );
      const noGrade = build({ children: [{ id: 'a' }], materialOfParts: true });
      await noGrade.svc.apply(input({}));
      expect(noGrade.materials.retireOwnMaterial).toHaveBeenCalled();
    }
  });

  it('one with no parts under it is its own one component and keeps its own; a part of another process with parts under it is priced as before', async () => {
    const alone = build();
    expect(
      (await alone.svc.apply(input({ materialGrade: 'ABS' }))).material,
    ).toMatchObject({ grade: 'ABS', action: 'replaced' });
    expect(alone.materials.retireOwnMaterial).not.toHaveBeenCalled();
    const machined = build({ children: [{ id: 'a' }] });
    expect(
      (await machined.svc.apply(input({ materialGrade: 'ABS' }))).material,
    ).toMatchObject({ grade: 'ABS', action: 'replaced' });
    const bare = build();
    await bare.svc.apply(input({}));
    expect(bare.bomItems.getCostSummary).toHaveBeenCalledTimes(1);
  });

  it('a part whose material cannot be costed (not one sheet) keeps no material record: an earlier priced one is retired, and the apply says why', async () => {
    const why =
      'Sheet Metal cannot be costed: the part is not cut and bent from one sheet';
    const { svc, materials } = build({ materialNotCosted: why });
    const r = await svc.apply(input({ materialGrade: 'AA6061' }));
    expect(materials.ensure).not.toHaveBeenCalled();
    expect(materials.retireOwnMaterial).toHaveBeenCalledWith('i1', 'u', 't');
    expect(r.material).toBeNull();
    expect(r.scenario).toMatchObject({ status: 'applied' });
    expect(r.warnings).toContain(
      `Frame's material is not costed (${why}): its earlier material record was retired.`,
    );
  });

  it('what the route could not cost is applied as No Cost Features, each said in the warnings (Apply never fails)', async () => {
    const { svc } = build({
      noCostFeatures: ['Insert Pick and Place: the part has no inserts'],
    });
    const r = await svc.apply(input({ materialGrade: 'ABS' }));
    expect(r.scenario).toMatchObject({ status: 'applied' });
    expect(r.warnings).toContain(
      'No Cost Feature (not costed, $0): Insert Pick and Place: the part has no inserts',
    );
  });

  it('writes every scenario key in one merge, and the grade as a manual pick', async () => {
    const { svc, patches, bomItems } = build();
    await svc.apply(
      input({
        materialGrade: ' ABS ',
        batchSize: 500,
        productionLifeYears: 4,
        scenarioPatch: { processRouting: 'auto' },
      }),
    );
    expect(patches[0]).toEqual({
      location: 'USA',
      batchSize: 500,
      productionLifeYears: 4,
      processRouting: 'auto',
    });
    expect(bomItems.update).toHaveBeenCalledWith(
      'i1',
      { materialGrade: 'ABS', materialSource: 'manual' },
      'u',
      't',
    );
  });

  it('the grade the part is already costed as keeps its source: Apply does not turn a drawing-read grade into a manual pick', async () => {
    const { svc, bomItems } = build();
    bomItems.findOne.mockResolvedValue({
      id: 'i1',
      volume: 10,
      weight: 1,
      materialGrade: 'ABS',
      materialSource: 'drawing',
    });
    await svc.apply({
      bomItemId: 'i1',
      userId: 'u',
      organizationId: 'o',
      token: 't',
      request: {
        location: 'USA',
        materialGrade: 'ABS',
        route: { mode: 'auto' },
      } as never,
    });
    expect(bomItems.update).not.toHaveBeenCalled();
  });

  it('a part with no material whose drawing names one is costed in it, from the drawing, and the outcome says so', async () => {
    const { svc, bomItems, materials } = build();
    bomItems.findOne.mockResolvedValue({
      id: 'i1',
      name: 'Clip',
      volume: 10,
      weight: 1,
      drawingIntelligence: { material: 'Ti 6Al 4V', material_confidence: 0.85 },
    });
    const r = await svc.apply(input({}));
    expect(bomItems.update).toHaveBeenCalledWith(
      'i1',
      { materialGrade: 'Ti 6Al 4V', materialSource: 'drawing' },
      'u',
      't',
    );
    expect(materials.ensure).toHaveBeenCalledWith(
      expect.objectContaining({ grade: 'Ti 6Al 4V' }),
    );
    expect(r.warnings).toContain(
      "No material was set: costed in Ti 6Al 4V, the material on the part's drawing (its title block).",
    );
  });

  it("a grade picked on Apply, or the part's own, wins over the drawing's; a drawing that names none changes nothing", async () => {
    const picked = build();
    picked.bomItems.findOne.mockResolvedValue({
      id: 'i1',
      volume: 10,
      weight: 1,
      drawingIntelligence: { material: 'Ti 6Al 4V' },
    });
    await picked.svc.apply(input({ materialGrade: 'ABS' }));
    expect(picked.bomItems.update).toHaveBeenCalledWith(
      'i1',
      { materialGrade: 'ABS', materialSource: 'manual' },
      'u',
      't',
    );
    const own = build();
    own.bomItems.findOne.mockResolvedValue({
      id: 'i1',
      volume: 10,
      weight: 1,
      materialGrade: 'ABS',
      drawingIntelligence: { material: 'Ti 6Al 4V' },
    });
    await own.svc.apply(input({}));
    expect(own.bomItems.update).not.toHaveBeenCalled();
    const none = build();
    none.bomItems.findOne.mockResolvedValue({
      id: 'i1',
      volume: 10,
      weight: 1,
      drawingIntelligence: { material: 'Not specified' },
    });
    await none.svc.apply(input({}));
    expect(none.bomItems.update).not.toHaveBeenCalled();
  });

  it("the drawing's material counts only when it names one with the reader's confidence", () => {
    expect(drawingMaterial({ material: ' AA6061 ', material_confidence: 0.85 })).toBe(
      'AA6061',
    );
    expect(drawingMaterial({ material: 'SS416' })).toBe('SS416');
    for (const said of [
      '',
      'Unknown',
      'Not specified',
      'None',
      'N/A',
      'REFER NOTES',
      'Refer note',
      'see notes',
      '--',
    ])
      expect(drawingMaterial({ material: said })).toBeNull();
    expect(drawingMaterial({ material: 'AA6061', material_confidence: 0.3 })).toBeNull();
    expect(drawingMaterial(null)).toBeNull();
  });

  it('batchSize null clears the override; omitted leaves it', async () => {
    const a = build();
    await a.svc.apply(input({ batchSize: null }));
    expect(a.patches[0]).toMatchObject({ batchSize: null });
    const b = build();
    await b.svc.apply(input({}));
    expect(b.patches[0]).not.toHaveProperty('batchSize');
  });

  it('refuses a part that is not analysed, without running the analysis: nothing is written and no state moves (it starts by itself)', async () => {
    const { svc, calls, patches } = build({
      analysis: { ...READY, cad: 'none', ready: false, missing: ['cad_features'] },
    });
    await expect(svc.apply(input({}))).rejects.toMatchObject({
      response: { code: 'analysis_not_ready' },
    });
    expect(calls).toEqual(['analysis']);
    expect(patches).toEqual([]);
  });

  it('turns the database refusals into 409s the caller can act on', async () => {
    const stale = build({
      begin: {
        error: {
          message: 'scenario_revision_conflict: the scenario is at revision 5, not 3',
        },
      },
    });
    await expect(stale.svc.apply(input({ expectedRevision: 3 }))).rejects.toMatchObject({
      response: {
        code: 'scenario_revision_conflict',
        message: 'the scenario is at revision 5, not 3',
      },
    });
    const busy = build({
      begin: {
        error: {
          message:
            'scenario_apply_in_progress: another apply of this scenario started at 12:00',
        },
      },
    });
    await expect(busy.svc.apply(input({}))).rejects.toBeInstanceOf(ConflictException);
    expect(stale.calls).toEqual(['analysis', 'begin']);
  });

  it('records a failed route on the item, keeps the revision, and rethrows: the page can no longer show "applied" over a refused route', async () => {
    const { svc, patches } = build({
      routeError: new Error('No route is both feasible and fully costed for this part'),
    });
    await expect(svc.apply(input({}))).rejects.toThrow('No route is both feasible');
    const states = stateWritten(patches);
    expect(states[states.length - 1]).toMatchObject({
      status: 'failed',
      revision: 3,
      error: 'No route is both feasible and fully costed for this part',
    });
    expect(states.some((s) => s['status'] === 'applied')).toBe(false);
  });

  it("a refused route that took the earlier route of another process with it takes that route's tooling too (Carriage Mount: forging dies)", async () => {
    const { svc, calls, toolingCosts } = build({
      routeError: new Error("The part's process has no route to apply."),
      notes: [{ notes: 'auto_fill_from_route:forging-closed_die_hammer' }],
      notesAfterRoute: [],
    });
    await expect(svc.apply(input({}))).rejects.toThrow(
      "The part's process has no route to apply.",
    );
    expect(toolingCosts.retire).toHaveBeenCalledWith({
      bomItemId: 'i1',
      userId: 'u',
      token: 't',
    });
    expect(calls).toContain('tooling.retire');
  });

  it('a refused route that leaves the applied route in place leaves its tooling', async () => {
    const kept = build({
      routeError: new Error('refused'),
      notes: [{ notes: 'auto_fill_from_route:im-standard-200t' }],
    });
    await expect(kept.svc.apply(input({}))).rejects.toThrow();
    const never = build({ routeError: new Error('refused') });
    await expect(never.svc.apply(input({}))).rejects.toThrow();
    expect(kept.toolingCosts.retire).not.toHaveBeenCalled();
    expect(never.toolingCosts.retire).not.toHaveBeenCalled();
  });

  it("says which route the part's operations were written from, and whether a person built it by hand", async () => {
    expect(
      await build({
        notes: [
          { notes: 'x' },
          { notes: 'auto_fill_from_route:im-large-500t' },
          { notes: 'auto_fill_from_route:im-large-500t' },
        ],
      }).svc.appliedRoute('i1', 't'),
    ).toEqual({ routeId: 'im-large-500t', custom: false });
    expect(
      await build({
        notes: [{ notes: 'auto_fill_from_custom_route:i1' }, { notes: null }],
      }).svc.appliedRoute('i1', 't'),
    ).toEqual({ routeId: null, custom: true });
    expect(await build({ notes: [] }).svc.appliedRoute('i1', 't')).toEqual({
      routeId: null,
      custom: false,
    });
  });

  it('applying again after a failure converges: the second apply succeeds from the same revision', async () => {
    const first = build({ routeError: new Error('refused') });
    await expect(first.svc.apply(input({}))).rejects.toThrow();
    const second = build();
    expect((await second.svc.apply(input({}))).scenario.revision).toBe(4);
  });

  it('applies a chosen route, a Workflow Builder route, and keeps the one already applied (the recommendation when there is none)', async () => {
    const chosen = build();
    await chosen.svc.apply(input({ route: { mode: 'route', routeId: 'im-small-50t' } }));
    expect(chosen.routes.applyRoute).toHaveBeenCalledWith(
      'i1',
      { routeId: 'im-small-50t', location: 'USA' },
      expect.anything(),
      't',
    );

    const custom = build();
    const r = await custom.svc.apply(
      input({
        route: {
          mode: 'custom',
          baseCuttingRouteId: 'fiber-laser',
          steps: [{ process: 'Deburring' }],
        },
      }),
    );
    expect(custom.calls).toContain('custom-route');
    expect(r.route).toMatchObject({ mode: 'custom', routeLabel: 'Custom', created: 2 });

    const keep = build({
      notes: [{ notes: 'x' }, { notes: 'auto_fill_from_route:im-large-500t' }],
    });
    await keep.svc.apply(input({ route: { mode: 'keep' } }));
    expect(keep.routes.applyRoute).toHaveBeenCalledWith(
      'i1',
      { routeId: 'im-large-500t', location: 'USA' },
      expect.anything(),
      't',
      { fallbackToRecommended: true },
    );

    const none = build();
    const k = await none.svc.apply(input({ route: { mode: 'keep' } }));
    expect(none.routes.applyRoute).toHaveBeenCalledWith(
      'i1',
      { routeId: 'auto', location: 'USA' },
      expect.anything(),
      't',
    );
    expect(k.warnings.join(' ')).toMatch(/No route was applied yet/);
  });

  it('says so when the kept route was replaced because the part has changed process', async () => {
    const moved = build({ notes: [{ notes: 'auto_fill_from_route:sm-laser' }] });
    moved.routes.applyRoute.mockResolvedValueOnce({
      created: 14,
      operations: ['Melting'],
      routeLabel: 'Sand casting',
      routeId: 'sand-casting',
      replacedRouteId: 'sm-laser',
    });
    const r = await moved.svc.apply(input({ route: { mode: 'keep' } }));
    expect(r.route).toMatchObject({ routeId: 'sand-casting', created: 14 });
    expect(r.warnings.join(' ')).toMatch(
      /sm-laser is not a route for this part any more.*Sand casting/,
    );
  });

  it('a machine that cannot be saved is reported and does not undo the route', async () => {
    const machine = jest
      .fn()
      .mockRejectedValueOnce(new Error('no such machine'))
      .mockResolvedValueOnce({});
    const { svc } = build({ machine });
    const r = await svc.apply(
      input({
        machineOverrides: [
          { processKey: 'laser', mhrRecordId: 'm1' },
          { processKey: 'bend', mhrRecordId: null },
        ],
      }),
    );
    expect(r.machineOverrides).toEqual({
      saved: 1,
      failed: [{ processKey: 'laser', message: 'no such machine' }],
    });
    expect(r.scenario.status).toBe('applied');
  });

  it('refuses a patch that tries to set the state it owns', async () => {
    const { svc, calls } = build();
    await expect(
      svc.apply(input({ scenarioPatch: { appliedScenario: { revision: 99 } } })),
    ).rejects.toThrow(/owns it/);
    expect(calls).toEqual([]);
  });

  it('refuses to run without an organization context: a record written without one is invisible to its own organization', async () => {
    const { svc, calls } = build();
    await expect(svc.apply({ ...input({}), organizationId: '' })).rejects.toThrow(
      /No organization context/,
    );
    expect(calls).toEqual([]);
  });

  it('audits an applied scenario', async () => {
    const { svc, audit } = build();
    await svc.apply(input({ materialGrade: 'ABS' }));
    expect(audit.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'scenario_application.applied',
        meta: {
          revision: 4,
          route: 'im-standard-200t',
          material: 'ABS',
          trigger: 'person',
          geometry: 'native',
        },
      }),
    );
  });

  describe("a machined part's CAM programs (user decisions 2026-12-09: cutting timed from CAM only)", () => {
    it("are generated again before anything is costed when they are stale (another material's cutting data, another model)", async () => {
      const { svc, calls, ncPrograms } = build({ cam: 'stale' });
      await svc.apply(input({ materialGrade: 'AISI 1045' }));
      expect(ncPrograms.generate).toHaveBeenCalledWith({
        id: 'i1',
        userId: 'u',
        organizationId: 'o',
        token: 't',
      });
      expect(calls.indexOf('cam')).toBeGreaterThan(calls.indexOf('overrides'));
      expect(calls.indexOf('cam')).toBeLessThan(calls.indexOf('cost-summary'));
    });

    it('are left alone when current, or for a part CAM does not time', async () => {
      for (const cam of ['ready', 'not_required']) {
        const { svc, ncPrograms } = build({ cam });
        await svc.apply(input({ materialGrade: 'ABS' }));
        expect(ncPrograms.generate).not.toHaveBeenCalled();
      }
    });

    it('that cannot be generated never stop the Apply: the outcome says the cutting is not costed', async () => {
      const { svc } = build({
        cam: 'none',
        camError: new Error('the CAD engine is not reachable'),
      });
      const result = await svc.apply(input({ materialGrade: 'ABS' }));
      expect(result.warnings).toContain(
        'Its CAM programs could not be generated (the CAD engine is not reachable): its cutting is not costed.',
      );
    });
  });
});

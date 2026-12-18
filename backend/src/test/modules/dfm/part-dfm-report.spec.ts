import { join } from 'path';
import type { PartDfm } from '../../../modules/cost-studio/part-dfm';
import { resolveOperationLinks } from '../../../modules/bom-items/costing/shared/tolerance/machining-need';
import {
  resolveCapabilityTable,
  resolveIsoTable,
} from '../../../modules/bom-items/costing/shared/tolerance/process-capability';
import { DfmService } from '../../../modules/dfm/dfm.service';
import { INTERFERENCE_DETAIL, modelDfm } from '../../../modules/dfm/model-dfm';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { readCsv } = require('../../../../migrations/scripts/lib/memory-machine-seed.js');
const MEM = join(__dirname, '../../../../../memory');
const REFERENCE = {
  capability: resolveCapabilityTable(
    readCsv(join(MEM, 'machining/lookup/tblGtolProcessCapabilities.csv')).rows,
  ),
  iso: resolveIsoTable(
    readCsv(join(MEM, 'Standards/lookup/iso286_standard_tolerances.csv')).rows,
  ),
  links: resolveOperationLinks(
    readCsv(join(MEM, 'machining/lookup/operation_capability_process.csv')).rows,
  ),
};
const MACHINING_REF = {
  sizeRanges: [
    {
      OperationName: 'Standard Drilling',
      Comment: 'Ratio of L/D',
      LowerBound: -1,
      UpperBound: 3,
    },
    {
      OperationName: 'Gun Drilling',
      Comment: 'Ratio of L/D',
      LowerBound: 10,
      UpperBound: -1,
    },
  ],
  variables: {},
  drillSizesMm: null,
  setupRule: null,
  minWall: null,
};

const MODEL: PartDfm = {
  engine: 'machining',
  judged: true,
  passed: 2,
  notJudged: [],
  notes: [],
  issues: [
    {
      id: 'd1',
      rule: 'ThinWall',
      severity: 'critical',
      issue: '1 of 6 features have a thin wall behind them: lowest 0.4 mm',
      limit: 'below 0.5 mm',
      advice: 'Thicken the wall.',
      places: [[12, 13]],
    },
    {
      id: 'd2',
      rule: 'HoleDepthToDiameter',
      severity: 'minor',
      issue: '1 of 4 holes are deeper than standard drilling reaches: highest 4 : 1',
      limit: 'above 3 : 1',
      advice: 'Shorten the hole.',
      places: [[3]],
    },
  ],
  outcomes: [
    {
      rule: 'ThinWall',
      name: 'Wall thickness behind features',
      status: 'failed',
      detail: 'lowest 0.4 mm over 6 measured',
    },
    {
      rule: 'HoleDepthToDiameter',
      name: 'Hole depth to diameter',
      status: 'failed',
      detail: 'highest 4 : 1 over 4 measured',
    },
    {
      rule: 'ToolAccess',
      name: 'Tool access and number of setups',
      status: 'passed',
      detail: '2 perpendicular, 0 oblique setups',
    },
  ],
};

describe("3D DFM: the part engine's result in the report's shape", () => {
  it('every finding stands on the solid: verified, with its faces', () => {
    const { findings } = modelDfm(MODEL);
    expect(findings[0]).toMatchObject({
      check: 'ThinWall',
      path: '3d',
      severity: 'critical',
      confidence: 'verified',
      faces: [12, 13],
    });
    expect(findings[0]!.evidence).toEqual([
      {
        source: 'cad_geometry',
        ref: '1 place on the 3D model',
        says: findings[0]!.title,
        knowledge: 'verified',
      },
    ]);
  });

  it('reports each geometry check from the engine when it has one, says so when it has none, and never judges interference on one part', () => {
    const status = Object.fromEntries(
      modelDfm(MODEL).checks.map((c) => [c.check, [c.status, c.detail]]),
    );
    expect(status['ThinWall']![0]).toBe('failed');
    expect(status['ToolAccess']![0]).toBe('passed');
    expect(status['Undercut']).toEqual([
      'not_evaluated',
      'The machining rules have no undercuts check.',
    ]);
    expect(status['Interference']).toEqual(['not_evaluated', INTERFERENCE_DETAIL]);
    expect(status['HoleDepthToDiameter']![0]).toBe('failed');
  });

  it("a part the engine could not judge has every geometry check not evaluated, with the engine's reason", () => {
    const r = modelDfm({
      ...MODEL,
      judged: false,
      issues: [],
      outcomes: [],
      notes: ['The part has no forging analysis.'],
    });
    expect(r.findings).toEqual([]);
    expect(
      r.checks
        .filter((c) => c.check !== 'Interference')
        .every(
          (c) =>
            c.status === 'not_evaluated' &&
            c.detail === 'The part has no forging analysis.',
        ),
    ).toBe(true);
  });
});

describe("a part's report from its drawing and its model", () => {
  const VIEW = {
    source: 'part',
    reader: '6',
    machining: null,
    notes: [],
    finish: null,
    readAt: null,
    unsure: [],
    questions: [],
    features: [],
    material: 'AL 6061-T6',
    generalTolerance: 'ISO 2768-mK',
    shape: { kind: 'block', lengthMm: 80, widthMm: 60, heightMm: 20 },
    holes: [{ diameterMm: 4, depthMm: 16, count: 4, thread: null, face: 'top' }],
    tolerances: [
      {
        kind: 'size',
        stated: '4X Ø4 H7',
        characteristic: null,
        nominalMm: 4,
        diameter: true,
        bandMm: null,
        fit: 'H7',
        count: 4,
        unsure: false,
      },
    ],
  };
  const CLASH = {
    findings: [
      {
        check: 'Interference',
        path: '3d' as const,
        severity: 'major' as const,
        title: 'Bolt and Plate share volume: 12 mm³',
        limit: null,
        reference: 'engine',
        recommendation: 'r',
        confidence: 'verified' as const,
        evidence: [],
        faces: [],
      },
    ],
    check: {
      check: 'Interference',
      name: 'Geometric interference',
      path: '3d' as const,
      status: 'failed' as const,
      detail: '1 interference',
    },
  };
  const interference = { check: jest.fn(async () => CLASH) };
  const NO_PMI = {
    detection: { detected: [], general: null, conflicts: [] },
    instances: [],
  };
  const service = (
    item: Record<string, unknown>,
    view: unknown,
    model: PartDfm | null,
    tolerances: unknown = NO_PMI,
  ) =>
    new DfmService(
      { get: async () => ({ reference: REFERENCE, missing: [] }) } as never,
      { reference: async () => MACHINING_REF } as never,
      {
        matchStated: async () => ({ found: 'in_process', reason: 'held', options: [] }),
      } as never,
      { findOne: async () => item } as never,
      { drawingReadingView: async () => view, get: async () => tolerances } as never,
      { forPart: async () => model } as never,
      interference as never,
    );
  const caller = { userId: 'u', token: 't' };

  it("keeps both paths; where the model measured a check the drawing also ran, the model's result stands", async () => {
    const { report, model } = await service(
      {
        fileStepPath: 'p/part.step',
        featureGraph: { feature_graph_v2: {} },
        scenarioOverrides: { processGroup: 'Stock Machining' },
      },
      VIEW,
      MODEL,
    ).partReport('I1', caller);
    expect(model).toBe(MODEL);
    expect(report.inputs).toEqual({ drawing: true, model: true });
    expect(report.process).toBe('Stock Machining');
    expect(report.findings.find((f) => f.check === 'ToleranceCapability')?.path).toBe(
      '2d',
    );
    expect(
      report.findings.filter((f) => f.check === 'HoleDepthToDiameter').map((f) => f.path),
    ).toEqual(['3d']);
    expect(report.checks.some((c) => c.status === 'unavailable')).toBe(false);
  });

  it("a drawing-only part: the 2D path alone, the solid's checks unavailable", async () => {
    const { report, model } = await service(
      {
        featureGraph: { classification: { family: 'milled', source: 'drawing' } },
        familyClassification: 'milled',
      },
      VIEW,
      MODEL,
    ).partReport('I1', caller);
    expect(model).toBeNull();
    expect(report.process).toBe('Stock Machining');
    expect(report.inputs).toEqual({ drawing: true, model: false });
    expect(
      report.checks.filter((c) => c.status === 'unavailable').map((c) => c.check),
    ).toEqual(
      expect.arrayContaining(['ThinWall', 'ToolAccess', 'Undercut', 'Interference']),
    );
  });

  it('a model-only part: the 3D path alone', async () => {
    const { report } = await service(
      {
        fileStepPath: 'p/part.step',
        featureGraph: { feature_graph_v2: {} },
        scenarioOverrides: { processGroup: 'Stock Machining' },
      },
      null,
      MODEL,
    ).partReport('I1', caller);
    expect(report.inputs).toEqual({ drawing: false, model: true });
    expect(
      report.findings.every((f) => f.path === '3d' && f.confidence === 'verified'),
    ).toBe(true);
  });

  it('a model with no PMI says its tolerances were not judged, and why', async () => {
    const { report } = await service(
      {
        fileStepPath: 'p/part.step',
        featureGraph: { feature_graph_v2: {} },
        scenarioOverrides: { processGroup: 'Stock Machining' },
      },
      null,
      MODEL,
    ).partReport('I1', caller);
    expect(
      report.checks.find((c) => c.check === 'ToleranceCapability' && c.path === '3d'),
    ).toMatchObject({
      status: 'not_evaluated',
      detail: 'The 3D model carries no PMI tolerances.',
    });
  });

  it('a model whose PMI cannot be read: the 3D tolerance check says so, the rest of the report stands', async () => {
    const broken = new DfmService(
      { get: async () => ({ reference: REFERENCE, missing: [] }) } as never,
      { reference: async () => MACHINING_REF } as never,
      {
        matchStated: async () => ({ found: 'in_process', reason: 'held', options: [] }),
      } as never,
      {
        findOne: async () => ({
          fileStepPath: 'p/part.step',
          featureGraph: { feature_graph_v2: {} },
        }),
      } as never,
      {
        drawingReadingView: async () => null,
        get: async () => {
          throw new Error('db down');
        },
      } as never,
      { forPart: async () => MODEL } as never,
      interference as never,
    );
    const { report } = await broken.partReport('I1', caller);
    expect(report.checks.find((c) => c.check === 'ToleranceCapability')).toMatchObject({
      path: '3d',
      status: 'not_evaluated',
      detail: "The model's PMI could not be read.",
    });
    expect(report.findings.some((f) => f.check === 'ThinWall')).toBe(true);
  });

  it("capability tables that cannot be read: the checks say so, and the database's own words stay out of the report", async () => {
    const failing = new DfmService(
      {
        get: async () => {
          throw new Error('relation "machining_reference_data" does not exist');
        },
      } as never,
      { reference: async () => MACHINING_REF } as never,
      {
        matchStated: async () => ({ found: 'in_process', reason: 'held', options: [] }),
      } as never,
      {
        findOne: async () => ({
          fileStepPath: 'p/part.step',
          featureGraph: { feature_graph_v2: {} },
          scenarioOverrides: { processGroup: 'Stock Machining' },
        }),
      } as never,
      { drawingReadingView: async () => VIEW, get: async () => NO_PMI } as never,
      { forPart: async () => MODEL } as never,
      interference as never,
    );
    const { report } = await failing.partReport('I1', caller);
    expect(
      report.checks.find((c) => c.check === 'ToleranceCapability' && c.path === '2d'),
    ).toMatchObject({
      status: 'not_evaluated',
      detail: expect.stringContaining('could not be read just now'),
    });
    expect(JSON.stringify(report)).not.toMatch(/relation|does not exist/);
  });

  it("an assembly is checked for interference between its placed parts: the measured check stands, and its findings are the solids'", async () => {
    interference.check.mockClear();
    const { report } = await service(
      { itemType: 'assembly', bomId: 'B1', featureGraph: null },
      null,
      null,
    ).partReport('A1', caller);
    expect(interference.check).toHaveBeenCalledWith('A1', 'B1', 't');
    expect(report.checks.filter((c) => c.check === 'Interference')).toEqual([
      CLASH.check,
    ]);
    expect(report.findings.map((f) => [f.check, f.confidence])).toEqual([
      ['Interference', 'verified'],
    ]);
    expect(report.inputs).toEqual({ drawing: false, model: true });
    expect(report.checks.some((c) => c.check === 'Inputs')).toBe(false);
  });

  it('a part is not checked for interference on its own', async () => {
    interference.check.mockClear();
    await service(
      { itemType: 'child_part', bomId: 'B1', featureGraph: null },
      VIEW,
      null,
    ).partReport('I1', caller);
    expect(interference.check).not.toHaveBeenCalled();
  });
});

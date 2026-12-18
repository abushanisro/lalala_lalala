import { join } from 'path';
import type { MachiningDfmReference } from '../../../modules/bom-items/costing/machining/dfm/machining-dfm';
import { resolveOperationLinks } from '../../../modules/bom-items/costing/shared/tolerance/machining-need';
import {
  resolveCapabilityTable,
  resolveIsoTable,
} from '../../../modules/bom-items/costing/shared/tolerance/process-capability';
import type { DrawingTolerance } from '../../../modules/drawing-readings/drawing-reading';
import type { CapabilityReference } from '../../../modules/dfm/capability-checks';
import type { DrawingFactsInput } from '../../../modules/dfm/drawing-facts';
import {
  drawingDfm,
  NEEDS_MODEL,
  type DrawingDfmInput,
} from '../../../modules/dfm/drawing-dfm';
import { isMachinedProcess } from '../../../modules/dfm/dfm.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { readCsv } = require('../../../../migrations/scripts/lib/memory-machine-seed.js');
const MEM = join(__dirname, '../../../../../memory');
const CAPABILITY: CapabilityReference = {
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
const MACHINING: MachiningDfmReference = {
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
    {
      OperationName: 'Drilling',
      Comment: 'Straight Drill',
      LowerBound: 0,
      UpperBound: 101.6,
    },
    {
      OperationName: 'Tapping',
      Comment: 'Hole diameter',
      LowerBound: 0.25,
      UpperBound: 25.4,
    },
    {
      OperationName: 'Groove Milling',
      Comment: 'Keyseat Mill, Width',
      LowerBound: 0.254,
      UpperBound: -1,
    },
  ],
  variables: {
    easyL2DRatio: 3,
    maxMillingLToDRatio: 6,
    difficultL2DRatio: 12,
    imposedLowerToolDiameterLimitForMilling: 2,
    delicatePartRatio: 8,
    aspectRatioLimitRatio: 10,
    pickWeight: 15.87,
  },
  drillSizesMm: [2.5, 4, 6, 10, 18.5],
  setupRule: {
    perpendicularCountFor3AM: 4,
    maxOblique4AMSetups: 0,
    allowedAngleDeviationDeg: 0,
  },
  minWall: { recommendedMm: 0.8, feasibleMm: 0.5 },
};

const tol = (t: Partial<DrawingTolerance>): DrawingTolerance => ({
  kind: 'size',
  stated: 'Ø10 H7',
  characteristic: null,
  nominalMm: 10,
  diameter: true,
  bandMm: null,
  fit: 'H7',
  count: 1,
  unsure: false,
  ...t,
});

const BLOCK: DrawingFactsInput = {
  units: 'mm',
  material: 'AL 6061-T6',
  shape: { kind: 'block', lengthMm: 80, widthMm: 60, heightMm: 20 },
  holes: [{ diameterMm: 10, depthMm: null, count: 4, thread: null, face: 'top' }],
  features: [],
  tolerances: [tol({ count: 4 })],
  generalTolerance: 'ISO 2768-mK',
  surfaceFinishRaUm: 3.2,
  weightG: 250,
  unsure: [],
  questions: [],
};

const run = (
  reading: DrawingFactsInput,
  process: string | null = 'Stock Machining',
  over: Partial<DrawingDfmInput> = {},
) =>
  drawingDfm({
    reading,
    process,
    machined: isMachinedProcess(process),
    capability: CAPABILITY,
    machining: MACHINING,
    material: {
      found: 'in_process',
      reason: 'The database holds it for this process.',
      options: [],
    },
    ...over,
  });
const check = (r: ReturnType<typeof run>, name: string) =>
  r.checks.find((c) => c.check === name);

describe('2D DFM: a drawing alone', () => {
  it('judges a fit class against the process by ISO 286 and the capability table, and names what can finish it', () => {
    const r = run(BLOCK);
    const f = r.findings.find((x) => x.check === 'ToleranceCapability')!;
    expect(f.title).toBe('4X Ø10 H7: finer than Stock Machining holds');
    expect(f.limit).toContain('IT7');
    expect(f.limit).toContain('IT11');
    expect(f.severity).toBe('minor');
    expect(f.recommendation).toMatch(/Reaming/);
    expect(f.evidence).toEqual([
      {
        source: 'drawing_reading',
        ref: 'tolerance 1',
        says: 'Ø10 H7',
        knowledge: 'inferred',
      },
    ]);
    expect(f.confidence).toBe('inferred');
  });

  it('on a casting the same tolerance is a machining operation the process does not include', () => {
    const r = run(BLOCK, 'Sand Casting');
    const f = r.findings.find((x) => x.check === 'ToleranceCapability')!;
    expect(f.severity).toBe('major');
    expect(f.recommendation).toMatch(/^Machine it after Sand Casting by /);
  });

  it('a tolerance no catalog operation finishes is critical, and says what the capability table holds it by, or that nothing does', () => {
    const turned: DrawingFactsInput = {
      ...BLOCK,
      shape: {
        kind: 'turned',
        segments: [{ diameterMm: 40, lengthMm: 80 }],
        boreDiameterMm: 12,
        boreDepthMm: null,
      },
      holes: [],
      tolerances: [
        tol({ stated: 'Ø12 ±0.001', nominalMm: 12, bandMm: 0.002, fit: null }),
      ],
    };
    const f = run(turned).findings.find((x) => x.check === 'ToleranceCapability')!;
    expect(f.severity).toBe('critical');
    expect(f.limit).toBe(
      'diamTolerance 0.001 mm at 12 mm = IT2; Stock Machining best is IT11',
    );
    expect(f.recommendation).toMatch(
      /^(No machining operation on file finishes it; the capability table holds it by .+|No process in the capability table holds it\. .+)$/,
    );
  });

  it('does not repeat a count the callout already carries, and lists a graded tolerance with no surface size as missing', () => {
    const r = run({
      ...BLOCK,
      tolerances: [
        tol({ stated: '4X Ø10 H7', count: 4 }),
        tol({
          kind: 'geometric',
          stated: '⏥ 0.01 (top face)',
          characteristic: 'flatness',
          nominalMm: null,
          diameter: false,
          bandMm: 0.01,
          fit: null,
        }),
      ],
    });
    expect(r.findings.find((x) => x.check === 'ToleranceCapability')!.title).toBe(
      '4X Ø10 H7: finer than Stock Machining holds',
    );
    expect(r.missing).toContainEqual(
      expect.objectContaining({
        what: 'The size of the surface ⏥ 0.01 (top face) is on',
        holds: ['ToleranceCapability'],
      }),
    );
  });

  it('a machined bore the reading gives no diameter for does not stop the report', () => {
    const r = run({
      ...BLOCK,
      features: [
        {
          kind: 'bore',
          face: 'top',
          lengthMm: null,
          widthMm: 20,
          depthMm: 10,
          through: false,
          cornerRadiusMm: null,
          count: 1,
          stated: 'bore 20 x 10 deep',
          unsure: false,
        },
      ],
    });
    expect(r.findings.find((x) => x.check === 'ToleranceCapability')).toBeDefined();
  });

  it('a tolerance the process holds passes', () => {
    const r = run({
      ...BLOCK,
      tolerances: [tol({ stated: 'Ø10 ±0.2', bandMm: 0.4, fit: null })],
    });
    expect(r.findings.filter((x) => x.check === 'ToleranceCapability')).toEqual([]);
    expect(check(r, 'ToleranceCapability')!.status).toBe('passed');
  });

  it('never reports a check that needs the solid as passed: walls, tool access, undercuts and interference are unavailable', () => {
    const r = run(BLOCK);
    for (const name of ['ThinWall', 'ToolAccess', 'Undercut', 'Interference']) {
      expect(check(r, name)).toMatchObject({
        status: 'unavailable',
        needs: 'model',
        detail: NEEDS_MODEL,
        path: '2d',
      });
    }
    expect(r.inputs).toEqual({ drawing: true, model: false });
    expect(
      r.findings.every((f) => f.confidence === 'inferred' && f.faces.length === 0),
    ).toBe(true);
  });

  it('a molded or cast part adds draft to what only the solid can answer, and runs no machining rules', () => {
    const r = run(BLOCK, 'Sand Casting');
    expect(check(r, 'Draft')!.status).toBe('unavailable');
    expect(check(r, 'HoleDepthToDiameter')).toBeUndefined();
  });

  it('a through hole in a sheet is as deep as the sheet is thick: worked out, not assumed, and graded by the drilling rules', () => {
    const r = run({
      ...BLOCK,
      shape: { kind: 'sheet', lengthMm: 200, widthMm: 100, thicknessMm: 60 },
      holes: [{ diameterMm: 4, depthMm: null, count: 2, thread: null, face: 'top' }],
      tolerances: [],
    });
    const f = r.findings.find((x) => x.check === 'HoleDepthToDiameter')!;
    expect(f.severity).toBe('major');
    expect(f.evidence.find((e) => e.source === 'drawing_derived')!.says).toBe(
      "through: the sheet's thickness 60 mm",
    );
  });

  it('a through hole in a block has no depth: the overall size is not the wall it goes through (a hollow part), so it is listed missing', () => {
    const r = run({
      ...BLOCK,
      shape: { kind: 'block', lengthMm: 584, widthMm: 584, heightMm: 416 },
      holes: [
        { diameterMm: 4, depthMm: null, count: 6, thread: '8-32 insert', face: 'top' },
      ],
      tolerances: [],
    });
    expect(r.findings.filter((x) => x.check === 'HoleDepthToDiameter')).toEqual([]);
    expect(check(r, 'HoleDepthToDiameter')!.status).toBe('not_evaluated');
    expect(
      r.missing.find((m) => m.what === 'The depth of 6X 8-32 insert through'),
    ).toMatchObject({ kind: 'missing', holds: ['HoleDepthToDiameter'] });
  });

  it('a through hole whose face is not given has no depth: the check is not evaluated and the depth is listed missing', () => {
    const r = run({
      ...BLOCK,
      holes: [{ diameterMm: 4, depthMm: null, count: 1, thread: null, face: null }],
      tolerances: [],
    });
    expect(check(r, 'HoleDepthToDiameter')!.status).toBe('not_evaluated');
    expect(r.missing.find((m) => m.what === 'The depth of Ø4 through')).toMatchObject({
      kind: 'missing',
      holds: ['HoleDepthToDiameter'],
    });
  });

  it('finds dimensions that disagree: a hole deeper than the part', () => {
    const r = run({
      ...BLOCK,
      holes: [{ diameterMm: 6, depthMm: 30, count: 1, thread: null, face: 'top' }],
      tolerances: [],
    });
    expect(check(r, 'DrawingConsistency')!.status).toBe('failed');
    expect(r.findings.find((x) => x.check === 'DrawingConsistency')).toMatchObject({
      severity: 'major',
      title: 'Ø6 × 30 deep: deeper than the part',
    });
    expect(r.missing.some((m) => m.kind === 'conflict')).toBe(true);
  });

  it('a drawing with no unit, material or finish lists them missing and says so on every finding', () => {
    const r = run({ ...BLOCK, units: null, material: null, surfaceFinishRaUm: null });
    expect(r.missing.map((m) => m.what)).toEqual(
      expect.arrayContaining([
        'The unit the drawing is dimensioned in',
        'The material',
        'The surface finish',
      ]),
    );
    expect(check(r, 'MaterialForProcess')!.status).toBe('not_evaluated');
    expect(
      r.findings.every((f) =>
        f.recommendation.endsWith(
          "(The drawing's unit is not stated: confirm it first.)",
        ),
      ),
    ).toBe(true);
  });

  it('a tolerance the reader was unsure of is not judged', () => {
    const r = run({ ...BLOCK, tolerances: [tol({ unsure: true })] });
    expect(r.findings.filter((x) => x.check === 'ToleranceCapability')).toEqual([]);
    expect(r.missing).toContainEqual(
      expect.objectContaining({ what: 'Ø10 H7', kind: 'unsure' }),
    );
  });

  it('a material the database holds for other processes only is a finding; one it holds for the process passes', () => {
    const elsewhere = run(BLOCK, 'Stock Machining', {
      material: {
        found: 'elsewhere',
        reason: 'Held for Forging only.',
        options: ['6082-T6'],
      },
    });
    expect(
      elsewhere.findings.find((x) => x.check === 'MaterialForProcess'),
    ).toMatchObject({
      severity: 'major',
      recommendation: expect.stringContaining('6082-T6'),
    });
    expect(check(run(BLOCK), 'MaterialForProcess')!.status).toBe('passed');
  });

  it('surface finish is judged against the finish the process leaves', () => {
    const r = run({ ...BLOCK, surfaceFinishRaUm: 0.4, tolerances: [] });
    const f = r.findings.find((x) => x.check === 'SurfaceFinishCapability')!;
    expect(f.title).toBe('Ra 0.4 µm: finer than Stock Machining holds');
  });

  it('without the capability tables nothing is judged, and says why', () => {
    const r = run(BLOCK, 'Stock Machining', {
      capability: null,
      capabilityMissing: ['tblGtolProcessCapabilities (not staged)'],
    });
    expect(check(r, 'ToleranceCapability')).toMatchObject({
      status: 'not_evaluated',
      detail: expect.stringContaining('not staged'),
    });
  });

  it('numbers findings most severe first and counts the summary', () => {
    const r = run({
      ...BLOCK,
      holes: [{ diameterMm: 6, depthMm: 30, count: 1, thread: null, face: 'top' }],
    });
    expect(r.findings.map((f) => f.id)).toEqual(r.findings.map((_, i) => `f${i + 1}`));
    const order = ['critical', 'major', 'minor'];
    expect(r.findings.map((f) => order.indexOf(f.severity))).toEqual(
      [...r.findings.map((f) => order.indexOf(f.severity))].sort(),
    );
    expect(
      r.checks
        .filter((c) => c.status === 'unavailable')
        .map((c) => c.check)
        .sort(),
    ).toEqual([
      'CornerCutterReach',
      'Interference',
      'SharpInternalCorner',
      'ThinWall',
      'ToolAccess',
      'Undercut',
    ]);
    expect(r.summary.unavailable).toBe(6);
    expect(r.version).toBe('dfm_1');
  });
});

import {
  allCompositesMachines,
  camFor,
  camOf,
  compositeMaterial,
  realCompositesReference,
} from './composites-test-data';
import {
  camRequired,
  predatesProcessMeasurement,
} from '../../../../../modules/bom-items/analysis-status';
import {
  compositesCalculatorsByName,
  loadCompositesCalculatorSpec,
} from '../../../../../modules/bom-items/costing/composites/calculators/composites-calculator-spec';
import { buildCompositesCostSummary } from '../../../../../modules/bom-items/costing/composites/composites-cost-summary';
import {
  compositeLaminateOf,
  compositeMaterialOf,
  compositePart,
} from '../../../../../modules/bom-items/costing/composites/composites-cost.service';
import {
  COMPOSITE_DRILLING,
  COMPOSITE_TRIMMING,
  COMPOSITES_CLASS,
  COMPOSITES_EXTRACTION_VERSION,
  COMPOSITES_ROUTES,
  MAX_PLIES,
  buildCompositesRoutes,
  chooseCompositesRoute,
  autoclaveCycleKwh,
  bagConsumablePrices,
  bagConsumablesUsd,
  layupToolMaterialOf,
  layupToolPerPart,
  DEPOSITION,
  plyRollNest,
  plyStack,
  routeMaterial,
  camFeatureOf,
  type CompositePart,
  type CompositesRoute,
  type CompositeMaterial,
  type CompositesRouteInput,
} from '../../../../../modules/bom-items/costing/composites/composites-route';
import { plyCourses } from '../../../../../modules/bom-items/costing/composites/composites-deposition';
import { compositesRouteFor } from '../../../../../modules/bom-items/costing/composites/composites-route-comparison';
import { routeToolingItems } from '../../../../../modules/bom-items/costing/shared/route-tooling';

import type { SandMachine } from '../../../../../modules/bom-items/costing/casting/sand/sand-machines';

const ZERO = {
  qairPerHr: 0,
  inspTimeMin: 0,
  samplingRate: 0,
  yieldPct: 1,
  netMatCost: 0,
  netWeightKg: 0,
  scrapPricePerKg: 0,
};
const PLATE: CompositePart = {
  toolAreaMm2: 60000,
  bagAreaMm2: 60000,
  levels: [
    { thicknessMm: 3, regionAreaMm2: 60000, regionPerimeterMm: 1000, faceIds: [5] },
  ],
  outerAreaMm2: 60000,
  trimLengthMm: 1000,
  openingsAreaMm2: 0,
  footprintMm: [300, 200],
  heightMm: 3,
  curvaturePerM: 0,
  holes: [],
  cutouts: [],
};
const DROP: CompositePart = {
  ...PLATE,
  levels: [
    { thicknessMm: 2, regionAreaMm2: 60000, regionPerimeterMm: 1000, faceIds: [5] },
    { thicknessMm: 3, regionAreaMm2: 10000, regionPerimeterMm: 400, faceIds: [7] },
  ],
};
const SANDWICH: CompositePart = {
  ...PLATE,
  heightMm: 17,
  levels: [
    { thicknessMm: 2, regionAreaMm2: 60000, regionPerimeterMm: 1000, faceIds: [5] },
    { thicknessMm: 17, regionAreaMm2: 15000, regionPerimeterMm: 500, faceIds: [7] },
  ],
};
const input = (over: Partial<CompositesRouteInput> = {}): CompositesRouteInput => {
  const part = over.part ?? PLATE;
  return {
    ref: realCompositesReference(),
    spec: loadCompositesCalculatorSpec(),
    calculators: compositesCalculatorsByName(),
    material: compositeMaterial('Generic Ply Material'),
    coreMaterial: compositeMaterial('Generic Core Material'),
    part,
    machinesByClass: allCompositesMachines(),
    scenario: { batchSize: 10, route: null },
    costContext: ZERO,
    camTimeOn: () => camFor(part),
    ...over,
  };
};
const routeOf = (
  key: string,
  over: Partial<CompositesRouteInput> = {},
): CompositesRoute => {
  const { routes, missing, gaps } = buildCompositesRoutes(input(over));
  const r = routes.find((x) => x.key === key);
  if (!r)
    throw new Error(
      `no ${key} route: ${[...missing, ...gaps.map((g) => g.reason)].join('; ')}`,
    );
  return r;
};

describe('the ply stack read from the laminate', () => {
  it('a 3 mm laminate of 0.25 mm plies is 12 plies, each the whole part', () => {
    const s = plyStack(PLATE, 0.25, 12.7);
    if ('missing' in s) throw new Error(s.missing);
    expect(s.plies).toHaveLength(12);
    expect(
      s.plies.every(
        (p) => p.areaMm2 === 60000 && p.perimeterMm === 1000 && p.level === 0,
      ),
    ).toBe(true);
    expect(s.core).toBeNull();
  });

  it('a ply drop-off: 2 mm everywhere and 3 mm on a 100 x 100 pad is 8 whole plies and 4 on the pad', () => {
    const s = plyStack(DROP, 0.25, 12.7);
    if ('missing' in s) throw new Error(s.missing);
    expect(s.plies.map((p) => p.level)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1]);
    expect(
      s.plies
        .filter((p) => p.level === 1)
        .every((p) => p.areaMm2 === 10000 && p.perimeterMm === 400 && p.lengthMm === 100),
    ).toBe(true);
  });

  it('a level rising 15 mm (more than the 12.7 mm core stock) is a core, not 60 plies; switched off it is plies', () => {
    const s = plyStack(SANDWICH, 0.25, 12.7);
    if ('missing' in s) throw new Error(s.missing);
    expect(s.core).toEqual({ areaMm2: 15000, perimeterMm: 500, depthMm: 15, level: 1 });
    expect(s.plies).toHaveLength(8);
    const solid = plyStack(SANDWICH, 0.25, 12.7, { core: 'none' });
    if ('missing' in solid) throw new Error(solid.missing);
    expect(solid.core).toBeNull();
    expect(solid.plies).toHaveLength(68);
  });

  it("the Cost Guide's ply count stands in for the geometry's, and says so", () => {
    const s = plyStack(PLATE, 0.25, 12.7, { plyCount: 10 });
    if ('missing' in s) throw new Error(s.missing);
    expect(s.plies).toHaveLength(10);
    expect(s.plySource).toBe('scenario');
    expect(s.notes[0]).toContain('set in the Cost Guide');
  });
});

describe('the layup routes on the real memory/Composites data', () => {
  it('Generic Ply Material (woven, Can HLU only) is laid by hand: tape and fiber placement are not routes for it, and say why', () => {
    const { routes, gaps } = buildCompositesRoutes(input());
    expect(routes.map((r) => r.key)).toEqual(['hand_layup']);
    expect(gaps.map((g) => g.key)).toEqual(['tape_layup', 'fiber_placement']);
    expect(gaps[0]!.reason).toContain('Can ATL false');
  });

  it('the hand layup route is every step on a capable machine, in order, with the plies broken down on cutting and layup', () => {
    const r = routeOf('hand_layup');
    expect(r.lines.map((l) => l.process)).toEqual([
      'Tool Clean',
      'Mold Preparation',
      'Ultrasonic Cut',
      'Hand Layup',
      'Final Vacuum Bag',
      'Autoclave Cure',
      'Bench Operation',
      'Composite Trimming',
    ]);
    expect(r.lines.filter((l) => l.physicsGap)).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.stack.plies).toHaveLength(12);
    const cutRows = r.lines[2]?.featureBreakdown ?? [];
    expect(cutRows.map((f) => f.name)).toEqual([
      '0° plies ×4: 60000 mm² each, plies 1, 5, 8, 12',
      '45° plies ×2: 60000 mm² each, plies 2, 11',
      '-45° plies ×2: 60000 mm² each, plies 3, 10',
      '90° plies ×4: 60000 mm² each, plies 4, 6-7, 9',
    ]);
    expect(cutRows.reduce((n, f) => n + f.count, 0)).toBe(12);
    expect(r.lines[3]!.featureBreakdown!.every((f) => f.featureType === 'Ply')).toBe(
      true,
    );
    expect(r.totalUsd).toBeGreaterThan(0);
    const clean = r.lines[0]!.calculationTrace!.find(
      (t) => t.fieldName === 'Tool Side Area',
    )!;
    expect(clean.ref).toEqual({ kind: 'cad', evidence: 'tool_area' });
    expect(
      r.lines[0]!.calculationTrace!.find((t) => t.fieldName === 'Trim Length')!.ref,
    ).toEqual({ kind: 'cad', evidence: 'trim_length' });
    const layup = r.lines[3]!;
    expect(layup.labourRate).toBeGreaterThan(0);
    expect(r.warnings).toContain(
      'The hand_layup machines give a labour rate but no number of operators: each is costed with one operator.',
    );
  });

  it('the prepreg is the roll the batch of blanks is nested on, at the price per m² (67.89 USD), not the material utilization', () => {
    const r = routeOf('hand_layup');
    const blankArea = 60000 + 1000 * 25.4 * 0.85;
    const rollWidth = 1219.2;
    const usable = rollWidth - 100;
    expect(Math.floor(usable / (300 + 50.8))).toBe(3);
    const rollLength = Math.ceil(10 / 3) * (200 + 50.8);
    const util = (10 * blankArea) / (rollWidth * rollLength);
    expect(util).toBeCloseTo(0.667, 3);
    expect(r.material.plyCostUsd).toBeCloseTo(12 * (blankArea / util / 1e6) * 67.89, 2);
    expect(r.material.plyMassKg).toBeCloseTo(12 * 0.06 * 0.279, 4);
  });

  it("a unidirectional tape (Can ATL) is also laid by tape layup, its band the tape width within the head's", () => {
    const { routes } = buildCompositesRoutes(
      input({
        material: compositeMaterial('Carbon - Uni Directional Prepreg Tape - 12in'),
      }),
    );
    expect(routes.map((r) => r.key)).toEqual(['hand_layup', 'tape_layup']);
    const atl = routes.find((r) => r.key === 'tape_layup')!;
    expect(atl.lines.map((l) => l.process)).toContain('Automated Tape Layup');
  });

  it('a tow prepreg (Can AFP only) is laid by fiber placement only', () => {
    const { routes, gaps } = buildCompositesRoutes(
      input({ material: compositeMaterial('Carbon - Tow Prepreg - 1/4in') }),
    );
    expect(routes.map((r) => r.key)).toEqual(['fiber_placement']);
    expect(gaps.map((g) => g.key).sort()).toEqual(['hand_layup', 'tape_layup']);
  });

  it('a sandwich is laid by hand (the core is placed by hand), its honeycomb in two 12.7 mm layers', () => {
    const { routes, gaps } = buildCompositesRoutes(
      input({
        part: SANDWICH,
        material: compositeMaterial('Carbon - Uni Directional Prepreg Tape - 12in'),
      }),
    );
    expect(routes.map((r) => r.key)).toEqual(['hand_layup']);
    expect(gaps.find((g) => g.key === 'tape_layup')!.reason).toContain(
      'core is placed by hand',
    );
    const hlu = routes[0]!;
    expect(hlu.material.coreCostUsd).toBeGreaterThan(0);
    expect(hlu.lines[3]!.featureBreakdown!.some((f) => f.featureType === 'Core')).toBe(
      true,
    );
  });

  it('a part whose tool does not fit any autoclave is a named gap on Autoclave Cure, not a guess', () => {
    const huge: CompositePart = {
      ...PLATE,
      footprintMm: [20000, 9000],
      outerAreaMm2: 1.8e8,
      toolAreaMm2: 1.8e8,
      bagAreaMm2: 1.8e8,
      trimLengthMm: 58000,
      levels: [
        { thicknessMm: 3, regionAreaMm2: 1.8e8, regionPerimeterMm: 58000, faceIds: [5] },
      ],
    };
    const r = routeOf('hand_layup', { part: huge });
    const cure = r.lines.find((l) => l.process === 'Autoclave Cure')!;
    expect(cure.physicsGap).toBeTruthy();
    expect(r.complete).toBe(false);
  });

  it('the cheapest complete route is quoted; the summary and the route comparison say the same', () => {
    const { routes, gaps } = buildCompositesRoutes(
      input({
        material: compositeMaterial('Carbon - Uni Directional Prepreg Tape - 12in'),
      }),
    );
    const { route, note } = chooseCompositesRoute(routes, gaps, null);
    const cheapest = [...routes]
      .filter((r) => r.complete)
      .sort((a, b) => a.totalUsd! - b.totalUsd!)[0]!;
    expect(route).toBe(cheapest);
    expect(note).toContain('is quoted');
    const s = buildCompositesCostSummary({
      composites: { route, routes, gaps, note, missing: [], warnings: [] },
      materialGrade: 'tape',
      materialCostPerKg: 0,
      materialSource: 'db',
      batchSize: 10,
      warnings: [],
      ratesSource: 'test',
    });
    expect(s.family).toBe('composite');
    expect(s.composites!.plies).toHaveLength(route!.stack.plies.length);
    expect(s.compositesTooling).toBeUndefined();
    const tooled = {
      ...route!,
      tooling: [
        {
          key: 'layup-tool',
          description: 'Layup tool',
          detail: 'd',
          costUsd: 500,
          perPartUsd: 0.1,
          amortizationParts: 5000,
        },
      ],
    };
    const withTool = buildCompositesCostSummary({
      composites: { route: tooled, routes, gaps, note, missing: [], warnings: [] },
      materialGrade: 'tape',
      materialCostPerKg: 0,
      materialSource: 'db',
      batchSize: 10,
      warnings: [],
      ratesSource: 'test',
    });
    expect(withTool.compositesTooling).toEqual(tooled.tooling);
    expect(withTool.totalCost).toBe(s.totalCost);
    expect(
      compositesRouteFor(route!.key, { ...s, currency: 'USD' } as never),
    ).toMatchObject({ isFeasible: true, totalCost: s.totalCost });
    const other = routes.find((r) => r !== route)!;
    expect(
      compositesRouteFor(other.key, { ...s, currency: 'USD' } as never),
    ).toMatchObject({ isFeasible: false });
  });
});

describe('the laminate as auto-fill promotes it', () => {
  it('a part not measured as a laminate asks for a refresh', () => {
    expect(compositePart(null).missing[0]).toContain('starts by itself');
    expect(
      compositePart({
        toolAreaMm2: 60000,
        trimLengthMm: 1000,
        outerAreaMm2: 60000,
        footprintMm: [200, 300],
        levels: [],
      }).part,
    ).toBeNull();
  });

  it('the footprint is taken long side first', () => {
    const { part } = compositePart({
      toolAreaMm2: 60000,
      trimLengthMm: 1000,
      outerAreaMm2: 60000,
      footprintMm: [200, 300],
      levels: [{ thicknessMm: 3, regionAreaMm2: 60000, regionPerimeterMm: 1000 }],
    });
    expect(part!.footprintMm).toEqual([300, 200]);
  });
});

const must = <T>(v: T | null | undefined, what: string): T => {
  if (v == null) throw new Error(`no ${what}`);
  return v;
};

describe('a thick part laid up as a flat stack: its router work is CAM on its CAD features', () => {
  const measured = compositePart({
    form: 'flat_stack',
    stack: { heightMm: 12.8, stockVolumeMm3: 10031.1, removedVolumeMm3: 4278.6 },
    toolAreaMm2: 783.68,
    bagAreaMm2: 783.68,
    trimLengthMm: 99.26,
    outerAreaMm2: 783.68,
    openingsAreaMm2: 72.36,
    holes: [{ featureId: 'hole-1', diameterMm: 9.598, depthMm: 12.8, faceIds: [40, 41] }],
    cutouts: [],
    footprintMm: [31.6, 31.58],
    heightMm: 12.8,
    levels: [{ thicknessMm: 12.8, regionAreaMm2: 783.68, regionPerimeterMm: 99.26 }],
  }).part;
  if (!measured) throw new Error('the flat stack was not read');
  const ring: CompositePart = measured;

  const router = (
    id: string,
    name: string,
    rate: number,
    virtual: boolean,
  ): SandMachine => ({
    id,
    name,
    machineClass: COMPOSITES_CLASS.router,
    machineRatePerHr: rate,
    rateSource: 'stored',
    assumedDefaults: [],
    labourRatePerHr: 3,
    operators: 1,
    setupTimeHr: 0,
    preferred: virtual,
    virtual,
    generic: virtual,
    powerKw: null,
    specs: { spindle_speed_rpm: 24000 },
    location: 'India',
  });
  const virtualRouter = router('router-v', 'Virtual 3 Axis Router - Small', 2, true);
  const namedRouter = router(
    'router-n',
    'Multicam APEX1R CNC Router, Model 103',
    2,
    false,
  );
  const routers = (...ms: SandMachine[]) => ({
    ...allCompositesMachines(),
    [COMPOSITES_CLASS.router]: ms,
  });
  const cam = (machineName: string) =>
    camOf(
      [
        {
          name: 'DRILL hole-1 - DRILL D9.598',
          line: 'drill',
          timeSec: 1.4,
          faceIds: [40, 41],
        },
        {
          name: 'ROUTE OUTLINE - END MILL D6',
          line: 'mill',
          timeSec: 6.2,
          faceIds: [3, 4],
        },
      ],
      machineName,
      0.8,
    );
  const camOn = (id: string) =>
    id === 'router-n'
      ? cam(namedRouter.name)
      : id === 'router-v'
        ? cam(virtualRouter.name)
        : null;

  it('lays whole-outline plies through the stack: the bore is drilled, not cut out of the plies', () => {
    expect(ring.openingsAreaMm2).toBe(0);
    expect(ring.holes).toEqual([
      { featureId: 'hole-1', diameterMm: 9.598, depthMm: 12.8, faceIds: [40, 41] },
    ]);
    const stack = plyStack(ring, 0.25, 12.7);
    if ('missing' in stack) throw new Error(stack.missing);
    expect(stack.plies).toHaveLength(51);
    expect(stack.core).toBeNull();
  });

  it('times the drilling and the trimming from the CAM operations on the CAD features, each listing its feature: no formula', () => {
    const r = routeOf('hand_layup', {
      part: ring,
      machinesByClass: routers(virtualRouter, namedRouter),
      camTimeOn: camOn,
    });
    expect(r.lines.slice(-2).map((l) => l.process)).toEqual([
      COMPOSITE_TRIMMING,
      COMPOSITE_DRILLING,
    ]);
    const drill = must(r.lines.at(-1), 'drilling line');
    expect(drill.cycleTimeMin).toBeCloseTo(1.4 / 60, 3);
    expect(drill.featureBreakdown).toEqual([
      {
        name: 'Hole 1: Ø9.6 mm x 12.8 mm',
        featureType: 'Hole',
        timeSec: 1.4,
        count: 1,
        faceIds: [40, 41],
        featureIds: ['hole-1'],
        occurrenceRefs: [{ featureId: 'hole-1', occurrenceIndex: 0 }],
      },
    ]);
    expect(drill.camTime?.operations.map((o) => o.name)).toEqual([
      'DRILL hole-1 - DRILL D9.598',
    ]);
    expect(drill.actsOnWholePart).toBe(false);
    const trim = must(r.lines.at(-2), 'trim line');
    expect(trim.cycleTimeMin).toBeCloseTo((6.2 + 0.8) / 60, 3);
    expect(
      trim.featureBreakdown?.map((f) => [f.name, f.featureType, f.featureIds]),
    ).toEqual([['Outline: 99.26 mm', 'Trim edge', ['trim-edge']]]);
    expect(
      trim.calculationTrace?.find((t) => t.fieldName === 'Program start and end')?.value,
    ).toBeCloseTo(0.8, 6);
    expect(
      trim.calculationTrace?.find((t) => t.fieldName === 'Cycle Time')?.source,
    ).toContain('planned from the CAD features');
    expect(r.complete).toBe(true);
  });

  it('chooses a named router over a generic reference (Virtual) one of the same rate, and says so', () => {
    const r = routeOf('hand_layup', {
      part: ring,
      machinesByClass: routers(virtualRouter, namedRouter),
      camTimeOn: camOn,
    });
    const drill = must(r.lines.at(-1), 'drilling line');
    expect(drill.mhrId).toBe('router-n');
    expect(drill.machineChoice?.rule).toContain('of them the named machines');
    const only = routeOf('hand_layup', {
      part: ring,
      machinesByClass: routers(virtualRouter),
      camTimeOn: camOn,
    });
    expect(only.lines.at(-1)?.mhrId).toBe('router-v');
  });

  it('before its CAM program is planned the router lines are not costed and name the router it will be planned on', () => {
    const r = routeOf('hand_layup', {
      part: ring,
      machinesByClass: routers(virtualRouter, namedRouter),
      camTimeOn: () => null,
    });
    const trim = must(r.lines.at(-2), 'trim line');
    const drill = must(r.lines.at(-1), 'drilling line');
    expect([trim.process, drill.process]).toEqual([
      COMPOSITE_TRIMMING,
      COMPOSITE_DRILLING,
    ]);
    expect(trim.mhrId).toBe('router-n');
    expect(drill.mhrId).toBe('router-n');
    expect(r.complete).toBe(false);
    expect(JSON.stringify(trim.machineChoice)).toContain(
      'its CAM program is not generated yet',
    );
  });

  it('a hole CAM routes round (past the largest drill) is part of the trimming, and no drilling line is left', () => {
    const big: CompositePart = {
      ...ring,
      holes: [{ featureId: 'hole-1', diameterMm: 30, depthMm: 12.8, faceIds: [40] }],
    };
    const routed = camOf([
      { name: 'ROUTE hole-1 - END MILL D6', line: 'mill', timeSec: 4, faceIds: [40] },
      { name: 'ROUTE OUTLINE - END MILL D6', line: 'mill', timeSec: 6, faceIds: [3] },
    ]);
    const r = routeOf('hand_layup', { part: big, camTimeOn: () => routed });
    expect(r.lines.some((l) => l.process === COMPOSITE_DRILLING)).toBe(false);
    const trim = must(
      r.lines.find((l) => l.process === COMPOSITE_TRIMMING),
      'trim line',
    );
    expect(trim.featureBreakdown?.map((f) => [f.name, f.featureIds])).toEqual([
      ['Hole 1: Ø30 mm x 12.8 mm', ['hole-1']],
      ['Outline: 99.26 mm', ['trim-edge']],
    ]);
  });

  it("reads the engine's flat stack as auto-fill stores it: each hole and cut-out feature, and the geometry its router program is planned from", () => {
    const stored = compositeLaminateOf({
      extraction_version: 'composites-4',
      form: 'flat_stack',
      stack: {
        height_mm: 12.8,
        stock_volume_mm3: 10031.1,
        part_volume_mm3: 5752.5,
        removed_volume_mm3: 4278.6,
      },
      layup_direction: { vector: [0, 1, 0] },
      surfaces: { tool_area_mm2: 783.68, bag_area_mm2: 783.68 },
      outline: {
        outer_area_mm2: 783.68,
        trim_length_mm: 99.26,
        openings: [{ area_mm2: 72.36, perimeter_mm: 30.14, face_ids: [40, 41] }],
        footprint_mm: [31.6, 31.579],
        height_mm: 12.8,
        frame: { u: [1, 0, 0], v: [0, 0, -1], n: [0, 1, 0], lo: 0, hi: 12.8 },
        rings_uv: [
          [
            [15.8, 0],
            [0, 15.8],
            [-15.8, 0],
            [0, -15.8],
            [15.8, 0],
          ],
        ],
      },
      curvature: { average_per_m: 0 },
      holes: [
        {
          id: 'hole-1',
          diameter_mm: 4,
          depth_mm: 12.8,
          face_ids: [50],
          center_uv: [2, 3],
        },
        { diameter_mm: 0 },
      ],
      cutouts: [
        {
          id: 'cutout-1',
          area_mm2: 120,
          perimeter_mm: 46,
          face_ids: [60, 61],
          ring_uv: [
            [0, 0],
            [10, 0],
            [10, 12],
            [0, 12],
            [0, 0],
          ],
        },
      ],
      feature_graph_v2: {
        features: [{ id: 'trim-edge', occurrences: [{ face_ids: [7, 8] }] }],
      },
      thickness: {
        levels: [
          {
            thickness_mm: 12.8,
            region_area_mm2: 783.68,
            region_perimeter_mm: 99.26,
            face_ids: [3],
          },
        ],
      },
    });
    expect(stored).toMatchObject({
      extractionVersion: 'composites-4',
      form: 'flat_stack',
      openingsAreaMm2: 72.36,
      holes: [{ featureId: 'hole-1', diameterMm: 4, depthMm: 12.8, faceIds: [50] }],
      cutouts: [
        { featureId: 'cutout-1', areaMm2: 120, perimeterMm: 46, faceIds: [60, 61] },
      ],
    });
    expect(stored?.router).toEqual({
      frame: { u: [1, 0, 0], v: [0, 0, -1], n: [0, 1, 0], lo: 0, hi: 12.8 },
      outline: [
        [
          [15.8, 0],
          [0, 15.8],
          [-15.8, 0],
          [0, -15.8],
          [15.8, 0],
        ],
      ],
      holes: [
        {
          id: 'hole-1',
          diameter_mm: 4,
          depth_mm: 12.8,
          center_uv: [2, 3],
          face_ids: [50],
        },
      ],
      cutouts: [
        {
          id: 'cutout-1',
          ring_uv: [
            [0, 0],
            [10, 0],
            [10, 12],
            [0, 12],
            [0, 0],
          ],
          face_ids: [60, 61],
        },
      ],
      trim_face_ids: [7, 8],
    });
    const { part } = compositePart(stored);
    expect(part?.holes).toEqual([
      { featureId: 'hole-1', diameterMm: 4, depthMm: 12.8, faceIds: [50] },
    ]);
    expect(part?.cutouts).toEqual([
      { featureId: 'cutout-1', areaMm2: 120, perimeterMm: 46, faceIds: [60, 61] },
    ]);
    expect(part?.openingsAreaMm2).toBe(0);
    expect(compositeLaminateOf({ form: 'flat_stack' })).toBeNull();
  });

  it('a laminate shell with no holes is trimmed on a router, with nothing to drill', () => {
    const r = routeOf('hand_layup');
    expect(r.lines.some((l) => l.process === 'No Cost Feature')).toBe(false);
    expect(r.lines.some((l) => l.process === COMPOSITE_DRILLING)).toBe(false);
    const trim = r.lines.find((l) => l.process === COMPOSITE_TRIMMING);
    expect(trim?.machineClass).toBe(COMPOSITES_CLASS.router);
    expect(trim?.cycleTimeMin).toBeCloseTo((3 + 0.5) / 60, 3);
    expect(trim?.totalCost).toBeGreaterThan(0);
  });

  it('a laminate summary with no thickness says the analysis found none, not that it will start', () => {
    const { missing } = compositePart({
      toolAreaMm2: 900,
      trimLengthMm: 85,
      outerAreaMm2: 159,
      footprintMm: [31, 9],
      levels: [],
    });
    expect(missing[0]).toBe(
      'the laminate measurements: the analysis of this model found no laminate outline or thickness',
    );
  });
});

describe('each CAM operation names the CAD feature it cuts', () => {
  it('a drill cycle its hole, a route its cut-out or hole, and the outline route the trim edge', () => {
    expect(camFeatureOf('DRILL hole-1 - DRILL D9.6')).toBe('hole-1');
    expect(camFeatureOf('ROUTE cutout-2 - END MILL D3')).toBe('cutout-2');
    expect(camFeatureOf('ROUTE hole-3 - END MILL D6')).toBe('hole-3');
    expect(camFeatureOf('ROUTE OUTLINE - END MILL D6')).toBe('trim-edge');
    expect(camFeatureOf('ROUTE OUTLINE 2 - END MILL D6')).toBe('trim-edge');
    expect(camFeatureOf('ROUGH MILLING - END MILL D10')).toBeNull();
  });
});

describe('CAM for a composite', () => {
  it('is required for a composite laminate costed as Composites, as for stock machining', () => {
    expect(camRequired('composite', 'Composites')).toBe(true);
    expect(camRequired('composite', 'Stock Machining')).toBe(false);
    expect(camRequired('milled', 'Stock Machining')).toBe(true);
  });
});

describe('which composites analyses are measured again', () => {
  it('a laminate measured before the flat stack (composites-1), summed before its router geometry, or not at all is measured again; the current one is not', () => {
    const stale = (summary: Record<string, unknown>) =>
      predatesProcessMeasurement(summary, 'Composites', 'composite');
    expect(stale({ compositeLaminate: { extractionVersion: 'composites-1' } })).toBe(
      true,
    );
    expect(stale({})).toBe(true);
    expect(
      stale({ compositeLaminate: { extractionVersion: COMPOSITES_EXTRACTION_VERSION } }),
    ).toBe(true);
    expect(
      stale({
        compositeLaminate: {
          extractionVersion: COMPOSITES_EXTRACTION_VERSION,
          router: null,
        },
      }),
    ).toBe(false);
    expect(
      predatesProcessMeasurement(
        { compositeLaminate: { extractionVersion: 'composites-1' } },
        'Composites',
        'milled',
      ),
    ).toBe(false);
  });
});

describe('every layup route lays a material it can lay', () => {
  const woven = compositeMaterial('Carbon - Woven Prepreg - Plain Weave 3K');
  const glassWoven = compositeMaterial('Glass - Woven Prepreg - Plain Weave 3K');
  const glassTape = {
    ...compositeMaterial('Carbon - Uni Directional Prepreg Tape - 12in'),
    id: 'glass-tape',
    name: 'Glass - Uni Directional Prepreg Tape - 12in',
  };
  const glassTow = {
    ...compositeMaterial('Carbon - Tow Prepreg - 1/4in'),
    id: 'glass-tow',
    name: 'Glass - Tow Prepreg - 1/4in',
  };
  const materials = [
    woven,
    glassWoven,
    glassTape,
    glassTow,
    compositeMaterial('Carbon - Uni Directional Prepreg Tape - 12in'),
    compositeMaterial('Carbon - Uni Directional Prepreg Tape - 6in'),
    compositeMaterial('Carbon - Tow Prepreg - 1/8in'),
    compositeMaterial('Carbon - Tow Prepreg - 1/4in'),
    compositeMaterial('Carbon - Tow Prepreg - 1/2in'),
  ];
  const def = (key: string) => {
    const r = COMPOSITES_ROUTES.find((x) => x.key === key);
    if (!r) throw new Error(key);
    return r;
  };

  it('a woven carbon prepreg is laid by hand itself, by tape layup as the narrowest carbon tape, by fibre placement as the narrowest carbon tow', () => {
    expect(routeMaterial(def('hand_layup'), woven, materials)).toEqual({
      material: woven,
      standIn: false,
    });
    expect(routeMaterial(def('tape_layup'), woven, materials)).toMatchObject({
      material: { name: 'Carbon - Uni Directional Prepreg Tape - 6in' },
      standIn: true,
    });
    expect(routeMaterial(def('fiber_placement'), woven, materials)).toMatchObject({
      material: { name: 'Carbon - Tow Prepreg - 1/8in' },
      standIn: true,
    });
  });

  it('a glass part is laid with glass tape and tow, never carbon; a material naming no fibre says so', () => {
    expect(routeMaterial(def('tape_layup'), glassWoven, materials)).toMatchObject({
      material: { name: 'Glass - Uni Directional Prepreg Tape - 12in' },
    });
    expect(routeMaterial(def('fiber_placement'), glassWoven, materials)).toMatchObject({
      material: { name: 'Glass - Tow Prepreg - 1/4in' },
    });
    expect(
      routeMaterial(
        def('tape_layup'),
        compositeMaterial('Generic Ply Material'),
        materials,
      ),
    ).toEqual({
      reason:
        'Generic Ply Material cannot be laid by Automated Tape Layup (Can ATL false), and its name states no fibre (carbon or glass) to lay a tape or tow of',
    });
  });

  it('prices all three routes for a woven carbon part, each with its own material, plies and cost, and names the stand-in', () => {
    const { routes, gaps } = buildCompositesRoutes(input({ material: woven, materials }));
    expect(gaps).toEqual([]);
    expect(routes.map((r) => [r.key, r.layupMaterial])).toEqual([
      ['hand_layup', 'Carbon - Woven Prepreg - Plain Weave 3K'],
      ['tape_layup', 'Carbon - Uni Directional Prepreg Tape - 6in'],
      ['fiber_placement', 'Carbon - Tow Prepreg - 1/8in'],
    ]);
    const [hand, tape, tow] = routes;
    expect(hand.stack.plies).toHaveLength(16);
    expect(tape.stack.plies).toHaveLength(23);
    expect(tape.label).toContain('Carbon - Uni Directional Prepreg Tape - 6in');
    expect(tape.warnings[0]).toContain('cannot be laid by Automated Tape Layup');
    expect(tape.material.costUsd).not.toBeCloseTo(hand.material.costUsd, 2);
    expect(tow.totalUsd).toBeGreaterThan(0);
  });

  it('tape and tows are laid course by course along each ply angle: no ply blanks are cut, the band and the laid area come from the head', () => {
    const { routes } = buildCompositesRoutes(input({ material: woven, materials }));
    const tape = routes.find((r) => r.key === 'tape_layup');
    const tow = routes.find((r) => r.key === 'fiber_placement');
    for (const r of [tape, tow])
      expect(r?.lines.map((l) => l.process)).toEqual([
        'Tool Clean',
        'Mold Preparation',
        r === tape ? 'Automated Tape Layup' : 'Automated Fiber Placement',
        'Final Vacuum Bag',
        'Autoclave Cure',
        'Bench Operation',
        'Composite Trimming',
      ]);
    const layup = (r: CompositesRoute | undefined) =>
      r?.lines.find((l) => l.formsPartFeatures);
    const towMachine = allCompositesMachines()[COMPOSITES_CLASS.fiberPlacement].find(
      (m) => m.id === layup(tow)?.mhrId,
    );
    const specs = towMachine?.specs ?? {};
    const spools = Number(specs.total_number_of_spools);
    const band = Math.min(Number(specs.max_bandwidth_mm), spools * 3.17);
    expect(JSON.stringify(layup(tow))).toContain(`"Band Width"`);
    expect(JSON.stringify(layup(tow))).toContain(
      `"value":${Math.round(band * 100) / 100}`,
    );
    expect(layup(tape)?.featureBreakdown?.map((f) => f.name.split(' ')[0])).toEqual([
      '0°',
      '45°',
      '-45°',
      '90°',
    ]);
    expect(layup(tape)?.cycleTimeMin).not.toBeCloseTo(layup(tow)?.cycleTimeMin ?? 0, 1);
    expect(tape?.warnings.some((w) => w.startsWith('Material laid by the head'))).toBe(
      true,
    );
    expect(tow?.warnings.some((w) => w.startsWith('Material laid by the head'))).toBe(
      true,
    );
  });

  it("buys for a tape route what its head lays, ply by ply at each ply's angle, over the tape's own utilization", () => {
    const { routes } = buildCompositesRoutes(input({ material: woven, materials }));
    const tape = routes.find((r) => r.key === 'tape_layup');
    const tapeMaterial = compositeMaterial('Carbon - Uni Directional Prepreg Tape - 6in');
    const width = tapeMaterial.columns.material_width ?? 0;
    const own = tapeMaterial.columns.material_utilization ?? 0;
    const trim = 25.4;
    const expected = (tape?.stack.plies ?? []).reduce((sum, p) => {
      const blank = p.areaMm2 + p.perimeterMm * trim * 0.85;
      const plan = plyCourses(p.lengthMm + 2 * trim, p.widthMm + 2 * trim, p.angleDeg, {
        bandMm: width,
        unitMm: width,
        laydownMmPerS: 1,
        accelMmPerS2: DEPOSITION.ATL.accelMmPerS2,
        courseEndS: DEPOSITION.ATL.courseEndS,
        turnaroundS: 5,
        minCourseMm: DEPOSITION.ATL.minCourseMm,
      });
      return sum + Math.max(blank, plan.laidAreaMm2) / (own / 100);
    }, 0);
    expect(width).toBeGreaterThan(0);
    expect(tape?.material.boughtAreaM2).toBeCloseTo(expected / 1e6, 3);
  });
});

describe('a dry fabric part is laid as prepreg: no wet layup or resin infusion route', () => {
  const woven = compositeMaterial('Carbon - Woven Prepreg - Plain Weave 3K');
  const fabric: CompositeMaterial = {
    ...woven,
    id: 'carbon-fabric',
    name: 'Carbon - Dry Woven Fabric - Plain 193gsm',
    form: 'Fabric',
    can: { hlu: false, atl: false, afp: false },
    columns: {
      ...woven.columns,
      areal_weight: 193,
      fibre_density: 1.76,
      cured_thickness: null,
    },
  };

  it('builds only the prepreg routes', () => {
    expect(COMPOSITES_ROUTES.map((r) => r.key)).toEqual([
      'hand_layup',
      'tape_layup',
      'fiber_placement',
    ]);
    const { routes, gaps } = buildCompositesRoutes(
      input({ material: woven, materials: [woven, fabric] }),
    );
    const keys = [...routes, ...gaps].map((r): string => r.key);
    expect(keys).not.toContain('wet_layup');
    expect(keys).not.toContain('resin_infusion');
  });

  it('lays a dry fabric part by hand with the same fibre prepreg, and names the swap', () => {
    const { routes } = buildCompositesRoutes(
      input({ material: fabric, materials: [woven] }),
    );
    const hand = routes.find((r) => r.key === 'hand_layup');
    expect(hand?.label).toBe(`Hand layup · autoclave cure · ${woven.name}`);
    expect(hand?.layupMaterial).toBe(woven.name);
    expect(hand?.warnings[0]).toBe(
      `Laid with ${woven.name}, the carbon prepreg this route lays: ${fabric.name} cannot be laid by Hand Layup.`,
    );
  });

  it('has no route when Raw Materials holds no prepreg of the fibre', () => {
    const { routes, gaps } = buildCompositesRoutes(
      input({ material: fabric, materials: [] }),
    );
    expect(routes).toEqual([]);
    expect(gaps.map((g) => g.key)).toEqual([
      'hand_layup',
      'tape_layup',
      'fiber_placement',
    ]);
    expect(gaps[0].reason).toContain('Raw Materials has no carbon material it can lay');
  });

  it('carries the layup tool as route tooling, never as a process line with no cycle time', () => {
    const tool = layupToolMaterialOf(
      [
        {
          Material: 'Aluminium',
          Default: true,
          PricePerM3Usd: 20000,
          PlateThicknessMm: 25,
          LifeCycles: 500,
          Source: 'test',
        },
      ],
      null,
    );
    const { routes } = buildCompositesRoutes(
      input({
        material: fabric,
        materials: [woven],
        layupTool: tool ? { tool, lifetimeParts: 5000 } : null,
      }),
    );
    const r = routes.find((x) => x.key === 'hand_layup');
    expect(r?.lines.some((l) => l.rateSource === 'tooling_amortization')).toBe(false);
    expect(r?.lines.some((l) => /layup tool/i.test(l.process))).toBe(false);
    expect(r?.tooling.map((t) => t.key)).toEqual(['layup-tool']);
  });
});

describe('the price of a ply material', () => {
  const row = {
    id: 'm',
    name: 'Carbon - Woven Prepreg - Plain Weave 3K',
    grade: null,
    material_type: 'Composites',
    cost_usa: 95.8,
    cost_units: 'Cost per Sq Meter',
  };
  const props = [
    { property_key: 'areal_weight', value_num: 193, value_text: null },
    { property_key: 'material_form', value_num: null, value_text: 'Ply' },
  ];

  it('is its price per m² (18.49 USD), not its price per kg (95.80 USD)', () => {
    expect(
      compositeMaterialOf({ ...row, base_cost_per_unit_usd: 18.49 }, props).columns
        .cost_per_m2,
    ).toBe(18.49);
    expect(compositeMaterialOf(row, props).columns.cost_per_m2).toBeCloseTo(18.4894, 4);
  });
});

describe('the bag consumables and the autoclave energy', () => {
  const rows = [
    {
      Location: 'India',
      Item: 'Peel Ply',
      Unit: 'm2',
      Price: 112,
      Currency: 'INR',
      Seller: 'S',
      Accessed: 'd',
    },
    {
      Location: 'India',
      Item: 'Release Film',
      Unit: 'm2',
      Price: 105,
      Currency: 'INR',
      Seller: 'S',
      Accessed: 'd',
    },
    {
      Location: 'India',
      Item: 'Breather',
      Unit: 'm2',
      Price: 173,
      Currency: 'INR',
      Seller: 'S',
      Accessed: 'd',
    },
    {
      Location: 'India',
      Item: 'Bag Film',
      Unit: 'm2',
      Price: 80,
      Currency: 'INR',
      Seller: 'S',
      Accessed: 'd',
    },
    {
      Location: 'India',
      Item: 'Sealant Tape',
      Unit: 'm',
      Price: 50,
      Currency: 'INR',
      Seller: 'S',
      Accessed: 'd',
    },
    {
      Location: 'USA',
      Item: 'Peel Ply',
      Unit: 'm2',
      Price: 8.86,
      Currency: 'USD',
      Seller: 'S',
      Accessed: 'd',
    },
    {
      Location: 'USA',
      Item: 'Release Film',
      Unit: 'm2',
      Price: 6.2,
      Currency: 'USD',
      Seller: 'S',
      Accessed: 'd',
    },
    {
      Location: 'USA',
      Item: 'Breather',
      Unit: 'm2',
      Price: 5.16,
      Currency: 'USD',
      Seller: 'S',
      Accessed: 'd',
    },
    {
      Location: 'USA',
      Item: 'Bag Film',
      Unit: 'm2',
      Price: 3.07,
      Currency: 'USD',
      Seller: 'S',
      Accessed: 'd',
    },
    {
      Location: 'USA',
      Item: 'Sealant Tape',
      Unit: 'm',
      Price: 0.93,
      Currency: 'USD',
      Seller: 'S',
      Accessed: 'd',
    },
  ];
  const toUsd = (v: number, c: string) =>
    c === 'USD' ? v : c === 'INR' ? v / 92.3 : null;
  const cycleEnergy = [
    { HoldTemperatureC: 120, EnergyKwh: 17.6, VesselM3: 4.5 },
    { HoldTemperatureC: 180, EnergyKwh: 53, VesselM3: 4.5 },
    { HoldTemperatureC: 320, EnergyKwh: 67, VesselM3: 4.5 },
  ];

  it('a cycle uses the measured energy at its hold temperature, in proportion to the vessel volume', () => {
    expect(autoclaveCycleKwh(cycleEnergy, 180, 4.5)?.kwh).toBeCloseTo(53, 6);
    expect(autoclaveCycleKwh(cycleEnergy, 150, 4.5)?.kwh).toBeCloseTo((17.6 + 53) / 2, 6);
    expect(autoclaveCycleKwh(cycleEnergy, 180, 1)?.kwh).toBeCloseTo(53 / 4.5, 6);
    expect(autoclaveCycleKwh(cycleEnergy, 400, 4.5)?.kwh).toBeCloseTo(67, 6);
    expect(autoclaveCycleKwh([], 180, 4.5)).toBeNull();
  });

  it("an India part uses India's listings in rupees, another location the USA's", () => {
    const india = bagConsumablePrices(rows, 'India', toUsd).prices;
    expect(india?.usd['Peel Ply']).toBeCloseTo(112 / 92.3, 6);
    expect(bagConsumablePrices(rows, 'Germany', toUsd).prices?.usd['Bag Film']).toBe(
      3.07,
    );
    expect(
      bagConsumablePrices(
        rows.filter((r) => r.Item !== 'Peel Ply'),
        'Germany',
        toUsd,
      ).prices,
    ).toBeNull();
  });

  it('costs the films over the tool area and the sealant over the bag perimeter', () => {
    const prices = bagConsumablePrices(rows, 'USA', toUsd).prices;
    if (!prices) throw new Error('no prices');
    const { usd } = bagConsumablesUsd(prices, 2_000_000, 3000);
    expect(usd).toBeCloseTo(2 * (8.86 + 6.2 + 5.16 + 3.07) + 3 * 0.93, 6);
  });

  it('the bag step charges them on its own tool area and bag perimeter, and the cure its measured energy per load', () => {
    const prices = bagConsumablePrices(rows, 'USA', toUsd).prices;
    const r = routeOf('hand_layup', {
      consumables: prices,
      energy: { usdPerKwh: 0.15, source: 'test tariff' },
      autoclaveEnergy: cycleEnergy,
    });
    const bag = r.lines.find((l) => l.process === 'Final Vacuum Bag');
    const toolArea = bag?.calculationTrace?.find(
      (t) => t.fieldName === 'Tool Area',
    )?.value;
    const perimeter = bag?.calculationTrace?.find(
      (t) => t.fieldName === 'Bag Perimeter',
    )?.value;
    expect(typeof toolArea).toBe('number');
    expect(bag?.otherCostPerPartUsd).toBeGreaterThan(0);
    const cure = r.lines.find((l) => l.process === 'Autoclave Cure');
    expect(cure?.otherCostPerPartUsd).toBeGreaterThan(0);
    expect(cure?.otherCostDetail).toContain('kWh per load');
    expect(Number(perimeter)).toBeGreaterThan(0);
  });
});

describe('the layup tool, amortized', () => {
  const rows = [
    {
      Material: 'Aluminium',
      Default: true,
      PricePerM3Usd: 20000,
      PlateThicknessMm: 25,
      LifeCycles: 500,
      Source: 'test',
    },
    {
      Material: 'Invar',
      Default: false,
      PricePerM3Usd: 250000,
      PlateThicknessMm: 12,
      LifeCycles: 2000,
      Source: 'test',
    },
  ];

  it('is the default material unless the Cost Guide names another', () => {
    expect(layupToolMaterialOf(rows, null)?.material).toBe('Aluminium');
    expect(layupToolMaterialOf(rows, 'invar')?.material).toBe('Invar');
    expect(layupToolMaterialOf(rows, 'Steel')?.material).toBe('Aluminium');
  });

  it('is face area x plate x price per volume, as many tools as the lifetime volume needs, over the lifetime volume', () => {
    const tool = layupToolMaterialOf(rows, null);
    if (!tool) throw new Error('no tool');
    const one = layupToolPerPart(tool, 1_000_000, 5000);
    expect(one.toolUsd).toBeCloseTo(1 * 0.025 * 20000, 6);
    expect(one.tools).toBe(10);
    expect(one.perPartUsd).toBeCloseTo((500 * 10) / 5000, 6);
    expect(layupToolPerPart(tool, 1_000_000, null).perPartUsd).toBeCloseTo(500 / 500, 6);
  });

  it('is route tooling on every route, never a process line, and the route no longer says the tool is not costed', () => {
    const tool = layupToolMaterialOf(rows, null);
    const r = routeOf('hand_layup', {
      layupTool: tool ? { tool, lifetimeParts: 5000 } : null,
    });
    expect(r.lines.some((l) => l.rateSource === 'tooling_amortization')).toBe(false);
    expect(r.lines.some((l) => /layup tool/i.test(l.process))).toBe(false);
    expect(r.tooling).toHaveLength(1);
    const [t] = r.tooling;
    expect(t.key).toBe('layup-tool');
    expect(t.amortizationParts).toBe(5000);
    expect(t.perPartUsd).toBeGreaterThan(0);
    expect(t.costUsd / t.amortizationParts).toBeCloseTo(t.perPartUsd, 4);
    expect(r.warnings.some((w) => w.includes('layup tool is not costed'))).toBe(false);
    const items = routeToolingItems({
      family: 'composite',
      compositesTooling: r.tooling,
    });
    expect(items).toEqual([
      expect.objectContaining({
        key: 'composites-layup-tool',
        toolingType: 'mold',
        investmentUsd: t.costUsd,
        amortizationParts: 5000,
      }),
    ]);
  });

  it('leaves the tooling empty when no tool material is staged', () => {
    const r = routeOf('hand_layup', { layupTool: null });
    expect(r.tooling).toEqual([]);
    expect(r.warnings.some((w) => w.includes('layup tool is not costed'))).toBe(true);
  });
});

describe('a ply nested on its roll', () => {
  const blank = { blankLengthMm: 350.8, blankWidthMm: 250.8, blankAreaMm2: 81590 };

  it('lays the batch across the usable width, turned when that takes less roll', () => {
    const nest = plyRollNest({
      ...blank,
      rollWidthMm: 1219.2,
      rollAllowanceMm: 100,
      quantity: 10,
    });
    expect(nest).toMatchObject({ acrossRoll: 3, turned: true });
    expect(nest?.rollLengthMm).toBeCloseTo(4 * 250.8, 6);
  });

  it('uses more of the roll as the batch grows, never over 100%', () => {
    const one = plyRollNest({
      ...blank,
      rollWidthMm: 1219.2,
      rollAllowanceMm: 100,
      quantity: 1,
    });
    const many = plyRollNest({
      ...blank,
      rollWidthMm: 1219.2,
      rollAllowanceMm: 100,
      quantity: 300,
    });
    expect(many?.utilizationPct).toBeGreaterThan(one?.utilizationPct ?? 0);
    expect(many?.utilizationPct).toBeLessThanOrEqual(100);
  });

  it('is not nested when the blank is wider than the roll either way', () => {
    expect(
      plyRollNest({
        ...blank,
        blankLengthMm: 1500,
        blankWidthMm: 1400,
        rollWidthMm: 1219.2,
        rollAllowanceMm: 100,
        quantity: 5,
      }),
    ).toBeNull();
  });
});

describe('the ply count limit', () => {
  it('refuses a stack above the limit, from the Cost Guide or from the geometry', () => {
    expect(plyStack(PLATE, 0.25, 12.7, { plyCount: 1e9 })).toHaveProperty('missing');
    expect(plyStack(PLATE, 0.25, 12.7, { plyCount: MAX_PLIES })).not.toHaveProperty(
      'missing',
    );
    expect(plyStack(PLATE, 1e-9, 12.7)).toHaveProperty('missing');
  });
});

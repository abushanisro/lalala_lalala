import {
  allCompositesMachines,
  compositeDrilling,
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
  compositeDrillData,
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
  trimSeconds,
  compositeCutFeatures,
  drillSeconds,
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
  openings: [],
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
const input = (over: Partial<CompositesRouteInput> = {}): CompositesRouteInput => ({
  ref: realCompositesReference(),
  spec: loadCompositesCalculatorSpec(),
  calculators: compositesCalculatorsByName(),
  material: compositeMaterial('Generic Ply Material'),
  coreMaterial: compositeMaterial('Generic Core Material'),
  part: PLATE,
  machinesByClass: allCompositesMachines(),
  scenario: { batchSize: 10, route: null },
  costContext: ZERO,
  ...over,
});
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
    expect(gaps.map((g) => g.key)).toEqual([
      'tape_layup',
      'fiber_placement',
      'wet_layup',
      'resin_infusion',
    ]);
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
    expect(gaps.map((g) => g.key).sort()).toEqual([
      'hand_layup',
      'resin_infusion',
      'tape_layup',
      'wet_layup',
    ]);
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

const DRILL = compositeDrilling();
const must = <T>(v: T | null | undefined, what: string): T => {
  if (v == null) throw new Error(`no ${what}`);
  return v;
};

describe('the drilling data for composites', () => {
  it('is the cut code 60.0 rows of tblDrillReamData that tblCuttingMaterialGroup names for the class composite', () => {
    expect(DRILL?.rows).toEqual([
      { minMm: 0.1, maxMm: 19.9, vcMPerMin: 150, feedMmPerRev: 0.1 },
      { minMm: 20, maxMm: 59.9, vcMPerMin: 150, feedMmPerRev: 0.12 },
      { minMm: 60, maxMm: 60, vcMPerMin: 150, feedMmPerRev: 0.152 },
    ]);
    expect(DRILL?.source).toBe('tblDrillReamData, FIBRE COMPOSITE (CUT CODE 60.0)');
    expect(compositeDrillData([], [])).toBeNull();
    expect(compositeDrillData(null, null)).toBeNull();
  });
});

describe('a thick part laid up as a flat stack: its router work is its CAD features', () => {
  const measured = compositePart({
    form: 'flat_stack',
    stack: { heightMm: 12.8, stockVolumeMm3: 10031.1, removedVolumeMm3: 4278.6 },
    toolAreaMm2: 783.68,
    bagAreaMm2: 783.68,
    trimLengthMm: 99.26,
    outerAreaMm2: 783.68,
    openingsAreaMm2: 72.36,
    openings: [{ areaMm2: 72.36, perimeterMm: 30.14, faceIds: [40, 41] }],
    holes: [],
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

  it('lays whole-outline plies through the stack: the bore is drilled, not cut out of the plies', () => {
    expect(ring.openingsAreaMm2).toBe(0);
    expect(ring.openings).toEqual([
      { areaMm2: 72.36, perimeterMm: 30.14, faceIds: [40, 41] },
    ]);
    const stack = plyStack(ring, 0.25, 12.7);
    if ('missing' in stack) throw new Error(stack.missing);
    expect(stack.plies).toHaveLength(51);
    expect(stack.core).toBeNull();
  });

  it('drills the round opening through the stack, timed from its own diameter and depth, and trims the outline: no CAM, no machining of the whole shape', () => {
    const r = routeOf('hand_layup', {
      part: ring,
      machinesByClass: routers(virtualRouter, namedRouter),
      drilling: DRILL,
    });
    expect(r.lines.slice(-2).map((l) => l.process)).toEqual([
      COMPOSITE_TRIMMING,
      COMPOSITE_DRILLING,
    ]);
    expect(r.lines.some((l) => l.process === 'Composite Machining')).toBe(false);
    expect(r.lines.some((l) => l.camTime)).toBe(false);
    const drill = must(r.lines.at(-1), 'drilling line');
    const d = 2 * Math.sqrt(72.36 / Math.PI);
    const sec = (12.8 / (((150 * 1000) / (Math.PI * d)) * 0.1)) * 60;
    expect(drill.cycleTimeMin).toBeCloseTo(sec / 60, 3);
    expect(drill.featureBreakdown).toEqual([
      {
        name: 'Bore 1: Ø9.6 mm x 12.8 mm',
        featureType: 'Drilled hole',
        timeSec: Math.round(sec * 100) / 100,
        count: 1,
        faceIds: [40, 41],
      },
    ]);
    expect(drill.actsOnWholePart).toBe(false);
    const trim = must(r.lines.at(-2), 'trim line');
    expect(trim.cycleTimeMin).toBeCloseTo(trimSeconds(99.26).sec / 60, 3);
    expect(trim.featureBreakdown?.map((f) => f.name)).toEqual(['Outline: 99.26 mm']);
    expect(r.complete).toBe(true);
    expect(r.lines.some((l) => l.process === 'No Cost Feature')).toBe(false);
  });

  it('chooses a named router over a generic reference (Virtual) one of the same rate, and says so', () => {
    const r = routeOf('hand_layup', {
      part: ring,
      machinesByClass: routers(virtualRouter, namedRouter),
      drilling: DRILL,
    });
    const drill = must(r.lines.at(-1), 'drilling line');
    expect(drill.mhrId).toBe('router-n');
    expect(drill.machineChoice?.rule).toContain('of them the named machines');
    const only = routeOf('hand_layup', {
      part: ring,
      machinesByClass: routers(virtualRouter),
      drilling: DRILL,
    });
    expect(only.lines.at(-1)?.mhrId).toBe('router-v');
  });

  it('with no drilling data on file the router cuts the bore round, as part of the trim, and says why', () => {
    const r = routeOf('hand_layup', {
      part: ring,
      machinesByClass: routers(namedRouter),
    });
    expect(r.lines.some((l) => l.process === COMPOSITE_DRILLING)).toBe(false);
    const trim = must(r.lines.at(-1), 'trim line');
    expect(trim.process).toBe(COMPOSITE_TRIMMING);
    expect(trim.cycleTimeMin).toBeCloseTo(trimSeconds(99.26 + 30.14).sec / 60, 3);
    expect(trim.featureBreakdown?.map((f) => f.name)).toEqual([
      'Outline: 99.26 mm',
      'Bore 1: Ø9.6 mm: 30.14 mm edge',
    ]);
    expect(
      trim.calculationTrace?.find((t) => t.fieldName === 'Bore 1: Ø9.6 mm')?.source,
    ).toContain('no drilling data on file');
  });

  it("reads the engine's flat stack as auto-fill stores it, with each hole and opening and their faces", () => {
    const stored = compositeLaminateOf({
      extraction_version: 'composites-3',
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
      },
      curvature: { average_per_m: 0 },
      holes: [{ diameter_mm: 4, depth_mm: 12.8, face_ids: [50] }, { diameter_mm: 0 }],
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
      extractionVersion: 'composites-3',
      form: 'flat_stack',
      openingsAreaMm2: 72.36,
      openings: [{ areaMm2: 72.36, perimeterMm: 30.14, faceIds: [40, 41] }],
      holes: [{ diameterMm: 4, depthMm: 12.8, faceIds: [50] }],
    });
    const { part } = compositePart(stored);
    expect(part?.holes).toEqual([{ diameterMm: 4, depthMm: 12.8, faceIds: [50] }]);
    expect(part?.openingsAreaMm2).toBe(0);
    expect(compositeLaminateOf({ form: 'flat_stack' })).toBeNull();
  });

  it('a laminate shell is trimmed on a router along its outline, with nothing to drill', () => {
    const r = routeOf('hand_layup');
    expect(r.lines.some((l) => l.process === 'No Cost Feature')).toBe(false);
    expect(r.lines.some((l) => l.process === COMPOSITE_DRILLING)).toBe(false);
    const trim = r.lines.find((l) => l.process === COMPOSITE_TRIMMING);
    expect(trim?.machineClass).toBe(COMPOSITES_CLASS.router);
    const { sec, feedMmPerMin } = trimSeconds(1000);
    expect(feedMmPerMin).toBeCloseTo(((128.4 * 1000) / (Math.PI * 6)) * 4 * 0.072, 6);
    expect(trim?.cycleTimeMin).toBeCloseTo(sec / 60, 3);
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

describe('the router work of a laminate is read from its CAD holes and openings', () => {
  const plate: CompositePart = {
    ...PLATE,
    holes: [
      { diameterMm: 6, depthMm: 3, faceIds: [20] },
      { diameterMm: 80, depthMm: 3, faceIds: [21] },
    ],
    openings: [
      { areaMm2: Math.PI * 9, perimeterMm: Math.PI * 6, faceIds: [20] },
      { areaMm2: 2000, perimeterMm: 180, faceIds: [30, 31, 32, 33] },
      { areaMm2: Math.PI * 1600, perimeterMm: Math.PI * 80, faceIds: [21] },
    ],
  };

  it('a hole and the opening it leaves in the outline are one feature; a square cut-out and a hole past the largest drill are routed', () => {
    const { drilled, routed } = compositeCutFeatures(plate, DRILL);
    expect(drilled.map((f) => [f.name, f.from, f.faceIds])).toEqual([
      ['Hole 1: Ø6 mm x 3 mm', 'hole', [20]],
    ]);
    expect(routed.map((f) => [f.name, f.faceIds])).toEqual([
      ['Hole 2: Ø80 mm', [21]],
      ['Cut-out 2: 2000 mm²', [30, 31, 32, 33]],
    ]);
    expect(routed[0]?.perimeterMm).toBeCloseTo(Math.PI * 80, 6);
    expect(routed[0]?.why).toContain('larger than the largest drill on file (60 mm)');
    expect(routed[1]?.why).toBe('not round: the router cuts its edge');
  });

  it('the trim line cuts the outline and the routed edges; the drilling line names each hole with its faces', () => {
    const r = routeOf('hand_layup', { part: plate, drilling: DRILL });
    const trim = must(
      r.lines.find((l) => l.process === COMPOSITE_TRIMMING),
      'trim line',
    );
    expect(trim.cycleTimeMin).toBeCloseTo(
      trimSeconds(1000 + Math.PI * 80 + 180).sec / 60,
      3,
    );
    expect(trim.featureBreakdown?.map((f) => f.featureType)).toEqual([
      'Trim edge',
      'Cut-out',
      'Cut-out',
    ]);
    const drill = must(
      r.lines.find((l) => l.process === COMPOSITE_DRILLING),
      'drilling line',
    );
    expect(drill.featureBreakdown?.map((f) => [f.name, f.faceIds])).toEqual([
      ['Hole 1: Ø6 mm x 3 mm', [20]],
    ]);
  });

  it("a drill is held at the machine's spindle limit", () => {
    const row = must(DRILL?.rows[0], 'drill row');
    const free = drillSeconds({ diameterMm: 1, depthMm: 3, row }, null);
    expect(free.limited).toBe(false);
    expect(free.rpm).toBeCloseTo((150 * 1000) / Math.PI, 6);
    const held = drillSeconds({ diameterMm: 1, depthMm: 3, row }, 24000);
    expect(held.limited).toBe(true);
    expect(held.rpm).toBe(24000);
    expect(held.sec).toBeCloseTo((3 / (24000 * 0.1)) * 60, 6);
  });
});

describe('CAM is not part of a composite', () => {
  it('is required for stock machining, never for a composite laminate or flat stack', () => {
    expect(camRequired('composite', 'Composites')).toBe(false);
    expect(camRequired('composite', 'Stock Machining')).toBe(false);
    expect(camRequired('milled', 'Stock Machining')).toBe(true);
  });
});

describe('which composites analyses are measured again', () => {
  it('a laminate measured before the flat stack (composites-1) or not at all is measured again; the current one is not', () => {
    const stale = (summary: Record<string, unknown>) =>
      predatesProcessMeasurement(summary, 'Composites', 'composite');
    expect(stale({ compositeLaminate: { extractionVersion: 'composites-1' } })).toBe(
      true,
    );
    expect(stale({})).toBe(true);
    expect(
      stale({ compositeLaminate: { extractionVersion: COMPOSITES_EXTRACTION_VERSION } }),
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
    expect(gaps.map((g) => g.key)).toEqual(['wet_layup', 'resin_infusion']);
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

describe("wet layup and resin infusion, laid with the same fibre's dry fabric and cured in an oven", () => {
  const woven = compositeMaterial('Carbon - Woven Prepreg - Plain Weave 3K');
  const fabric: CompositeMaterial = {
    ...woven,
    id: 'carbon-fabric',
    name: 'Carbon - Dry Woven Fabric - Plain 193gsm',
    form: 'Fabric',
    columns: {
      ...woven.columns,
      areal_weight: 193,
      material_width: 1270,
      fibre_density: 1.76,
      cost_per_m2: 24.54,
      cured_thickness: null,
    },
  };
  const resin = (
    use: string,
    density: number,
    perKg: number,
    viscosity: number,
  ): CompositeMaterial => ({
    ...woven,
    id: `resin-${use}`,
    name: `Epoxy - ${use} Resin`,
    form: 'Resin',
    resinUse: use,
    columns: {
      cost_per_kg: perKg,
      density_kg_m3: density,
      viscosity_mpas: viscosity,
      cure_hold_temperature: 49,
      cure_dwell_time: 480,
      cure_temperature_ramp_up_rate: 2,
      cure_temperature_ramp_down_rate: 2,
    },
  });
  const resins = [
    resin('infusion', 1140, 32.96, 245),
    resin('laminating', 1160, 23.52, 475),
  ];
  const wetInfusion = {
    'Wet Layup Rate': 3.45,
    'Dry Fabric Layup Rate': 8,
    'Peel Ply Rate': 20,
    'Flow Medium Rate': 10,
    'Flow Medium Coverage': 0.85,
    'Feed Line Rate': 7.5,
    'Vacuum Line Rate': 20,
    'Tack Tape Rate': 90,
    'Vacuum Bag Rate': 7.5,
    'Pull Vacuum Rate': 45,
    'Leak Check Rate': 30,
    'Debag Rate': 20,
    'Wet Layup Fibre Volume Fraction': 0.32,
    'Infusion Fibre Volume Fraction': 0.51,
    'Flow Medium Permeability': 1.7e-9,
    'Infusion Pressure': 100000,
  };
  const oven: SandMachine = {
    id: 'oven-1',
    name: 'Cure Oven - 1m x 1m x 2m',
    machineClass: COMPOSITES_CLASS.oven,
    machineRatePerHr: 1.05,
    rateSource: 'stored',
    assumedDefaults: [],
    labourRatePerHr: 0,
    operators: 0,
    setupTimeHr: 0,
    preferred: false,
    virtual: false,
    powerKw: 12,
    specs: { oven_length_mm: 1000, oven_width_mm: 1000, oven_height_mm: 2000 },
    location: 'India',
  };
  const built = () =>
    buildCompositesRoutes(
      input({
        material: woven,
        materials: [woven, fabric],
        resins,
        wetInfusion,
        machinesByClass: { ...allCompositesMachines(), [COMPOSITES_CLASS.oven]: [oven] },
      }),
    );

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
        material: woven,
        materials: [woven, fabric],
        resins,
        wetInfusion,
        machinesByClass: { ...allCompositesMachines(), [COMPOSITES_CLASS.oven]: [oven] },
        layupTool: tool ? { tool, lifetimeParts: 5000 } : null,
      }),
    );
    for (const key of ['wet_layup', 'resin_infusion']) {
      const r = routes.find((x) => x.key === key);
      expect(r?.lines.some((l) => l.rateSource === 'tooling_amortization')).toBe(false);
      expect(r?.lines.some((l) => /layup tool/i.test(l.process))).toBe(false);
      expect(r?.tooling.map((t) => t.key)).toEqual(['layup-tool']);
    }
  });

  it('prices both for a woven prepreg part, with the carbon dry fabric and the right epoxy', () => {
    const { routes } = built();
    const wet = routes.find((r) => r.key === 'wet_layup');
    const lri = routes.find((r) => r.key === 'resin_infusion');
    expect(wet?.layupMaterial).toBe(
      'Carbon - Dry Woven Fabric - Plain 193gsm + Epoxy - laminating Resin',
    );
    expect(lri?.layupMaterial).toBe(
      'Carbon - Dry Woven Fabric - Plain 193gsm + Epoxy - infusion Resin',
    );
    expect(wet?.complete).toBe(true);
    expect(lri?.complete).toBe(true);
    expect(wet?.lines.map((l) => l.process)).toContain('Oven Cure');
    expect(lri?.lines.map((l) => l.process)).toContain('Resin Infusion');
  });

  it('a ply is thicker at the wet layup fibre fraction than infused, so a wet laminate needs fewer plies', () => {
    const { routes } = built();
    const plies = (k: string) => routes.find((r) => r.key === k)?.stack.plies.length ?? 0;
    expect(193 / (1.76 * 1000 * 0.32)).toBeCloseTo(0.3427, 3);
    expect(plies('wet_layup')).toBe(Math.round(3 / (193 / (1.76 * 1000 * 0.32))));
    expect(plies('resin_infusion')).toBeGreaterThan(plies('wet_layup'));
  });

  it('infusion fills by Darcy across the flow length, and the resin is costed from the fibre fraction', () => {
    const lri = built().routes.find((r) => r.key === 'resin_infusion');
    const line = lri?.lines.find((l) => l.process === 'Resin Infusion');
    const fill = line?.calculationTrace?.find((t) => t.fieldName === 'Resin fill');
    const flowM = (200 + 2 * 150) / 1000;
    expect(Number(fill?.value)).toBeCloseTo(
      (0.245 * 0.49 * flowM ** 2) / (2 * 1.7e-9 * 100000),
      1,
    );
    expect(lri?.warnings.some((w) => w.startsWith('Resin:'))).toBe(true);
    expect(line?.otherCostPerPartUsd ?? 0).toBe(0);
  });

  it('the oven cures as many tools as fit its floor, the cycle from the resin', () => {
    const wet = built().routes.find((r) => r.key === 'wet_layup');
    const cure = wet?.lines.find((l) => l.process === 'Oven Cure');
    const tool = [300 + 300, 200 + 300];
    const n = Math.floor(1000 / tool[0]) * Math.floor(1000 / tool[1]);
    expect(wet?.partsPerLoad).toBe(n);
    expect(cure?.cycleTimeMin).toBeGreaterThan(480 / n);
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

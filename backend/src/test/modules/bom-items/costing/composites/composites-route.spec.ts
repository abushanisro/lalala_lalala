import {
  allCompositesMachines,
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
  flatStackBoxMm,
} from '../../../../../modules/bom-items/costing/composites/composites-cost.service';
import {
  COMPOSITE_MACHINING,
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
  type CompositePart,
  type CompositesRoute,
  type CompositeMaterial,
  type CompositesRouteInput,
  type RouteCamTime,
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
  holeCount: 0,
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

describe('a thick part laid up as a flat stack and machined', () => {
  const measured = compositePart({
    form: 'flat_stack',
    stack: { heightMm: 12.8, stockVolumeMm3: 10031.1, removedVolumeMm3: 4278.6 },
    toolAreaMm2: 783.68,
    bagAreaMm2: 783.68,
    trimLengthMm: 99.26,
    outerAreaMm2: 783.68,
    openingsAreaMm2: 72.58,
    footprintMm: [31.6, 31.58],
    heightMm: 12.8,
    levels: [{ thicknessMm: 12.8, regionAreaMm2: 783.68, regionPerimeterMm: 99.26 }],
  }).part;
  if (!measured) throw new Error('the flat stack was not read');
  const ring: CompositePart = measured;

  it('lays whole-outline plies through the stack: the hole is machined, not cut out of the plies', () => {
    expect(ring.openingsAreaMm2).toBe(0);
    expect(ring.machining).toEqual({
      heightMm: 12.8,
      stockVolumeMm3: 10031.1,
      removedVolumeMm3: 4278.6,
    });
    const stack = plyStack(ring, 0.25, 12.7);
    if ('missing' in stack) throw new Error(stack.missing);
    expect(stack.plies).toHaveLength(51);
    expect(stack.core).toBeNull();
  });

  const router: SandMachine = {
    id: 'router-1',
    name: 'Virtual 3 Axis Router - Small',
    machineClass: COMPOSITES_CLASS.router,
    machineRatePerHr: 2,
    rateSource: 'stored',
    assumedDefaults: [],
    labourRatePerHr: 3,
    operators: 1,
    setupTimeHr: 0,
    preferred: false,
    virtual: true,
    powerKw: null,
    specs: {},
    location: 'India',
  };
  const machinesWithRouter = () => ({
    ...allCompositesMachines(),
    [COMPOSITES_CLASS.router]: [router],
  });
  const cam: RouteCamTime = {
    source: 'generated',
    programs: ['model-setup-1.nc'],
    machineName: router.name,
    millMin: 6,
    drillMin: 1,
    tapMin: 0,
    operations: [
      {
        name: 'Rough Milling',
        program: 'model-setup-1.nc',
        timeSec: 420,
        holes: 0,
        place: 0,
      },
    ],
    unreachedPct: 0,
    notes: [],
  };

  it('machines the stack on a router for its CAM time: 7 min at the router rate, the programs on the line', () => {
    const r = routeOf('hand_layup', {
      part: ring,
      machinesByClass: machinesWithRouter(),
      camTimeOn: (id) => (id === router.id ? cam : null),
    });
    const last = r.lines.at(-1);
    expect(last?.process).toBe(COMPOSITE_MACHINING);
    expect(last?.machineClass).toBe(COMPOSITES_CLASS.router);
    expect(last?.mhrId).toBe('router-1');
    expect(last?.cycleTimeMin).toBeCloseTo(7, 3);
    expect(last?.totalCost).toBeGreaterThan(0);
    expect(last?.camTime?.programs).toEqual(['model-setup-1.nc']);
    expect(r.complete).toBe(true);
    expect(r.lines.some((l) => l.process === 'No Cost Feature')).toBe(false);
  });

  it('lists every CAM operation on the machining line with its own time and the faces it cuts, never one line for all', () => {
    const drilled: RouteCamTime = {
      ...cam,
      operations: [
        { name: 'ROUGH Z-LEVEL - END MILL D6', operation: 'Rough Milling', program: 'model-setup-1.nc', timeSec: 300, holes: 0, place: 0, faceIds: [3, 4] },
        { name: 'DRILL D5 - 4 holes', operation: 'Drilling', program: 'model-setup-1.nc', timeSec: 60, holes: 4, place: 1, faceIds: [10, 11, 12, 13] },
        { name: 'TRIM OUTLINE - ROUTER D6', operation: 'Contour Milling', program: 'model-setup-1.nc', timeSec: 60, holes: 0, place: 2 },
      ],
    };
    const r = routeOf('hand_layup', {
      part: ring,
      machinesByClass: machinesWithRouter(),
      camTimeOn: (id) => (id === router.id ? drilled : null),
    });
    const line = r.lines.find((l) => l.process === COMPOSITE_MACHINING);
    expect(line?.featureBreakdown).toEqual([
      { name: 'ROUGH Z-LEVEL - END MILL D6', featureType: 'Rough Milling', timeSec: 300, count: 1, faceIds: [3, 4] },
      { name: 'DRILL D5 - 4 holes', featureType: 'Drilling', timeSec: 60, count: 4, faceIds: [10, 11, 12, 13] },
      { name: 'TRIM OUTLINE - ROUTER D6', featureType: 'Contour Milling', timeSec: 60, count: 1 },
    ]);
  });

  it('before CAM has run the machining waits on its programs (a gap, not a No Cost Feature) and names the router they are made for', () => {
    const r = routeOf('hand_layup', {
      part: ring,
      machinesByClass: machinesWithRouter(),
    });
    const last = r.lines.at(-1);
    expect(last?.process).toBe(COMPOSITE_MACHINING);
    expect(last?.physicsGap).toBeTruthy();
    expect(last?.mhrId).toBe('router-1');
    expect(r.complete).toBe(false);
  });

  it("reads the engine's flat stack as auto-fill stores it", () => {
    const stored = compositeLaminateOf({
      extraction_version: 'composites-2',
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
        openings: [{ area_mm2: 72.58 }],
        footprint_mm: [31.6, 31.579],
        height_mm: 12.8,
      },
      curvature: { average_per_m: 0 },
      holes: [],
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
      extractionVersion: 'composites-2',
      form: 'flat_stack',
      openingsAreaMm2: 72.58,
    });
    const { part } = compositePart(stored);
    expect(part?.machining?.removedVolumeMm3).toBe(4278.6);
    expect(part?.openingsAreaMm2).toBe(0);
    expect(compositeLaminateOf({ form: 'flat_stack' })).toBeNull();
  });

  it('a laminate shell has no machining line, and is trimmed on a router along its outline', () => {
    const r = routeOf('hand_layup');
    expect(r.lines.some((l) => l.process === 'No Cost Feature')).toBe(false);
    expect(r.lines.some((l) => l.process === COMPOSITE_MACHINING)).toBe(false);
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

describe('CAM for a machined flat stack', () => {
  const summary = {
    compositeLaminate: {
      form: 'flat_stack',
      footprintMm: [31.6, 31.58],
      heightMm: 12.8,
      stack: { heightMm: 12.8, removedVolumeMm3: 4278.6 },
    },
  };
  const item = {
    familyClassification: 'composite',
    scenarioOverrides: { processGroup: 'Composites' },
    featureGraph: { classification: { family: 'composite' }, summary },
  };

  it('is required for a composite flat stack with material to remove, not for a shell or another process', () => {
    expect(camRequired('composite', 'Composites', summary)).toBe(true);
    expect(
      camRequired('composite', 'Composites', {
        compositeLaminate: { form: 'shell', stack: null },
      }),
    ).toBe(false);
    expect(camRequired('composite', 'Stock Machining', summary)).toBe(false);
    expect(camRequired('milled', 'Stock Machining')).toBe(true);
  });

  it('cuts from the stack: its footprint by its height', () => {
    expect(flatStackBoxMm(item)).toEqual([31.6, 31.58, 12.8]);
    expect(
      flatStackBoxMm({ ...item, scenarioOverrides: { processGroup: 'Stock Machining' } }),
    ).toBeNull();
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
    expect(JSON.stringify(layup(tow))).toContain(`"value":${Math.round(band * 100) / 100}`);
    expect(layup(tape)?.featureBreakdown?.map((f) => f.name.split(' ')[0])).toEqual([
      '0°',
      '45°',
      '-45°',
      '90°',
    ]);
    expect(layup(tape)?.cycleTimeMin).not.toBeCloseTo(layup(tow)?.cycleTimeMin ?? 0, 1);
    expect(tape?.warnings.some((w) => w.startsWith('Material laid by the head'))).toBe(true);
    expect(tow?.warnings.some((w) => w.startsWith('Material laid by the head'))).toBe(true);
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
      [{ Material: 'Aluminium', Default: true, PricePerM3Usd: 20000, PlateThicknessMm: 25, LifeCycles: 500, Source: 'test' }],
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
    const items = routeToolingItems({ family: 'composite', compositesTooling: r.tooling });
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

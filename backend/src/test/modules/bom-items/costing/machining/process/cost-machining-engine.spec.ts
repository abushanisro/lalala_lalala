import type { CalculationTraceStep } from '../../../../../../modules/bom-items/dto/cost-breakdown.dto';
import type { OperationLine } from '../../../../../../modules/bom-items/costing/machining/operation/operation-sequencer';
import { calculatorInputSteps } from '../../../../../../modules/bom-items/costing/machining/process/machining-trace';
import {
  detectMaterialClass,
  computeMillingCostSummary,
  computeTurningCostSummary,
  computeSurfaceTreatmentLine,
  meetsRequiredMilledClass,
  checkMachiningCapability,
  NO_STOCK_WARNING,
  largestDrillMm,
  type MachiningCostInput,
  type MachineClassId,
} from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { matchSurfaceTreatmentCallout } from '../../../../../../modules/bom-items/costing/surface/surface-treatment-engine';
import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';

const CALCS = specAsCalculators();
const REMOVAL_RATE: Record<string, number> = {
  aluminum: 60000, mild_steel: 12000, stainless: 5000, titanium: 3000, copper_alloy: 40000, tool_steel: 3000, plastic: 150000,
};

// A line whose real inputs are missing stays visible with a gap — never
// omitted, never estimated.
function expectGapLine(result: { processLines: any[]; warnings: string[] }, process: string) {
  const line = result.processLines.find((l) => l.process === process);
  expect(line).toBeDefined();
  expect(line.cycleTimeMin).toBe(0);
  expect(line.physicsGap?.gapType).toBe('unsupported_operation');
  expect(result.warnings.some((w) => w.includes(process) && w.includes('not priced'))).toBe(true);
}
import { realCapabilityRules, realGrindingParams, realGroovingTable, realKeywayBroachReference, realPartoffTable, realSurfaceGrindingParams } from '../real-reference-tables';
import type { TurnedGroove } from '../../../../../../modules/bom-items/costing/machining/operation/turned-grooves';
import { TEST_INR_PER_USD, workbookFixture } from '../workbook-fixture';
import { timeOperations } from '../../../../../../modules/bom-items/costing/machining/operation/time-operations';

const TAPPING = workbookFixture();
// Finishing-process rules from the real staged files (capability-rules.ts).
const RULES = realCapabilityRules();

// Machine classes are now DB-discovered (MachineClassId), not a fixed
// TypeScript union — this test file still uses the historical literal
// class names as fixture values, cast through this helper the same way
// production code casts a discovery-query result (assertKnownMachineClass).
const mc = (value: string): MachineClassId => value as MachineClassId;
import { EMPTY_CAPABILITY } from '../../../../../../modules/bom-items/costing/shared/capability/machine-selection/seed-registry';
import type { MachineCapability } from '../../../../../../modules/bom-items/costing/shared/capability/machine-selection/seed-registry';
import { buildOperationSequence } from '../../../../../../modules/bom-items/costing/machining/operation/operation-sequencer';
import type { MHRRateInput } from '../../../../../../modules/bom-items/costing/shared/core/cost-engine';
import { findRouteDataGaps } from '../../../../../../modules/bom-items/costing/shared/core/engine-kernel';
import {
  shapeRankForFamily,
  isDiscouragedShapeForFamily,
} from '../../../../../../modules/raw-materials/constants/material-shape-ranking';
import { DEBURR } from '../deburr-fixture';
import { realWorkholdingItemPrices, realWorkholdingReference } from '../workholding/workholding-reference';

// The stock a fixture part is cut from, unless the test states one: a billet of the part's own box. The engine sizes no stock itself (the
// stock model chooses it, costing/stock), so every test that prices a part gives it one.
const boxBillet = (l: number, w: number, h: number) => ({ form: 'billet', sizeLabel: `${l}×${w}×${h} billet`, billetVolMm3: l * w * h, utilizationPct: null });

function rate(value: number, overrides: Partial<MHRRateInput> = {}): MHRRateInput {
  return {
    rate: value,
    source: 'mhr_database',
    machineClass: '3_axis_mill',
    machineName: 'Test VMC',
    commodityCode: 'CNC-VMC-3AX',
    // The test machine's own spindle limit and rapid traverse rate (mhr_records.specs, migrations 1136 and 1141).
    maxSpindleRpm: 8000,
    rapidTraverseMmPerMin: 30000,
    ...overrides,
  };
}

const finishingCutter = (teeth: number, cuttingSpeedMPerMin: number, feedPerToothPerDiameter: number) => ({ toolDiameterMm: 10, teeth, cuttingSpeedMPerMin, feedPerToothPerDiameter });
const FINISHING_CUTTER: Record<string, ReturnType<typeof finishingCutter>> = {
  aluminum: finishingCutter(3, 183, 0.008), copper_alloy: finishingCutter(3, 91, 0.008), plastic: finishingCutter(2, 183, 0.012), mild_steel: finishingCutter(4, 76, 0.008),
  stainless: finishingCutter(4, 61, 0.004), titanium: finishingCutter(4, 46, 0.004), tool_steel: finishingCutter(4, 46, 0.004),
};

// RMP-00028-A boom clamp analog: 83×62×32 mm aluminium, 107 holes, M4 taps
function milledInput(overrides: Partial<MachiningCostInput> = {}): MachiningCostInput {
  const input: MachiningCostInput = {
    deburr: DEBURR,
    volume: 100_000,
    surfaceArea: 40_000,
    maxLength: 83,
    maxWidth: 62,
    maxHeight: 32,
    holeCount: 107,
    holeGroups: [{ diameter_mm: 4, count: 107, depth_mm: 10 }],
    pocketCount: 4,
    materialGrade: 'AL6061-T6',
    materialCostPerKg: 350,
    materialDensityKgM3: 2700,
    materialSource: 'db',
    threads: [{ size: 'M4', count: 12 }],
    tightestToleranceMm: 0.05,
    gdtFeatureCount: 2,
    batchSize: 60,
    family: 'milled',
    finishedWeightKg: 0.27,
    mhrRate: rate(900),
    tappingRate: rate(900, { machineClass: 'tapping' }),
    deburrRate: rate(300, { machineClass: 'deburring', machineName: null }),
    inspectionRate: rate(450, {
      machineClass: 'cmm', machineName: null, commodityCode: null,
    }),
    surfaceTreatment: null,
    machiningCalculators: CALCS,
    capabilityRules: RULES,
    location: 'India',
    ...overrides,
  };
  if (!('blankResult' in overrides)) input.blankResult = boxBillet(input.maxLength, input.maxWidth, input.maxHeight);
  // The removal rate of the part's material class, as tblMillingRemovalRate stages it (migration 1036), unless the test sets one.
  if (!('millingRemovalRateMm3PerMin' in overrides)) input.millingRemovalRateMm3PerMin = REMOVAL_RATE[detectMaterialClass(input.materialGrade)];
  // The finishing end mill of the part's material class, as tblMillingFinishing stages it, unless the test sets one.
  if (!('millingFinishing' in overrides)) input.millingFinishing = FINISHING_CUTTER[detectMaterialClass(input.materialGrade)] ?? null;
  // The machining variables' rapidTransferDistanceFactor (migration 639), unless the test sets one.
  if (!('rapidTransferDistanceFactor' in overrides)) input.rapidTransferDistanceFactor = 0.5;
  return input;
}

// The mill line's moves between its operations (migration 1142): a 4.2 s tool change for each cutter (Haas VF-2 tool-to-tool, migration
// 1158), and a rapid move to each feature of 0.5 x the part's 83 mm box length at the test mill's 30 000 mm/min (0.083 s each).
const moves = (tools: number, visits: number, boxMm = 83) => tools * 4.2 + visits * ((0.5 * boxMm) / 30000) * 60;

describe('computeMillingCostSummary — billet and chip loss', () => {
  it('the billet is the stock chosen for the part', () => {
    const result = computeMillingCostSummary(milledInput(), mc('3_axis_mill'));
    expect(result.materialRemoval!.billetWeightKg).toBeCloseTo(((83 * 62 * 32) / 1e9) * 2700, 3);
  });

  it('clamps utilization at 100% and warns when CAD volume exceeds the billet', () => {
    // Impossible data: part heavier than any billet the bbox can supply
    const result = computeMillingCostSummary(
      milledInput({ finishedWeightKg: 5.0 }),
      mc('3_axis_mill'),
    );
    expect(result.materialRemoval!.utilizationPct).toBeLessThanOrEqual(100);
    expect(result.materialRemoval!.chipScrapPct).toBeGreaterThanOrEqual(0);
  });

  it('warns on inconsistent CAD volume (volume > billet)', () => {
    const result = computeMillingCostSummary(
      milledInput({ volume: 999_999_999 }),
      mc('3_axis_mill'),
    );
    expect(result.warnings.some((w) => w.includes('volume exceeds'))).toBe(true);
  });

  it('warns when chip loss exceeds 65%', () => {
    const result = computeMillingCostSummary(
      milledInput({ finishedWeightKg: 0.05 }),
      mc('3_axis_mill'),
    );
    expect(result.materialRemoval!.chipScrapPct).toBeGreaterThan(65);
    expect(result.warnings.some((w) => w.includes('Chip loss'))).toBe(true);
  });

  it('folds fixture cost into CNC Milling setupCost (no separate Setup or Fixture process line)', () => {
    const india = computeMillingCostSummary(milledInput({ location: 'India' }), mc('3_axis_mill'));
    const usa = computeMillingCostSummary(milledInput({ location: 'USA' }), mc('3_axis_mill'));
    // Fixture is no longer a standalone process line
    expect(india.processLines.find((l) => l.process === 'Fixture')).toBeUndefined();
    expect(usa.processLines.find((l) => l.process === 'Fixture')).toBeUndefined();
    // "Setup" is no longer a standalone process line either (2026-09-18) —
    // it's folded into the first real line (CNC Milling) instead.
    expect(india.processLines.find((l) => l.process === 'Setup')).toBeUndefined();
    expect(usa.processLines.find((l) => l.process === 'Setup')).toBeUndefined();
    // Setup/fixture cost lives on the CNC Milling line itself. This fixture
    // supplies no fixtureUnitCostLocal and its rate carries no real
    // setup_time_hr, so that folded setupCost is genuinely 0 (setup not costed).
    const indiaMilling = india.processLines.find((l) => l.machineClass === '3_axis_mill')!;
    const usaMilling = usa.processLines.find((l) => l.machineClass === '3_axis_mill')!;
    expect(indiaMilling.setupCost).toBe(0);
    expect(usaMilling.setupCost).toBe(0);
    expect(indiaMilling.setupTimeSource).toBe('none');
    expect(usaMilling.setupTimeSource).toBe('none');
  });

  it('prices the tapping line at the machine rate it was given (rigid tapping inheritance)', () => {
    const result = computeMillingCostSummary(
      milledInput({ tappingRate: rate(900, { machineClass: 'tapping', machineName: 'Makino V56i' }) }),
      mc('3_axis_mill'),
    );
    const tapping = result.processLines.find((l) => l.process === 'Tapping')!;
    expect(tapping.hourlyRate).toBe(900);
    expect(tapping.machineName).toBe('Makino V56i');
  });

  // Reported: a machined part's Tapping, run on the lathe that turned it, was
  // labelled "Sheet Metal / Drilling / Tapping" — tapping's own catalog row —
  // instead of the lathe's Machining category.
  it('takes the host machine\'s Process/Category for tapping inherited onto it, with Tapping as the operation', () => {
    const identities = {
      tapping: { processGroup: 'Sheet Metal', processRoute: 'Drilling', operation: 'Tapping' },
      '3_axis_mill': { processGroup: 'Machining', processRoute: '3 Axis Mill', operation: 'Bulk Milling' },
    };
    const result = computeMillingCostSummary(
      milledInput({
        tappingRate: rate(900, { machineClass: 'tapping', hostMachineClass: '3_axis_mill', machineName: 'Makino V56i' }),
        processIdentityByMachineClass: identities,
      }),
      mc('3_axis_mill'),
    );
    const tapping = result.processLines.find((l) => l.process === 'Tapping')!;
    expect(tapping.processGroup).toBe('Machining');
    expect(tapping.processRoute).toBe('3 Axis Mill');
    expect(tapping.operation).toBe('Tapping');
    expect(tapping.hostMachineClass).toBe('3_axis_mill');
    expect(tapping.machineClass).toBe('tapping');
  });

  it('leaves a tapping line with no host on file unlabelled rather than borrowing tapping\'s Sheet Metal row', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tappingRate: rate(900, { machineClass: 'tapping', hostMachineClass: '3_axis_mill' }),
        processIdentityByMachineClass: { tapping: { processGroup: 'Sheet Metal', processRoute: 'Drilling', operation: 'Tapping' } },
      }),
      mc('3_axis_mill'),
    );
    const tapping = result.processLines.find((l) => l.process === 'Tapping')!;
    expect(tapping.processGroup).toBeUndefined();
  });
});

describe('a milled part with no feature data: faced, bulk milled, drilled and bored, each by its calculator, its steps on the line', () => {
  // The fixture's 83 x 62 x 32 part (100 000 mm^3) from a 90 x 70 x 40 billet (252 000 mm^3), 4 mm faced off its top and bottom.
  const facing = { faces: 2, lengthMm: 90, widthMm: 70, depthMm: 4, volumeMm3: 90 * 70 * 8, basis: 'the test billet\'s top and bottom' };
  const blank = { ...boxBillet(90, 70, 40), facing };
  const linesOf = (over: Partial<MachiningCostInput>) => computeMillingCostSummary(milledInput({ workbook: workbookFixture(), blankResult: blank, ...over }), mc('3_axis_mill'))
    .processLines;
  const millOf = (over: Partial<MachiningCostInput>) => linesOf(over).find((l) => l.process === '3 Axis Mill')!;
  // The holes are drilled on the mill's Drilling line, a line of its own (as with feature data).
  const drillOf = (over: Partial<MachiningCostInput>) => linesOf(over).find((l) => l.process === 'Drilling')!;
  const step = (line: ReturnType<typeof millOf>, name: string) => line.calculationTrace!.find((st) => st.fieldName === name);

  it('faces the billet\'s faces and bulk mills only the rest: 252 000 - 100 000 - 50 400 faced = 101 600 mm^3', () => {
    const line = millOf({});
    expect(step(line, 'Facing · Faces')!.value).toBe(2);
    expect(step(line, 'Facing · Stock Depth')!.source).toBe("Stock: the test billet's top and bottom");
    expect(step(line, 'Bulk Milling · Removed Volume')!.value).toBe(101600);
    expect(step(line, 'Drilling · Hole Diameter')).toBeUndefined();
    // The line's time is the sum of its operations' (no flat allowance).
    const total = step(line, '3 Axis Mill cycle time')!.value as number;
    expect(line.cycleTimeMin * 60).toBeCloseTo(total, 1);
    expect(line.physicsGap).toBeUndefined();
    // The drilling: its own line on the mill, timed by the Drilling calculator, its time out of the milling line.
    const drilling = drillOf({});
    expect(step(drilling, 'Drilling · Hole Diameter')).toBeDefined();
    expect(drilling.cycleTimeMin * 60).toBeCloseTo(step(drilling, 'Drilling cycle time')!.value as number, 1);
    expect(drilling).toMatchObject({ machineClass: '3_axis_mill', hostMachineClass: '3_axis_mill', setupCost: 0 });
    expect(drilling.physicsGap).toBeUndefined();
  });

  it('with no facing on the stock, the whole stock-to-part volume is bulk milled, as before', () => {
    const line = millOf({ blankResult: boxBillet(90, 70, 40) });
    expect(step(line, 'Facing · Faces')).toBeUndefined();
    expect(step(line, 'Bulk Milling · Removed Volume')!.value).toBe(152000);
  });

  it("finishes the part's surface once after the bulk milling, by the material's finishing end mill: the walls of its holes are not milled", () => {
    const plain = millOf({ holeCount: 0, holeGroups: [] });
    const area = step(plain, 'Fine Finish Milling · Floor Area')!;
    const partArea = milledInput({}).surfaceArea;
    expect(area.value).toBe(partArea);
    expect(step(plain, 'Fine Finish Milling · Cycle Time')!.value).toBeGreaterThan(0);
    // pi x 10 x 20 x 4 of hole wall is drilled, not finished
    const holed = millOf({ holeCount: 4, holeGroups: [{ diameter_mm: 10, count: 4, depth_mm: 20 }] });
    expect(step(holed, 'Fine Finish Milling · Floor Area')!.value).toBeCloseTo(partArea - Math.PI * 10 * 20 * 4, 1);
    // The line's time is the four operations together.
    const sec = (line: typeof plain, name: string) => Number(step(line, `${name} · Cycle Time`)?.value ?? 0);
    expect(plain.cycleTimeMin * 60).toBeCloseTo(sec(plain, 'Facing') + sec(plain, 'Bulk Milling') + sec(plain, 'Fine Finish Milling'), 0);
  });

  it('with no finishing end mill on file for the material, the finishing is named as not priced and adds no time', () => {
    const result = computeMillingCostSummary(milledInput({ workbook: workbookFixture(), blankResult: blank, holeCount: 0, holeGroups: [], millingFinishing: null }), mc('3_axis_mill'));
    expect(result.warnings.filter((w) => w.startsWith('Fine Finish Milling not priced'))).toHaveLength(1);
    const line = result.processLines.find((l) => l.process === '3 Axis Mill')!;
    expect(step(line, 'Fine Finish Milling · Cycle Time')?.value ?? 0).toBe(0);
  });

  it('a hole the drills do not reach is drilled at the largest drill and bored to size; no cutting tool is costed on either line', () => {
    const largest = largestDrillMm(workbookFixture(), 'aluminum')!;
    const over = { holeCount: 1, holeGroups: [{ diameter_mm: largest + 20, count: 1, depth_mm: 20 }] };
    const line = millOf(over);
    const drilling = drillOf(over);
    expect(step(line, 'Boring · Initial Diameter')!.value).toBe(largest);
    expect(step(line, 'Boring · Final Diameter')!.value).toBe(largest + 20);
    expect(step(drilling, 'Drilling · Hole Diameter')!.value).toBe(largest);
    // A machining line is its machine and crew time: no tool wear, no worn-tool change (owner decision 2026-12-17).
    for (const made of [line, drilling]) {
      expect(made.otherCostPerPart).toBeUndefined();
      expect(made.otherCostPerPartUsd).toBeUndefined();
      expect((made as { tools?: unknown }).tools).toBeUndefined();
      expect(made.physicsGap).toBeUndefined();
    }
  });
});

// The owner's word of 2026-12-16: a machined route holds the operations of the reference's operation lists only. A raw material lot's
// composition check (the workbook's RM Composition Analysis sheet, on an XRF analyzer) is none of them, and is not a line.
describe('a machined route has no RM Composition Analysis line', () => {
  it('holds no such line', () => {
    const r = computeMillingCostSummary(milledInput(), mc('3_axis_mill'));
    expect(r.processLines.map((l) => l.process)).not.toContain('RM Composition Analysis');
    expect(r.processLines.some((l) => l.machineClass === ('xrf_analyzer' as never))).toBe(false);
  });
});

// The part is loaded and clamped before anything is cut on it: Part Setup is the first line of the machine it is set up on.
describe('Part Setup is the first line of the machine', () => {
  it('comes before the milling, drilling and tapping lines of the same machine', () => {
    const names = computeMillingCostSummary(milledInput(), mc('3_axis_mill')).processLines.map((l) => l.process);
    const setup = names.indexOf('Part Setup');
    if (setup < 0) return; // a route whose calculators give no part setup has no such line: nothing to order
    const cut = names.findIndex((n) => /Mill|Drilling|Tapping/.test(n));
    expect(cut).toBeGreaterThanOrEqual(0);
    expect(setup).toBeLessThan(cut);
  });
});

describe('inspection line — by what there is to measure; the workbook\'s Inspection sheet (60 s a batch for 5 of every 50 parts) where nothing is stated', () => {
  const inspOf = (r: ReturnType<typeof computeMillingCostSummary>) => r.processLines.find((l) => l.process === 'Inspection')!;
  const step = (r: ReturnType<typeof computeMillingCostSummary>, field: string) => inspOf(r).calculationTrace!.find((s) => s.fieldName === field)!;
  const atBatch = (batchSize: number) => computeMillingCostSummary(milledInput({ batchSize, workbook: workbookFixture() }), mc('3_axis_mill'));
  // The calculator's own cycle (the line keeps its minutes to 4 decimals).
  const secPerPart = (batchSize: number) => Number(step(atBatch(batchSize), 'Cycle Time').value);

  it('reproduces the sheet: a 50-part batch samples 5 parts at 12 s each, 60 s shared over 50 parts = 1.2 s a part; the gauge is not costed', () => {
    const r = atBatch(50);
    expect(step(r, 'Sampled Parts').value).toBe(5);
    expect(step(r, 'Time per Sampled Part').value).toBe(12);
    expect(secPerPart(50)).toBeCloseTo(1.2, 6);
    // The line is the inspector's time at the station's rate: the sheet's gauge price is not charged (owner decision 2026-12-17).
    const insp = inspOf(r);
    expect(insp.otherCostPerPart).toBeUndefined();
    expect(insp.runCost).toBeCloseTo((1.2 / 3600) * 450, 6);
    expect([step(r, 'Tool Price').value, step(r, 'Tool Life').value]).toEqual([3500, 10000]);
    expect(insp.hourlyRate).toBe(450);
  });

  it('a batch smaller than the sample is inspected whole: 3 parts, each 12 s', () => {
    expect(step(atBatch(3), 'Sampled Parts').value).toBe(3);
    expect(secPerPart(3)).toBeCloseTo(12, 6);
  });

  it('a batch of exactly the sample quantity: 5 parts, each inspected, 12 s a part', () => {
    expect(step(atBatch(5), 'Sampled Parts').value).toBe(5);
    expect(secPerPart(5)).toBeCloseTo(12, 6);
  });

  it('a batch above the sample: 5 of every 50 started, the time shared over the batch', () => {
    // 60 parts start two lots of 50: 10 sampled x 12 s / 60 = 2 s; 120 parts: 15 x 12 / 120 = 1.5 s; 1,000 parts: 100 x 12 / 1,000 = 1.2 s.
    expect(step(atBatch(60), 'Sampled Parts').value).toBe(10);
    expect(secPerPart(60)).toBeCloseTo(2, 6);
    expect(secPerPart(120)).toBeCloseTo(1.5, 6);
    expect(secPerPart(1000)).toBeCloseTo(1.2, 6);
  });

  it('every input opens where it was read: the workbook\'s Inspection sheet and the BOM batch', () => {
    const r = atBatch(50);
    expect(step(r, 'Batch Inspection Time')).toMatchObject({ value: 60 });
    expect(step(r, 'Sample Quantity')).toMatchObject({ value: 5 });
    expect(step(r, 'Sample Lot Size')).toMatchObject({ value: 50 });
    expect(String(step(r, 'Batch Size').source)).toMatch(/^BOM: the batch size/);
    // The memory/Machining reference model is gone from the line.
    for (const field of ['Time Per Analysis', 'Inspection Sample Ratio', 'Final Inspection Time']) expect(step(r, field)).toBeUndefined();
  });

  it('without the workbook the gauge\'s price is not read: the line is a named gap, never priced without it', () => {
    const r = computeMillingCostSummary(milledInput({ workbook: workbookFixture({ tables: {} }) }), mc('3_axis_mill'));
    expect(inspOf(r).cycleTimeMin).toBe(0);
  });

  it('does not grow with the hole count: the batch\'s sample inspection covers the holes (they are only listed)', () => {
    const few = inspOf(computeMillingCostSummary(milledInput({ holeCount: 2, holeGroups: [{ diameter_mm: 4, count: 2 }] }), mc('3_axis_mill')));
    const many = inspOf(computeMillingCostSummary(milledInput(), mc('3_axis_mill')));
    expect(few.cycleTimeMin).toBe(many.cycleTimeMin);
  });

  it('lists the inspected holes on the line, so the Process tree shows and lights them', () => {
    const inspected = [{ featureId: 'hole_d4', occurrenceIndex: 0 }, { featureId: 'hole_d4', occurrenceIndex: 1 }, { featureId: 'step_1', occurrenceIndex: 0 }];
    const insp = inspOf(computeMillingCostSummary(milledInput({ inspectedFeatures: inspected }), mc('3_axis_mill')));
    expect(insp.featureBreakdown).toEqual([expect.objectContaining({
      name: 'Feature Inspection ×3', count: 3, featureIds: ['hole_d4', 'step_1'], occurrenceRefs: inspected,
    })]);
  });

  // What there is to measure (inspection-time.ts): a drawing of 30 dimensions, 6 of them toleranced, with the staged check times.
  const CHECK_TIMES = [
    { instrument: 'Digital caliper', seconds: 5.76, status: 'published' as const, basis: 'BasicMOST measure M16', source: null },
    { instrument: 'Coordinate measuring machine', seconds: 15, status: 'estimate' as const, basis: 'an engineering estimate', source: null },
  ];
  const checkOn = (instrument: string | null, n: number) => ({ instrument, label: `SimpleHole:${String(n)}`, featureId: 'hole_d4', occurrenceIndex: n });
  const WORK = {
    drawingDimensions: 30, times: CHECK_TIMES, general: 'Digital caliper',
    checks: [checkOn('Digital caliper', 0), checkOn('Digital caliper', 1), checkOn('Digital caliper', 2), checkOn('Digital caliper', 3), checkOn('Coordinate measuring machine', 4), checkOn('Coordinate measuring machine', 5)],
  };
  const stepOf = (line: ReturnType<typeof inspOf>, name: string) => {
    const found = (line.calculationTrace ?? []).find((st) => st.fieldName === name);
    if (!found) throw new Error(`no ${name} step`);
    return found;
  };

  it('is timed by what there is to measure: every dimension on the first part of a batch, the toleranced ones on each sampled part', () => {
    const insp = inspOf(computeMillingCostSummary(milledInput({ batchSize: 50, workbook: workbookFixture(), inspection: WORK }), mc('3_axis_mill')));
    const toleranced = 4 * 5.76 + 2 * 15;                       // 53.04 s: the six toleranced checks of one part
    const firstArticle = 24 * 5.76 + toleranced;                // the other 24 dimensions with the caliper
    expect(stepOf(insp, 'Dimensions on the Drawing').value).toBe(30);
    expect(stepOf(insp, 'Toleranced Characteristics').value).toBe(6);
    expect(stepOf(insp, 'Toleranced Check Time').value).toBeCloseTo(toleranced, 3);
    expect(stepOf(insp, 'First Article Time').value).toBeCloseTo(firstArticle, 2);
    // 5 parts of the batch of 50 are sampled, the first article one of them.
    expect(Number(stepOf(insp, 'Cycle Time').value)).toBeCloseTo((firstArticle + 4 * toleranced) / 50, 3);
  });

  it('says its check times are provisional, and opens the row of the table each came from', () => {
    const insp = inspOf(computeMillingCostSummary(milledInput({ batchSize: 50, workbook: workbookFixture(), inspection: WORK }), mc('3_axis_mill')));
    const general = stepOf(insp, 'General Check Time');
    expect(general.source).toMatch(/inspection_check_times: Digital caliper.*provisional, a published work-measurement value/);
    expect(general.ref).toEqual({ kind: 'lookup', domain: 'machining', table: 'inspection_check_times', column: 'Seconds Per Check', row: { Instrument: 'Digital caliper' } });
    expect(stepOf(insp, 'Toleranced Check Time').source).toBe('The toleranced checks of one part: 4 × 5.76 s Digital caliper + 2 × 15 s Coordinate measuring machine (inspection_check_times, provisional)');
  });

  it('lists what is checked by instrument, with the features each instrument checks', () => {
    const insp = inspOf(computeMillingCostSummary(milledInput({ batchSize: 50, workbook: workbookFixture(), inspection: WORK }), mc('3_axis_mill')));
    expect(insp.featureBreakdown).toEqual([
      expect.objectContaining({ name: 'Digital caliper ×4', count: 4, timeSec: 4 * 5.76, featureIds: ['hole_d4'], occurrenceRefs: [0, 1, 2, 3].map((occurrenceIndex) => ({ featureId: 'hole_d4', occurrenceIndex })) }),
      expect.objectContaining({ name: 'Coordinate measuring machine ×2', count: 2, timeSec: 30 }),
    ]);
  });

  it('a check whose instrument has no time on file is named beside the cost, and given no time', () => {
    const work = { ...WORK, checks: [...WORK.checks, checkOn('Dial bore gauge', 6), checkOn(null, 7)] };
    const result = computeMillingCostSummary(milledInput({ batchSize: 50, workbook: workbookFixture(), inspection: work }), mc('3_axis_mill'));
    expect(stepOf(inspOf(result), 'Toleranced Check Time').value).toBeCloseTo(4 * 5.76 + 2 * 15, 3);
    expect(result.warnings).toContain('Inspection: not timed: 1 check with the Dial bore gauge (no check time on file for it); 1 tolerance no instrument on file is fine enough for.');
  });

  it('a drawing whose dimensions were not counted: the first part is measured on the toleranced characteristics alone, and the line says so', () => {
    const insp = inspOf(computeMillingCostSummary(milledInput({ batchSize: 50, workbook: workbookFixture(), inspection: { ...WORK, drawingDimensions: null } }), mc('3_axis_mill')));
    expect(stepOf(insp, 'Dimensions on the Drawing').value).toBe(6);
    expect(stepOf(insp, 'Dimensions on the Drawing').source).toBe("The drawing's dimensions are not counted: the first part of a batch is measured on its 6 toleranced characteristics alone");
    expect(Number(stepOf(insp, 'Cycle Time').value)).toBeCloseTo((5 * (4 * 5.76 + 2 * 15)) / 50, 3);
  });

  it('a part that states nothing to measure keeps the workbook\'s time: 12 s a sampled part', () => {
    const stated = inspOf(computeMillingCostSummary(milledInput({ batchSize: 50, workbook: workbookFixture(), inspection: { drawingDimensions: null, checks: [], times: CHECK_TIMES, general: 'Digital caliper' } }), mc('3_axis_mill')));
    const none = inspOf(atBatch(50));
    expect(Number(stepOf(stated, 'Cycle Time').value)).toBeCloseTo(1.2, 6);
    expect(none.cycleTimeMin).toBe(stated.cycleTimeMin);
    expect(stepOf(stated, 'Time per Sampled Part').value).toBe(12);
  });

  it('emits the inspection line on turned parts too', () => {
    const result = computeTurningCostSummary(milledInput({ family: 'turned' }), mc('2_axis_lathe'));
    expect(result.processLines.some((l) => l.process === 'Inspection')).toBe(true);
  });

  // Root-caused live (2026-09-18): a CMM class constant was used unconditionally,
  // ignoring a real per-CMM mhr_records.setup_time_hr even when present.
  it('uses a real per-CMM setup_time_hr when one is on file', () => {
    const result = computeMillingCostSummary(
      milledInput({
        batchSize: 48,
        inspectionRate: rate(450, { machineClass: 'cmm', setupTimeHr: 0.4, machineName: 'Real CMM' }), // 24 min
      }),
      mc('3_axis_mill'),
    );
    const insp = inspOf(result);
    expect(insp.setupTimeMin).toBe(24);
    expect(insp.setupTimeSource).toBe('machine');
    expect(insp.setupCost).toBeCloseTo((24 / 60) * 450 / 48, 5);
  });

  it('does not cost CMM setup, and says so, when no real setup_time_hr exists', () => {
    const result = computeMillingCostSummary(milledInput({ batchSize: 48 }), mc('3_axis_mill'));
    const insp = inspOf(result);
    expect(insp.setupTimeMin).toBe(0);
    expect(insp.setupTimeSource).toBe('none');
    expect(insp.setupCost).toBe(0);
    expect(result.warnings.some((w) => w.includes('setup not costed') && w.includes('setup_time_hr'))).toBe(true);
  });

  it('a station whose reference record states a zero setup is priced at zero, from the machine, with no warning', () => {
    // memory/Machining inspection_usa.csv: Default, time.setup_time_hr 0.0. A recorded zero is not a missing setup.
    const result = computeMillingCostSummary(
      milledInput({ batchSize: 48, inspectionRate: rate(14.2, { machineClass: 'machining_inspection', machineName: 'Default', referenceSetupTimeHr: 0 }) }),
      mc('3_axis_mill'),
    );
    const insp = inspOf(result);
    expect(insp.setupTimeSource).toBe('machine');
    expect(insp.setupCost).toBe(0);
    expect(result.warnings.some((w) => w.includes('Inspection') && w.includes('setup not costed'))).toBe(false);
  });

  it('every line states its cycle as machine cost and no labour: the cost table reads the split, it does not guess it', () => {
    const result = computeMillingCostSummary(milledInput({ batchSize: 48 }), mc('3_axis_mill'));
    expect(result.processLines.length).toBeGreaterThan(1);
    for (const line of result.processLines) {
      expect(line.machineCostPerPart).toBe(line.runCost);
      expect(line.laborCostPerPart).toBe(0);
    }
  });
});

describe('machining inputs light exactly the features they counted', () => {
  const holes = [{ featureId: 'SimpleHole-blind_d4.0_c4', occurrenceIndex: 0 }, { featureId: 'SimpleHole-blind_d4.0_c4', occurrenceIndex: 1 }];
  const step = (trace: CalculationTraceStep[] | undefined, field: string) => trace?.find((s) => s.kind === 'input' && s.fieldName === field);

  it('a drilled-hole group\'s diameter, depth and count open those holes', () => {
    const r = computeTurningCostSummary(milledInput({
      family: 'turned', holeGroups: [{ diameter_mm: 4, count: 2, depth_mm: 10, occurrences: holes }], holeCount: 2, workbook: workbookFixture(),
    }), mc('2_axis_lathe'));
    const drill = r.processLines.find((l) => (l.calculationTrace ?? []).some((s) => s.fieldName === 'Holes'))!;
    for (const f of ['Holes', 'Hole Diameter', 'Hole Depth']) {
      expect(step(drill.calculationTrace, f)!.ref).toEqual({ kind: 'features', label: 'Ø4 holes', features: holes });
    }
  });

  it('CAD threads open their tapped holes, and the Tapping line lists them for the Process tree', () => {
    const tapped = [{ featureId: 'SimpleHole-threaded_d1.6_c4', occurrenceIndex: 2 }];
    const r = computeMillingCostSummary(milledInput({ threads: [{ size: 'M4', count: 1, depthMm: 8, occurrences: tapped }], workbook: workbookFixture(), materialGrade: 'AISI 1018' }), mc('3_axis_mill'));
    const tap = r.processLines.find((l) => l.process === 'Tapping')!;
    expect(step(tap.calculationTrace, 'Threads')!.ref).toEqual({ kind: 'features', label: 'M4 tapped holes', features: tapped });
    expect(tap.featureBreakdown).toEqual([expect.objectContaining({ name: 'M4 tapped ×1', occurrenceRefs: tapped })]);
  });

  it('drawing threads name no holes: their inputs open the drawing\'s callout, and no rows light holes', () => {
    const r = computeMillingCostSummary(milledInput({ threads: [{ size: 'M4', count: 3, depthMm: 8 }], workbook: workbookFixture(), materialGrade: 'AISI 1018' }), mc('3_axis_mill'));
    const tap = r.processLines.find((l) => l.process === 'Tapping')!;
    expect(step(tap.calculationTrace, 'Threads')!.ref).toMatchObject({
      kind: 'calculation', name: 'M4 thread callout', steps: [expect.objectContaining({ fieldName: 'Thread size', value: 'M4' }), expect.objectContaining({ fieldName: 'Threads', value: 3 })],
    });
    expect(tap.featureBreakdown).toBeUndefined();
  });

  it('the burr edge length opens the faces meeting at the part\'s sharp edges, and the Deburring line lists them', () => {
    const r = computeMillingCostSummary(milledInput({ sharpEdgeLengthMm: 1442.7, sharpEdgeFaceIds: [3, 5, 8], deburrLinearSpeedMmPerSec: 20 }), mc('3_axis_mill'));
    const deburr = r.processLines.find((l) => l.process === 'Deburring')!;
    expect(step(deburr.calculationTrace, 'Burr Edge Length')!.ref).toEqual({ kind: 'faces', label: 'sharp edges', faceIds: [3, 5, 8] });
    expect(deburr.featureBreakdown).toEqual([expect.objectContaining({ name: 'Burr edges (1443 mm)', faceIds: [3, 5, 8] })]);
  });

  it('an analysis without the sharp-edge faces still lists the Deburring row (no highlight until its next analysis)', () => {
    const r = computeMillingCostSummary(milledInput({ sharpEdgeLengthMm: 1442.7, deburrLinearSpeedMmPerSec: 20 }), mc('3_axis_mill'));
    const deburr = r.processLines.find((l) => l.process === 'Deburring')!;
    expect(deburr.featureBreakdown).toEqual([expect.objectContaining({ name: 'Burr edges (1443 mm)' })]);
    expect(deburr.featureBreakdown![0]!.faceIds).toBeUndefined();
  });

  it('a line run once per thread size fills its calculator from the first size, under the calculator\'s own field names', () => {
    const r = computeMillingCostSummary(milledInput({ threads: [{ size: 'M2', count: 4, depthMm: 5 }, { size: 'M3', count: 4, depthMm: 6 }], workbook: workbookFixture(), materialGrade: 'AISI 1018' }), mc('3_axis_mill'));
    const steps = calculatorInputSteps(r.processLines.find((l) => l.process === 'Tapping')!.calculationTrace!);
    const byName = Object.fromEntries(steps.map((s) => [s.fieldName, s]));
    expect(byName['Thread Diameter']!.value).toBe(2);
    expect(byName['Thread Depth']!.value).toBe(5);
    expect(byName['Thread Diameter']!.source).toMatch(/M2, the first of 2 groups \(M2, M3\)/);
    expect(steps.some((s) => s.fieldName.startsWith('M3'))).toBe(false);
  });
});

describe('Setup — folded into the first real line (CNC Milling / OD Turning), real per-machine mhr_records.setup_time_hr or not costed', () => {
  it('uses the real per-machine setup_time_hr when the selected machine has one', () => {
    const result = computeMillingCostSummary(
      milledInput({
        batchSize: 10,
        mhrRate: rate(900, { setupTimeHr: 0.75 }), // 45 min
      }),
      mc('3_axis_mill'),
    );
    // "Setup" is no longer its own process line (2026-09-18) — a machine's
    // one-time workholding/fixturing overhead is folded into the first real
    // operation line it produces instead of appearing as a peer operation.
    expect(result.processLines.find((l) => l.process === 'Setup')).toBeUndefined();
    const milling = result.processLines.find((l) => l.machineClass === '3_axis_mill')!;
    expect(milling.setupTimeMin).toBe(45);
    expect(milling.setupTimeSource).toBe('machine');
    // "3 Axis Mill: ..." is resolveSetupMinutes' own process-labeled warning
    // (named after the real, class-specific process — realProcessName) for
    // THIS line specifically -- the Inspection line's separate "setup not
    // costed" warning is expected to still fire in this fixture (its own
    // inspectionRate carries no setupTimeHr) and must not be confused for it.
    expect(result.warnings.some((w) => w.startsWith('3 Axis Mill:'))).toBe(false);
  });

  it('does not cost setup, and says so, when no real setup time resolved', () => {
    const result = computeMillingCostSummary(milledInput({ batchSize: 10 }), mc('3_axis_mill'));
    const milling = result.processLines.find((l) => l.machineClass === '3_axis_mill')!;
    expect(milling.setupTimeMin).toBe(0);
    expect(milling.setupTimeSource).toBe('none');
    expect(milling.setupCost).toBe(0);
    expect(result.warnings.some((w) => w.startsWith('3 Axis Mill: setup not costed'))).toBe(true);
  });

  it('applies the same real-data preference on turned parts', () => {
    const result = computeTurningCostSummary(
      milledInput({ family: 'turned', batchSize: 10, mhrRate: rate(900, { machineClass: '2_axis_lathe', setupTimeHr: 0.1 }) }), // 6 min
      mc('2_axis_lathe'),
    );
    expect(result.processLines.find((l) => l.process === 'Setup')).toBeUndefined();
    const roughTurning = result.processLines.find((l) => l.process === 'Rough Turning')!;
    expect(roughTurning.setupTimeMin).toBe(6);
    expect(roughTurning.setupTimeSource).toBe('machine');
  });
});

describe('surface treatment line — reference process from the drawing callout', () => {
  it('names the reference process a callout calls for, most specific first', () => {
    expect(matchSurfaceTreatmentCallout('Zinc plated')).toBe('Zinc Plating');
    expect(matchSurfaceTreatmentCallout('Zinc Nickel plated per ASTM B841')).toBe('Zinc Nickel Plating');
    expect(matchSurfaceTreatmentCallout('Black Anodize per MIL-A-8625')).toBe('Anodize');
    expect(matchSurfaceTreatmentCallout('Hard chrome')).toBe('Hard Chrome Plating');
    expect(matchSurfaceTreatmentCallout('Passivate')).toBe('Passivation');
    expect(matchSurfaceTreatmentCallout('Rainbow finish')).toBeNull();
    expect(matchSurfaceTreatmentCallout('None')).toBeNull();
    expect(matchSurfaceTreatmentCallout(null)).toBeNull();
  });

  it('assembles the line from the engine per-part cost, never a rate of its own', () => {
    const result = computeMillingCostSummary(
      milledInput({
        surfaceTreatment: 'Zinc plated',
        batchSize: 60,
        surfaceTreatmentDbRate: { treatmentType: 'surface_zinc_plating', label: 'Zinc Plating', machineName: 'Default Zinc Plating', totalCostFromCalculatorLocal: 1.76 },
      }),
      mc('3_axis_mill'),
    );
    const st = result.processLines.find((l) => l.process.startsWith('Surface Treatment'))!;
    expect(st.process).toBe('Surface Treatment (Zinc Plating)');
    expect(st.machineClass).toBe('surface_zinc_plating');
    expect(st.machineName).toBe('Default Zinc Plating');
    expect(st.totalCost).toBeCloseTo(1.76, 2);
  });

  it('a process the reference cannot cost is a zero line with its gap, not a price', () => {
    const warnings: string[] = [];
    const line = computeSurfaceTreatmentLine('Anodize', 40_000, 60, 'USA', warnings, {
      treatmentType: 'surface_anodize', label: 'Anodize', machineName: null,
      gap: { gapType: 'unsupported_operation', process: 'Anodize', machineClass: 'surface_anodize', reason: 'no anodizing duration rule' },
    })!;
    expect(line.totalCost).toBe(0);
    expect(line.physicsGap?.gapType).toBe('unsupported_operation');
    expect(warnings.some((w) => w.includes('no anodizing duration rule'))).toBe(true);
  });

  it('never prices a treatment on zero surface area — warns instead', () => {
    const warnings: string[] = [];
    const line = computeSurfaceTreatmentLine('Zinc plated', 0, 60, 'India', warnings, {
      treatmentType: 'surface_zinc_plating', label: 'Zinc Plating', machineName: null, totalCostFromCalculatorLocal: 1,
    });
    expect(line).toBeNull();
    expect(warnings.some((w) => w.includes('surface area is unknown'))).toBe(true);
  });

  it('warns on a callout that names no reference process instead of guessing a price', () => {
    const warnings: string[] = [];
    const line = computeSurfaceTreatmentLine('Rainbow finish', 40_000, 60, 'India', warnings);
    expect(line).toBeNull();
    expect(warnings.some((w) => w.includes('does not name a reference surface-treatment process'))).toBe(true);
  });

  it('adds no surface treatment line when the part has no callout', () => {
    const result = computeMillingCostSummary(milledInput(), mc('3_axis_mill'));
    expect(result.processLines.some((l) => l.process.startsWith('Surface Treatment'))).toBe(false);
  });
});

describe('a turned part\'s Drilling line lists the holes it drills', () => {
  // FusionComponent's holes as the costing service gives them (holeGroupsOfFeatures): its M2 bolt circle Ø1.6 x 2 and its Ø6 bore, each group
  // with the feature_graph_v2 occurrences it is. The line's rows name each hole size and light exactly those holes (the process tree had
  // "No feature data" under Drilling, and a hole's card listed no drilling).
  it('one row per hole size, naming the holes, with the occurrences it drills', () => {
    const result = computeTurningCostSummary(turnedInput({
      workbook: workbookFixture(), holeCount: 3,
      holeGroups: [
        { diameter_mm: 1.6, count: 2, depth_mm: 5, occurrences: [{ featureId: 'SimpleHole-pcd_pattern_d1.6_c1', occurrenceIndex: 0 }] },
        { diameter_mm: 6, count: 1, depth_mm: 25, occurrences: [{ featureId: 'SimpleHole-through_d6.0_c1', occurrenceIndex: 0 }] },
      ],
    } as any), mc('2_axis_lathe'));
    const drilling = result.processLines.find((l) => l.process === 'Drilling')!;
    expect(drilling.featureBreakdown?.map((b) => b.name)).toEqual(['Drilling // Hole Ø1.6 mm ×2', 'Drilling // Hole Ø6 mm ×1']);
    expect(drilling.featureBreakdown?.[0]).toMatchObject({
      featureType: 'drill', count: 2,
      featureIds: ['SimpleHole-pcd_pattern_d1.6_c1'], occurrenceRefs: [{ featureId: 'SimpleHole-pcd_pattern_d1.6_c1', occurrenceIndex: 0 }],
    });
    // The rows' time is the line's.
    expect(drilling.featureBreakdown!.reduce((t, b) => t + b.timeSec, 0)).toBeCloseTo(drilling.cycleTimeMin * 60, 0);
  });
});

describe('a turned groove is plunged on the lathe (Plunging, tblGrooving)', () => {
  // A Ø30 R2 half-round groove (geo_v89: depth 2, chord width 4) in mild steel: tblGrooving code 1.0 (125 HB), 250.4 m/min, a 4 mm insert
  // fed at 0.06 + (4 - 1.75) / (8 - 1.75) x (0.27 - 0.06) = 0.1356 mm/rev; n = 250 400 / (pi x 30) = 2656.8 rpm (under the lathe's 4000);
  // (2 + 10) / (0.1356 x 2656.8) = 0.033309 min = 1.9985 s -> 2 s a groove.
  const groove = (over: Partial<TurnedGroove> = {}): TurnedGroove => ({
    diameterMm: 30, depthMm: 2, widthMm: 4, grooves: 2, faceIds: [11, 12], featureIds: ['Ring-groove_d30.0_c2'], lacks: [], ...over,
  });
  const run = (grooves: TurnedGroove[], over: Partial<MachiningCostInput> = {}) => computeTurningCostSummary(turnedInput({
    materialGrade: 'MS', workbook: workbookFixture(), turnedGrooves: grooves, groovingTable: realGroovingTable(), ...over,
  } as any), mc('2_axis_lathe'));

  it('one Plunging line after Finish Turning, 2 s a groove, its grooves as rows, the grooving insert\'s wear charged', () => {
    const result = run([groove()], { workbook: workbookFixture() });
    const names = result.processLines.map((l) => l.process);
    const line = result.processLines.find((l) => l.process === 'Plunging')!;
    expect(line).toBeDefined();
    expect(line.cycleTimeMin * 60).toBe(4);
    expect(line.calculatorId).toBe('Machining - Plunging');
    const step = (name: string) => line.calculationTrace!.find((t) => t.fieldName === name)!;
    expect(step('Feed').value).toBe(0.1356);
    expect(step('Cutting Speed').value).toBe(250.4);
    expect(step('Insert Width').value).toBe(4);
    expect(step('Spindle Speed').value).toBeCloseTo(2656.83, 1);
    expect(step('Time per Groove').value).toBe(2);
    expect(line.featureBreakdown).toEqual([expect.objectContaining({
      name: 'Plunging // Ø30 groove 4 x 2 mm', timeSec: 4, featureType: 'Ring', count: 2, featureIds: ['Ring-groove_d30.0_c2'], faceIds: [11, 12],
    })]);
    // no cutting tool is costed on a machining line (owner decision 2026-12-17)
    expect(line.otherCostPerPart).toBeUndefined();
    if (names.includes('Finish Turning')) expect(names.indexOf('Plunging')).toBeGreaterThan(names.indexOf('Finish Turning'));
    expect(result.warnings.some((w) => w.includes('Plunging not priced'))).toBe(false);
  });

  it('a groove analysed before geo_v89 (no depth or width) and a material with no grooving row are named gaps, never estimated', () => {
    const legacy = run([groove({ depthMm: null, widthMm: null, lacks: ['depth', 'width'] })]).processLines.find((l) => l.process === 'Plunging')!;
    expect(legacy.cycleTimeMin).toBe(0);
    expect(legacy.physicsGap).toBeDefined();
    const titanium = run([groove()], { materialGrade: 'Ti-6Al-4V' });
    expect(titanium.processLines.find((l) => l.process === 'Plunging')!.cycleTimeMin).toBe(0);
    expect(titanium.warnings.some((w) => w.includes('Plunging not priced') && w.includes('tblGrooving insert for titanium'))).toBe(true);
  });

  it('no grooves, no Plunging line', () => {
    expect(run([]).processLines.some((l) => l.process === 'Plunging')).toBe(false);
  });
});

describe('computeTurningCostSummary — data sanity', () => {
  it('still flags sheet/plate material grades on turned parts', () => {
    const result = computeTurningCostSummary(
      milledInput({ family: 'turned', materialGrade: '6061-T6 Sheet' }),
      mc('2_axis_lathe'),
    );
    expect(result.warnings.some((w) => w.includes('sheet/plate'))).toBe(true);
  });
});

// Turning, as the Machining calculator workbook's Turning sheet times a cut (calculators of migration 1138): the speed and feed of
// the workbook's Turning cutting conditions for the material on carbide, at the Range Position 0.3 of each range (AL6061-T6: rough,
// 2 mm deep, 90-450 m/min and 0.2-0.3 mm/rev -> 198 and 0.23; finish, 0.5 mm deep, 150-600 m/min and 0.05-0.2 mm/rev -> 285 and 0.095);
// whole passes; the spindle capped at the machine's limit; whole seconds per cut. Ø20 from a Ø30 bar, 100 mm long:
//   rough  finish start 20 + 2 x 0.5 = 21; ceil((30 - 21) / 4) = 3 passes from the bar at 198 * 1000 / (pi * 30) = 2100.85 rpm;
//          (100 + 10) / (0.23 x 2100.85) x 3 = 0.6830 min = 40.98 s -> 41 s
//   finish min(4000, 285 * 1000 / (pi * 21)) = 4000 rpm; (100 + 10) / (0.095 x 4000) = 17.37 s -> 18 s
const ROUGH_SEC = 41;
const FINISH_SEC = 18;
describe('OD Turning — the workbook\'s Turning sheet, whole passes and seconds', () => {
  it('computes the rough passes and the finish pass, split into the distinct Rough Turning / Finish Turning operations', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        maxLength: 100, maxWidth: 20, maxHeight: 20,
        blankResult: {
          form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30,
          billetVolMm3: Math.PI * 15 ** 2 * 100, // real equivalent 30mm-diameter round bar, 100mm long
          utilizationPct: 50, endAllowanceMm: 0.5,
        },
        workbook: workbookFixture(),
      } as any),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'OD Turning')).toBe(false);
    const roughLine = result.processLines.find((l) => l.process === 'Rough Turning')!;
    const finishLine = result.processLines.find((l) => l.process === 'Finish Turning')!;
    expect(roughLine.cycleTimeMin * 60).toBeCloseTo(ROUGH_SEC, 1);
    expect(finishLine.cycleTimeMin * 60).toBeCloseTo(FINISH_SEC, 1);
    // The lathe's setup goes with its first cut, the facing. This fixture's rate has no setup_time_hr, so it is disclosed as not
    // costed ('none'); the turning lines state a zero setup of their own, not an unresolved one.
    for (const l of [roughLine, finishLine]) expect(l).toMatchObject({ setupTimeMin: 0, setupTimeSource: 'none' });
  });

  it('reports a gap instead of estimating when the workbook\'s turning data is not read', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        maxLength: 100, maxWidth: 20, maxHeight: 20, volume: 5000,
        blankResult: { form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30, billetVolMm3: Math.PI * 15 ** 2 * 100, utilizationPct: 50 },
        workbook: workbookFixture({ tables: {} }),
      } as any),
      mc('2_axis_lathe'),
    );
    const line = result.processLines.find((l) => l.process === 'Rough Turning')!;
    // No estimated time: the line stays visible, unpriced, with the missing input named.
    expect(line.cycleTimeMin).toBe(0);
    expect(line.physicsGap?.gapType).toBe('unsupported_operation');
    expect(line.confidence).toBe('unsupported');
    expect(result.warnings.some((w) => w.includes('Turning not priced') && w.includes('tblTurningConditions'))).toBe(true);
  });

  it('nothing to remove (the bar is the part\'s diameter) is no turning gap', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        maxLength: 100, maxWidth: 20, maxHeight: 20, volume: 5000,
        blankResult: {
          form: 'round_bar', sizeLabel: 'Ø20 round bar', barDiameterMm: 20,
          billetVolMm3: Math.PI * 10 ** 2 * 100, // same diameter as the part -- no stock to remove
          utilizationPct: 100,
        },
        workbook: workbookFixture({ tables: {} }),
      } as any),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Rough Turning' || l.process === 'Finish Turning')).toBe(false);
    expect(result.warnings.some((w) => w.includes('Turning not priced'))).toBe(false);
  });
});

// Simultaneous Turning (multi-spindle automatic lathe) — real machine pool
// (simultaneous_turning_usa.csv, 15 real machines, real 2/6/8-spindle
// configs), real per-machine index-cycle overhead (migration 788), and the
// real Rough-Turning op-splitting physics (migration 785,
// tblMultiSpindleOpSplitting/Thresholds) confirmed the ONLY genuinely
// multi-spindle-specific data found anywhere in either reference corpus
// (the separate "Multi-Spindle Maching" folder turned out to have no real
// machine/rate/operation data at all beyond system-marker scaffolding —
// see migrations 784-787's own disclosed findings).
describe('Simultaneous Turning — real multi-station op-splitting + index-cycle overhead', () => {
  // Same 100mm/20x20mm/Ø30-round-bar fixture as the OD Turning suite above,
  // but with an explicit `volume` so materialRemovalMm3/barVolMm3 (the
  // disclosed real-removal-ratio proxy) is controllable and non-zero.
  // barVolMm3 = π×15²×100 ≈ 70685.83.
  const barVolMm3 = Math.PI * 15 ** 2 * 100;
  function simultaneousInput(volume: number, overrides: Partial<MachiningCostInput> = {}) {
    return turnedInput({
      maxLength: 100, maxWidth: 20, maxHeight: 20, volume,
      blankResult: { form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30, billetVolMm3: barVolMm3, utilizationPct: 50 },
      workbook: workbookFixture(),
      mhrRate: rate(1000, {
        machineClass: 'simultaneous_turning', machineName: 'Index MS32-6',
        numberSpindles: 6, drumIndexTimeS: 0.7, transferTimeS: 1.0, stockFeedTimeS: 2.5, speedSynchronizationTimeS: 1.5,
        maxSpindleRpm: 8000, // the Index MS32-6's own spindle (migration 1093)
      }),
      ...overrides,
    } as any);
  }
  // The OD Turning suite's rough cut: 3 passes from the Ø30 bar at 2864.79 rpm (under the 8000 rpm spindle), 28 s.
  const baselineRoughSec = ROUGH_SEC;

  it('splits Rough Turning across the real number of stations when the real removal ratio crosses the real threshold', () => {
    // volume=20000 -> materialRemovalMm3 = 70685.83-20000 = 50685.83 -> ratio ≈ 0.717, well over the real 0.22 threshold.
    const result = computeTurningCostSummary(
      simultaneousInput(20000, { roughTurningOpSplit: { shouldSplit: true, numberOfOperations: 2, thresholdRatio: 0.22, dataFound: true } }),
      mc('simultaneous_turning'),
    );
    const roughLine = result.processLines.find((l) => l.process === 'Rough Turning')!;
    expect(roughLine.cycleTimeMin * 60).toBeCloseTo(baselineRoughSec / 2, 1);
    expect(result.warnings.some((w) => w.includes('split across 2 stations'))).toBe(true);
  });

  it('does NOT split when the real removal ratio is below the real threshold', () => {
    // volume=65000 -> materialRemovalMm3 = 5685.83 -> ratio ≈ 0.080, below the real 0.22 threshold.
    const result = computeTurningCostSummary(
      simultaneousInput(65000, { roughTurningOpSplit: { shouldSplit: true, numberOfOperations: 2, thresholdRatio: 0.22, dataFound: true } }),
      mc('simultaneous_turning'),
    );
    const roughLine = result.processLines.find((l) => l.process === 'Rough Turning')!;
    expect(roughLine.cycleTimeMin * 60).toBeCloseTo(baselineRoughSec, 1);
    expect(result.warnings.some((w) => w.includes('split across'))).toBe(false);
  });

  it('does not split — a disclosed gap, not a crash — when the real op-split data was not resolved', () => {
    const result = computeTurningCostSummary(
      simultaneousInput(20000, { roughTurningOpSplit: null }),
      mc('simultaneous_turning'),
    );
    const roughLine = result.processLines.find((l) => l.process === 'Rough Turning')!;
    expect(roughLine.cycleTimeMin * 60).toBeCloseTo(baselineRoughSec, 1);
    expect(result.warnings.some((w) => w.includes('split across'))).toBe(false);
  });

  it('adds a real Index Transfer line from the real per-machine index-cycle overhead (drum index + transfer + stock feed + speed sync)', () => {
    const result = computeTurningCostSummary(simultaneousInput(20000), mc('simultaneous_turning'));
    const line = result.processLines.find((l) => l.process === 'Index Transfer');
    expect(line).toBeDefined();
    // 0.7 + 1.0 + 2.5 + 1.5 = 5.7s = 0.095min (kept to 4 decimals, not rounded to 0.10)
    expect(line!.cycleTimeMin).toBeCloseTo(0.095, 4);
  });

  it('adds NO Index Transfer line for an ordinary (non-multi-spindle) lathe — numberSpindles is null', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        maxLength: 100, maxWidth: 20, maxHeight: 20, volume: 20000,
        blankResult: { form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30, billetVolMm3: barVolMm3, utilizationPct: 50 },
        workbook: workbookFixture(),
      } as any),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Index Transfer')).toBe(false);
  });

  it('never rechucks (single continuous automatic index cycle, SETUP_COUNT=1)', () => {
    const result = computeTurningCostSummary(simultaneousInput(20000), mc('simultaneous_turning'));
    expect(result.processLines.some((l) => l.process === 'Secondary Setup (Rechuck)')).toBe(false);
  });
});

// Root-caused live 2026-09-18: every per-line operation NAME (Rough
// Turning, Finish Turning, Drilling, Parting, Tapping) was a string
// literal written directly in this file — even though each one was
// independently verified against the real operations_full.json catalog,
// the user's own explicit requirement is that these must be resolved
// against the LIVE process_taxonomy_operations catalog at runtime, not
// merely happen to match it. resolveOperationName() (internal, tested
// through the exported cost summary functions, matching this file's own
// established convention for every other internal helper) does exactly
// that: returns the live catalog's own string when a real
// (machineClass, operation_category) row exists, discloses a warning and
// keeps this engine's own verified name when it doesn't, and never
// invents a different name.
describe('resolveOperationName — every operation name confirmed against the live process_taxonomy_operations catalog', () => {
  it('uses the live catalog value (not silently trusting the hardcoded literal) when a real row exists for this machine class', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        maxLength: 100, maxWidth: 20, maxHeight: 20, volume: 5000,
        blankResult: {
          form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30,
          billetVolMm3: Math.PI * 15 ** 2 * 100,
          utilizationPct: 50,
        },
        workbook: workbookFixture(),
        // Includes every real operation this default fixture's holes/
        // threads also trigger (Drilling, Tapping) so the "no warning"
        // assertion below is genuinely testing a full real match, not
        // accidentally passing because an unrelated line's name was never
        // checked against an incomplete list.
        realOperationCategories: { cnc_lathe: ['Rough Turning', 'Finish Turning', 'Parting', 'Drilling'], tapping: ['Tapping'] },
      } as any),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Rough Turning')).toBe(true);
    expect(result.processLines.some((l) => l.process === 'Finish Turning')).toBe(true);
    expect(result.processLines.some((l) => l.process === 'Parting')).toBe(true);
    expect(result.warnings.some((w) => w.includes('no matching real operation_category'))).toBe(false);
  });

  it('discloses a warning (never blocking, never inventing a different name) when this machine class has no real matching row', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        maxLength: 100, maxWidth: 20, maxHeight: 20, volume: 5000,
        blankResult: {
          form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30,
          billetVolMm3: Math.PI * 15 ** 2 * 100,
          utilizationPct: 50,
        },
        workbook: workbookFixture(),
        // Real data exists for this class, but "Rough Turning" isn't in it
        // -- e.g. migration 754 partially applied, or a genuinely
        // uncatalogued operation for this specific class.
        realOperationCategories: { '2_axis_lathe': ['Some Other Real Operation'] },
      } as any),
      mc('2_axis_lathe'),
    );
    const roughLine = result.processLines.find((l) => l.process === 'Rough Turning');
    expect(roughLine).toBeDefined(); // never dropped/blocked
    expect(result.warnings.some((w) =>
      w.includes('"Rough Turning"') && w.includes('no matching real operation_category') && w.includes('2_axis_lathe'),
    )).toBe(true);
  });

  it('does not warn when no real operation-category data is on file at all for any class (genuinely absent, not a mismatch)', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        maxLength: 100, maxWidth: 20, maxHeight: 20, volume: 5000,
        blankResult: {
          form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30,
          billetVolMm3: Math.PI * 15 ** 2 * 100,
          utilizationPct: 50,
        },
        workbook: workbookFixture(),
        realOperationCategories: null,
      } as any),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Rough Turning')).toBe(true);
    expect(result.warnings.some((w) => w.includes('no matching real operation_category'))).toBe(false);
  });

  it('resolves Tapping against the tapping-specific machine class (tappingRate), not the main turning machine class', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        threads: [{ size: 'M4', count: 2 }],
        tappingRate: rate(900, { machineClass: 'tapping' }),
        realOperationCategories: { tapping: ['Tapping'], cnc_lathe: [] },
      } as any),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Tapping')).toBe(true);
    expect(result.warnings.some((w) => w.includes('no matching real operation_category'))).toBe(false);
  });
});

// Root-caused 2026-09-18: "MillTurn" is a real, staged Machining Process-page
// category (migrations 737/738/753, 7 real 5-axis mill-turn centers, e.g.
// GILDEMEISTER GMX 400 LINEAR) whose real machine_class ('machining_millturn')
// was deliberately kept separate from the pre-existing 'cnc_mill_turn' bucket
// (a different real machine population — see migration 738's own comment),
// but had no cost engine of its own. Its real ops (Back Finish Turning,
// Dovetail Milled, Polygon Turned, Rotary Broached, ...) are the same real
// turning taxonomy computeTurningCostSummary already prices — this is a
// pure machine-class wiring fix (MACHINE_ENVELOPE/MACHINE_REGISTRY/
// SETUP_COUNT entries + a 4th route candidate), zero new
// physics.
describe('machining_millturn — real, distinct MillTurn machine class', () => {
  it('prices a turned part via computeTurningCostSummary using the machining_millturn machine class', () => {
    const result = computeTurningCostSummary(
      turnedInput({ mhrRate: rate(1200, { machineClass: 'machining_millturn', machineName: 'GILDEMEISTER GMX 400 LINEAR' }) } as any),
      mc('machining_millturn'),
    );
    expect(result.totalCost).toBeGreaterThan(0);
    expect(result.processLines.some((l) => l.machineClass === 'machining_millturn')).toBe(true);
  });

  it('does not cost setup, and says so, when no per-machine setup_time_hr is on the rate', () => {
    const result = computeTurningCostSummary(
      turnedInput({ mhrRate: rate(1200, { machineClass: 'machining_millturn' }) } as any),
      mc('machining_millturn'),
    );
    // "Setup" is no longer its own process line -- folded into Rough Turning.
    const roughTurning = result.processLines.find((l) => l.process === 'Rough Turning');
    expect(roughTurning).toBeDefined();
    expect(roughTurning!.setupTimeMin).toBe(0);
    expect(roughTurning!.setupTimeSource).toBe('none');
    expect(result.warnings.some((w) => w.includes('setup not costed'))).toBe(true);
  });
});

describe('meetsRequiredMilledClass', () => {
  it('passes every class when no requirement could be derived', () => {
    expect(meetsRequiredMilledClass(mc('3_axis_mill'), null)).toBe(true);
  });

  it('gates lower classes and passes higher ones', () => {
    expect(meetsRequiredMilledClass(mc('3_axis_mill'), mc('4_axis_mill'))).toBe(false);
    expect(meetsRequiredMilledClass(mc('5_axis_mill'), mc('4_axis_mill'))).toBe(true);
    // Lathe classes are not gated by the milled hierarchy
    expect(meetsRequiredMilledClass(mc('2_axis_lathe'), mc('5_axis_mill'))).toBe(true);
  });
});

describe('material shape ranking (costing lookup)', () => {
  it('prefers plate/block/bar stock for machined parts over sheet rows', () => {
    expect(shapeRankForFamily('plates', 'milled')).toBeLessThan(
      shapeRankForFamily('sheets', 'milled'),
    );
    expect(shapeRankForFamily('bars', 'turned')).toBeLessThan(
      shapeRankForFamily('sheets', 'turned'),
    );
  });

  it('ranks a wrong-form row below a form-less row (sheet must lose to unknown for CNC)', () => {
    expect(shapeRankForFamily('sheets', 'milled')).toBeGreaterThan(
      shapeRankForFamily(null, 'milled'),
    );
    expect(isDiscouragedShapeForFamily('sheets', 'milled')).toBe(true);
    expect(isDiscouragedShapeForFamily('plates', 'milled')).toBe(false);
  });

  it('prefers sheet/coil stock for sheet-metal parts', () => {
    expect(shapeRankForFamily('sheets', 'sheet_metal')).toBe(0);
    expect(shapeRankForFamily('bars', 'sheet_metal')).toBe(100);
  });
});

// ── Sprint 1 regression tests ─────────────────────────────────────────────────

describe('Fix 1 — holeCount: feature-ops path uses correct count, not raw cylinder count', () => {
  it('a bare hole count with no per-diameter CAD data is never priced with a placeholder hole', () => {
    // Previously 19 raw cylinder faces were drilled as 19 invented 8 mm holes.
    const phantom = computeMillingCostSummary(
      milledInput({ holeCount: 19, holeGroups: [], featureOps: undefined }),
      mc('3_axis_mill'),
    );
    const none = computeMillingCostSummary(
      milledInput({ holeCount: 0, holeGroups: [], featureOps: undefined }),
      mc('3_axis_mill'),
    );
    const millingPhantom = phantom.processLines.find((l) => l.machineClass === '3_axis_mill')!.cycleTimeMin;
    const millingNone = none.processLines.find((l) => l.machineClass === '3_axis_mill')!.cycleTimeMin;
    expect(millingPhantom).toBe(millingNone);
    expect(phantom.warnings.some((w) => w.includes('Drilling not priced') && w.includes('per-diameter CAD hole data'))).toBe(true);
  });
});

describe('the stock the mill starts from is the stock chosen for the part (blankResult)', () => {
  it('prices the material and the chip loss on its volume', () => {
    // The round bar (Ø30) gives a tighter blank than the full bbox billet
    const roundBarVol = Math.PI * 15 ** 2 * (83 + 5); // Ø30 × (L+5mm facing)
    const result = computeMillingCostSummary(
      milledInput({
        blankResult: {
          form: 'round_bar',
          sizeLabel: 'Ø30 round bar', barDiameterMm: 30,
          billetVolMm3: roundBarVol,
          utilizationPct: 62,
        },
      }),
      mc('3_axis_mill'),
    );
    // Billet weight from round bar volume
    const expectedBilletKg = (roundBarVol / 1e9) * 2700;
    expect(result.materialRemoval!.billetWeightKg).toBeCloseTo(expectedBilletKg, 3);
  });

  it('with no stock chosen nothing is estimated from the bounding box: no material is costed, and the quote says so', () => {
    const result = computeMillingCostSummary(milledInput({ blankResult: undefined }), mc('3_axis_mill'));
    expect(result.materialCost).toBe(0);
    expect(result.grossWeightKg).toBe(0);
    expect(result.materialRemoval!.billetWeightKg).toBe(0);
    expect(result.warnings).toContain(NO_STOCK_WARNING);
    // A part with no feature graph is roughed as one Bulk Milling of the stock less the part: with no stock that is not priced, and named.
    expect(result.warnings).toContain('Bulk Milling not priced — missing real input: the stock the part is cut from.');
    // A part with its features recognised is still timed from them: the quote is short of its stock only.
    const featured = computeMillingCostSummary(milledInput({ blankResult: undefined, featureOps: [{ name: 'Rough Mill', timeSec: 600, source: 'fixed' }] }), mc('3_axis_mill'));
    expect(featured.materialCost).toBe(0);
    expect(featured.processLines.find((l) => l.machineClass === '3_axis_mill')!.cycleTimeMin).toBeGreaterThan(0);
  });

  it('a lathe with no stock chosen has no bar: no material, and turning and parting name the gap', () => {
    const result = computeTurningCostSummary(turnedInput({ blankResult: undefined, workbook: workbookFixture(), partoffTable: realPartoffTable() }), mc('2_axis_lathe'));
    expect(result.materialCost).toBe(0);
    expect(result.warnings).toContain(NO_STOCK_WARNING);
    const gaps = findRouteDataGaps(result.processLines).filter((g) => g.reason.includes('no stock is chosen'));
    expect(gaps.map((g) => g.process)).toEqual(['Rough Turning', 'Parting']);
  });
});

describe('Fix 4 — machinabilityRating: scales MRR in both engines', () => {
  it('Al 6061 (machinability 150) gives lower roughing cycle time than mild steel (75)', () => {
    // No holes/holeGroups and no finishing cutter so milling time = pure roughing from MRR, uncontaminated by
    // fixed-time drilling ops or the finishing pass. That isolates the machinabilityRating scaling.
    const alPart = computeMillingCostSummary(
      milledInput({ materialGrade: 'AL6061-T6', machinabilityRating: 150, holeCount: 0, holeGroups: [], millingFinishing: null }),
      mc('3_axis_mill'),
    );
    const steelPart = computeMillingCostSummary(
      milledInput({ materialGrade: 'A36', machinabilityRating: 75, holeCount: 0, holeGroups: [], millingFinishing: null }),
      mc('3_axis_mill'),
    );
    const alMilling = alPart.processLines.find((l) => l.machineClass === '3_axis_mill')!.cycleTimeMin;
    const steelMilling = steelPart.processLines.find((l) => l.machineClass === '3_axis_mill')!.cycleTimeMin;
    // Al MRR = 60000 × 2 = 120000; mild_steel MRR = 12000 × 1 = 12000 → 10× faster
    expect(alMilling).toBeLessThan(steelMilling);
    expect(steelMilling / alMilling).toBeCloseTo(10, 0);
  });

  it('featureOps path: a pocket roughs faster in aluminium than in mild steel, by the workbook\'s milling conditions for each', () => {
    // A 50 x 25 x 12 pocket roughed with the material's 10 mm end mill on a 10 000 rpm mill, at the Range Position 0.3: aluminium
    // 390 m/min (held to 10 000 rpm), 0.13 mm/tooth, 3 teeth; mild steel 78 m/min (2482.82 rpm), 0.101 mm/tooth, 4 teeth.
    const fgv2 = [
      { feature_type: 'PocketV2', variant: 'default', diameter_mm: 0,
        occurrences: [{ depth_mm: 12, extents_mm: [50, 25, 0], material_removed_mm3: 15_000 }] },
    ];
    const endMill = (teeth: number) => ({ toolDiameterMm: 10, teeth, cuttingSpeedMPerMin: 100, feedPerToothPerDiameter: 0.008 });
    const mill = { 'Max Spindle Speed': { value: 10000, source: 'Machine: test mill' } };
    const alOps = timeOperations(buildOperationSequence(fgv2, { matClass: 'aluminum', machinabilityFactor: 2.0, calculators: CALCS, workbook: workbookFixture(), finishing: endMill(3) }), CALCS, mill);
    const steelOps = timeOperations(buildOperationSequence(fgv2, { matClass: 'mild_steel', machinabilityFactor: 1.0, calculators: CALCS, workbook: workbookFixture(), finishing: endMill(4) }), CALCS, mill);
    const alTime = alOps.find((o) => o.name === 'Rough Milling')!.timeSec;
    const steelTime = steelOps.find((o) => o.name === 'Rough Milling')!.timeSec;
    expect(alTime).toBeGreaterThan(0);
    expect(alTime).toBeLessThan(steelTime);
  });
});

describe('Fix 3 — featureOps path: total time drives CNC Milling line', () => {
  it('uses featureOps total when provided instead of billet-subtraction formula', () => {
    const knownOps = [
      { name: 'Facing', timeSec: 45, source: 'fixed' as const },
      { name: 'Rough Milling', timeSec: 300, source: 'feature' as const },
      { name: 'Drilling', timeSec: 40, source: 'feature' as const },
      { name: 'Deburr', timeSec: 90, source: 'fixed' as const },
    ];
    // Total = 385s (Face Mill + Pocket Rough + Drill) -- Deburr is excluded:
    // it has its own real, dedicated "Deburring" line elsewhere in this
    // function (tblDeburring-based) and must not also be folded in here.
    // With the moves of its 3 cutters and 3 features -> (385 + 15.249) / 60 ≈ 6.671 min.
    const result = computeMillingCostSummary(
      milledInput({ featureOps: knownOps }),
      mc('3_axis_mill'),
    );
    // The drilling is a line of its own on the mill (MILLING_DRILLING_OPERATIONS): Facing + Rough Milling on the milling line with the moves of
    // their 2 cutters and 2 features, Drilling on the Drilling line with its 1; together the one line they were, (385 + moves(3, 3)) / 60.
    const millingMin = result.processLines.find((l) => l.machineClass === '3_axis_mill' && !l.hostMachineClass)!.cycleTimeMin;
    const drillingMin = result.processLines.find((l) => l.process === 'Drilling')!.cycleTimeMin;
    expect(millingMin).toBeCloseTo((345 + moves(2, 2)) / 60, 4);
    expect(drillingMin).toBeCloseTo((40 + moves(1, 1)) / 60, 4);
    expect(millingMin + drillingMin).toBeCloseTo((385 + moves(3, 3)) / 60, 4);
  });

  // Root-caused live (2026-09-18): "CNC Milling" summed the sequencer's
  // FULL output with no exclusion, so a part's real Tapping time
  // (computeTapCycleSec, via the sequencer's own "Rigid Tap" entry) and the
  // sequencer's flat 90s "Deburr" placeholder were BOTH folded into "CNC
  // Milling" AND billed again as the separate, real "Tapping"/"Deburring"
  // lines below -- double-billing every part with tapped holes or feature
  // data. Fixed by excluding both names from the CNC Milling sum.
  it('excludes Rigid Tap and Deburr from the CNC Milling sum -- both are billed via their own dedicated line, not twice', () => {
    const knownOps = [
      { name: 'Facing', timeSec: 45, source: 'fixed' as const },
      { name: 'Drilling', timeSec: 40, source: 'feature' as const },
      { name: 'Tapping', timeSec: 200, source: 'feature' as const },
      { name: 'Deburr', timeSec: 90, source: 'fixed' as const },
    ];
    const result = computeMillingCostSummary(
      milledInput({ featureOps: knownOps }),
      mc('3_axis_mill'),
    );
    const millingMin = result.processLines.find((l) => l.machineClass === '3_axis_mill' && !l.hostMachineClass)!.cycleTimeMin;
    const drillingMin = result.processLines.find((l) => l.process === 'Drilling')!.cycleTimeMin;
    // Only Face Mill (45s) + Drill (40s), each on its line with the moves of its cutter and feature: Facing on the milling line, Drilling on
    // the mill's Drilling line.
    expect(millingMin).toBeCloseTo((45 + moves(1, 1)) / 60, 4);
    expect(drillingMin).toBeCloseTo((40 + moves(1, 1)) / 60, 4);
    // The real, separately-billed Tapping/Deburring lines still exist and
    // are unaffected -- this fix removes a DUPLICATE, not the real charge.
    expect(result.processLines.some((l) => l.process === 'Tapping')).toBe(true);
    expect(result.processLines.some((l) => l.process === 'Deburring')).toBe(true);
  });

  it('falls back to billet-subtraction when featureOps is absent', () => {
    const without = computeMillingCostSummary(milledInput({ featureOps: undefined }), mc('3_axis_mill'));
    const milling = without.processLines.find((l) => l.machineClass === '3_axis_mill')!;
    // bbox path: roughingMin = (billetVol - partVol) / MRR * 1.3 + drill
    expect(milling.cycleTimeMin).toBeGreaterThan(0);
  });
});

// Root-cause fix: cost-machining-engine.ts's drilling/tapping cycle times used to
// come from flat, material-blind tables (DRILL_CYCLE_SEC diameter buckets,
// TAP_CYCLE_SEC per thread size) — a stainless part and an aluminum part
// with identical geometry priced identically. Both now call the same real,
// sourced, material-family-aware physics (resolveDrillingSpeedFeed /
// computeTapCycleSec) every other secondary-hole-operation path in this
// codebase already uses. These tests prove the material sensitivity that
// did not exist before, not just that the functions still run.
describe('Fix — drilling/tapping now use real material-aware physics (no more flat tables)', () => {
  it('drilling a stainless part takes longer than the identical aluminum part (bbox-subtraction path)', () => {
    const alu = computeMillingCostSummary(
      milledInput({ featureOps: undefined, materialGrade: 'AL6061-T6', threads: [] }),
      mc('3_axis_mill'),
    );
    const stainless = computeMillingCostSummary(
      milledInput({ featureOps: undefined, materialGrade: 'SS304', threads: [] }),
      mc('3_axis_mill'),
    );
    const aluMilling = alu.processLines.find((l) => l.machineClass === '3_axis_mill')!.cycleTimeMin;
    const ssMilling = stainless.processLines.find((l) => l.machineClass === '3_axis_mill')!.cycleTimeMin;
    // Real HSS surface speed: aluminum 80 m/min vs stainless 15 m/min
    // (DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL) — stainless must take longer.
    expect(ssMilling).toBeGreaterThan(aluMilling);
  });

  it('prices tapping as the workbook\'s Tapping sheet times it, corrected: M8 x 10 mm in mild steel, the HSS tapping speed, feed = pitch, in and out', () => {
    const r = computeMillingCostSummary(
      milledInput({ materialGrade: 'AISI 1018', workbook: workbookFixture(), threads: [{ size: 'M8', count: 3, depthMm: 10 }] }),
      mc('3_axis_mill'),
    );
    const tap = r.processLines.find((l) => l.process === 'Tapping')!;
    // "Mild steels" HSS tapping 11-12 m/min -> 11.5; n = 11 500 / (pi x 8) = 457.57 rpm; one pitch (1.25) a turn, in and back out over
    // the depth + 4 mm: 2 x 14 / (1.25 x 457.57) = 0.04896 min = 2.94 s -> 3 s a thread; 3 threads = 9 s.
    expect(tap.cycleTimeMin * 60).toBeCloseTo(9, 1);
    const speed = tap.calculationTrace!.find((st) => st.fieldName === 'Speed Min')!;
    expect(speed.source).toContain('tblHssHoleSpeeds: Mild steels');
    expect(tap.calculationTrace!.find((st) => st.fieldName === 'Thread Pitch')!.source).toBe('ISO 261 coarse pitch of M8');
  });

  it('tapping a stainless part takes longer than the identical mild-steel part (tblTapping speeds)', () => {
    const tapMin = (grade: string) => computeMillingCostSummary(
      milledInput({ materialGrade: grade, workbook: workbookFixture(), threads: [{ size: 'M6', count: 4, depthMm: 12 }] }),
      mc('3_axis_mill'),
    ).processLines.find((l) => l.process === 'Tapping')!.cycleTimeMin;
    expect(tapMin('SS304')).toBeGreaterThan(tapMin('AISI 1018'));
  });

  it('prices aluminium tapping from its own workbook row (Aluminium alloys, 14-18 m/min)', () => {
    const r = computeMillingCostSummary(
      milledInput({ materialGrade: 'AL6061-T6', workbook: workbookFixture(), threads: [{ size: 'M3×0.5', count: 4, depthMm: 5 }] }),
      mc('3_axis_mill'),
    );
    const tap = r.processLines.find((l) => l.process === 'Tapping')!;
    expect(tap.cycleTimeMin).toBeGreaterThan(0);
    expect(JSON.stringify(tap.calculationTrace)).toContain('tblHssHoleSpeeds: Aluminium alloys');
    expect(r.warnings.join(' ')).not.toContain('Tapping not priced');
  });

  it('a pitch finer than the table (M2 x 0.4) takes the fine-band speed', () => {
    const r = computeMillingCostSummary(
      milledInput({ materialGrade: 'AL6061-T6', workbook: workbookFixture(), threads: [{ size: 'M2', count: 4, depthMm: 5 }] }),
      mc('3_axis_mill'),
    );
    expect(r.processLines.find((l) => l.process === 'Tapping')!.cycleTimeMin).toBeGreaterThan(0);
    expect(r.warnings.join(' ')).not.toContain('Tapping not priced');
  });

  it('uses the real thread depth; a thread with none is tapped to its material\'s engagement (1 x D in steel), never left unpriced', () => {
    const tapMin = (depthMm?: number) => computeMillingCostSummary(
      milledInput({ materialGrade: 'AISI 1018', workbook: workbookFixture(), threads: [{ size: 'M6', count: 4, depthMm }] }),
      mc('3_axis_mill'),
    );
    expect(tapMin(30).processLines.find((l) => l.process === 'Tapping')!.cycleTimeMin)
      .toBeGreaterThan(tapMin(5).processLines.find((l) => l.process === 'Tapping')!.cycleTimeMin);
    const noDepth = tapMin(undefined);
    const tap = noDepth.processLines.find((l) => l.process === 'Tapping')!;
    // An M6 in steel: 1 x 6 mm, the same time as a 6 mm deep thread on file.
    expect(tap.cycleTimeMin).toBe(tapMin(6).processLines.find((l) => l.process === 'Tapping')!.cycleTimeMin);
    expect(tap.physicsGap).toBeUndefined();
    const depth = tap.calculationTrace!.find((s) => s.fieldName === 'Thread Depth')!;
    expect(depth.value).toBe(6);
    expect(depth.source).toContain('Thread engagement rule: 1 x the 6 mm nominal diameter in mild steel');
    expect(noDepth.warnings.join(' ')).not.toContain('Thread Depth');
  });

  it('turned parts: boring/drilling is also material-aware now', () => {
    const turnedInput = (overrides: Partial<MachiningCostInput> = {}): MachiningCostInput => ({
      volume: 50_000, surfaceArea: 20_000, maxLength: 60, maxWidth: 25, maxHeight: 25,
      holeCount: 10, holeGroups: [{ diameter_mm: 6, count: 10, depth_mm: 15 }], pocketCount: 0,
      materialGrade: 'AL6061-T6', materialCostPerKg: 350, materialDensityKgM3: 2700,
      materialSource: 'db', threads: [], tightestToleranceMm: null, gdtFeatureCount: 0,
      batchSize: 60, family: 'turned', finishedWeightKg: 0.1,
      mhrRate: rate(900, { machineClass: '2_axis_lathe' }),
      tappingRate: rate(900, { machineClass: 'tapping' }),
      deburrRate: rate(300, { machineClass: 'deburring' }),
      inspectionRate: rate(450, { machineClass: 'cmm' }),
      surfaceTreatment: null,
      machiningCalculators: CALCS,
      workbook: workbookFixture(),
      ...overrides,
    });
    const alu = computeTurningCostSummary(turnedInput({ materialGrade: 'AL6061-T6' }), mc('2_axis_lathe'));
    const stainless = computeTurningCostSummary(turnedInput({ materialGrade: 'SS304' }), mc('2_axis_lathe'));
    const aluBoring = alu.processLines.find((l) => l.process === 'Drilling')!.cycleTimeMin;
    const ssBoring = stainless.processLines.find((l) => l.process === 'Drilling')!.cycleTimeMin;
    expect(ssBoring).toBeGreaterThan(aluBoring);
  });
});

describe('Fix — operation-sequencer.ts shares one MRR/drill/tap source of truth with cost-machining-engine.ts', () => {
  it('feature-driven drilling is also material-aware (was diameter-only before)', () => {
    const throughHole = (dia: number) => [{
      feature_type: 'SimpleHole', variant: 'through',
      diameter_mm: dia,
      occurrences: [{ depth_mm: 10 }],
    }];
    // Planned before the machine is chosen, timed on one (an 8000 rpm spindle), as a route times them.
    const onMill = (ops: OperationLine[]) => timeOperations(ops, CALCS, { 'Max Spindle Speed': { value: 8000, source: 'test' } });
    const aluOps = onMill(buildOperationSequence(throughHole(6), { matClass: 'aluminum', machinabilityFactor: 1.0, materialGrade: 'AL6061-T6', workbook: workbookFixture(), calculators: CALCS }));
    const ssOps = onMill(buildOperationSequence(throughHole(6), { matClass: 'stainless', machinabilityFactor: 1.0, materialGrade: 'SS304', workbook: workbookFixture(), calculators: CALCS }));
    const aluDrill = aluOps.find((o) => o.name === 'Drilling')!.timeSec;
    const ssDrill = ssOps.find((o) => o.name === 'Drilling')!.timeSec;
    expect(ssDrill).toBeGreaterThan(aluDrill);
  });

  it('feature-driven tapping reads the same workbook tapping speeds (stainless slower than mild steel)', () => {
    const tappedHole = [{
      feature_type: 'SimpleHole', variant: 'threaded',
      diameter_mm: 6,
      occurrences: [{ depth_mm: 12, spec: 'M6' }],
    }];
    const tapSec = (cls: 'mild_steel' | 'stainless', grade: string) =>
      timeOperations(buildOperationSequence(tappedHole, { matClass: cls, machinabilityFactor: 1.0, materialGrade: grade, workbook: workbookFixture(), calculators: CALCS }), CALCS,
        { 'Max Spindle Speed': { value: 8000, source: 'test' } }).find((o) => o.name === 'Tapping')!.timeSec;
    expect(tapSec('stainless', 'SS304')).toBeGreaterThan(tapSec('mild_steel', 'AISI 1018'));
  });

});

// Root-caused 2026-09-16: checkMachiningCapability used to be untested and used a
// single hardcoded per-CLASS envelope for every machine in that class,
// regardless of which real machine was actually selected. Now delegates to
// checkMachineCapability (the same real per-machine system every other
// domain uses) when the caller has a resolved candidate, and only falls
// back to the class-level default when it genuinely doesn't (pre-selection
// feasibility gate, or physics selection disabled) — these tests prove
// both paths, and that they produce DIFFERENT verdicts for the same
// bounding box depending on which real machine was actually selected.
describe('checkMachiningCapability — real per-machine envelope (migration 755) vs class-default fallback', () => {
  function cap(overrides: Partial<MachineCapability>): MachineCapability {
    return { ...EMPTY_CAPABILITY, ...overrides };
  }

  it('a real small-chuck lathe rejects a part the class-default envelope alone would have allowed', () => {
    // 2_axis_lathe's MACHINE_ENVELOPE class default is generous (l:600,w:300,h:300);
    // a real, specific small lathe (maxDiameterMm=100) must be stricter.
    const withoutReal = checkMachiningCapability(mc('2_axis_lathe'), 500, 150, 150, 5);
    expect(withoutReal.overallCapable).toBe(true);

    const withReal = checkMachiningCapability(
      mc('2_axis_lathe'), 500, 150, 150, 5,
      cap({ maxDiameterMm: 100, maxLengthMm: 3000 }), 'imported',
    );
    expect(withReal.overallCapable).toBe(false);
    expect(withReal.machineCapabilityWarnings.some((w) => w.includes('swing capacity'))).toBe(true);
  });

  it('a real large mill accepts a part the class-default envelope alone would have rejected', () => {
    // 3_axis_mill's MACHINE_ENVELOPE class default is l:600,w:400,h:400;
    // a real, specific large VMC has real travel well beyond that.
    const withoutReal = checkMachiningCapability(mc('3_axis_mill'), 900, 700, 500, 50);
    expect(withoutReal.overallCapable).toBe(false);

    const withReal = checkMachiningCapability(
      mc('3_axis_mill'), 900, 700, 500, 50,
      cap({ maxXMm: 2133.6, maxYMm: 2133.6, maxZMm: 1219 }), 'imported',
    );
    expect(withReal.overallCapable).toBe(true);
  });

  it('rejects on real Z-axis travel specifically, distinct from X/Y', () => {
    const result = checkMachiningCapability(
      mc('5_axis_mill'), 500, 400, 900, 50,
      cap({ maxXMm: 2000, maxYMm: 2000, maxZMm: 750 }), 'imported',
    );
    expect(result.overallCapable).toBe(false);
    expect(result.machineCapabilityWarnings.some((w) => w.includes('Z-axis'))).toBe(true);
  });

  it('weight stays on the class-default ceiling even with real capability data (no real per-machine weight source exists)', () => {
    const result = checkMachiningCapability(
      mc('2_axis_lathe'), 100, 50, 50, 100_000, // absurd weight, real dims fine
      cap({ maxDiameterMm: 700, maxLengthMm: 3000 }), 'imported',
    );
    expect(result.overallCapable).toBe(false);
    expect(result.machineCapabilityWarnings.some((w) => w.includes('weight capacity'))).toBe(true);
  });

  it('falls back to the class-default envelope, disclosed as such, when no real machine has been selected yet', () => {
    const result = checkMachiningCapability(mc('3_axis_mill'), 5000, 5000, 5000, 5);
    expect(result.overallCapable).toBe(false);
    expect(result.machineCapabilityWarnings.some((w) => w.includes('class default'))).toBe(true);
  });
});

// Reaming is timed by the workbook's Reaming sheet (migration 1139): speed and feed from tblDrillReamData.
// Every fixture below uses 0.04mm, not the tighter values a real Reaming
// scenario might use in the field — 0.04 sits strictly between the real
// RULES.jigBorePositionToleranceMm (variables jigBoreMaxPosTol 0.0254)
// and TIGHT_TOLERANCE_REAM_THRESHOLD_MM (0.05), so these tests exercise
// Reaming specifically without also entering Jig Boring's tier.

describe('Reaming — tolerance-triggered, the workbook\'s Reaming sheet', () => {
  it('adds no Reaming line when tolerance is not tight, even with the workbook\'s reaming data', () => {
    const result = computeMillingCostSummary(
      milledInput({ tightestToleranceMm: 0.2, workbook: workbookFixture() } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Reaming')).toBe(false);
  });

  it('shows the Reaming gap when tolerance is tight but the workbook\'s tables were not read (not fabricated)', () => {
    const result = computeMillingCostSummary(
      milledInput({ tightestToleranceMm: 0.04, workbook: workbookFixture({ tables: {} }) } as any),
      mc('3_axis_mill'),
    );
    expectGapLine(result, 'Reaming');
  });

  it('adds a real Reaming line when tolerance is tight AND the workbook\'s reaming data is available', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.04,
        holeGroups: [{ diameter_mm: 3, count: 4, depth_mm: 7.5 }],
        workbook: workbookFixture(),
      } as any),
      mc('3_axis_mill'),
    );
    const reamLine = result.processLines.find((l) => l.process === 'Reaming');
    expect(reamLine).toBeDefined();
    expect(reamLine!.cycleTimeMin).toBeGreaterThan(0);
  });

  it('reams the smallest real hole group when several exist (disclosed part-level approximation)', () => {
    const withSmall = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.04,
        holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }, { diameter_mm: 20, count: 1, depth_mm: 50 }],
        workbook: workbookFixture(),
      } as any),
      mc('3_axis_mill'),
    );
    // The 3 mm group and the 20 mm group both have a workbook reaming band; the line is the smallest group's.
    const reamLine = withSmall.processLines.find((l) => l.process === 'Reaming');
    expect(reamLine).toBeDefined();
  });

  it('reaming is material-aware — stainless reams slower than aluminum for the same real diameter', () => {
    const alu = computeMillingCostSummary(
      milledInput({
        materialGrade: 'AL6061-T6', tightestToleranceMm: 0.04,
        holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }], workbook: workbookFixture(),
      } as any),
      mc('3_axis_mill'),
    );
    const stainless = computeMillingCostSummary(
      milledInput({
        materialGrade: 'SS304', tightestToleranceMm: 0.04,
        holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }], workbook: workbookFixture(),
      } as any),
      mc('3_axis_mill'),
    );
    const aluReam = alu.processLines.find((l) => l.process === 'Reaming')!.cycleTimeMin;
    const ssReam = stainless.processLines.find((l) => l.process === 'Reaming')!.cycleTimeMin;
    expect(ssReam).toBeGreaterThan(aluReam);
  });

  it('applies to turned parts too (was missing from that function entirely)', () => {
    const turnedInput = (overrides: any = {}): MachiningCostInput => ({
      volume: 50_000, surfaceArea: 20_000, maxLength: 60, maxWidth: 25, maxHeight: 25,
      holeCount: 1, holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }], pocketCount: 0,
      materialGrade: 'AL6061-T6', materialCostPerKg: 350, materialDensityKgM3: 2700,
      materialSource: 'db', threads: [], tightestToleranceMm: 0.04, gdtFeatureCount: 0,
      batchSize: 60, family: 'turned', finishedWeightKg: 0.1,
      mhrRate: rate(900, { machineClass: '2_axis_lathe' }),
      tappingRate: rate(900, { machineClass: 'tapping' }),
      deburrRate: rate(300, { machineClass: 'deburring' }),
      inspectionRate: rate(450, { machineClass: 'cmm' }),
      surfaceTreatment: null,
      machiningCalculators: CALCS,
      workbook: workbookFixture(),
      ...overrides,
    });
    const result = computeTurningCostSummary(turnedInput(), mc('2_axis_lathe'));
    expect(result.processLines.some((l) => l.process === 'Reaming')).toBe(true);
  });
});

describe('Deburring — real hardness-matched tblDeburring speed, fixed a pre-existing turned-part gap', () => {
  it('reports a gap, not a surface-area estimate, when the real edge speed or CAD edge length is missing', () => {
    const noSpeed = computeMillingCostSummary(milledInput({ deburrLinearSpeedMmPerSec: null, sharpEdgeLengthMm: 600 } as any), mc('3_axis_mill'));
    const noEdges = computeMillingCostSummary(milledInput({ deburrLinearSpeedMmPerSec: 18.8, sharpEdgeLengthMm: null } as any), mc('3_axis_mill'));
    for (const result of [noSpeed, noEdges]) {
      const line = result.processLines.find((l) => l.process === 'Deburring')!;
      expect(line.cycleTimeMin).toBe(0);
      expect(line.physicsGap?.gapType).toBe('unsupported_operation');
    }
    expect(noEdges.processLines.find((l) => l.process === 'Deburring')!.physicsGap)
      .toMatchObject({ reason: expect.stringContaining('CAD sharp-edge length') });
  });

  // The Deburring line of a milled part with these inputs, and one of its steps: each must be there.
  type Line = ReturnType<typeof computeMillingCostSummary>['processLines'][number];
  const deburringOf = (over: Partial<MachiningCostInput>): Line => {
    const line = computeMillingCostSummary(milledInput({ deburrLinearSpeedMmPerSec: 18.8, sharpEdgeLengthMm: 600, ...over }), mc('3_axis_mill'))
      .processLines.find((l) => l.process === 'Deburring');
    if (!line) throw new Error('no Deburring line');
    return line;
  };
  const stepNamed = (line: Line, name: string) => {
    const found = (line.calculationTrace ?? []).find((st) => st.fieldName === name);
    if (!found) throw new Error(`no ${name} step`);
    return found;
  };

  it('prices deburring as the burr edges travelled at the real tblDeburring edge speed, and the part handled once, with its trace', () => {
    const line = deburringOf({});
    // 600 mm once at 18.8 mm/s, and the part picked up and put down once by hand (10 s for a part under 5 kg).
    expect(line.cycleTimeMin).toBeCloseTo((600 / 18.8 + 10) / 60, 4);
    const steps = (line.calculationTrace ?? []).slice(0, 6);
    expect(steps.map((s) => s.fieldName)).toEqual(['Burr Edge Length', 'Edge Speed', 'Passes', 'Handling Time', 'Deburr Setups', 'Cycle Time']);
    expect(steps.map((s) => s.source ?? s.formula)).toEqual([
      expect.stringContaining('CAD'),
      expect.stringContaining('tblDeburring'),
      expect.stringContaining('defaultNumDeburrPassesEdge'),
      expect.stringContaining('componentLoadTime'),
      expect.stringContaining('defaultNumberDeburrSetups'),
      '{Burr Edge Length} * {Passes} / {Edge Speed} + {Deburr Setups} * {Handling Time}',
    ]);
  });

  it('travels only the edges that carry a burr: outside edges up to the reference\'s angle, not inside corners or blunt edges', () => {
    const burrEdges = { outsideByAngleMm: { 30: 0, 60: 0, 90: 400, 120: 40, 150: 10, 180: 50, unknown: 5 }, insideCornerMm: 150 };
    const line = deburringOf({ sharpEdgeLengthMm: 655, burrEdges });
    // 400 + 40 + 10 + 5 mm: the 50 mm blunter than 150 degrees and the 150 mm of inside corners are not travelled.
    expect(line.cycleTimeMin).toBeCloseTo((455 / 18.8 + 10) / 60, 4);
    const length = stepNamed(line, 'Burr Edge Length');
    expect(length.value).toBeCloseTo(455, 6);
    expect(length.source).toContain('up to 150°');
    expect(length.source).toContain('150 mm of inside corners');
    expect(length.source).toContain('50 mm of edges blunter than 150°');
    expect(line.featureBreakdown).toEqual([expect.objectContaining({ name: 'Burr edges (455 mm)' })]);
  });

  it('an analysis made before burr edges were measured apart travels every crease, and says the part is to be analysed again', () => {
    expect(stepNamed(deburringOf({}), 'Burr Edge Length').source).toContain('analyse the part again');
  });

  it('two passes and two deburring setups double each part of the time', () => {
    expect(deburringOf({ deburr: { ...DEBURR, passes: 2, setups: 2 } }).cycleTimeMin).toBeCloseTo((600 * 2 / 18.8 + 2 * 10) / 60, 4);
  });

  it('with a reference value missing the line is a named gap, not a shorter time', () => {
    const line = deburringOf({ deburr: { ...DEBURR, passes: null, loadTable: [] } });
    expect(line.cycleTimeMin).toBe(0);
    expect(JSON.stringify(line.physicsGap)).toContain('defaultNumDeburrPassesEdge');
    expect(JSON.stringify(line.physicsGap)).toContain('componentLoadTime row');
  });

  it('turned parts now get a real Deburring line — this was a total gap before (zero deburr cost on any turned part)', () => {
    const turnedInput = (overrides: any = {}): MachiningCostInput => ({
      volume: 50_000, surfaceArea: 20_000, maxLength: 60, maxWidth: 25, maxHeight: 25,
      holeCount: 0, holeGroups: [], pocketCount: 0,
      materialGrade: 'AL6061-T6', materialCostPerKg: 350, materialDensityKgM3: 2700,
      materialSource: 'db', threads: [], tightestToleranceMm: null, gdtFeatureCount: 0,
      batchSize: 60, family: 'turned', finishedWeightKg: 0.1,
      mhrRate: rate(900, { machineClass: '2_axis_lathe' }),
      tappingRate: rate(900, { machineClass: 'tapping' }),
      deburrRate: rate(300, { machineClass: 'deburring' }),
      inspectionRate: rate(450, { machineClass: 'cmm' }),
      surfaceTreatment: null,
      machiningCalculators: CALCS,
      sharpEdgeLengthMm: 400,
      deburrLinearSpeedMmPerSec: 18.8,
      ...overrides,
    });
    const result = computeTurningCostSummary(turnedInput(), mc('2_axis_lathe'));
    expect(result.processLines.some((l) => l.process === 'Deburring')).toBe(true);
  });

  it('turned-part cycleTimes.deburrMin now reports real deburr time, not boring time (a pre-existing mislabel)', () => {
    const turnedInput = (overrides: any = {}): MachiningCostInput => ({
      volume: 50_000, surfaceArea: 20_000, maxLength: 60, maxWidth: 25, maxHeight: 25,
      holeCount: 10, holeGroups: [{ diameter_mm: 6, count: 10, depth_mm: 15 }], pocketCount: 0,
      materialGrade: 'AL6061-T6', materialCostPerKg: 350, materialDensityKgM3: 2700,
      materialSource: 'db', threads: [], tightestToleranceMm: null, gdtFeatureCount: 0,
      batchSize: 60, family: 'turned', finishedWeightKg: 0.1,
      mhrRate: rate(900, { machineClass: '2_axis_lathe' }),
      tappingRate: rate(900, { machineClass: 'tapping' }),
      deburrRate: rate(300, { machineClass: 'deburring' }),
      inspectionRate: rate(450, { machineClass: 'cmm' }),
      surfaceTreatment: null,
      machiningCalculators: CALCS,
      workbook: workbookFixture(),
      sharpEdgeLengthMm: 400,
      deburrLinearSpeedMmPerSec: 18.8,
      ...overrides,
    });
    const result = computeTurningCostSummary(turnedInput(), mc('2_axis_lathe'));
    const boringLine = result.processLines.find((l) => l.process === 'Drilling')!;
    const deburrLine = result.processLines.find((l) => l.process === 'Deburring')!;
    expect(result.cycleTimes.deburrMin).toBeCloseTo(deburrLine.cycleTimeMin, 2);
    expect(result.cycleTimes.deburrMin).not.toBeCloseTo(boringLine.cycleTimeMin, 2);
  });
});

// Real tblGunDrilling.json rows (column names transcribed verbatim from the
// source spreadsheet) and a real deep_bore_drill_lookup.json materials-array
// slice — both already staged in machining_reference_data (migration 739/740).
const GUN_DRILL_TABLE = [
  { 'Tool Type': 'Gun Drill', 'Material Cut Code Name': '1.0', Hardness: 125, 'Diameter (mm)': 3, 'Cutting Speed (m / min)': 135, 'Feed (mm / rev)': 0.005 },
  { 'Tool Type': 'Gun Drill', 'Material Cut Code Name': '15.0', Hardness: 275, 'Diameter (mm)': 3, 'Cutting Speed (m / min)': 60, 'Feed (mm / rev)': 0.003 },
  // Real row copied verbatim from memory/Machining/lookup (tblGunDrilling.csv): the aluminum-range
  // entry, so an aluminum part is inside the table's own hardness range.
  { 'Tool Type': 'Gun Drill', 'Material Cut Code Name': '30.11', Hardness: 60, 'Diameter (mm)': 3, 'Cutting Speed (m / min)': 175, 'Feed (mm / rev)': 0.01 },
];
const DEEP_BORE_MATERIALS = [
  { material_cut_code: '1.0', hardness: 125, cutting_speed_m_min: 502.8, feed_mm_rev_by_diameter: { '68.0': 0.12, '75.0': 0.133 } },
  { material_cut_code: '15.0', hardness: 275, cutting_speed_m_min: 90.0, feed_mm_rev_by_diameter: { '68.0': 0.10, '75.0': 0.11 } },
  // Real row copied verbatim from memory/Machining/lookup (tblDeepBoreDrilling__materials.csv): the aluminum-range
  // entry, so an aluminum part is inside the table's own hardness range.
  { material_cut_code: '30.11', hardness: 60, cutting_speed_m_min: 606.7, feed_mm_rev_by_diameter: { '68.0': 0.12, '75.0': 0.133 } },
];

// Root-caused live (2026-09-18): "Gun Drill" and "Deep Bore Machine" are
// real, staged machine categories (migrations 737/738/752/753 already
// activate their process_calculator_mappings rows) with real cutting-
// physics tables, but had ZERO cost engine before this — every hole was
// priced as a regular CNC "Drill" op regardless of depth.
describe('Gun Drilling / Deep Bore Machine — new operations, real L/D-triggered routing (deep-hole-routing.ts)', () => {
  it('adds no Gun Drilling/Deep Bore line when there are no deep-hole candidates', () => {
    const result = computeMillingCostSummary(milledInput(), mc('3_axis_mill'));
    expect(result.processLines.some((l) => l.process === 'Gun Drilling')).toBe(false);
    expect(result.processLines.some((l) => l.process === 'Deep Bore Machine')).toBe(false);
  });

  it('adds a real Gun Drilling line, billed at its own dedicated rate, when a small-diameter deep-hole candidate and a real rate exist', () => {
    const result = computeMillingCostSummary(
      milledInput({
        gunDrillCandidates: [{ diameterMm: 3, depthMm: 60, count: 4 }],
        gunDrillTable: GUN_DRILL_TABLE,
        gunDrillRate: rate(1500, { machineClass: 'gun_drill', machineName: 'Honge XE 1200-CNC' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Gun Drilling');
    expect(line).toBeDefined();
    expect(line!.cycleTimeMin).toBeGreaterThan(0);
    expect(line!.hourlyRate).toBe(1500);
    expect(line!.machineClass).toBe('gun_drill');
  });

  it('adds a real Deep Bore Machine line, billed at its own dedicated rate, for a large-diameter deep-hole candidate', () => {
    const result = computeMillingCostSummary(
      milledInput({
        deepBoreCandidates: [{ diameterMm: 68, depthMm: 900, count: 1 }],
        deepBoreMaterials: DEEP_BORE_MATERIALS,
        deepBoreRate: rate(2200, { machineClass: 'deep_bore_machine', machineName: 'Fortune 2225' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Deep Bore Machine');
    expect(line).toBeDefined();
    expect(line!.cycleTimeMin).toBeGreaterThan(0);
    expect(line!.machineName).toBe('Fortune 2225');
  });

  it('discloses, rather than fabricates, when a candidate exists but no dedicated rate is on file', () => {
    const result = computeMillingCostSummary(
      milledInput({
        gunDrillCandidates: [{ diameterMm: 3, depthMm: 60, count: 4 }],
        gunDrillTable: GUN_DRILL_TABLE,
        gunDrillRate: undefined,
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Gun Drilling')).toBe(false);
  });

  it('discloses, rather than fabricates, when a rate exists but no real cutting-physics table was resolved', () => {
    const result = computeMillingCostSummary(
      milledInput({
        gunDrillCandidates: [{ diameterMm: 3, depthMm: 60, count: 4 }],
        gunDrillTable: null,
        gunDrillRate: rate(1500, { machineClass: 'gun_drill' }),
      } as any),
      mc('3_axis_mill'),
    );
    expectGapLine(result, 'Gun Drilling');
  });

  it("uses the real machine's own setup_time_hr", () => {
    const result = computeMillingCostSummary(
      milledInput({
        gunDrillCandidates: [{ diameterMm: 3, depthMm: 60, count: 4 }],
        gunDrillTable: GUN_DRILL_TABLE,
        gunDrillRate: rate(1500, { machineClass: 'gun_drill', setupTimeHr: 0.5 }), // real 30min, per every real gun_drill machine on file
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Gun Drilling')!;
    expect(line.setupTimeMin).toBe(30);
    expect(line.setupTimeSource).toBe('machine');
  });

  it('does not cost setup, and says so, when setup_time_hr is absent', () => {
    const result = computeMillingCostSummary(
      milledInput({
        gunDrillCandidates: [{ diameterMm: 3, depthMm: 60, count: 4 }],
        gunDrillTable: GUN_DRILL_TABLE,
        gunDrillRate: rate(1500, { machineClass: 'gun_drill' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Gun Drilling')!;
    expect(line.setupTimeMin).toBe(0);
    expect(line.setupTimeSource).toBe('none');
    expect(line.setupCost).toBe(0);
    expect(result.warnings.some((w) => w.startsWith('Gun Drilling: setup not costed'))).toBe(true);
  });

  it('never double-counts a deep hole against the regular CNC Milling "Drill" op', () => {
    // The caller (bom-items.service.ts) is responsible for removing deep-hole
    // occurrences from featureOps before this function ever sees them —
    // simulate that contract directly: featureOps has no "Drill" entry for
    // the deep hole, only the candidate passed alongside it.
    const result = computeMillingCostSummary(
      milledInput({
        featureOps: [{ name: 'Facing', timeSec: 45, source: 'fixed' as const }],
        gunDrillCandidates: [{ diameterMm: 3, depthMm: 60, count: 4 }],
        gunDrillTable: GUN_DRILL_TABLE,
        gunDrillRate: rate(1500, { machineClass: 'gun_drill' }),
      } as any),
      mc('3_axis_mill'),
    );
    const millingLine = result.processLines.find((l) => l.machineClass === '3_axis_mill')!;
    // Only Face Mill (45s) drives CNC Milling -- the gun-drilled holes are
    // billed exclusively on the separate "Gun Drilling" line.
    expect(millingLine.cycleTimeMin).toBeCloseTo((45 + moves(1, 1)) / 60, 4);
    expect(result.processLines.some((l) => l.process === 'Gun Drilling')).toBe(true);
  });
});

// Real tblCylindricalGrinding / tblInternalGrinding rows for material cut
// code "1.0", read from the memory/ files migrations 744 / 809 staged.
const CYLINDRICAL_GRINDING_PARAMS = realGrindingParams('tblCylindricalGrinding', '1.0');
const INTERNAL_GRINDING_PARAMS = realGrindingParams('tblInternalGrinding', '1.0');

function turnedInput(overrides: Partial<MachiningCostInput> = {}): MachiningCostInput {
  return milledInput({
    family: 'turned',
    // A 2 axis lathe's spindle limit (mhr_records.specs spindle_speed_rpm, migration 1136).
    mhrRate: rate(900, { machineClass: '2_axis_lathe', maxSpindleRpm: 4000 }),
    ...overrides,
  });
}

// Root-caused live (2026-09-18): "Cylindrical Grinder" is a real, staged
// machine category (migrations 737/738/753) with a real machine fleet and
// real wheel-speed/infeed physics, but had ZERO cost engine — a tight-Ra
// turned part just got its Turning finish pass billed as if it could
// achieve any finish, when tblGtolProcessCapabilities.json's own real data
// says Turning/Milling Fine both bottom out at Ra 0.4µm.
describe('Cylindrical Grinding — new operation, real Ra<0.4µm-triggered, turned parts only', () => {
  it('adds no Cylindrical Grinding line when Ra is not tighter than the real turning/milling ceiling', () => {
    const result = computeTurningCostSummary(
      turnedInput({ tightestRaMicron: 0.8, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS,
        cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder' }) }),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Cylindrical Grinding')).toBe(false);
  });

  it('decides no grinding when the capability reference data is not staged, and says which value is absent', () => {
    const result = computeTurningCostSummary(
      turnedInput({ tightestRaMicron: 0.2, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS,
        cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder' }),
        capabilityRules: null, capabilityRulesMissing: ['variables: finishGrindingDepth'] }),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => /Grinding|Jig/.test(l.process))).toBe(false);
    expect(result.warnings.some((w) => w.includes('capability reference data missing (variables: finishGrindingDepth)'))).toBe(true);
  });

  it(`adds no line exactly at the real ${RULES.grindingRaTriggerUm}µm ceiling (strictly less than, not <=)`, () => {
    const result = computeTurningCostSummary(
      turnedInput({ tightestRaMicron: RULES.grindingRaTriggerUm, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS,
        cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder' }) }),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Cylindrical Grinding')).toBe(false);
  });

  it('adds a real Cylindrical Grinding line, billed at its own dedicated rate, when Ra is tighter than turning/milling can achieve', () => {
    const result = computeTurningCostSummary(
      turnedInput({ tightestRaMicron: 0.2, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS,
        cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder', machineName: 'Flex Grind Schaudt M' }) }),
      mc('2_axis_lathe'),
    );
    const line = result.processLines.find((l) => l.process === 'Cylindrical Grinding');
    expect(line).toBeDefined();
    expect(line!.cycleTimeMin).toBeGreaterThan(0);
    expect(line!.machineClass).toBe('cylindrical_grinder');
    expect(line!.machineName).toBe('Flex Grind Schaudt M');
  });

  it('matches the real traverse-grinding physics by hand (RPM from real work speed, real rough+finish pass count from the real finish-grinding allowance)', () => {
    // maxWidth=62, maxHeight=32 -> diameter = max = 62mm; maxLength=83mm (milledInput defaults)
    const result = computeTurningCostSummary(
      turnedInput({ tightestRaMicron: 0.2, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS,
        cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder' }) }),
      mc('2_axis_lathe'),
    );
    const line = result.processLines.find((l) => l.process === 'Cylindrical Grinding')!;
    const rpm = (25.5 * 1000) / (Math.PI * 62);
    const roughPassSec = (83 / (rpm * 0.5)) * 60;
    const finishPassSec = (83 / (rpm * 0.167)) * 60;
    // finishGrindingDepth 0.1mm total; finish pass takes 0.01mm -> rough
    // portion 0.09mm / roughInfeed 0.05mm -> round(1.8) = 2 rough passes.
    const expectedSec = 2 * roughPassSec + finishPassSec;
    expect(line.cycleTimeMin).toBeCloseTo(expectedSec / 60, 2);
  });

  it('discloses, rather than fabricates, when Ra is tight but no real grinding physics data was resolved', () => {
    const result = computeTurningCostSummary(
      turnedInput({ tightestRaMicron: 0.2, cylindricalGrindingParams: { workSpeedMMin: 0, roughInfeedMm: 0, finishInfeedMm: 0, roughAxialFeedRevMm: 0, finishAxialFeedRevMm: 0, dataFound: false },
        cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder' }) }),
      mc('2_axis_lathe'),
    );
    expectGapLine(result, 'Cylindrical Grinding');
  });

  it('discloses, rather than fabricates, when Ra is tight but no dedicated Cylindrical Grinder rate is on file', () => {
    const result = computeTurningCostSummary(
      turnedInput({ tightestRaMicron: 0.2, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS, cylindricalGrindingRate: undefined }),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Cylindrical Grinding')).toBe(false);
  });

  it('never adds a Cylindrical Grinding line for a milled part (turned-parts-only scope)', () => {
    const result = computeMillingCostSummary(
      milledInput({ tightestRaMicron: 0.2, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS,
        cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder' }) } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Cylindrical Grinding')).toBe(false);
  });

  it("uses the real machine's own setup_time_hr", () => {
    const result = computeTurningCostSummary(
      turnedInput({ tightestRaMicron: 0.2, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS,
        cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder', setupTimeHr: 0.5 }) }), // real 30min, per every real machine on file
      mc('2_axis_lathe'),
    );
    const line = result.processLines.find((l) => l.process === 'Cylindrical Grinding')!;
    expect(line.setupTimeMin).toBe(30);
    expect(line.setupTimeSource).toBe('machine');
  });

  it('does not cost setup, and says so, when setup_time_hr is absent', () => {
    const result = computeTurningCostSummary(
      turnedInput({ tightestRaMicron: 0.2, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS,
        cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder' }) }),
      mc('2_axis_lathe'),
    );
    const line = result.processLines.find((l) => l.process === 'Cylindrical Grinding')!;
    expect(line.setupTimeMin).toBe(0);
    expect(line.setupTimeSource).toBe('none');
    expect(line.setupCost).toBe(0);
    expect(result.warnings.some((w) => w.startsWith('Cylindrical Grinding: setup not costed'))).toBe(true);
  });
});

// Real tblBoringV2 "Finish Boring" rows (real hardness column, unlike
// Cylindrical Grinding's table — no 2-hop bridge needed here).
const FINISH_BORING_TABLE = [
  { tool_type: 'Finish Bore', cut_type: 'Finish Boring', material_cut_code_name: '1.0', hardness: 125, diameter_mm: 3, cutting_speed_m_min: 30, feed_mm_rev: 0.05 },
  { tool_type: 'Finish Bore', cut_type: 'Finish Boring', material_cut_code_name: '5.0', hardness: 275, diameter_mm: 3, cutting_speed_m_min: 15, feed_mm_rev: 0.03 },
  // Real row copied verbatim from memory/Machining/lookup (tblBoringV2__rows.csv): the aluminum-range
  // entry, so an aluminum part is inside the table's own hardness range.
  { tool_type: 'Finish Bore', cut_type: 'Finish Boring', material_cut_code_name: '30.11', hardness: 60, diameter_mm: 1, cutting_speed_m_min: 317.6, feed_mm_rev: 0.13 },
];

// Root-caused live (2026-09-18): a real, tighter tier existed above
// Reaming (memory/machining/lookup/tblGtolProcessCapabilities.json's own
// real Jig Boring positionTolerance data, literal mm, no IT-grade
// conversion needed) but had no cost engine — every part, no matter how
// tight its real required tolerance, was priced at Reaming's rate at best.
describe('Jig Boring — new operation, a real tier tighter than Reaming', () => {
  it('adds no Jig Boring line when tolerance is looser than the real threshold', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.04, holeGroups: [{ diameter_mm: 3, count: 2, depth_mm: 7.5 }],
        jigBoreTable: FINISH_BORING_TABLE,
        jigBoreRate: rate(2000, { machineClass: 'jig_bore' }),
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(false);
  });

  it(`adds a real Jig Boring line at the real ${RULES.jigBorePositionToleranceMm}mm threshold (inclusive) and tighter`, () => {
    const result = computeMillingCostSummary(
      milledInput({
        materialGrade: 'AISI 1018', tightestToleranceMm: RULES.jigBorePositionToleranceMm, holeGroups: [{ diameter_mm: 3, count: 2, depth_mm: 7.5 }],
        jigBoreTable: FINISH_BORING_TABLE,
        jigBoreRate: rate(2000, { machineClass: 'jig_bore', machineName: 'SIP Hydroptic 6A' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Jig Boring');
    expect(line).toBeDefined();
    expect(line!.cycleTimeMin).toBeGreaterThan(0);
    expect(line!.machineClass).toBe('jig_bore');
    expect(line!.machineName).toBe('SIP Hydroptic 6A');
  });

  it('never also adds a Reaming line for the same tight-tolerance hole (mutually exclusive tiers)', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 3, count: 2, depth_mm: 7.5 }],
        jigBoreTable: FINISH_BORING_TABLE, jigBoreRate: rate(2000, { machineClass: 'jig_bore' }),
        workbook: workbookFixture(),
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(true);
    expect(result.processLines.some((l) => l.process === 'Reaming')).toBe(false);
  });

  it(`applies the real ${RULES.jigBoringRepetitions}x repeat-pass count on top of the real Finish Boring physics`, () => {
    const result = computeMillingCostSummary(
      milledInput({
        materialGrade: 'AISI 1018', tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }],
        jigBoreTable: FINISH_BORING_TABLE, jigBoreRate: rate(2000, { machineClass: 'jig_bore' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Jig Boring')!;
    // Single-pass finish-boring time at material_cut_code_name '1.0' (hardness
    // 125, nearest to mild_steel's real 125 bridge): depth = 3 * DRILL_DEPTH_TO_DIAMETER_RATIO (2.5) = 7.5mm.
    const rpm = (30 * 1000) / (Math.PI * 3);
    const feedMmPerMin = rpm * 0.05;
    // Pure cutting time: the calculator adds no borrowed tapping overhead per pass.
    const singlePassSec = (7.5 / feedMmPerMin) * 60;
    expect(line.cycleTimeMin).toBeCloseTo((singlePassSec * RULES.jigBoringRepetitions) / 60, 2);
  });

  it('discloses, rather than fabricates, when tolerance is tight but no real Finish Boring data was resolved', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }],
        jigBoreTable: null, jigBoreRate: rate(2000, { machineClass: 'jig_bore' }),
      } as any),
      mc('3_axis_mill'),
    );
    expectGapLine(result, 'Jig Boring');
  });

  it('adds no line at all when tolerance is tight but no dedicated Jig Bore rate is on file (genuine gap, no fallback machine)', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }],
        jigBoreTable: FINISH_BORING_TABLE, jigBoreRate: undefined,
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(false);
  });

  it("uses the real machine's own setup_time_hr", () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }],
        jigBoreTable: FINISH_BORING_TABLE,
        jigBoreRate: rate(2000, { machineClass: 'jig_bore', setupTimeHr: 1.0 }), // real 60min, per every real Jig Bore machine on file
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Jig Boring')!;
    expect(line.setupTimeMin).toBe(60);
    expect(line.setupTimeSource).toBe('machine');
  });

  it('does not cost setup, and says so, when setup_time_hr is absent', () => {
    const result = computeMillingCostSummary(
      milledInput({
        materialGrade: 'AISI 1018', tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }],
        jigBoreTable: FINISH_BORING_TABLE, jigBoreRate: rate(2000, { machineClass: 'jig_bore' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Jig Boring')!;
    expect(line.setupTimeMin).toBe(0);
    expect(line.setupTimeSource).toBe('none');
    expect(line.setupCost).toBe(0);
    expect(result.warnings.some((w) => w.startsWith('Jig Boring: setup not costed'))).toBe(true);
  });

  it('applies to turned parts too', () => {
    const result = computeTurningCostSummary(
      milledInput({
        family: 'turned', mhrRate: rate(900, { machineClass: '2_axis_lathe' }),
        materialGrade: 'AISI 1018', tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 3, count: 1, depth_mm: 7.5 }],
        jigBoreTable: FINISH_BORING_TABLE, jigBoreRate: rate(2000, { machineClass: 'jig_bore' }),
      } as any),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(true);
  });
});

// Root-caused 2026-09-17: "Jig Grind" is a real, DISTINCT process in
// tblGtolProcessCapabilities.json (not a duplicate of Jig Boring) — same
// real 0.026mm position-tolerance ceiling, but its own real Num Repetitions
// (4, vs Jig Boring's 3) and its own real roughness range achievable on a
// HARDENED bore. Standard machining practice: a hardened bore this tight
// must be finish-ground, not bored. Routed by a real, disclosed heat-treat-
// callout classifier (bom_items.heat_treatment) rather than a fabricated
// threshold — mutually exclusive with Jig Boring at the same tolerance tier.
describe('Jig Grind — new operation, real tier ABOVE Jig Boring for hardened bores', () => {
  it('routes to Jig Boring, not Jig Grind, when tolerance is tight but there is no real heat-treat callout', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        jigBoreTable: FINISH_BORING_TABLE, jigBoreRate: rate(2000, { machineClass: 'jig_bore' }),
        heatTreatment: 'None',
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        jigGrindRate: rate(1800, { machineClass: 'jig_grind' }),
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(true);
    expect(result.processLines.some((l) => l.process === 'Jig Grind')).toBe(false);
  });

  it('routes to Jig Grind, not Jig Boring, at the same real tight tolerance when a real heat-treat callout is present', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        jigBoreTable: FINISH_BORING_TABLE, jigBoreRate: rate(2000, { machineClass: 'jig_bore' }),
        heatTreatment: 'Harden and temper to Rc 58-62',
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        jigGrindRate: rate(1800, { machineClass: 'jig_grind', machineName: 'Hauser S3-DR' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Jig Grind');
    expect(line).toBeDefined();
    expect(line!.cycleTimeMin).toBeGreaterThan(0);
    expect(line!.machineClass).toBe('jig_grind');
    expect(line!.machineName).toBe('Hauser S3-DR');
    expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(false);
  });

  it.each(['none', 'N/A', 'as required', 'Not Required', 'No'])(
    'treats %p as no real callout (case-insensitive, matches this codebase\'s own existing placeholder strings)',
    (placeholder) => {
      const result = computeMillingCostSummary(
        milledInput({
          tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
          jigBoreTable: FINISH_BORING_TABLE, jigBoreRate: rate(2000, { machineClass: 'jig_bore' }),
          heatTreatment: placeholder,
          internalGrindingParams: INTERNAL_GRINDING_PARAMS,
          jigGrindRate: rate(1800, { machineClass: 'jig_grind' }),
        } as any),
        mc('3_axis_mill'),
      );
      expect(result.processLines.some((l) => l.process === 'Jig Grind')).toBe(false);
      expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(true);
    },
  );

  it('adds no Jig Grind line (and no Jig Boring fallback) when tolerance is looser than the real threshold, even with a real heat-treat callout', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.04, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        heatTreatment: 'Case harden 0.5mm deep',
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        jigGrindRate: rate(1800, { machineClass: 'jig_grind' }),
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Jig Grind')).toBe(false);
    expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(false);
  });

  it('applies the real 4x repeat-pass count on top of the bore-grinding (tblInternalGrinding) physics', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        heatTreatment: 'Harden to Rc60',
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        jigGrindRate: rate(1800, { machineClass: 'jig_grind' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Jig Grind')!;
    // One traverse bore-grinding pass set at Ø10 x 25 mm from the real
    // tblInternalGrinding code-1.0 row, then x4 (tblGtol Jig Grind repetitions).
    const p = INTERNAL_GRINDING_PARAMS;
    const rpm = (p.workSpeedMMin * 1000) / (Math.PI * 10);
    const finishStockMm = Math.min(p.finishInfeedMm, RULES.finishGrindingDepthMm);
    const roughStockMm = RULES.finishGrindingDepthMm - finishStockMm;
    const numRoughPasses = Math.max(0, Math.round(roughStockMm / p.roughInfeedMm));
    const passTimeSec = (feedRevMm: number) => (25 / (rpm * feedRevMm)) * 60;
    const singlePassSec = numRoughPasses * passTimeSec(p.roughAxialFeedRevMm) + passTimeSec(p.finishAxialFeedRevMm);
    expect(line.cycleTimeMin).toBeCloseTo((singlePassSec * RULES.jigGrindRepetitions) / 60, 2);
    expect(line.calculationTrace!.find((st) => st.fieldName === 'Rough Infeed')!.source).toContain('tblInternalGrinding');
  });

  it('discloses, rather than fabricates, when routed to Jig Grind but no real grinding physics data was resolved', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        heatTreatment: 'Harden to Rc60',
        internalGrindingParams: { workSpeedMMin: 0, roughInfeedMm: 0, finishInfeedMm: 0, roughAxialFeedRevMm: 0, finishAxialFeedRevMm: 0, dataFound: false },
        jigGrindRate: rate(1800, { machineClass: 'jig_grind' }),
      } as any),
      mc('3_axis_mill'),
    );
    expectGapLine(result, 'Jig Grind');
    expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(false);
  });

  it('adds no line when routed to Jig Grind but no dedicated Jig Grind rate is on file (genuine gap, no fallback machine)', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        heatTreatment: 'Harden to Rc60',
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        jigGrindRate: undefined,
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Jig Grind')).toBe(false);
    expect(result.processLines.some((l) => l.process === 'Jig Boring')).toBe(false);
  });

  it("uses the real machine's own setup_time_hr", () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        heatTreatment: 'Harden to Rc60',
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        jigGrindRate: rate(1800, { machineClass: 'jig_grind', setupTimeHr: 1.0 }), // real 60min, every real Jig Grind machine on file
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Jig Grind')!;
    expect(line.setupTimeMin).toBe(60);
    expect(line.setupTimeSource).toBe('machine');
  });

  it('applies to turned shafts too', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        tightestToleranceMm: 0.02, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        heatTreatment: 'Harden to Rc60',
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        jigGrindRate: rate(1800, { machineClass: 'jig_grind' }),
      }),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Jig Grind')).toBe(true);
  });
});

// Root-caused live (2026-09-18): "Internal Grinder" is a real, staged
// machine category (migrations 737/738/753, 10 machines) with ZERO cost
// engine. It grinds the smallest real hole with tblInternalGrinding's own
// values (staged by migration 809; earlier it borrowed the OD table).
describe('Internal Grinding — its own tblInternalGrinding physics for bores', () => {
  it('adds no line when Ra is not tighter than the real turning/milling ceiling', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestRaMicron: 0.8, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        internalGrindingRate: rate(1900, { machineClass: 'internal_grinder' }),
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Internal Grinding')).toBe(false);
  });

  it('adds a real Internal Grinding line, billed at its own dedicated rate, for a tight-Ra bore on a MILLED part', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestRaMicron: 0.2, holeGroups: [{ diameter_mm: 10, count: 2, depth_mm: 25 }],
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        internalGrindingRate: rate(1900, { machineClass: 'internal_grinder', machineName: 'Danobat Overbeck IC/iD' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Internal Grinding');
    expect(line).toBeDefined();
    expect(line!.cycleTimeMin).toBeGreaterThan(0);
    expect(line!.machineClass).toBe('internal_grinder');
    expect(line!.machineName).toBe('Danobat Overbeck IC/iD');
  });

  it('applies to a tight-Ra bore on a TURNED part too, independent of any OD Cylindrical Grinding need', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        tightestRaMicron: 0.2, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        internalGrindingRate: rate(1900, { machineClass: 'internal_grinder' }),
        // No OD grinding rate/params on this fixture -- proves Internal
        // Grinding fires independently of Cylindrical Grinding.
      }),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Internal Grinding')).toBe(true);
    expect(result.processLines.some((l) => l.process === 'Cylindrical Grinding')).toBe(false);
  });

  it('discloses, rather than fabricates, when Ra is tight but no real grinding physics data was resolved', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestRaMicron: 0.2, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        internalGrindingParams: { workSpeedMMin: 0, roughInfeedMm: 0, finishInfeedMm: 0, roughAxialFeedRevMm: 0, finishAxialFeedRevMm: 0, dataFound: false },
        internalGrindingRate: rate(1900, { machineClass: 'internal_grinder' }),
      } as any),
      mc('3_axis_mill'),
    );
    expectGapLine(result, 'Internal Grinding');
  });

  it('adds no line when Ra is tight but no dedicated Internal Grinder rate is on file', () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestRaMicron: 0.2, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        internalGrindingParams: INTERNAL_GRINDING_PARAMS, internalGrindingRate: undefined,
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Internal Grinding')).toBe(false);
  });

  it("uses the real machine's own setup_time_hr", () => {
    const result = computeMillingCostSummary(
      milledInput({
        tightestRaMicron: 0.2, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
        internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        internalGrindingRate: rate(1900, { machineClass: 'internal_grinder', setupTimeHr: 0.5 }), // real 30min, every real machine on file
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Internal Grinding')!;
    expect(line.setupTimeMin).toBe(30);
    expect(line.setupTimeSource).toBe('machine');
  });
  it('reads tblInternalGrinding, not the OD table: a bore grinds with the smaller internal infeed', () => {
    const bore = { tightestRaMicron: 0.2, holeGroups: [{ diameter_mm: 10, count: 1, depth_mm: 25 }],
      internalGrindingRate: rate(1900, { machineClass: 'internal_grinder' }) };
    const internal = computeMillingCostSummary(milledInput({ ...bore, internalGrindingParams: INTERNAL_GRINDING_PARAMS } as any), mc('3_axis_mill'))
      .processLines.find((l) => l.process === 'Internal Grinding')!;
    const odData = computeMillingCostSummary(milledInput({ ...bore, internalGrindingParams: CYLINDRICAL_GRINDING_PARAMS } as any), mc('3_axis_mill'))
      .processLines.find((l) => l.process === 'Internal Grinding')!;
    // Internal rough infeed 0.013 mm vs OD 0.05 mm: more passes, longer cycle.
    expect(INTERNAL_GRINDING_PARAMS.roughInfeedMm).toBeLessThan(CYLINDRICAL_GRINDING_PARAMS.roughInfeedMm);
    expect(internal.cycleTimeMin).toBeGreaterThan(odData.cycleTimeMin);
    const rough = internal.calculationTrace!.find((s) => s.fieldName === 'Rough Infeed')!;
    expect(rough.value).toBe(INTERNAL_GRINDING_PARAMS.roughInfeedMm);
    expect(rough.source).toContain('tblInternalGrinding');
  });
});

// The real keyway broach reference (pull type / shim type tables + the two
// positioning-time variables), read from memory/ like every table here.
const KEYWAY_BROACH = realKeywayBroachReference();
// A stroke is the broach (teeth x pitch) plus the keyway, at the broach's own
// cutting speed (m/min -> mm/s).
const strokeSec = (teeth: number, pitchMm: number, keywayMm: number, speedMMin: number) =>
  (teeth * pitchMm + keywayMm) / (speedMMin * 1000 / 60);

describe('Keyway Broaching — the reference keyway broach for each keyway', () => {
  it('adds no line when there are no real keyway candidates', () => {
    const result = computeMillingCostSummary(
      milledInput({
        keywayCandidates: [], keywayBroach: KEYWAY_BROACH,
        broachRate: rate(1500, { machineClass: 'broach' }),
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Keyway Broaching')).toBe(false);
  });

  it('adds a real Keyway Broaching line, billed at its own dedicated rate, for a real keyway on a MILLED part', () => {
    const result = computeMillingCostSummary(
      milledInput({
        materialGrade: 'AISI 1018',
        keywayCandidates: [{ lengthMm: 40, widthMm: 6, depthMm: 4, count: 2 }],
        keywayBroach: KEYWAY_BROACH,
        broachRate: rate(1500, { machineClass: 'broach', machineName: 'Pioneer VT1040' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Keyway Broaching');
    expect(line).toBeDefined();
    expect(line!.cycleTimeMin).toBeGreaterThan(0);
    expect(line!.machineClass).toBe('broach');
    expect(line!.machineName).toBe('Pioneer VT1040');
  });

  it('single pass: a 6 x 40 mm keyway in mild steel takes pull broach 10512 (6.38 mm, 59 teeth x 11.11 mm, 9.1 m/min)', () => {
    const line = computeMillingCostSummary(
      milledInput({ materialGrade: 'AISI 1018', keywayCandidates: [{ lengthMm: 40, widthMm: 6, depthMm: 4, count: 2 }], keywayBroach: KEYWAY_BROACH, broachRate: rate(1500, { machineClass: 'broach' }) } as any),
      mc('3_axis_mill'),
    ).processLines.find((l) => l.process === 'Keyway Broaching')!;
    expect(line.cycleTimeMin).toBeCloseTo((2 * strokeSec(59, 11.11, 40, 9.1)) / 60, 3);
    expect(line.calculationTrace!.find((st) => st.fieldName === 'Broach Teeth')!.source).toContain('tblPullTypeKeywayBroach: broach 10512');
  });

  it('two passes: a 12.74 x 150 mm keyway takes pull broach 10524 (2 passes) plus one repositioning', () => {
    const line = computeMillingCostSummary(
      milledInput({ materialGrade: 'AISI 1018', keywayCandidates: [{ lengthMm: 150, widthMm: 12.74, depthMm: 4, count: 1 }], keywayBroach: KEYWAY_BROACH, broachRate: rate(1500, { machineClass: 'broach' }) } as any),
      mc('3_axis_mill'),
    ).processLines.find((l) => l.process === 'Keyway Broaching')!;
    const expected = 2 * strokeSec(39, 23.04, 150, 9.1) + 1 * KEYWAY_BROACH.singlePassPositioningS;
    expect(line.cycleTimeMin).toBeCloseTo(expected / 60, 3);
  });

  it('falls back to a shim broach (multipass) when no pull broach fits: 30 mm wide takes 10171, 8 shims = 9 passes', () => {
    const line = computeMillingCostSummary(
      milledInput({ materialGrade: 'AISI 1018', keywayCandidates: [{ lengthMm: 100, widthMm: 30, depthMm: 6, count: 1 }], keywayBroach: KEYWAY_BROACH, broachRate: rate(1500, { machineClass: 'broach' }) } as any),
      mc('3_axis_mill'),
    ).processLines.find((l) => l.process === 'Keyway Broaching')!;
    const expected = 9 * strokeSec(26, 15.88, 100, 9.8) + 8 * KEYWAY_BROACH.multipassPositioningS;
    expect(line.cycleTimeMin).toBeCloseTo(expected / 60, 3);
    expect(line.calculationTrace!.find((st) => st.fieldName === 'Passes')!.source).toContain('8 shims + the first pass');
  });

  it('leaves aluminium unpriced and named: the broach tables have no Brinell rows below 125 HB (the 55 / 59 rows are Rockwell C)', () => {
    const result = computeMillingCostSummary(
      milledInput({ materialGrade: 'AL6061-T6', keywayCandidates: [{ lengthMm: 40, widthMm: 6, depthMm: 4, count: 1 }], keywayBroach: KEYWAY_BROACH, broachRate: rate(1500, { machineClass: 'broach' }) } as any),
      mc('3_axis_mill'),
    );
    expectGapLine(result, 'Keyway Broaching');
    expect(result.warnings.join(' ')).toContain('a keyway broach for aluminum');
  });

  it('adds no line when a real keyway exists but no dedicated Broach rate is on file (genuine gap, no fallback machine)', () => {
    const result = computeMillingCostSummary(
      milledInput({
        keywayCandidates: [{ lengthMm: 120, widthMm: 6, depthMm: 4, count: 1 }],
        keywayBroach: KEYWAY_BROACH, broachRate: undefined,
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Keyway Broaching')).toBe(false);
  });

  it("uses the real machine's own setup_time_hr", () => {
    const result = computeMillingCostSummary(
      milledInput({
        materialGrade: 'AISI 1018',
        keywayCandidates: [{ lengthMm: 40, widthMm: 6, depthMm: 4, count: 1 }],
        keywayBroach: KEYWAY_BROACH,
        broachRate: rate(1500, { machineClass: 'broach', setupTimeHr: 0.01 }), // real 0.6min, every real Broach machine on file
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Keyway Broaching')!;
    expect(line.setupTimeMin).toBeCloseTo(0.6, 5);
    expect(line.setupTimeSource).toBe('machine');
  });

  it('does not cost setup, and says so, when setup_time_hr is absent', () => {
    const result = computeMillingCostSummary(
      milledInput({
        materialGrade: 'AISI 1018',
        keywayCandidates: [{ lengthMm: 40, widthMm: 6, depthMm: 4, count: 1 }],
        keywayBroach: KEYWAY_BROACH,
        broachRate: rate(1500, { machineClass: 'broach' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Keyway Broaching')!;
    expect(line.setupTimeMin).toBe(0);
    expect(line.setupTimeSource).toBe('none');
    expect(line.setupCost).toBe(0);
    expect(result.warnings.some((w) => w.startsWith('Keyway Broaching: setup not costed'))).toBe(true);
  });

  it('applies to a real keyway on a TURNED shaft too (a keyway is at least as common on turned shafts as milled parts)', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        materialGrade: 'AISI 1018',
        keywayCandidates: [{ lengthMm: 40, widthMm: 6, depthMm: 4, count: 1 }],
        keywayBroach: KEYWAY_BROACH,
        broachRate: rate(1500, { machineClass: 'broach' }),
      } as any),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Keyway Broaching')).toBe(true);
  });
});

// Real tblWireEDMing.json row shape (material_cut_code_name '1.0', real
// Roughing/Finishing FeedRateMmPerMin). Root-caused 2026-09-18: "Wire EDM"
// is a real, staged machine category (migrations 737/738/753, 6 real
// machines) with real material cutting physics but had ZERO cost engine.
// Real, disclosed trigger: same heat-treat-callout signal Jig Grind
// already uses, applied to a real "slot" feature instead of a round bore
// (a hardened slot cannot be conventionally milled any more than a
// hardened bore can be conventionally bored). wireEdmCandidates are
// pre-filtered out of fgv2Features by splitWireEdmOccurrences
// (wire-edm-routing.ts) — these tests exercise
// computeMillingCostSummary/computeTurningCostSummary directly with
// pre-resolved candidates, the same convention every other new-engine
// describe block above uses.
const WIRE_EDM_PARAMS = { roughFeedRateMmPerMin: 5.8, finishFeedRateMmPerMin: 4.8, dataFound: true };

describe('Wire EDM — new operation, real hardened-slot trigger', () => {
  it('adds no line when there are no real Wire EDM candidates', () => {
    const result = computeMillingCostSummary(
      milledInput({
        wireEdmCandidates: [], wireEdmParams: WIRE_EDM_PARAMS,
        wireEdmRate: rate(1400, { machineClass: 'wire_edm' }),
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Wire EDM')).toBe(false);
  });

  it('adds a real Wire EDM line, billed at its own dedicated rate, for a real hardened slot on a MILLED part', () => {
    const result = computeMillingCostSummary(
      milledInput({
        wireEdmCandidates: [{ lengthMm: 100, count: 2 }],
        wireEdmParams: WIRE_EDM_PARAMS,
        wireEdmRate: rate(1400, { machineClass: 'wire_edm', machineName: 'Fanuc 0id' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Wire EDM');
    expect(line).toBeDefined();
    expect(line!.cycleTimeMin).toBeGreaterThan(0);
    expect(line!.machineClass).toBe('wire_edm');
    expect(line!.machineName).toBe('Fanuc 0id');
  });

  it('computes exact real 2-pass linear-cut physics: one rough pass + one finish pass, each the full cut-path length', () => {
    const result = computeMillingCostSummary(
      milledInput({
        wireEdmCandidates: [{ lengthMm: 100, count: 3 }],
        wireEdmParams: WIRE_EDM_PARAMS,
        wireEdmRate: rate(1400, { machineClass: 'wire_edm' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Wire EDM')!;
    // roughTimeSec = (100mm / 5.8 mm/min) * 60 = 1034.48s
    // finishTimeSec = (100mm / 4.8 mm/min) * 60 = 1250.0s
    // per-occurrence = 2284.48s; x3 occurrences = 6853.45s total
    const roughSec = (100 / 5.8) * 60;
    const finishSec = (100 / 4.8) * 60;
    const expectedRunMin = ((roughSec + finishSec) * 3) / 60;
    expect(line.cycleTimeMin).toBeCloseTo(expectedRunMin, 1);
  });

  it('times the line from the machine technology table when the machine has one (CAM time, calculator time beside it)', () => {
    const wireEdmTech = {
      source: 'published typical', material: 'hardened tool steel', wire: '0.25 mm brass',
      areaRate: [[10, 150], [30, 180], [50, 130], [100, 80]] as [number, number][], skimFeedRatio: [0.5, 0.35], threadingS: 12,
    };
    const result = computeMillingCostSummary(
      milledInput({
        wireEdmCandidates: [{ lengthMm: 100, widthMm: 0.3, thicknessMm: 50, opening: 'open', count: 3 }],
        wireEdmParams: WIRE_EDM_PARAMS,
        wireEdmRate: rate(1400, { machineClass: 'wire_edm', wireEdmTech } as any),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Wire EDM')!;
    // No finish asked: rough + one skim. 100 mm slit through 50 mm: feed 130 / 50 = 2.6 mm/min.
    const each = (100 / 2.6) * 60 + (100 / 1.3) * 60;
    expect(line.cycleTimeMin).toBeCloseTo((3 * each + 12) / 60, 4);
    expect(line.camTime?.calculatorMin).toBeCloseTo(((100 / 5.8) * 60 + (100 / 4.8) * 60) * 3 / 60, 1);
    expect(line.calculationTrace?.some((s) => s.fieldName === 'Wire EDM cycle time')).toBe(true);
  });

  // A recorded wire program (costing/cam/wire-program.ts): two closed slots 20 x 6 through 6 mm, each one occurrence on the model.
  const WIRE_TECH = {
    source: 'published typical', material: 'hardened tool steel', wire: '0.25 mm brass',
    areaRate: [[6, 24]] as [number, number][], skimFeedRatio: [0.5], threadingS: 12,
  };
  const twoSlots = [{
    lengthMm: 20, widthMm: 6, thicknessMm: 6, opening: 'closed', count: 2,
    occurrences: [{ featureId: 'slot-1', occurrenceIndex: 0 }, { featureId: 'slot-1', occurrenceIndex: 1 }],
  }];
  const wireLine = (wireRecorded: MachiningCostInput['wireRecorded']) => {
    const result = computeMillingCostSummary(
      milledInput({ wireEdmCandidates: twoSlots, wireEdmParams: WIRE_EDM_PARAMS, wireEdmRate: rate(1400, { machineClass: 'wire_edm', wireEdmTech: WIRE_TECH }), wireRecorded }),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Wire EDM');
    if (!line) throw new Error('no Wire EDM line');
    return { line, warnings: result.warnings };
  };
  // The table's time for one slot: outline 2 x (20 - 6) + pi x 6 = 46.85 mm at 24 / 6 = 4 mm/min, a skim at 2 mm/min, and its threading.
  const outline = 2 * 14 + Math.PI * 6;
  const tableEach = (outline / 4) * 60 + (outline / 2) * 60 + 12;
  const slotRecorded = (place: number, over: Record<string, unknown> = {}) => ({
    program: 'wire-edm-1-wire-1.nc', place, totalS: 2200, cuttingS: 2180, rapidS: 8, threadS: 12, pathMm: 46.85, thicknessMm: 6,
    passes: [{ name: 'rough', feedMmMin: 4 }, { name: 'skim 1', feedMmMin: 2 }], ...over,
  });
  const recordedOf = (slots: [string, ReturnType<typeof slotRecorded>][], notGenerated: [string, string][] = []) =>
    ({ slots: new Map(slots), notGenerated: new Map(notGenerated), programs: ['wire-edm-1-wire-1.nc'] });

  it('states what its program is written from: each slot the model places, its wall, and its passes at the feeds of its time', () => {
    const { line } = wireLine(null);
    expect(line.wirePlan).toEqual({
      machineName: expect.any(String) as string, wire: '0.25 mm brass', threadingS: 12,
      slots: [0, 1].map((occurrenceIndex) => ({
        key: `slot-1#${String(occurrenceIndex)}`, label: '20 mm slot x 6 mm through 6 mm', featureId: 'slot-1', occurrenceIndex, thicknessMm: 6,
        passes: [{ name: 'rough', feedMmMin: 4 }, { name: 'skim 1', feedMmMin: 2 }],
      })),
    });
    // With no program recorded the line is the table's time, as before, and names no program to play.
    expect(line.cycleTimeMin).toBeCloseTo((2 * tableEach) / 60, 3);
    expect(line.camTime?.programs).toEqual([]);
    expect(line.camTime?.operations.every((o) => o.place === undefined)).toBe(true);
  });

  it('takes its time from the recorded program once each slot is recorded as it would be written now, the table\'s time beside it', () => {
    const { line, warnings } = wireLine(recordedOf([['slot-1#0', slotRecorded(0)], ['slot-1#1', slotRecorded(1, { totalS: 2190, rapidS: 0 })]]));
    expect(line.cycleTimeMin).toBeCloseTo((2200 + 2190) / 60, 3);
    expect(line.camTime).toMatchObject({
      source: 'generated', programs: ['wire-edm-1-wire-1.nc'],
      operations: [
        { name: '20 mm slot x 6 mm through 6 mm', program: 'wire-edm-1-wire-1.nc', place: 0, timeSec: 2200 },
        { name: '20 mm slot x 6 mm through 6 mm', program: 'wire-edm-1-wire-1.nc', place: 1, timeSec: 2190 },
      ],
    });
    const step = (name: string) => line.calculationTrace?.find((st) => st.fieldName === name);
    expect(step('By the technology table, on the lengths the features state')?.value).toBeCloseTo(2 * tableEach, 1);
    expect(step('Wire EDM cycle time')?.value).toBeCloseTo(4390, 2);
    expect(step('Wire EDM cycle time')?.formula).toBe("The recorded program's moves: each slot's cutting, wire threading and positioning");
    expect(warnings.some((w) => /no path is recorded|written for other feeds/.test(w))).toBe(false);
  });

  it('a slot the program could not be written for keeps the table\'s time, and the line says why it has no recorded path', () => {
    const { line, warnings } = wireLine(recordedOf([['slot-1#0', slotRecorded(0)]], [['slot-1#1', 'the slot has a floor: a wire cuts through the part, not to a depth']]));
    expect(line.cycleTimeMin).toBeCloseTo((2200 + tableEach) / 60, 3);
    expect(line.camTime?.operations.map((o) => o.place)).toEqual([0, undefined]);
    expect(warnings).toContain('Wire EDM: no path is recorded for 20 mm slot x 6 mm through 6 mm: the slot has a floor: a wire cuts through the part, not to a depth. It is timed on the length its feature states.');
  });

  it('a program written for other feeds (another machine, another finish) is not used, and the line says it is to be written again', () => {
    const stale = slotRecorded(0, { passes: [{ name: 'rough', feedMmMin: 5.5 }, { name: 'skim 1', feedMmMin: 2.75 }] });
    const { line, warnings } = wireLine(recordedOf([['slot-1#0', stale], ['slot-1#1', { ...stale, place: 1 }]]));
    expect(line.cycleTimeMin).toBeCloseTo((2 * tableEach) / 60, 3);
    expect(line.camTime?.programs).toEqual([]);
    expect(warnings).toContain('Wire EDM: the recorded program was written for other feeds or another wall (another machine or finish): its time is not used until the program is written again.');
  });

  it('keeps the calculator when a slot does not state the wall it goes through', () => {
    const wireEdmTech = { source: 'x', material: 'steel', wire: 'brass', areaRate: [[50, 130]] as [number, number][], skimFeedRatio: [0.5], threadingS: 12 };
    const result = computeMillingCostSummary(
      milledInput({
        wireEdmCandidates: [{ lengthMm: 100, count: 3 }],
        wireEdmParams: WIRE_EDM_PARAMS,
        wireEdmRate: rate(1400, { machineClass: 'wire_edm', wireEdmTech } as any),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Wire EDM')!;
    expect(line.cycleTimeMin).toBeCloseTo(((100 / 5.8) * 60 + (100 / 4.8) * 60) * 3 / 60, 1);
    expect(line.camTime).toBeUndefined();
    expect(result.warnings.some((w) => w.includes('does not state the wall'))).toBe(true);
  });

  it('discloses, rather than fabricates, when a real hardened slot exists but no real Wire EDM cutting-speed data was resolved', () => {
    const result = computeMillingCostSummary(
      milledInput({
        wireEdmCandidates: [{ lengthMm: 100, count: 1 }],
        wireEdmParams: { roughFeedRateMmPerMin: 0, finishFeedRateMmPerMin: 0, dataFound: false },
        wireEdmRate: rate(1400, { machineClass: 'wire_edm' }),
      } as any),
      mc('3_axis_mill'),
    );
    expectGapLine(result, 'Wire EDM');
  });

  it('adds no line when a real hardened slot exists but no dedicated Wire EDM rate is on file (genuine gap, no fallback machine)', () => {
    const result = computeMillingCostSummary(
      milledInput({
        wireEdmCandidates: [{ lengthMm: 100, count: 1 }],
        wireEdmParams: WIRE_EDM_PARAMS, wireEdmRate: undefined,
      } as any),
      mc('3_axis_mill'),
    );
    expect(result.processLines.some((l) => l.process === 'Wire EDM')).toBe(false);
  });

  it("uses the real machine's own setup_time_hr", () => {
    const result = computeMillingCostSummary(
      milledInput({
        wireEdmCandidates: [{ lengthMm: 100, count: 1 }],
        wireEdmParams: WIRE_EDM_PARAMS,
        wireEdmRate: rate(1400, { machineClass: 'wire_edm', setupTimeHr: 0.5 }), // real 30min, every real Wire EDM machine on file
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Wire EDM')!;
    expect(line.setupTimeMin).toBe(30);
    expect(line.setupTimeSource).toBe('machine');
  });

  it('does not cost setup, and says so, when setup_time_hr is absent', () => {
    const result = computeMillingCostSummary(
      milledInput({
        wireEdmCandidates: [{ lengthMm: 100, count: 1 }],
        wireEdmParams: WIRE_EDM_PARAMS,
        wireEdmRate: rate(1400, { machineClass: 'wire_edm' }),
      } as any),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === 'Wire EDM')!;
    expect(line.setupTimeMin).toBe(0);
    expect(line.setupTimeSource).toBe('none');
    expect(line.setupCost).toBe(0);
    expect(result.warnings.some((w) => w.startsWith('Wire EDM: setup not costed'))).toBe(true);
  });

  it('applies to a real hardened slot on a TURNED part too', () => {
    const result = computeTurningCostSummary(
      turnedInput({
        wireEdmCandidates: [{ lengthMm: 100, count: 1 }],
        wireEdmParams: WIRE_EDM_PARAMS,
        wireEdmRate: rate(1400, { machineClass: 'wire_edm' }),
      } as any),
      mc('2_axis_lathe'),
    );
    expect(result.processLines.some((l) => l.process === 'Wire EDM')).toBe(true);
  });
});

describe('Surface Grinding — every CAD planar face when the title-block Ra is tighter than milling', () => {
  const SURFACE = realSurfaceGrindingParams('1.0');
  const faceInput = (overrides: Record<string, unknown> = {}) => milledInput({
    tightestRaMicron: 0.2,
    planarFaces: [{ lengthMm: 100, widthMm: 40, count: 2 }],
    surfaceGrindingParams: SURFACE,
    surfaceGrindingRate: rate(1600, { machineClass: 'reciprocating_surface_grinder' }),
    ...overrides,
  } as any);

  it('grinds each face in traverse strokes: tblReciprocatingSurfaceGrinding code 1.0, crossfeed capped by the 60 mm wheel', () => {
    const line = computeMillingCostSummary(faceInput(), mc('3_axis_mill')).processLines.find((l) => l.process === 'Surface Grinding')!;
    expect(SURFACE.wheelWidthMm).toBe(60);
    const crossfeed = Math.min(SURFACE.absoluteCrossfeedMm, SURFACE.maxFractionalCrossfeed * 60);
    const finishStock = Math.min(SURFACE.finishDownfeedMm, RULES.finishGrindingDepthMm);
    const roughPasses = Math.round(Math.max(RULES.finishGrindingDepthMm - finishStock, 0) / SURFACE.roughDownfeedMm);
    const strokes = Math.ceil(40 / crossfeed);
    const strokeSec = 100 / (SURFACE.tableSpeedMPerMin * 1000 / 60);
    const perFaceSec = (roughPasses + 1) * strokes * strokeSec;
    expect(line.cycleTimeMin).toBeCloseTo((perFaceSec * 2) / 60, 3);
    expect(line.machineClass).toBe('reciprocating_surface_grinder');
    expect(line.calculationTrace!.find((st) => st.fieldName === 'Crossfeed')!.source).toContain('tblGrinding');
  });

  it('adds no line when the Ra is not tighter than the milling ceiling', () => {
    const r = computeMillingCostSummary(faceInput({ tightestRaMicron: 0.8 }), mc('3_axis_mill'));
    expect(r.processLines.some((l) => l.process === 'Surface Grinding')).toBe(false);
  });

  it('names the missing table row instead of pricing without it', () => {
    const r = computeMillingCostSummary(faceInput({ surfaceGrindingParams: null }), mc('3_axis_mill'));
    expectGapLine(r, 'Surface Grinding');
    expect(r.warnings.join(' ')).toContain('tblReciprocatingSurfaceGrinding data');
  });
});

describe('Grinding CAM time: the grinder\'s passes, strokes, overtravel and spark-out on the project\'s stock (migration 1246)', () => {
  const CAM = { surfaceStockMm: 0.2, internalStockMm: 0.2, cylindricalStockMm: 0.15, overtravelMm: 10, sparkOutPasses: 2 };
  const CAM_RULES = { ...RULES!, grindingCam: CAM };
  const SURFACE = realSurfaceGrindingParams('1.0');

  it('surface: strokes cover the face and the wheel, the table runs past each end, spark-out passes follow; the calculator beside it', () => {
    const line = computeMillingCostSummary(milledInput({
      tightestRaMicron: 0.2, capabilityRules: CAM_RULES,
      planarFaces: [{ lengthMm: 100, widthMm: 40, count: 2 }], surfaceGrindingParams: SURFACE,
      surfaceGrindingRate: rate(1600, { machineClass: 'reciprocating_surface_grinder' }),
    } as any), mc('3_axis_mill')).processLines.find((l) => l.process === 'Surface Grinding')!;
    const crossfeed = Math.min(SURFACE.absoluteCrossfeedMm, SURFACE.maxFractionalCrossfeed * 60);
    const finishStock = Math.min(SURFACE.finishDownfeedMm, 0.2);
    const levels = Math.ceil((0.2 - finishStock) / SURFACE.roughDownfeedMm - 1e-9) + 1 + 2;
    const strokes = Math.ceil((40 + 60) / crossfeed - 1e-9);
    const strokeS = (100 + 2 * 10) / (SURFACE.tableSpeedMPerMin * 1000 / 60);
    expect(line.cycleTimeMin).toBeCloseTo((levels * strokes * strokeS * 2) / 60, 2);
    // The calculator ran on the same stock: its time is beside the CAM time.
    const calcRough = Math.round((0.2 - finishStock) / SURFACE.roughDownfeedMm);
    const calcS = (calcRough + 1) * Math.ceil(40 / crossfeed) * (100 / (SURFACE.tableSpeedMPerMin * 1000 / 60)) * 2;
    expect(line.camTime?.calculatorMin).toBeCloseTo(calcS / 60, 2);
    expect(line.calculationTrace!.find((st) => st.fieldName.endsWith('Grinding Allowance'))!.value).toBe(0.2);
  });

  it('cylindrical: rough passes to the finish stock, finish and spark-out passes at the finish feed, on 0.15 mm a side', () => {
    const line = computeTurningCostSummary(turnedInput({
      tightestRaMicron: 0.2, capabilityRules: CAM_RULES, cylindricalGrindingParams: CYLINDRICAL_GRINDING_PARAMS,
      cylindricalGrindingRate: rate(1800, { machineClass: 'cylindrical_grinder' }),
    } as any), mc('2_axis_lathe')).processLines.find((l) => l.process === 'Cylindrical Grinding')!;
    const p = CYLINDRICAL_GRINDING_PARAMS;
    const rpm = (p.workSpeedMMin * 1000) / (Math.PI * 62);
    const finishStock = Math.min(p.finishInfeedMm, 0.15);
    const rough = Math.ceil((0.15 - finishStock) / p.roughInfeedMm - 1e-9);
    const finish = Math.ceil(finishStock / p.finishInfeedMm - 1e-9);
    const expectedS = rough * (83 / (rpm * p.roughAxialFeedRevMm)) * 60 + (finish + 2) * (83 / (rpm * p.finishAxialFeedRevMm)) * 60;
    expect(line.cycleTimeMin).toBeCloseTo(expectedS / 60, 2);
    expect(line.camTime?.calculatorMin).toBeGreaterThan(0);
  });

  it('internal: every bore group on its own cycle, summed', () => {
    const run = (holeGroups: Array<{ diameter_mm: number; count: number; depth_mm: number }>) => computeMillingCostSummary(
      milledInput({ tightestRaMicron: 0.2, capabilityRules: CAM_RULES, holeGroups, internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        internalGrindingRate: rate(1900, { machineClass: 'internal_grinder' }) } as any),
      mc('3_axis_mill'),
    ).processLines.find((l) => l.process === 'Internal Grinding')!;
    const small = run([{ diameter_mm: 10, count: 1, depth_mm: 25 }]);
    const large = run([{ diameter_mm: 30, count: 2, depth_mm: 40 }]);
    const both = run([{ diameter_mm: 10, count: 1, depth_mm: 25 }, { diameter_mm: 30, count: 2, depth_mm: 40 }]);
    expect(both.cycleTimeMin).toBeCloseTo(small.cycleTimeMin + large.cycleTimeMin, 2);
    expect(both.camTime?.operations).toHaveLength(2);
  });

  it('keeps the calculator, on the workbook stock, when the grinding values are not staged', () => {
    const line = computeMillingCostSummary(milledInput({
      tightestRaMicron: 0.2, planarFaces: [{ lengthMm: 100, widthMm: 40, count: 2 }], surfaceGrindingParams: SURFACE,
      surfaceGrindingRate: rate(1600, { machineClass: 'reciprocating_surface_grinder' }),
    } as any), mc('3_axis_mill')).processLines.find((l) => l.process === 'Surface Grinding')!;
    expect(line.camTime).toBeUndefined();
    expect(line.calculationTrace!.find((st) => st.fieldName === 'Grinding Allowance')!.value).toBe(RULES!.finishGrindingDepthMm);
  });
});

describe('Internal Grinding covers every bore (a title-block Ra applies to every surface)', () => {
  it('sums every bore group, not only the smallest', () => {
    const run = (holeGroups: Array<{ diameter_mm: number; count: number; depth_mm: number }>) => computeMillingCostSummary(
      milledInput({ tightestRaMicron: 0.2, holeGroups, internalGrindingParams: INTERNAL_GRINDING_PARAMS,
        internalGrindingRate: rate(1900, { machineClass: 'internal_grinder' }) } as any),
      mc('3_axis_mill'),
    ).processLines.find((l) => l.process === 'Internal Grinding')!.cycleTimeMin;
    const small = run([{ diameter_mm: 10, count: 1, depth_mm: 25 }]);
    const large = run([{ diameter_mm: 30, count: 1, depth_mm: 40 }]);
    expect(run([{ diameter_mm: 10, count: 1, depth_mm: 25 }, { diameter_mm: 30, count: 1, depth_mm: 40 }])).toBeCloseTo(small + large, 2);
  });
});

// The part that showed "Tapping — unresolved" and "Keyway Broaching — unresolved" and so could not be
// applied: its CAD threads (M2x0.4 and M3x0.5, blind), its holes, and its 0.804 mm groove (milled: no
// keyway candidate reaches the broach), against the reference tables.
describe('Cannula Holder bottom (aluminum 6061, milled): every operation is priced', () => {
  const result = computeMillingCostSummary(
    milledInput({
      volume: 11_272, surfaceArea: 8_103, maxLength: 54.33, maxWidth: 45.01, maxHeight: 44.4, finishedWeightKg: 0.03,
      materialGrade: 'Aluminum, ANSI 6061', batchSize: 2500, tightestToleranceMm: null, gdtFeatureCount: 0, gdtFeatures: [],
      holeCount: 5, holeGroups: [{ diameter_mm: 4, count: 4, depth_mm: 5.208 }, { diameter_mm: 18.4, count: 1, depth_mm: 21.73 }],
      threads: [{ size: 'M2', count: 4, pitchMm: 0.4, depthMm: 5.1 }, { size: 'M3', count: 4, pitchMm: 0.5, depthMm: 5.04 }],
      workbook: workbookFixture(), keywayBroach: realKeywayBroachReference(), keywayCandidates: [],
      // CAD sharp-edge length; tblDeburring Wire Wheel Brush (the reference default edge tool) speed for cut code 30.11.
      sharpEdgeLengthMm: 1442.715, deburrLinearSpeedMmPerSec: 27.4, deburrMaterialCutCode: '30.11',
    } as any),
    mc('3_axis_mill'),
  );

  it('prices tapping for both thread sizes from the aluminum row', () => {
    const tap = result.processLines.find((l) => l.process === 'Tapping')!;
    expect(tap.cycleTimeMin).toBeGreaterThan(0);
    expect(tap.physicsGap).toBeUndefined();
    expect(JSON.stringify(tap.calculationTrace)).toContain('tblHssHoleSpeeds: Aluminium alloys');
  });

  it('every line states its setup, so the route counts as fully costed (tapping on the mill and deburring were refused as "setup time was not resolved")', () => {
    expect(result.processLines.filter((l) => l.setupTimeMin == null).map((l) => l.process)).toEqual([]);
  });

  it('leaves no operation unpriced, so the route can be applied', () => {
    expect(result.processLines.filter((l) => l.physicsGap).map((l) => l.process)).toEqual([]);
    expect(result.warnings.filter((w) => w.includes('not priced'))).toEqual([]);
    expect(result.processLines.map((l) => l.process)).not.toContain('Keyway Broaching');
  });
});

describe('the mill line is the Machining - Milling calculator over the part\'s sequenced operations', () => {
  const featureOps: OperationLine[] = [
    { name: 'Facing', timeSec: 45, source: 'fixed' }, { name: 'Rough Milling', timeSec: 120, source: 'feature' },
    { name: 'Fine Finish Milling', timeSec: 300, source: 'feature' }, { name: 'Drilling', timeSec: 20, source: 'feature' },
    { name: 'Center Drilling', timeSec: 10, source: 'feature' }, { name: 'Filleting', timeSec: 40, source: 'feature' },
    { name: 'Tapping', timeSec: 99, source: 'feature' }, { name: 'Deburr', timeSec: 90, source: 'fixed' },
  ];
  const lines = computeMillingCostSummary(milledInput({ featureOps }), mc('3_axis_mill')).processLines;
  const line = lines.find((l) => l.process === '3 Axis Mill')!;
  // The drilling (Center Drilling, Drilling) is timed on the mill's Drilling line by the same calculator, out of the milling line.
  const drillLine = lines.find((l) => l.process === 'Drilling')!;
  const step = (name: string) => line.calculationTrace!.find((st) => st.fieldName === name)!.value;
  const drillStep = (name: string) => drillLine.calculationTrace!.find((st) => st.fieldName === name)!.value;

  it('carries the calculator and each operation group as an input (Tapping and Deburr are their own lines, the drilling its own)', () => {
    expect(line.calculatorId).toBe('Machining - Milling');
    expect(step('Rough Milling Time')).toBe(120);
    expect(step('Hole Making Time')).toBe(0);
    expect(step('Edge Treatment Time')).toBe(40);
    expect(step('Cutting Time')).toBe(505);
    expect(drillLine.calculatorId).toBe('Machining - Milling');
    expect(drillStep('Hole Making Time')).toBe(30);
    expect(drillStep('Cutting Time')).toBe(30);
  });

  it('each operation-group input names the CAD features it was computed on, so the calculator can show them on the model', () => {
    const withIds = featureOps.map((o) => (o.name === 'Rough Milling' ? { ...o, featureIds: ['PocketV2-default_c16', 'Keyway-default_c1'] } : o));
    const l = computeMillingCostSummary(milledInput({ featureOps: withIds }), mc('3_axis_mill')).processLines.find((x) => x.process === '3 Axis Mill')!;
    expect(l.calculationTrace!.find((st) => st.fieldName === 'Rough Milling Time')!.ref).toEqual({
      kind: 'features', label: 'Rough Milling Time', features: [{ featureId: 'PocketV2-default_c16' }, { featureId: 'Keyway-default_c1' }],
    });
    // Facing is not tied to a feature: it opens the operation sequence its time is summed from, not an empty set of features.
    expect(l.calculationTrace!.find((st) => st.fieldName === 'Facing Time')!.ref).toMatchObject({
      kind: 'calculation', name: 'Facing Time: the operation sequence', steps: expect.arrayContaining([expect.objectContaining({ fieldName: 'Facing Time', kind: 'calculated', value: 45 })]),
    });
  });

  it('adds a tool change for each cutter and a rapid move to each feature at the mill\'s rapid traverse rate, not a flat 15 %', () => {
    // 6 cutting operations (Tapping and Deburr are their own lines), one cutter and one feature each: the milling line's 4 (Facing, Rough
    // and Fine Finish Milling, Filleting) are 4 x 4.2 s + 4 x 0.083 s; the Drilling line's 2 (Center Drilling, Drilling) 2 x 4.2 s + 2 x
    // 0.083 s. Together the one line's 6 x 4.2 s + 6 x 0.083 s = 25.698 s, on the same 535 s.
    expect([step('Tools'), step('Feature Visits'), step('Tool Change Time'), step('Part Box Length'), step('Rapid Transfer Distance Factor')]).toEqual([4, 4, 4.2, 83, 0.5]);
    expect([drillStep('Tools'), drillStep('Feature Visits')]).toEqual([2, 2]);
    expect(step('Rapid Traverse Rate')).toBe(30000);
    expect(line.calculationTrace!.find((st) => st.fieldName === 'Rapid Traverse Rate')!.source).toBe('Machine: Test VMC specs.rapid_traverse_mm_per_min (mhr_records)');
    expect(step('Tool Change Time Total')).toBeCloseTo(16.8, 10);
    expect(step('Rapid Time')).toBeCloseTo(0.332, 3);
    expect(line.cycleTimeMin).toBeCloseTo((505 + moves(4, 4)) / 60, 4);
    expect(drillLine.cycleTimeMin).toBeCloseTo((30 + moves(2, 2)) / 60, 4);
    // Each line keeps its cycle to four decimals of a minute, so their sum is the one line's to three.
    expect(line.cycleTimeMin + drillLine.cycleTimeMin).toBeCloseTo((535 + moves(6, 6)) / 60, 3);
  });

  it('the drilling is a line of its own on the mill, after the milling line: the mill\'s rate, no setup of its own, the drills\' steps', () => {
    const names = lines.map((l) => l.process);
    expect(names.indexOf('Drilling')).toBe(names.indexOf('3 Axis Mill') + 1);
    expect(drillLine).toMatchObject({ machineClass: '3_axis_mill', hostMachineClass: '3_axis_mill', hourlyRate: line.hourlyRate, setupCost: 0 });
    // It shares the machine's setup, which its first line with a cycle time (the milling line) carries: none of its own, said so.
    expect(drillLine).toMatchObject({ setupTimeMin: 0, setupTimeSource: 'none' });
  });

  it('two drills of different sizes are two tool changes; two features of one operation are two rapid moves', () => {
    const drills: OperationLine[] = [
      { name: 'Drilling', timeSec: 20, source: 'feature', count: 3, diameterMm: 6 },
      { name: 'Drilling', timeSec: 30, source: 'feature', count: 2, diameterMm: 8 },
      { name: 'Drilling', timeSec: 10, source: 'feature', count: 1, diameterMm: 6 },
    ];
    // Only drilling: the mill's Drilling line, and no milling line (nothing to mill).
    const r2 = computeMillingCostSummary(milledInput({ featureOps: drills }), mc('3_axis_mill'));
    const l = r2.processLines.find((x) => x.process === 'Drilling')!;
    const s2 = (name: string) => l.calculationTrace!.find((st) => st.fieldName === name)!.value;
    expect([s2('Tools'), s2('Feature Visits')]).toEqual([2, 6]);
  });

  it('a tool whose calculator states no cutter size is one tool for every feature size: one spot drill centres the Ø6 and the Ø8 holes', () => {
    const holes = [6, 8].map((d) => ({ feature_type: 'SimpleHole', variant: 'through', diameter_mm: d, occurrences: [{ depth_mm: 10 }, { depth_mm: 10 }] }));
    const ops = buildOperationSequence(holes, { matClass: 'aluminum', materialGrade: 'AL6061-T6', calculators: CALCS, workbook: workbookFixture() });
    const l = computeMillingCostSummary(milledInput({ featureOps: ops, workbook: workbookFixture() }), mc('3_axis_mill')).processLines.find((x) => x.process === 'Drilling')!;
    const s2 = (name: string) => l.calculationTrace!.find((st) => st.fieldName === name)!.value;
    // On the Drilling line: centre drilling (one spot drill) + a Ø6 and a Ø8 drill; a rapid move to each of the 4 holes for each of the 2 operations.
    expect([s2('Tools'), s2('Feature Visits')]).toEqual([3, 8]);
  });

  it('without the machine\'s rapid traverse rate on file the line is a named gap, never a guessed allowance', () => {
    const r = computeMillingCostSummary(milledInput({ featureOps, mhrRate: rate(900, { rapidTraverseMmPerMin: null }) }), mc('3_axis_mill'));
    expect((r.processLines.find((l) => l.process === '3 Axis Mill')!.physicsGap as { reason?: string }).reason).toContain('Rapid Traverse Rate');
  });

  it('an operation the sequencer could not price makes the line a named gap: the route is not fully costed', () => {
    const ops = featureOps.map((o) => (o.name === 'Rough Milling' ? { ...o, timeSec: 0, missing: 'Rough Milling: Material Removal Rate' } : o));
    const l = computeMillingCostSummary(milledInput({ featureOps: ops }), mc('3_axis_mill')).processLines.find((x) => x.process === '3 Axis Mill')!;
    expect((l.physicsGap as { reason?: string } | undefined)?.reason).toContain('Rough Milling: Material Removal Rate');
  });

  it('is a named gap, not a number, when the station has no calculator', () => {
    const r = computeMillingCostSummary(milledInput({ featureOps, machiningCalculators: {} }), mc('3_axis_mill'));
    expect(r.processLines.find((l) => l.process === '3 Axis Mill')!.physicsGap).toBeDefined();
    expect(r.warnings.join(' ')).toContain('3 Axis Mill not priced');
  });
});

// componentLoadTime, the rows for a part handled by hand (memory/Machining/lookup): weight kg, longest side mm, seconds.
const LOAD_TABLE = [
  { equipment: 'None', weight_kg: 5, part_max_dimension_mm: 915, load_time_s: 10, unload_time_s: 10, reorientation_time_s: 10 },
  { equipment: 'None', weight_kg: 20, part_max_dimension_mm: 915, load_time_s: 15, unload_time_s: 15, reorientation_time_s: 15 },
  { equipment: 'Lifting Aid 1', weight_kg: 25, part_max_dimension_mm: 915, load_time_s: 20, unload_time_s: 20, reorientation_time_s: 20 },
];
// The machining centre's own times for each setup (memory/Machining/variables.csv: clampingTime 2 s, unclampingTime 2 s, workHolderBlowDownTime 10 s).
const CLAMPING = { clampingSec: 2, unclampingSec: 2, blowDownSec: 10 };
const partSetup = (setups: number | null, loadTable: any[] | null = LOAD_TABLE) => ({ loadTable, setups, ...CLAMPING });

describe('Part Setup: the setups the machine needs times the average time of one', () => {
  const line = (over: Partial<MachiningCostInput>) =>
    computeMillingCostSummary(milledInput(over), mc('3_axis_mill')).processLines.find((l) => l.process === 'Part Setup');
  const priced = (over: Partial<MachiningCostInput>) => {
    const l = line(over);
    if (!l) throw new Error('no Part Setup line');
    return l;
  };
  const stepOf = <T extends { fieldName: string }>(steps: readonly T[] | undefined, name: string): T => {
    const found = (steps ?? []).find((st) => st.fieldName === name);
    if (!found) throw new Error(`no ${name} step`);
    return found;
  };

  it('a small part handled by hand: one handling of 10 s, and its one setup clamps 2 s, unclamps 2 s and blows the holder down 10 s', () => {
    const l = priced({ partSetup: partSetup(null) });
    expect(l.cycleTimeMin).toBeCloseTo(24 / 60, 4);
    expect(l.setupCost).toBe(0);
    expect(l.runCost).toBeCloseTo((24 / 3600) * 900, 2);
    // The line is stated as setups x the average of one: it opens no calculator of its own.
    expect(l.calculatorId).toBeUndefined();
    // The part is loaded and clamped whole: the step is of no one feature, and its row in the process tree lights the whole part.
    expect(l.actsOnWholePart).toBe(true);
  });

  it('every setup takes the same average: three setups are three times one (3 x 24 s)', () => {
    expect(priced({ partSetup: partSetup(3) }).cycleTimeMin).toBeCloseTo(72 / 60, 4);
  });

  it('is stated as the setups times the average time of one: one handling of the piece, clamping, unclamping and blow-down (user decision 2026-12-17)', () => {
    const l = priced({ partSetup: partSetup(3) });
    const steps = l.calculationTrace ?? [];
    expect(steps.map((st) => [st.fieldName, st.kind, st.unit ?? null])).toEqual([
      ['Setups', 'input', null], ['Average Time per Setup', 'input', 's'], ['Cycle Time', 'calculated', 's'],
    ]);
    expect(steps.map((st) => Number(st.value))).toEqual([3, 24, 72]);
    expect(steps[2]).toMatchObject({ formula: '{Setups} * {Average Time per Setup}' });
    // The average says what it is of: how a piece of this weight and size is handled.
    expect(steps[1].source).toContain('handled by hand (componentLoadTime: up to');
    // Behind it, the four times it is the sum of: read there, not set there.
    const behind = (steps[1].ref as { kind: string; steps: { fieldName: string; value: unknown; formula?: string; settable?: unknown }[] });
    expect(behind.kind).toBe('calculation');
    expect(behind.steps.map((st) => [st.fieldName, Number(st.value)])).toEqual([
      ['Handling Time', 10], ['Clamping Time', 2], ['Unclamping Time', 2], ['Blow-down Time', 10], ['Average Time per Setup', 24],
    ]);
    expect(behind.steps[behind.steps.length - 1]).toMatchObject({ formula: '{Handling Time} + {Clamping Time} + {Unclamping Time} + {Blow-down Time}' });
    expect([...steps, ...behind.steps].some((st) => st.settable !== undefined)).toBe(false);
  });

  it('one setup: the average is the whole time', () => {
    expect((priced({ partSetup: partSetup(null) }).calculationTrace ?? []).map((st) => Number(st.value))).toEqual([1, 24, 24]);
  });

  it('the handling time is the loading table\'s row for the piece, and the line names the row it read', () => {
    const l = priced({ partSetup: partSetup(3) });
    const average = stepOf(l.calculationTrace, 'Average Time per Setup');
    const handling = stepOf((average.ref as { steps: { fieldName: string; ref?: unknown }[] }).steps, 'Handling Time');
    expect(handling.ref).toMatchObject({ kind: 'lookup', table: 'componentLoadTime', column: 'load_time_s' });
    expect(l.lookupMatches?.['Handling Time']).toMatchObject({ table: 'componentLoadTime' });
  });

  it('the reference calculator\'s own arithmetic is not run: no turn-over counted apart, no factor, no repetitions', () => {
    const named = JSON.stringify(priced({ partSetup: partSetup(3) }).calculationTrace);
    for (const gone of ['Reorientation Time', 'Unload Time', 'Adjustment Factor', 'Repetitions']) expect(named).not.toContain(gone);
  });

  it('the clamping times are the reference\'s own variables, each with its source', () => {
    const shown = line({ partSetup: partSetup(3) })?.calculationTrace ?? [];
    const steps = (shown.find((st) => st.fieldName === 'Average Time per Setup')?.ref as { steps: typeof shown } | undefined)?.steps ?? [];
    const step = (name: string) => steps.find((st) => st.fieldName === name);
    expect([step('Clamping Time')?.value, step('Unclamping Time')?.value, step('Blow-down Time')?.value]).toEqual([2, 2, 10]);
    expect(step('Clamping Time')?.ref).toEqual({ kind: 'variable', domain: 'machining', name: 'clampingTime' });
    expect(step('Blow-down Time')?.ref).toEqual({ kind: 'variable', domain: 'machining', name: 'workHolderBlowDownTime' });
  });

  it('with the clamping times not staged the line is a named gap, not a shorter time', () => {
    const l = line({ partSetup: { ...partSetup(1), clampingSec: null, unclampingSec: null, blowDownSec: null } });
    expect(l?.cycleTimeMin).toBe(0);
    expect(JSON.stringify(l?.physicsGap)).toContain('Clamping Time');
  });

  it('with no tool axes the line is costed as one setup and says so', () => {
    expect(stepOf(priced({ partSetup: partSetup(null) }).calculationTrace, 'Setups').source).toContain('one setup');
  });

  it('a heavier stock takes the row that holds it, lifting aid included', () => {
    // 300 x 300 x 100 mm of aluminium = 24.3 kg: the first row that holds it is the lifting aid's.
    const l = priced({ maxLength: 300, maxWidth: 300, maxHeight: 100, volume: 5_000_000, finishedWeightKg: 13.5, partSetup: partSetup(null) });
    expect(l.cycleTimeMin).toBeCloseTo(34 / 60, 4);
    expect(JSON.stringify(l.calculationTrace)).toContain('Lifting Aid 1');
  });

  it('a part the table has no row for is a named gap, not a time', () => {
    const l = priced({ partSetup: partSetup(null, []) });
    expect(l.cycleTimeMin).toBe(0);
    expect((l.physicsGap as { reason?: string } | undefined)?.reason).toContain('componentLoadTime row');
  });

  it('a caller that does not price it gets no line', () => {
    expect(line({})).toBeUndefined();
  });
});

describe('operator labour on machining lines', () => {
  const base = computeMillingCostSummary(milledInput(), mc('3_axis_mill'));
  const crewed = (operators: number | null, labourRate: number | null = 48) => {
    const withCrew = (r: MHRRateInput): MHRRateInput => ({ ...r, operators, labourRate });
    const input = milledInput();
    return computeMillingCostSummary({ ...input, mhrRate: withCrew(input.mhrRate), tappingRate: withCrew(input.tappingRate), deburrRate: withCrew(input.deburrRate), inspectionRate: withCrew(input.inspectionRate) }, mc('3_axis_mill'));
  };

  it('charges the machine\'s labour rate times its operator count for the same minutes, on top of the machine rate', () => {
    const r = crewed(1);
    for (const line of r.processLines.filter((l) => l.totalCost > 0)) {
      const before = base.processLines.find((l) => l.process === line.process)!;
      const factor = 1 + 48 / line.hourlyRate;
      expect(line.machineCostPerPart).toBe(before.runCost);
      expect(line.laborCostPerPart).toBeCloseTo(before.runCost * (48 / line.hourlyRate), 1);
      expect(line.runCost).toBeCloseTo(before.runCost * factor, 1);
      expect(line.setupCost).toBeCloseTo(before.setupCost * factor, 1);
      expect(line.totalCost).toBeCloseTo(line.setupCost + line.runCost, 2);
      expect(line.cycleTimeMin).toBe(before.cycleTimeMin);
      expect(line.operators).toBe(1);
    }
    expect(r.totalProcessCost).toBeGreaterThan(base.totalProcessCost);
    expect(r.totalProcessCost).toBeCloseTo(r.processLines.reduce((t, l) => t + l.totalCost, 0), 2);
    expect(r.warnings.some((w) => /operator labour not costed/.test(w))).toBe(false);
  });

  it('two operators cost twice the labour of one', () => {
    const one = crewed(1).processLines.find((l) => l.totalCost > 0)!;
    const two = crewed(2).processLines.find((l) => l.process === one.process)!;
    expect(two.laborCostPerPart).toBeCloseTo(one.laborCostPerPart! * 2, 1);
  });

  it('a machine with no operator count or no labour rate charges no labour and says so; a count is never assumed', () => {
    for (const r of [crewed(null), crewed(1, null)]) {
      expect(r.totalProcessCost).toBe(base.totalProcessCost);
      expect(r.processLines.every((l) => (l.laborCostPerPart ?? 0) === 0)).toBe(true);
      expect(r.warnings.some((w) => /operator labour not costed on its lines/.test(w))).toBe(true);
    }
  });
});

// A part cut from a whole bar or plate (costing/stock): the machine starts from the piece, the material is the piece's share of the stock
// bought, and a band saw, not the lathe, may have cut the piece off.
describe('a blank cut from stock: the piece is machined, the stock bought is the material', () => {
  // A Ø30 x 100 mm piece of a bar that makes 50 pieces of its 6096 mm: 6096 / 50 = 121.92 mm of bar bought a part.
  const pieceVol = Math.PI * 15 ** 2 * 100;
  const boughtVol = Math.PI * 15 ** 2 * 121.92;
  const bar = { form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30, billetVolMm3: pieceVol, utilizationPct: 50 };
  const turned = (overrides: Partial<MachiningCostInput> = {}) => computeTurningCostSummary(
    turnedInput({ maxLength: 100, maxWidth: 20, maxHeight: 20, volume: 5000, blankResult: bar, workbook: workbookFixture(), ...overrides } as any),
    mc('2_axis_lathe'),
  );

  it('prices the material on the stock bought per part when the blank states it; with none the piece is what is bought', () => {
    const piece = turned();
    const bought = turned({ blankResult: { ...bar, purchasedVolMm3: boughtVol } });
    // 70,686 mm³ x 2700 kg/m³ = 0.191 kg; 86,180 mm³ = 0.233 kg; at 350 a kg (not rounded to cents: closeTo for the float product).
    expect(piece.grossWeightKg).toBe(0.191);
    expect(piece.materialCost).toBeCloseTo(66.85, 10);
    expect(bought.grossWeightKg).toBe(0.233);
    expect(bought.materialCost).toBeCloseTo(81.55, 10);
    // What is machined away, and every operation's time, are the piece's either way.
    expect(bought.materialRemoval).toEqual(piece.materialRemoval);
    expect(bought.processLines.map((l) => [l.process, l.cycleTimeMin])).toEqual(piece.processLines.map((l) => [l.process, l.cycleTimeMin]));
    expect(bought.totalCost).toBeCloseTo(piece.totalCost + (81.55 - 66.85), 2);
  });

  it('a milled blank the same: the plate bought per part is the material, the blank is what is milled', () => {
    const blank = { form: 'plate', sizeLabel: '1-1/4" plate', billetVolMm3: 200_000, utilizationPct: 40 };
    const piece = computeMillingCostSummary(milledInput({ blankResult: blank }), mc('3_axis_mill'));
    const bought = computeMillingCostSummary(milledInput({ blankResult: { ...blank, purchasedVolMm3: 250_000 } }), mc('3_axis_mill'));
    // 200,000 mm³ = 0.54 kg; 250,000 mm³ = 0.675 kg; at 350 a kg (not rounded to cents: closeTo for the float product).
    expect([piece.grossWeightKg, piece.materialCost]).toEqual([0.54, expect.closeTo(189, 10)]);
    expect([bought.grossWeightKg, bought.materialCost]).toEqual([0.675, expect.closeTo(236.25, 10)]);
    expect(bought.materialRemoval!.billetWeightKg).toBe(0.54);
    expect(bought.totalProcessCost).toBe(piece.totalProcessCost);
  });

  it('a piece a band saw cut off is not parted: no Parting line; parted off the bar, or with nothing said, the lathe parts it', () => {
    const lathe = turned();
    const parted = turned({ stockCutOff: 'parting' });
    const sawn = turned({ stockCutOff: 'saw' });
    const parting = lathe.processLines.find((l) => l.process === 'Parting')!;
    expect(parting).toBeDefined();
    expect(parted.processLines.map((l) => l.process)).toEqual(lathe.processLines.map((l) => l.process));
    expect(sawn.processLines.map((l) => l.process)).toEqual(lathe.processLines.map((l) => l.process).filter((p) => p !== 'Parting'));
    expect(sawn.totalProcessCost).toBeCloseTo(lathe.totalProcessCost - parting.totalCost, 2);
    expect(sawn.warnings.some((w) => w.includes('Parting'))).toBe(false);
  });

  it('a calculation that reads the bar names what chose the stock', () => {
    const named = turned({ blankResult: { ...bar, sizeSource: 'Stock Machining stock (tblPreferredSizes)' } });
    const sources = (r: typeof named) => JSON.stringify(r.processLines.find((l) => l.process === 'Rough Turning')!.calculationTrace);
    expect(sources(named)).toContain('Stock Machining stock (tblPreferredSizes): Ø30 round bar');
    // A stock that does not say what chose it (a multi-spindle's own bar) is still named as the stock chosen for the part.
    expect(sources(turned())).toContain('The stock chosen for the part: Ø30 round bar');
    // A stock a lathe cannot turn from (a plate) is named with why.
    const plate = turned({ blankResult: { form: 'plate', sizeLabel: '1" plate', billetVolMm3: pieceVol, utilizationPct: 50, sizeSource: 'Stock Machining stock (tblPreferredSizes)' } });
    expect(plate.warnings.join(' ')).toContain('the stock chosen is 1" plate, which a lathe does not turn from');
  });
});

describe('the workholder of each setup is on the summary (machiningWorkholding), and costs nothing', () => {
  const workholding = { reference: realWorkholdingReference(), thinWall: false, cutCodeFamily: 30 };

  it('a milled block on a 3-axis mill: the plain milling vise, for each of its three setups', () => {
    const bare = computeMillingCostSummary(milledInput({ workbook: workbookFixture() }), mc('3_axis_mill'));
    const held = computeMillingCostSummary(milledInput({ workbook: workbookFixture(), workholding }), mc('3_axis_mill'));
    expect(bare.machiningWorkholding).toBeUndefined();
    expect(held.machiningWorkholding?.machineKind).toBe('mill');
    expect(held.machiningWorkholding?.setups.map((s) => [s.setup, s.rule, s.workholder, s.installMin, s.chargedItems])).toEqual([
      [1, 'M1', 'Plain Milling Vise', 18, []], [2, 'M1', 'Plain Milling Vise', 18, []], [3, 'M1', 'Plain Milling Vise', 18, []],
    ]);
    // naming the holder moves no figure: a vise belongs to the machine
    expect(held.totalProcessCost).toBe(bare.totalProcessCost);
    expect(held.processLines.map((l) => l.totalCost)).toEqual(bare.processLines.map((l) => l.totalCost));
  });

  it('a 5-axis mill holds the part once; thin walls take soft jaws in the vise', () => {
    const held = computeMillingCostSummary(milledInput({ workbook: workbookFixture(), workholding: { ...workholding, thinWall: true } }), mc('5_axis_mill'));
    expect(held.machiningWorkholding?.setups.map((s) => [s.rule, s.workholder, s.chargedItems])).toEqual([['M5', 'Plain Milling Vise', ['soft_jaws']]]);
  });

  it('a turned part on a chucker lathe: the 3-jaw chuck, then soft jaws for the second chucking', () => {
    const bar = { form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30, billetVolMm3: Math.PI * 15 ** 2 * 100, utilizationPct: 50 };
    const bare = computeTurningCostSummary(turnedInput({ materialGrade: 'MS', workbook: workbookFixture(), blankResult: bar }), mc('2_axis_lathe'));
    const held = computeTurningCostSummary(turnedInput({ materialGrade: 'MS', workbook: workbookFixture(), blankResult: bar, workholding }), mc('2_axis_lathe'));
    expect(held.machiningWorkholding?.setups.map((s) => [s.setup, s.rule, s.workholder, s.installMin, s.chargedItems])).toEqual([
      [1, 'T2', '3 Jaw Chuck', 15, []], [2, 'T4', '3 Jaw Chuck with Soft Jaw', 25, ['soft_jaws']],
    ]);
    expect(held.totalProcessCost).toBe(bare.totalProcessCost);
    // a block cut from plate has no round to grip: the 4-jaw chuck
    const block = computeTurningCostSummary(turnedInput({ materialGrade: 'MS', workbook: workbookFixture(), blankResult: { ...bar, form: 'billet' }, workholding }), mc('2_axis_lathe'));
    expect(block.machiningWorkholding?.setups[0]).toMatchObject({ rule: 'T3', workholder: '4 Jaw Chuck', installMin: 20 });
  });

  it('the soft jaws of the second chucking are an investment beside the piece cost, spread over the job\'s parts', () => {
    const bar = { form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30, billetVolMm3: Math.PI * 15 ** 2 * 100, utilizationPct: 50 };
    const tooling = {
      location: 'USA', prices: realWorkholdingItemPrices(), shop: { buildRate: null, mandrelBar: null, stock: null }, inrToUsd: 1 / TEST_INR_PER_USD, amortizationParts: 20000,
    };
    const named = computeTurningCostSummary(turnedInput({ materialGrade: 'MS', workbook: workbookFixture(), blankResult: bar, workholding }), mc('2_axis_lathe'));
    const costed = computeTurningCostSummary(turnedInput({ materialGrade: 'MS', workbook: workbookFixture(), blankResult: bar, workholding: { ...workholding, tooling } }), mc('2_axis_lathe'));
    // named only: the summary says which setup takes soft jaws, and costs none
    expect(named.machiningTooling).toBeUndefined();
    expect(costed.machiningTooling?.map((t) => [t.key, t.description, t.costUsd, t.amortizationParts, t.priceBasis])).toEqual([
      ['soft-jaws-setup-2', 'Lathe soft jaws (setup 2)', 68, 20000, 'regional'],
    ]);
    expect(costed.machiningTooling?.at(0)?.perPartUsd).toBeCloseTo(0.0034, 10);
    // the piece cost is the same: the jaws are tooling, written as a tooling record on Apply
    expect(costed.totalProcessCost).toBe(named.totalProcessCost);
    expect(costed.processLines.map((l) => l.totalCost)).toEqual(named.processLines.map((l) => l.totalCost));
    // a part held once in the machine's own chuck has nothing made for it
    const once = computeMillingCostSummary(milledInput({ workbook: workbookFixture(), workholding: { ...workholding, tooling } }), mc('3_axis_mill'));
    expect(once.machiningTooling).toBeUndefined();
  });
});

// The times that follow from the workholder (the project owner's plan of 2026-12-02): a second chucking is timed with the holder chosen
// for it, and a batch's setup is the larger of the machine's own setup and the first holder's install. On the reference export's own
// install table (tblInstallingTurningWorkholders).
describe('install times follow the chosen workholder', () => {
  const workholding = { reference: realWorkholdingReference(), thinWall: false, cutCodeFamily: 30 };
  const workholderTable = Object.entries(realWorkholdingReference().installs).flatMap(([table, rows]) => (table === 'tblInstallingTurningWorkholders' ? [...rows] : []));
  const bar = { form: 'round_bar', sizeLabel: 'Ø30 round bar', barDiameterMm: 30, billetVolMm3: Math.PI * 15 ** 2 * 100, utilizationPct: 50 };
  const lathe = (setupTimeHr?: number) => rate(900, { machineClass: '2_axis_lathe', maxSpindleRpm: 4000, ...(setupTimeHr != null ? { setupTimeHr } : {}) });
  const turned = (over: Partial<MachiningCostInput>) =>
    computeTurningCostSummary(turnedInput({ materialGrade: 'MS', workbook: workbookFixture(), blankResult: bar, batchSize: 50, workholderTable, ...over }), mc('2_axis_lathe'));
  const rechuck = (r: ReturnType<typeof turned>) => r.processLines.find((l) => l.process === 'Secondary Setup (Rechuck)');
  const setupOf = (r: ReturnType<typeof turned>) => r.processLines.find((l) => (l.setupTimeMin ?? 0) > 0);

  it('the second chucking is timed with the holder chosen for it: soft jaws take 25 min to fit, where a plain chuck was assumed at 15', () => {
    const assumed = rechuck(turned({}));
    const chosen = rechuck(turned({ workholding }));
    // the install-and-remove time, spread over the batch of 50
    expect(assumed?.cycleTimeMin).toBeCloseTo(15 / 50, 6);
    expect(chosen?.cycleTimeMin).toBeCloseTo(25 / 50, 6);
    // The part is held again whole: the step is of no one feature, and its row in the process tree lights the whole part.
    expect(chosen?.actsOnWholePart).toBe(true);
    expect(JSON.stringify(assumed?.calculationTrace)).toContain('Assumption: part re-held in a standard 3-jaw chuck');
    expect(JSON.stringify(chosen?.calculationTrace)).toContain('The workholder chosen for the second chucking (rule T4): tblInstallingTurningWorkholders \\"3 Jaw Chuck with Soft Jaw\\" row');
  });

  it('a lathe that sets up in 15 min holds a round bar in its 3-jaw chuck (15 min) inside that setup: the machine\'s own time stands', () => {
    const line = setupOf(turned({ mhrRate: lathe(0.25), workholding }));
    expect(line).toMatchObject({ setupTimeMin: 15, setupTimeSource: 'machine' });
  });

  it('a 4-jaw chuck takes 20 min to fit, longer than that lathe\'s 15 min setup: the batch\'s setup is the holder\'s, and says so', () => {
    const block = { ...bar, form: 'billet' };
    const without = setupOf(turned({ mhrRate: lathe(0.25), blankResult: block }));
    const held = setupOf(turned({ mhrRate: lathe(0.25), blankResult: block, workholding }));
    expect(without).toMatchObject({ setupTimeMin: 15, setupTimeSource: 'machine' });
    expect(held).toMatchObject({ setupTimeMin: 20, setupTimeSource: 'workholder' });
    // 5 more minutes over the batch of 50, at the lathe's rate
    expect((held?.setupCost ?? 0) - (without?.setupCost ?? 0)).toBeCloseTo((5 / 50 / 60) * 900, 6);
    expect(JSON.stringify(held?.calculationTrace)).toContain('Workholder: 4 Jaw Chuck install-and-remove time (tblInstallingTurningWorkholders), longer than the 15 min setup of');
  });

  it('a mill sets up in 30 min, longer than its vise takes to fit (18 min): nothing moves', () => {
    const mill = rate(900, { setupTimeHr: 0.5 });
    const bare = computeMillingCostSummary(milledInput({ workbook: workbookFixture(), mhrRate: mill }), mc('3_axis_mill'));
    const held = computeMillingCostSummary(milledInput({ workbook: workbookFixture(), mhrRate: mill, workholding }), mc('3_axis_mill'));
    expect(held.processLines.map((l) => [l.process, l.setupTimeMin, l.setupTimeSource, l.totalCost])).toEqual(bare.processLines.map((l) => [l.process, l.setupTimeMin, l.setupTimeSource, l.totalCost]));
  });

  it('a machine with no setup time on file keeps its gap: the holder\'s time does not stand in for the machine\'s', () => {
    const held = turned({ mhrRate: lathe(), blankResult: { ...bar, form: 'billet' }, workholding });
    expect(held.processLines.some((l) => l.setupTimeSource === 'workholder')).toBe(false);
    expect(setupOf(held)).toBeUndefined();
  });
});

import {
  computeDrillCycle,
  computeMillingCostSummary,
  computeTurningCostSummary,
  detectMaterialClass,
  type MachineClassId,
  type MachiningCostInput,
} from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { DEBURR } from '../deburr-fixture';
import type { MHRRateInput } from '../../../../../../modules/bom-items/costing/shared/core/cost-engine';
import {
  realCapabilityRules,
  realPartoffTable,
  realRotaryBroachReference,
} from '../real-reference-tables';
import { workbookFixture } from '../workbook-fixture';

const CALCS = specAsCalculators();
const DRILLING = workbookFixture();
const mc = (v: string): MachineClassId => v as MachineClassId;

function rate(value: number, o: Partial<MHRRateInput> = {}): MHRRateInput {
  return {
    rate: value,
    source: 'mhr_database',
    machineClass: '3_axis_mill',
    machineName: 'Test VMC',
    commodityCode: 'X',
    rapidTraverseMmPerMin: 30000,
    ...o,
  };
}

const billet = (l: number, w: number, h: number) => ({
  form: 'billet',
  sizeLabel: `${l}×${w}×${h} billet`,
  billetVolMm3: l * w * h,
  utilizationPct: null,
});

function input(o: Partial<MachiningCostInput> = {}): MachiningCostInput {
  return {
    volume: 40_000,
    surfaceArea: 20_000,
    maxLength: 100,
    maxWidth: 50,
    maxHeight: 20,
    holeCount: 0,
    holeGroups: [],
    pocketCount: 0,
    materialGrade: 'AISI 1018',
    materialCostPerKg: 80,
    materialDensityKgM3: 7850,
    materialSource: 'db',
    threads: [],
    tightestToleranceMm: null,
    gdtFeatureCount: 0,
    batchSize: 10,
    family: 'milled',
    finishedWeightKg: 0.3,
    mhrRate: rate(600),
    tappingRate: rate(600, { machineClass: 'tapping' }),
    deburrRate: rate(300, { machineClass: 'deburring', machineName: null }),
    inspectionRate: rate(450, {
      machineClass: 'cmm',
      machineName: null,
      commodityCode: null,
    }),
    surfaceTreatment: null,
    machiningCalculators: CALCS,
    capabilityRules: realCapabilityRules(),
    location: 'India',
    rapidTransferDistanceFactor: 0.5,
    ...o,
  };
}

const DRILL_SPEED = 13.8;
const DRILL_FEED_AT_19_9 = 0.46;
const MILL_8K = {
  'Max Spindle Speed': { value: 8000, source: 'Machine: test spindle_speed_rpm' },
};

describe('hand-calculated cost chain', () => {
  it("drilling: 3 holes of Ø19.9 x 40 mm = holes x ceil((depth + 10) / (rpm x feed) x 60), as the workbook's Drilling sheet times them", () => {
    const rpm = (DRILL_SPEED * 1000) / (Math.PI * 19.9);
    const perHole = Math.ceil(((40 + 10) / (rpm * DRILL_FEED_AT_19_9)) * 60);
    expect(perHole).toBe(30);
    const cycle = computeDrillCycle(
      19.9,
      'AISI 1018',
      40,
      DRILLING,
      CALCS,
      3,
      undefined,
      MILL_8K,
    );
    expect(cycle.missing).toEqual([]);
    expect(cycle.sec).toBe(3 * perHole);
  });

  it('material: the weight of the stock chosen for the part x price (no markup)', () => {
    const bare = computeMillingCostSummary(
      input({ blankResult: billet(100, 50, 20) }),
      mc('3_axis_mill'),
    );
    expect(bare.materialRemoval!.billetWeightKg).toBeCloseTo(0.785, 3);
    expect(bare.materialCost).toBeCloseTo(62.8, 2);
    const allowed = computeMillingCostSummary(
      input({ blankResult: billet(104, 54, 24) }),
      mc('3_axis_mill'),
    );
    expect(allowed.materialRemoval!.billetWeightKg).toBeCloseTo(1.058, 3);
    expect(allowed.materialCost).toBeCloseTo(84.64, 2);
  });

  it('setup: machine setup_time_hr x rate / batch; run = (cutting + tool changes + rapids) x rate', () => {
    const result = computeMillingCostSummary(
      input({
        blankResult: billet(100, 50, 20),
        batchSize: 10,
        mhrRate: rate(600, { setupTimeHr: 0.5 }),
        featureOps: [
          { name: 'Rough Mill', timeSec: 600, source: 'fixed' },
          { name: 'Tapping', timeSec: 999, source: 'fixed' },
        ],
      }),
      mc('3_axis_mill'),
    );
    const line = result.processLines.find((l) => l.process === '3 Axis Mill')!;
    expect(line.setupCost).toBeCloseTo(30, 2);
    expect(line.setupTimeMin).toBe(30);
    expect(line.cycleTimeMin).toBeCloseTo(10.0717, 4);
    expect(line.runCost).toBeCloseTo(100.72, 2);
    expect(line.totalCost).toBeCloseTo(130.72, 2);
  });

  it("turning, timed as the workbook's Turning sheet times a cut: whole passes over the stock, each the length + 10 mm at the start diameter's speed", () => {
    const result = computeTurningCostSummary(
      input({
        family: 'turned',
        maxLength: 80,
        maxWidth: 32,
        maxHeight: 32,
        volume: 50_000,
        mhrRate: rate(900, { machineClass: '2_axis_lathe', maxSpindleRpm: 4000 }),
        blankResult: {
          form: 'round_bar',
          sizeLabel: 'Ø40',
          barDiameterMm: 40,
          billetVolMm3: Math.PI * 20 ** 2 * 80,
          utilizationPct: 50,
          endAllowanceMm: 0.5,
        },
        workbook: workbookFixture(),
        partoffTable: realPartoffTable(),
      }),
      mc('2_axis_lathe'),
    );
    const minutes = (v: number, f: number, startDiameterMm: number, passes: number) =>
      ((80 + 10) / (f * ((v * 1000) / (Math.PI * startDiameterMm)))) * passes;
    expect(minutes(144, 0.23, 40, 2) * 60).toBeCloseTo(40.98, 2);
    expect(minutes(240, 0.095, 33, 1) * 60).toBeCloseTo(24.55, 2);
    const rough = result.processLines.find((l) => l.process === 'Rough Turning')!;
    const finish = result.processLines.find((l) => l.process === 'Finish Turning')!;
    expect(rough.cycleTimeMin * 60).toBeCloseTo(41, 1);
    expect(finish.cycleTimeMin * 60).toBeCloseTo(25, 1);
    expect(rough.runCost).toBeCloseTo((41 / 3600) * 900, 6);
  });
});

describe('detectMaterialClass', () => {
  it.each([
    ['AL6061-T6', 'aluminum'],
    ['Aluminium 6082', 'aluminum'],
    ['Aluminum 5083', 'aluminum'],
    ['AL6063', 'aluminum'],
    ['EN AW-6082', 'aluminum'],
    ['Al 7050', 'aluminum'],
    ['Brass C360', 'copper_alloy'],
    ['C36000', 'copper_alloy'],
    ['Bronze', 'copper_alloy'],
    ['Copper C110', 'copper_alloy'],
    ['SS304', 'stainless'],
    ['AISI 316L', 'stainless'],
    ['AISI 304L', 'stainless'],
    ['Stainless Steel 304', 'stainless'],
    ['Ti-6Al-4V', 'titanium'],
    ['AISI 1018', 'mild_steel'],
    ['AISI 4140', 'mild_steel'],
    ['Delrin', 'plastic'],
    ['HDPE', 'plastic'],
    ['A2 tool steel', 'tool_steel'],
  ])('%s -> %s', (grade, cls) => {
    expect(detectMaterialClass(grade)).toBe(cls);
  });
});

describe('regression: rotary broaching shares the part machine, so its setup is charged once', () => {
  it('the broaching line carries no second setup of the primary machine', () => {
    const result = computeMillingCostSummary(
      input({
        blankResult: billet(100, 50, 20),
        batchSize: 10,
        mhrRate: rate(600, { setupTimeHr: 0.5 }),
        featureOps: [{ name: 'Rough Mill', timeSec: 600, source: 'fixed' }],
        workbook: workbookFixture(),
        polygons: [{ kind: 'socket', sides: 6, acrossFlatsMm: 10, depthMm: 5, count: 1 }],
        rotaryBroach: realRotaryBroachReference(),
      }),
      mc('3_axis_mill'),
    );
    const broach = result.processLines.find((l) => l.process === 'Rotary Broaching')!;
    expect(broach).toBeDefined();
    expect(broach.setupCost).toBe(0);
    expect(broach.runCost).toBeGreaterThan(0);
    expect(
      result.processLines.find((l) => l.process === '3 Axis Mill')!.setupCost,
    ).toBeCloseTo(30, 2);
    const setups = result.processLines.filter(
      (l) => l.setupCost > 0 && l.machineName === 'Test VMC',
    );
    expect(setups).toHaveLength(1);
  });
});

const milled = (batchSize: number) =>
  input({
    batchSize,
    blankResult: billet(104, 54, 24),
    volume: 40_000,
    holeCount: 6,
    holeGroups: [
      { diameter_mm: 8, count: 4, depth_mm: 20 },
      { diameter_mm: 5, count: 2, depth_mm: 12 },
    ],
    threads: [{ size: 'M6', count: 2, depthMm: 10 }],
    tightestToleranceMm: 0.1,
    sharpEdgeLengthMm: 900,
    deburr: DEBURR,
    deburrLinearSpeedMmPerSec: 5,
    workbook: workbookFixture(),
    mhrRate: rate(600, { setupTimeHr: 0.5 }),
    inspectionRate: rate(450, {
      machineClass: 'cmm',
      setupTimeHr: 0.25,
      machineName: 'CMM',
    }),
    tappingRate: rate(600, { machineClass: 'tapping', hostMachineClass: '3_axis_mill' }),
    featureOps: [
      { name: 'Rough Mill', timeSec: 420, source: 'fixed' },
      { name: 'Finish Mill', timeSec: 180, source: 'fixed' },
    ],
  });

const turned = (batchSize: number) =>
  input({
    batchSize,
    family: 'turned',
    maxLength: 80,
    maxWidth: 32,
    maxHeight: 32,
    volume: 50_000,
    holeCount: 1,
    holeGroups: [{ diameter_mm: 8, count: 1, depth_mm: 30 }],
    workbook: workbookFixture(),
    partoffTable: realPartoffTable(),
    sharpEdgeLengthMm: 400,
    deburr: DEBURR,
    deburrLinearSpeedMmPerSec: 5,
    mhrRate: rate(900, {
      machineClass: '2_axis_lathe',
      setupTimeHr: 0.5,
      maxSpindleRpm: 4000,
    }),
    inspectionRate: rate(450, {
      machineClass: 'cmm',
      setupTimeHr: 0.25,
      machineName: 'CMM',
    }),
    blankResult: {
      form: 'round_bar',
      sizeLabel: 'Ø40',
      barDiameterMm: 40,
      billetVolMm3: Math.PI * 20 ** 2 * 80,
      utilizationPct: 50,
      endAllowanceMm: 0.5,
    },
  });

const cases: Array<
  [
    string,
    (b: number) => MachiningCostInput,
    (i: MachiningCostInput) => ReturnType<typeof computeMillingCostSummary>,
  ]
> = [
  ['milled', milled, (i) => computeMillingCostSummary(i, mc('3_axis_mill'))],
  ['turned', turned, (i) => computeTurningCostSummary(i, mc('2_axis_lathe'))],
];

describe.each(cases)('%s part, inputs to cost summary', (_name, build, run) => {
  const summary = run(build(10));

  it('breakdown sums to the total and every figure is finite and non-negative', () => {
    expect(summary.processLines.length).toBeGreaterThan(2);
    for (const l of summary.processLines) {
      for (const v of [l.setupCost, l.runCost, l.totalCost, l.cycleTimeMin]) {
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
      }
      expect(l.totalCost).toBeCloseTo(l.setupCost + l.runCost, 2);
    }
    expect(summary.totalProcessCost).toBeCloseTo(
      summary.processLines.reduce((s, l) => s + l.totalCost, 0),
      1,
    );
    expect(summary.totalCost).toBeCloseTo(
      summary.materialCost + summary.totalProcessCost,
      1,
    );
    expect(summary.materialCost).toBeGreaterThan(0);
    expect(summary.totalProcessCost).toBeGreaterThan(0);
    expect(summary.materialRemoval!.utilizationPct).toBeGreaterThan(0);
    expect(summary.materialRemoval!.utilizationPct).toBeLessThanOrEqual(100);
    expect(JSON.stringify(summary)).not.toMatch(/NaN|Infinity/);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(run(build(10)))).toBe(JSON.stringify(summary));
  });

  it('never gets dearer as the batch grows; material is batch-independent', () => {
    const totals = [1, 10, 100, 1000].map((b) => run(build(b)));
    for (let i = 1; i < totals.length; i++) {
      expect(totals[i]!.totalCost).toBeLessThanOrEqual(totals[i - 1]!.totalCost + 0.01);
      expect(totals[i]!.materialCost).toBe(totals[0]!.materialCost);
    }
    expect(totals[0]!.totalCost).toBeGreaterThan(totals[3]!.totalCost);
  });
});

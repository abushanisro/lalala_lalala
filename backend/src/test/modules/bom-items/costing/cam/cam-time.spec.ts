// A milled part's machining time by its CAM programs (cam-time.ts): the programs' operations set the milling, drilling and tapping lines
// on every mill able to make the part, at each mill's own rate; the calculators' minutes stay on the line beside them.
import { camTimeOf, camTimeOn, lineOfOperation, type CamTime, type StoredNcProgram } from '../../../../../modules/bom-items/costing/cam/cam-time';
import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import {
  computeMillingCostSummary, type MachiningCostInput, type MachineClassId,
} from '../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';

import type { CalcSeed } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator';
import type { OperationLine } from '../../../../../modules/bom-items/costing/machining/operation/operation-sequencer';
import type { MHRRateInput } from '../../../../../modules/bom-items/costing/shared/core/cost-engine';
import type { ProcessLineCost } from '../../../../../modules/bom-items/dto/cost-breakdown.dto';

/** The value, or the test fails here naming what was missing. */
function must<T>(value: T | null | undefined, what: string): T {
  if (value == null) throw new Error(`expected ${what}`);
  return value;
}

/** A program's result, to change in a test. */
const resultOf = (p: StoredNcProgram): NonNullable<StoredNcProgram['result']> => must(p.result, 'a result');

const program = (file: string, totalS: number, ops: [string, number, number?][], extra: Partial<StoredNcProgram> = {}): StoredNcProgram => ({
  file_name: file, kind: 'mill', machine: { name: 'Test VMC' },
  result: { total_s: totalS, complete: true, operations: ops.map(([label, s, holes]) => ({ label, total_s: s, ...(holes ? { holes } : {}) })) },
  ...extra,
});

describe('lineOfOperation', () => {
  it.each([
    ['ROUGH Z-LEVEL - END MILL D25', 'mill'],
    ['FACE TOP - FACE MILL D63', 'mill'],
    ['SPOT DRILL D10', 'drill'],
    ['CENTRE DRILL', 'drill'],
    ['DRILL D6.8', 'drill'],
    ['PECK DRILL D5', 'drill'],
    ['TAP M8X1.25', 'tap'],
    ['RIGID TAPPING M6', 'tap'],
    ['BORE D30', 'mill'],
  ])('%s is the %s line', (label, line) => {
    expect(lineOfOperation(label)).toBe(line);
  });
});

describe('camTimeOf', () => {
  it('no program, a lathe program or a program with no time: nothing to cost by', () => {
    expect(camTimeOf([])).toBeNull();
    expect(camTimeOf([{ ...program('lathe.nc', 300, []), kind: 'lathe' }])).toBeNull();
    expect(camTimeOf([program('model-setup-1.nc', 0, [])])).toBeNull();
  });

  it('sums every setup\'s generated program by line; time outside any operation is milling', () => {
    const cam = must(camTimeOf([
      program('model-setup-2.nc', 200, [['ROUGH Z-LEVEL', 150], ['DRILL D6.8', 30, 4]]),
      program('model-setup-1.nc', 400, [['FACE TOP', 100], ['ROUGH Z-LEVEL', 200], ['SPOT DRILL D10', 20, 4], ['TAP M8X1.25', 40, 4]]),
    ]), 'a CAM time');
    expect(cam.source).toBe('generated');
    expect(cam.programs).toEqual(['model-setup-1.nc', 'model-setup-2.nc']);
    expect(cam.millMin).toBeCloseTo((100 + 200 + 40 /* outside */ + 150 + 20 /* outside */) / 60, 6);
    expect(cam.drillMin).toBeCloseTo((20 + 30) / 60, 6);
    expect(cam.tapMin).toBeCloseTo(40 / 60, 6);
    expect(cam.operations.find((o) => o.name === 'TAP M8X1.25')).toMatchObject({ line: 'tap', holes: 4, program: 'model-setup-1.nc' });
    expect(cam.machineName).toBe('Test VMC');
  });

  it('the shop\'s own complete program wins over the generated ones', () => {
    const cam = must(camTimeOf([
      program('model-setup-1.nc', 400, [['ROUGH', 400]]),
      program('O1000.nc', 900, [['ROUGH', 900]]),
    ]), 'a CAM time');
    expect(cam.source).toBe('uploaded');
    expect(cam.programs).toEqual(['O1000.nc']);
    expect(cam.millMin).toBeCloseTo(15, 6);
    expect(cam.unreachedPct).toBe(0);
  });

  it('an uploaded program the engine could not read completely is not used, and is named', () => {
    const incomplete = program('O2000.nc', 900, [['ROUGH', 900]]);
    resultOf(incomplete).complete = false;
    const cam = must(camTimeOf([incomplete, program('model-setup-1.nc', 400, [['ROUGH', 400]])]), 'a CAM time');
    expect(cam.source).toBe('generated');
    expect(cam.skipped).toEqual(['O2000.nc']);
  });

  it('a generated program\'s unreached share and notes are kept', () => {
    const p = program('model-setup-1.nc', 400, [['ROUGH', 400]]);
    resultOf(p).generated = { unreachedPct: 3.5, warnings: ['2 angled holes not drilled'] };
    const cam = must(camTimeOf([p]), 'a CAM time');
    expect(cam.unreachedPct).toBe(3.5);
    expect(cam.notes).toEqual(['2 angled holes not drilled']);
  });
});

describe('the CAM time sets the milled part\'s machining cost on every capable mill', () => {
  const CALCS = specAsCalculators();
  const seed = (value: number): CalcSeed => ({ value, source: 'test' });
  const KEYWAY: OperationLine = {
    name: 'Obround Slot Milling', timeSec: 0.5576, source: 'feature', cadFeatureType: 'Keyway',
    plan: [{
      operation: 'Obround Slot Milling',
      seeds: {
        'Keyway Length': seed(9.971), 'Keyway Width': seed(4), 'Keyway Depth': seed(2.951), 'Keyways': seed(1),
        'Teeth': seed(3), 'Cutting Speed': seed(183), 'Feed per Tooth per Diameter': seed(0.008),
      },
    }],
  };
  const rate = (perHr: number, cls = '3_axis_mill'): MHRRateInput =>
    ({ rate: perHr, source: 'mhr_database', machineClass: cls, machineName: `Mill ${perHr}`, commodityCode: null, maxSpindleRpm: 10000, rapidTraverseMmPerMin: 30000 });
  const input = (perHr: number, cam: CamTime | null): MachiningCostInput => ({
    volume: 40_000, surfaceArea: 8000, maxLength: 100, maxWidth: 50, maxHeight: 20, holeCount: 0, holeGroups: [], pocketCount: 0,
    materialGrade: 'Aluminum, ANSI 6061', materialCostPerKg: 5, materialDensityKgM3: 2700, materialSource: 'db', threads: [],
    tightestToleranceMm: null, gdtFeatureCount: 0, batchSize: 10, family: 'milled', finishedWeightKg: 0.1,
    mhrRate: rate(perHr), tappingRate: rate(perHr), deburrRate: rate(perHr), inspectionRate: rate(perHr), surfaceTreatment: null,
    machiningCalculators: CALCS, featureOps: [KEYWAY], rapidTransferDistanceFactor: 0.5, cam,
  }) as unknown as MachiningCostInput;
  const cam = camTimeOf([program('model-setup-1.nc', 720, [['ROUGH Z-LEVEL', 540], ['DRILL D6.8', 60, 4], ['TAP M8X1.25', 60, 4]])]);
  const lines = (perHr: number, c: CamTime | null): ProcessLineCost[] => computeMillingCostSummary(input(perHr, c), '3_axis_mill' as MachineClassId).processLines;
  const line = (all: ProcessLineCost[], process: string): ProcessLineCost => must(all.find((l) => l.process === process), `the ${process} line`);

  it('the milling line is the programs\' milling time, with their operations and the calculators\' minutes beside it', () => {
    const calculatorMin = line(lines(1000, null), '3 Axis Mill').cycleTimeMin;
    const mill = line(lines(1000, cam), '3 Axis Mill');
    expect(mill.cycleTimeMin).toBeCloseTo((540 + 60 /* outside */) / 60, 6);
    expect(mill.runCost).toBeGreaterThanOrEqual((10 / 60) * 1000 - 1e-6);
    const camTime = must(mill.camTime, 'the line\'s CAM time');
    expect(camTime).toMatchObject({ source: 'generated', programs: ['model-setup-1.nc'] });
    expect(must(camTime.calculatorMin, 'the calculators\' minutes')).toBeCloseTo(calculatorMin, 6);
    expect(camTime.operations.map((o) => o.name)).toEqual(['ROUGH Z-LEVEL']);
    expect(mill.featureBreakdown ?? []).toHaveLength(0);
    expect((mill.calculationTrace ?? []).some((s) => s.fieldName === 'model-setup-1.nc · ROUGH Z-LEVEL')).toBe(true);
  });

  it('the drilling and tapping lines are the programs\' drilling and tapping', () => {
    const all = lines(1000, cam);
    const drill = line(all, 'Drilling');
    expect(drill.cycleTimeMin).toBeCloseTo(1, 6);
    expect(must(drill.camTime, 'the drilling CAM time').operations).toEqual([{ name: 'DRILL D6.8', program: 'model-setup-1.nc', timeSec: 60, holes: 4 }]);
    const tap = line(all, 'Tapping');
    expect(tap.cycleTimeMin).toBeCloseTo(1, 6);
    expect(tap.camTime).toBeDefined();
  });

  it('another mill takes the same time: only its rate differs', () => {
    const cheap = line(lines(800, cam), '3 Axis Mill');
    const dear = line(lines(1600, cam), '3 Axis Mill');
    expect(cheap.cycleTimeMin).toBeCloseTo(dear.cycleTimeMin, 9);
    expect(dear.runCost - (dear.otherCostPerPart ?? 0)).toBeCloseTo(2 * (cheap.runCost - (cheap.otherCostPerPart ?? 0)), 6);
  });

  it('without a program the calculators time the line, as before', () => {
    const mill = line(lines(1000, null), '3 Axis Mill');
    expect(mill.camTime).toBeUndefined();
  });

  describe('cutting timed from CAM only (user decision 2026-12-09: no CAM = not costed)', () => {
    const camOnly = (c: CamTime | null): ProcessLineCost[] =>
      computeMillingCostSummary({ ...input(1000, c), camOnly: true }, '3_axis_mill' as MachineClassId).processLines;

    it('with no program, the milling line is not timed by the calculators: it is a gap that says why, with no tool worn', () => {
      expect(line(lines(1000, null), '3 Axis Mill').cycleTimeMin).toBeGreaterThan(0);
      const mill = line(camOnly(null), '3 Axis Mill');
      expect(mill.cycleTimeMin).toBe(0);
      expect(mill.runCost).toBe(0);
      expect(mill.otherCostPerPart ?? 0).toBe(0);
      expect(mill.physicsGap).toMatchObject({ gapType: 'unsupported_operation', reason: expect.stringContaining('no CAM program') as string });
      expect(mill.calculationTrace ?? []).toHaveLength(0);
    });

    it('with programs, CAM only changes nothing: the programs time the lines', () => {
      const a = camOnly(cam);
      const b = lines(1000, cam);
      expect(line(a, '3 Axis Mill').cycleTimeMin).toBeCloseTo(line(b, '3 Axis Mill').cycleTimeMin, 9);
      expect(line(a, 'Drilling').cycleTimeMin).toBeCloseTo(1, 6);
      expect(line(a, '3 Axis Mill').physicsGap).toBeUndefined();
    });
  });

  it('the share of material the programs do not reach is named', () => {
    const p = program('model-setup-1.nc', 600, [['ROUGH', 600]]);
    resultOf(p).generated = { unreachedPct: 4.2 };
    const summary = computeMillingCostSummary(input(1000, camTimeOf([p])), '3_axis_mill' as MachineClassId);
    expect(summary.warnings.join('\n')).toContain('do not reach 4.2%');
  });

  it('the deep holes are the programs\' to cut: no Gun Drilling or Deep Bore line times them a second time', () => {
    const deep = (c: CamTime | null) => computeMillingCostSummary({
      ...input(1000, c),
      gunDrillCandidates: [{ diameterMm: 12.75, depthMm: 235.5, count: 4 }], gunDrillRate: rate(1500, 'gun_drill'),
      deepBoreCandidates: [{ diameterMm: 45.5, depthMm: 400, count: 2 }], deepBoreRate: rate(2200, 'deep_bore_machine'),
    } as MachiningCostInput, '3_axis_mill' as MachineClassId).processLines.map((l) => l.process);
    // Without programs each has its own line (here a gap: no cutting table); with them, neither.
    expect(deep(null)).toEqual(expect.arrayContaining(['Gun Drilling', 'Deep Bore Machine']));
    expect(deep(cam)).not.toEqual(expect.arrayContaining(['Gun Drilling']));
    expect(deep(cam)).not.toEqual(expect.arrayContaining(['Deep Bore Machine']));
  });

  it('the reaming a tight tolerance asks is the programs\' (drilled undersize and reamed): no Reaming line times it a second time', () => {
    const reaming = (c: CamTime | null) => computeMillingCostSummary({ ...input(1000, c), tightestToleranceMm: 0.04, holeCount: 4, holeGroups: [{ diameter_mm: 8, count: 4, depth_mm: 20 }] } as MachiningCostInput,
      '3_axis_mill' as MachineClassId).processLines.map((l) => l.process);
    expect(reaming(null)).toContain('Reaming');
    expect(reaming(cam)).not.toContain('Reaming');
  });

  it('the work the generated programs leave uncut is a line not costed, so the part reads incomplete (user decision 2026-12-10)', () => {
    const p = program('model-setup-1.nc', 600, [['ROUGH', 600]]);
    resultOf(p).generated = { unreachedPct: 13.7, notGenerated: ['13.7% of the material to remove, which these setups do not reach', '17 angled holes'] };
    const all = computeMillingCostSummary(input(1000, camTimeOf([p])), '3_axis_mill' as MachineClassId).processLines;
    const gap = line(all, 'Not cut by the CAM programs');
    expect(gap.totalCost).toBe(0);
    expect(JSON.stringify(gap.physicsGap)).toContain('17 angled holes');
    // A program that cuts everything adds no such line.
    resultOf(p).generated = { unreachedPct: 0, notGenerated: [] };
    expect(computeMillingCostSummary(input(1000, camTimeOf([p])), '3_axis_mill' as MachineClassId).processLines
      .some((l) => l.process === 'Not cut by the CAM programs')).toBe(false);
  });

  it('what the programs leave uncut but the generation estimated is costed, milling on the mill and EDM at the EDM rate (user decision 2026-12-11)', () => {
    const p = program('model-setup-1.nc', 600, [['ROUGH', 600]]);
    resultOf(p).generated = {
      unreachedPct: 0.2, notGenerated: [],
      estimated: [
        { what: 'inside corners the D4 corner cutter cannot reach', minutes: 10.5, process: 'mill', basis: '5,096 mm of corner passes with the D4' },
        { what: '2 chamfers or rounds that no edge tool reaches', minutes: 1.5, process: 'mill', basis: 'their length' },
        { what: 'inside corners of R0.38, tighter than the smallest cutter', minutes: 3, process: 'edm', basis: 'sinker EDM' },
        { what: 'unusable', minutes: Number.NaN, process: 'mill', basis: '' },
      ],
    };
    const c = camTimeOf([p]);
    expect(must(c, 'the CAM time').estimated.map((e) => e.minutes)).toEqual([10.5, 1.5, 3]);
    const all = computeMillingCostSummary({ ...input(600, c), wireEdmRate: rate(1200, 'wire_edm') } as MachiningCostInput,
      '3_axis_mill' as MachineClassId).processLines;
    expect(all.some((l) => l.process === 'Not cut by the CAM programs')).toBe(false);
    const mill = line(all, 'Not cut by the CAM programs, estimated');
    expect(mill.cycleTimeMin).toBeCloseTo(12, 6);
    expect(mill.totalCost).toBeCloseTo((12 / 60) * 600, 2);
    expect(mill.physicsGap).toBeUndefined();
    expect(mill.confidence).toBe('derived');
    const edm = line(all, 'Sinker EDM, estimated');
    expect(edm.totalCost).toBeCloseTo((3 / 60) * 1200, 2);
    // With no EDM rate for the location, the EDM work is a named gap, not costed at the mill's rate.
    const noEdm = computeMillingCostSummary(input(600, c), '3_axis_mill' as MachineClassId).processLines;
    const gap = line(noEdm, 'Sinker EDM, estimated');
    expect(gap.totalCost).toBe(0);
    expect(JSON.stringify(gap.physicsGap)).toContain('no EDM machine rate');
    // Uploaded programs carry no estimates.
    expect(must(camTimeOf([program('shop.nc', 600, [['ROUGH', 600]])]), 'the shop CAM time').estimated).toEqual([]);
  });
});

describe('camTimeOn: the part timed on one mill', () => {
  const ID = 'mill-2';
  const timing = (total: number, ops: [string, number][], spindleHeld = false) => ({
    fingerprint: 'f', machineName: 'Second Mill', total_s: total, complete: true, spindleHeld, operations: ops.map(([label, s]) => ({ label, total_s: s })),
  });

  it('every program re-timed on the mill: its times, operations and name', () => {
    const a = program('model-setup-1.nc', 600, [['ROUGH', 540], ['DRILL D5', 60, 2]]);
    const b = program('model-setup-2.nc', 120, [['ROUGH', 120]]);
    resultOf(a).byMachine = { [ID]: timing(900, [['ROUGH', 800], ['DRILL D5', 100]], true) };
    resultOf(b).byMachine = { [ID]: timing(150, [['ROUGH', 150]]) };
    const on = must(camTimeOn([a, b], ID), 'the time on the mill');
    expect(on.millMin).toBeCloseTo((800 + 150) / 60, 6);
    expect(on.drillMin).toBeCloseTo(100 / 60, 6);
    expect(on.machineName).toBe('Second Mill');
    expect(on.notes.join(' ')).toContain('feeds slowed');
  });

  it('a program not yet timed on the mill: no time on it (the caller uses the programs\' own machine)', () => {
    const a = program('model-setup-1.nc', 600, [['ROUGH', 600]]);
    const b = program('model-setup-2.nc', 120, [['ROUGH', 120]]);
    resultOf(a).byMachine = { [ID]: timing(900, [['ROUGH', 900]]) };
    expect(camTimeOn([a, b], ID)).toBeNull();
    expect(camTimeOn([], ID)).toBeNull();
  });
});

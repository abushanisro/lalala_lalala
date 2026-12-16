// A milled part's machining time by its CAM programs (cam-time.ts): the programs' operations set the milling, drilling and tapping lines
// on every mill able to make the part, at each mill's own rate; the calculators' minutes stay on the line beside them.
import { camTimeOf, camTimeOn, lineOfOperation, type CamTime, type StoredNcProgram } from '../../../../../modules/bom-items/costing/cam/cam-time';
import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import {
  computeMillingCostSummary, type MachiningCostInput, type MachineClassId,
} from '../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';

import { realMachiningTooling } from '../machining/tooling/tool-wear-reference';
import { workbookFixture } from '../machining/workbook-fixture';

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
    // a program that states neither its time at feed nor its tools says so
    expect(must(drill.camTime, 'the drilling CAM time').operations).toEqual([{ name: 'DRILL D6.8', program: 'model-setup-1.nc', timeSec: 60, holes: 4, cutSec: 0, tool: null }]);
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

  it('reads what the planner states of each operation: the catalog operation it is and the model faces it cuts', () => {
    const p = program('model-setup-1.nc', 600, [['ROUGH Z-LEVEL - END MILL D25', 400], ['SPOT DRILL', 20, 4], ['DRILL D8 LONG 4XD', 180, 4]]);
    resultOf(p).generated = { operations: [
      { operation: 'Rough Milling', faces: [] }, { operation: 'Center Drilling', faces: [7, 9, 11, 13] }, { operation: 'Pecking', faces: [7, 9, 11, 13] },
    ] };
    const cam = must(camTimeOf([p]), 'the CAM time');
    expect(cam.operations.map((o) => [o.name, o.operation, o.faceIds])).toEqual([
      ['ROUGH Z-LEVEL - END MILL D25', 'Rough Milling', []], ['SPOT DRILL', 'Center Drilling', [7, 9, 11, 13]], ['DRILL D8 LONG 4XD', 'Pecking', [7, 9, 11, 13]],
    ]);
    // The line the cost lists it under carries both.
    const mill = must(computeMillingCostSummary(input(1000, cam), '3_axis_mill' as MachineClassId).processLines.find((l) => l.camTime && l.process !== 'Drilling'), 'the milling line');
    expect(mill.camTime?.operations.map((o) => o.operation)).toEqual(['Rough Milling']);
  });

  it('a milled estimate carries the catalog operation its planner states; a name that is not the catalog\'s is not taken', () => {
    const p = program('model-setup-1.nc', 600, [['ROUGH', 600]]);
    resultOf(p).generated = { estimated: [
      { what: 'inside corners the D4 corner cutter cannot reach', minutes: 2, process: 'mill', basis: 'x', operation: 'Corner Picking' },
      { what: '3 rounds that no edge tool reaches', minutes: 1, process: 'mill', basis: 'x', operation: 'Polishing' },
      { what: 'corners burned', minutes: 4, process: 'edm', basis: 'x' },
    ] as unknown as NonNullable<NonNullable<StoredNcProgram['result']>['generated']>['estimated'] };
    expect(must(camTimeOf([p]), 'the CAM time').estimated.map((e) => e.operation)).toEqual(['Corner Picking', undefined, undefined]);
  });

  it('takes nothing from a list that is not this program\'s, a name that is not the catalog\'s, or a program that states none', () => {
    const p = program('model-setup-1.nc', 600, [['ROUGH', 400], ['DRILL D8', 200, 4]]);
    // One entry short: not this program's operations.
    resultOf(p).generated = { operations: [{ operation: 'Rough Milling', faces: [] }] };
    expect(must(camTimeOf([p]), 'the CAM time').operations.map((o) => o.operation)).toEqual([undefined, undefined]);
    // A name the catalog does not have is not taken; a face that is no face number is dropped.
    resultOf(p).generated = { operations: [{ operation: 'Hogging', faces: [3] }, { operation: 'Drilling', faces: [4, -1, 2.5] }] };
    expect(must(camTimeOf([p]), 'the CAM time').operations.map((o) => [o.operation, o.faceIds])).toEqual([[null, [3]], ['Drilling', [4]]]);
    // The shop's own program, and one generated before operations were stated: neither field.
    const shop = must(camTimeOf([program('shop.nc', 600, [['ROUGH', 600]])]), 'the shop CAM time').operations[0];
    expect(shop).not.toHaveProperty('operation');
    expect(shop).not.toHaveProperty('faceIds');
  });

  // The programs state the catalog operation of each of their operations: the part's cost has a line for each (catalogCamLines).
  const stated = (): StoredNcProgram => {
    // 760 s in its operations and 40 s outside any (start, end, the last retract).
    const p = program('model-setup-1.nc', 800, [
      ['FACE - FACE MILL D50', 60], ['ROUGH Z-LEVEL - END MILL D25', 400], ['FINISH WALLS AND FLOORS - END MILL D12', 120],
      ['SPOT DRILL', 20, 6], ['DRILL D6.8', 60, 4], ['DRILL D8 LONG 4XD', 40, 2], ['TAP M8X1.25', 60, 4],
    ]);
    resultOf(p).generated = { operations: [
      { operation: 'Facing', faces: [] }, { operation: 'Rough Milling', faces: [] }, { operation: 'General Mill Finishing', faces: [] },
      { operation: 'Center Drilling', faces: [7, 9, 11, 13, 20, 21] }, { operation: 'Drilling', faces: [7, 9, 11, 13] },
      { operation: 'Pecking', faces: [20, 21] }, { operation: 'Tapping', faces: [7, 9, 11, 13] },
    ] };
    return p;
  };
  const cutLines = (all: ProcessLineCost[]): ProcessLineCost[] => all.filter((l) => l.camTime);

  it('a line for each catalog operation the programs state, in the order they run, where there was one line named after the machine', () => {
    const all = lines(1000, camTimeOf([stated()]));
    expect(cutLines(all).map((l) => l.process)).toEqual(['Facing', 'Rough Milling', 'General Mill Finishing', 'Center Drilling', 'Drilling', 'Pecking', 'Tapping']);
    expect(all.some((l) => l.process === '3 Axis Mill')).toBe(false);
    // Its time is its own operations'; the programs' time outside any operation is the first line's.
    expect(cutLines(all).map((l) => Math.round(l.cycleTimeMin * 60))).toEqual([60 + 40, 400, 120, 20, 60, 40, 60]);
    // Each is an operation on the route's own machine, as Drilling and Tapping on the mill are.
    expect(cutLines(all).slice(0, 6).every((l) => l.hostMachineClass === '3_axis_mill')).toBe(true);
  });

  it('together they take the time the one line and its Drilling took, and the machine\'s setup is still charged once, on the first', () => {
    const p = stated();
    const silent: StoredNcProgram = { ...p, result: { ...resultOf(p), generated: {} } };      // the same program, stating nothing
    // On a machine with half an hour of setup for the batch.
    const on = (c: CamTime | null): ProcessLineCost[] =>
      computeMillingCostSummary({ ...input(1000, c), mhrRate: { ...rate(1000), setupTimeHr: 0.5 } }, '3_axis_mill' as MachineClassId).processLines;
    const [was, is] = [cutLines(on(camTimeOf([silent]))), cutLines(on(camTimeOf([p])))];
    expect(was.map((l) => l.process)).toEqual(['3 Axis Mill', 'Drilling', 'Tapping']);
    expect(was.filter((l) => l.setupCost > 0).map((l) => l.process)).toEqual(['3 Axis Mill']);
    const sum = (list: ProcessLineCost[], of: (l: ProcessLineCost) => number) => list.reduce((s, l) => s + of(l), 0);
    expect(sum(is, (l) => l.cycleTimeMin)).toBeCloseTo(sum(was, (l) => l.cycleTimeMin), 9);
    expect(sum(is, (l) => l.setupCost)).toBeCloseTo(sum(was, (l) => l.setupCost), 9);
    expect(is.filter((l) => l.setupCost > 0).map((l) => l.process)).toEqual(['Facing']);
    // And they cost what the lines they replace cost: machine time, tools and all.
    expect(sum(is, (l) => l.runCost)).toBeCloseTo(sum(was, (l) => l.runCost), 9);
    expect(sum(is, (l) => l.totalCost)).toBeCloseTo(sum(was, (l) => l.totalCost), 9);
    expect(sum(is, (l) => l.otherCostPerPartUsd ?? 0)).toBeCloseTo(sum(was, (l) => l.otherCostPerPartUsd ?? 0), 9);
  });

  it('a tool figure the calculators state stays on the first line, in the proportion the one line carried it: the lines together cost the same', () => {
    // A router bit has no tool life on file: its run is costed by the figure its calculator states (withToolCost), here 12 a part.
    const job = { calculator: 'Machining - Routering', operation: 'Routering', run: { sec: 5, inputs: {}, outputs: { 'Tool Cost per Part': 12 }, trace: [] } };
    const costed = (c: CamTime | null, jobs: unknown[]): ProcessLineCost[] => cutLines(computeMillingCostSummary(
      { ...input(1000, c), workbook: workbookFixture(), featureOps: [KEYWAY, { name: 'Routering', timeSec: 5, source: 'feature', toolJobs: jobs }] } as unknown as MachiningCostInput,
      '3_axis_mill' as MachineClassId,
    ).processLines);
    const p = stated();
    const silent: StoredNcProgram = { ...p, result: { ...resultOf(p), generated: {} } };
    const total = (list: ProcessLineCost[]) => list.reduce((s, l) => s + l.totalCost, 0);
    const [was, is] = [costed(camTimeOf([silent]), [job]), costed(camTimeOf([p]), [job])];
    // The figure is charged on the one line (it costs more with it than without)...
    expect(total(was)).toBeGreaterThan(total(costed(camTimeOf([silent]), [])) + 1e-6);
    // ...and the catalog lines together cost exactly that, the figure on the first of them only.
    expect(total(is)).toBeCloseTo(total(was), 9);
    const bare = costed(camTimeOf([p]), []);
    expect(is.map((l, i) => l.totalCost - bare[i].totalCost > 1e-6)).toEqual([true, false, false, false, false, false, false]);
  });

  it('each line lists the model faces its own operations cut, counted in holes where they are drilled, and only its own operations', () => {
    const all = lines(1000, camTimeOf([stated()]));
    expect(line(all, 'Center Drilling').featureBreakdown).toEqual([
      { name: '6 holes', timeSec: 20, featureType: 'cam_operation', count: 6, faceIds: [7, 9, 11, 13, 20, 21] },
    ]);
    expect(line(all, 'Pecking').featureBreakdown).toEqual([{ name: '2 holes', timeSec: 40, featureType: 'cam_operation', count: 2, faceIds: [20, 21] }]);
    // Roughing is cut a level at a time and states no face: no row, and nothing made up.
    expect(line(all, 'Rough Milling').featureBreakdown ?? []).toHaveLength(0);
    expect(must(line(all, 'Rough Milling').camTime, 'its CAM time')).toMatchObject({ programs: ['model-setup-1.nc'], calculatorMin: null });
    expect(must(line(all, 'Drilling').camTime, 'its CAM time').operations.map((o) => [o.name, o.operation])).toEqual([['DRILL D6.8', 'Drilling']]);
    expect((line(all, 'Facing').calculationTrace ?? []).map((s) => s.fieldName)).toEqual([
      'model-setup-1.nc · FACE - FACE MILL D50', 'Program time outside any operation', 'Facing cycle time',
    ]);
  });

  it('milling the programs leave uncut is in the line of the operation it states, or a line of its own where nothing of that operation is cut', () => {
    const p = stated();
    resultOf(p).generated = { ...resultOf(p).generated, estimated: [
      { what: 'inside corners the D6 corner cutter cannot reach', minutes: 3, process: 'mill', basis: 'at its slowest reach step', operation: 'Corner Picking', face_ids: [30, 31] },
      { what: '12% of the material to remove', minutes: 2, process: 'mill', basis: 'roughed with a D10', operation: 'Rough Milling' },
    ] as unknown as NonNullable<NonNullable<StoredNcProgram['result']>['generated']>['estimated'] };
    const all = lines(1000, camTimeOf([p]));
    expect(line(all, 'Rough Milling').cycleTimeMin).toBeCloseTo(400 / 60 + 2, 9);
    // Nothing of the corner picking is cut: its estimate is a line of its own, after the operations that are cut and before the drilling.
    // No program cuts it, so it carries no CAM time: its steps are the estimate and its basis.
    const corners = line(all, 'Corner Picking');
    expect(corners.cycleTimeMin).toBeCloseTo(3, 9);
    expect(corners.camTime).toBeUndefined();
    expect((corners.calculationTrace ?? []).map((s) => s.fieldName)).toEqual(['inside corners the D6 corner cutter cannot reach', 'Corner Picking cycle time']);
    expect(corners.featureBreakdown).toEqual([
      { name: 'inside corners the D6 corner cutter cannot reach', timeSec: 180, featureType: 'cam_estimate', count: 1, faceIds: [30, 31] },
    ]);
    const machined = ['Facing', 'Rough Milling', 'General Mill Finishing', 'Corner Picking', 'Center Drilling', 'Drilling', 'Pecking', 'Tapping'];
    expect(all.map((l) => l.process).filter((name) => machined.includes(name))).toEqual(machined);
    // The part's machining time is the programs' and the estimates', none of it counted twice.
    expect(all.filter((l) => machined.includes(l.process)).reduce((s, l) => s + l.cycleTimeMin, 0)).toBeCloseTo(800 / 60 + 5, 9);
  });

  it('programs that state no operation (the shop\'s own) keep the one line named after the machine and its Drilling', () => {
    expect(cutLines(lines(1000, cam)).map((l) => l.process)).toEqual(['3 Axis Mill', 'Drilling', 'Tapping']);
  });

  it('says the side each generated setup is cut from, and none when a setup does not state its own', () => {
    const top = program('model-setup-1.nc', 600, [['ROUGH', 600]]);
    const side = program('model-setup-2.nc', 60, [['DRILL', 60]]);
    resultOf(top).generated = { axis: [0, 0, 1] };
    resultOf(side).generated = { axis: [0.5, 0, 0.866025] };
    expect(must(camTimeOf([top, side]), 'the CAM time').approaches).toEqual([
      { axis: [0, 0, 1], principal: true, program: 'model-setup-1.nc', name: null },
      { axis: [0.5, 0, 0.866025], principal: false, program: 'model-setup-2.nc', name: null },
    ]);
    resultOf(side).generated = {};
    expect(must(camTimeOf([top, side]), 'the CAM time').approaches).toEqual([]);
    expect(must(camTimeOf([program('shop.nc', 600, [['ROUGH', 600]])]), 'the shop CAM time').approaches).toEqual([]);
  });

  it('a side is one of the part\'s own by the frame its program is planned in, however the part lies in its model', () => {
    // A part modelled leaning: its top is along no axis of the model, and is its top all the same; an indexed side along an axis is not.
    const top = program('model-setup-1-top.nc', 600, [['ROUGH', 600]]);
    const indexed = program('model-setup-2-indexed.nc', 60, [['DRILL', 60]]);
    resultOf(top).generated = { axis: [0.6, 0, 0.8], frame: 'top', setup: 'SETUP 1 - TOP', setupIndex: 1 };
    resultOf(indexed).generated = { axis: [1, 0, 0], frame: 'indexed', setup: 'SETUP 2 - INDEXED', setupIndex: 2 };
    expect(must(camTimeOf([top, indexed]), 'the CAM time').approaches).toEqual([
      { axis: [0.6, 0, 0.8], principal: true, program: 'model-setup-1-top.nc', name: 'SETUP 1 - TOP' },
      { axis: [1, 0, 0], principal: false, program: 'model-setup-2-indexed.nc', name: 'SETUP 2 - INDEXED' },
    ]);
    // A drawing's faces, and the model planner's sides, are the part's own; a side turned between them is not.
    const frames = ['front', 'side -Y', 'side TURNED 45 DEG'].map((frame, i) => {
      const p = program(`drawing-setup-${String(i + 1)}.nc`, 60, [['DRILL', 60]]);
      resultOf(p).generated = { axis: [0, 1, 0], frame, setupIndex: i + 1 };
      return p;
    });
    expect(must(camTimeOf(frames), 'the CAM time').approaches.map((a) => a.principal)).toEqual([true, true, false]);
  });

  it('lists the programs, their operations and their sides in the order they are run: setup 10 after setup 9, not after setup 1', () => {
    const made = (n: number) => {
      const p = program(`model-setup-${String(n)}-side.nc`, 60, [[`ROUGH ${String(n)}`, 60]]);
      resultOf(p).generated = { axis: [0, 0, 1], frame: 'indexed', setupIndex: n };
      return p;
    };
    const cam = must(camTimeOf([made(10), made(2), made(1), made(9)]), 'the CAM time');
    expect(cam.programs).toEqual(['model-setup-1-side.nc', 'model-setup-2-side.nc', 'model-setup-9-side.nc', 'model-setup-10-side.nc']);
    expect(cam.operations.map((o) => o.name)).toEqual(['ROUGH 1', 'ROUGH 2', 'ROUGH 9', 'ROUGH 10']);
    expect(cam.approaches.map((a) => a.program)).toEqual(cam.programs);
  });

  it('what the programs leave uncut but the generation estimated is costed: milling in the mill\'s own line (user ask 2026-12-12), EDM at the EDM rate', () => {
    const p = program('model-setup-1.nc', 600, [['ROUGH', 600]]);
    resultOf(p).generated = {
      unreachedPct: 0.2, notGenerated: [],
      estimated: [
        { what: 'inside corners the D4 corner cutter cannot reach', minutes: 10.5, process: 'mill', basis: '5,096 mm of corner passes with the D4' },
        { what: '2 chamfers or rounds that no edge tool reaches', minutes: 1.5, process: 'mill', basis: 'their length' },
        { what: 'inside corners of R0.38, tighter than the smallest cutter', minutes: 3, process: 'edm', basis: 'sinker EDM' },
        { what: 'unusable', minutes: Number.NaN, process: 'mill', basis: '' },
        // Nothing left to make (programs kept before the generator stopped listing it): no line, not a line that cannot be costed.
        { what: 'inside corners of R1.50, tighter than the smallest cutter', minutes: 0, process: 'edm', basis: 'sinker EDM of the 0 mm3' },
      ],
    };
    const c = camTimeOf([p]);
    expect(must(c, 'the CAM time').estimated.map((e) => e.minutes)).toEqual([10.5, 1.5, 3]);
    const all = computeMillingCostSummary({ ...input(600, c), wireEdmRate: rate(1200, 'wire_edm') } as MachiningCostInput,
      '3_axis_mill' as MachineClassId).processLines;
    expect(all.some((l) => l.process === 'Not cut by the CAM programs')).toBe(false);
    // One line for the mill: the programs' 10 min and the 12 min estimated, each estimate a step of its trace. No second line of estimates.
    expect(all.some((l) => l.process === 'Not cut by the CAM programs, estimated')).toBe(false);
    const mill = line(all, '3 Axis Mill');
    expect(mill.cycleTimeMin).toBeCloseTo(10 + 12, 6);
    expect(mill.physicsGap).toBeUndefined();
    expect(mill.confidence).toBe('derived');
    const steps = (mill.calculationTrace ?? []).map((s) => `${s.fieldName}: ${String(s.value)}`);
    expect(steps).toEqual(expect.arrayContaining([
      'inside corners the D4 corner cutter cannot reach: 630', '2 chamfers or rounds that no edge tool reaches: 90', '3 Axis Mill cycle time: 1320',
    ]));
    // The programs' own time stays what CAM says, whatever is estimated beside it.
    const alone = computeMillingCostSummary(input(600, camTimeOf([program('model-setup-1.nc', 600, [['ROUGH', 600]])])), '3_axis_mill' as MachineClassId).processLines;
    expect(line(alone, '3 Axis Mill').cycleTimeMin).toBeCloseTo(10, 6);
    expect(mill.totalCost - line(alone, '3 Axis Mill').totalCost).toBeCloseTo((12 / 60) * 600, 2);
    const edm = line(all, 'EDM Electrode Burn, estimated');
    expect(edm.totalCost).toBeCloseTo((3 / 60) * 1200, 2);
    // With no EDM rate for the location, the EDM work is a named gap, not costed at the mill's rate.
    const noEdm = computeMillingCostSummary(input(600, c), '3_axis_mill' as MachineClassId).processLines;
    const gap = line(noEdm, 'EDM Electrode Burn, estimated');
    expect(gap.totalCost).toBe(0);
    expect(JSON.stringify(gap.physicsGap)).toContain('no EDM machine rate');
    // Uploaded programs carry no estimates.
    expect(must(camTimeOf([program('shop.nc', 600, [['ROUGH', 600]])]), 'the shop CAM time').estimated).toEqual([]);
  });

  it('inside corners open at both ends are a wire EDM cut, timed on the wire machine\'s own table (cam-gen-16), not a sinker estimate', () => {
    const p = program('model-setup-1.nc', 600, [['ROUGH', 600]]);
    // As the CAD engine writes them (cam/generate.py `estimated`): snake case, the faces and the wire's cut beside the estimate.
    const asWritten = (list: unknown): never => list as never;
    resultOf(p).generated = {
      unreachedPct: 0, notGenerated: [],
      estimated: asWritten([
        {
          what: 'inside corners of R0.50, tighter than the smallest cutter (4 corners, 40 mm long), open at both ends', minutes: 2.3, process: 'edm',
          basis: 'wire EDM: the wire, threaded through 1 opening, cuts each corner', face_ids: [7, 9, 11, 13],
          wire: { cuts: [{ path_mm: 2.79, thickness_mm: 10, count: 4 }], starts: 1 },
        },
        { what: 'inside corners of R0.38, tighter than the smallest cutter', minutes: 3, process: 'edm', basis: 'sinker EDM' },
      ]),
    };
    const c = camTimeOf([p]);
    expect(must(c, 'the CAM time').estimated[0]?.wire).toEqual({ cuts: [{ pathMm: 2.79, thicknessMm: 10, count: 4 }], starts: 1 });
    const tech = { source: 'made up', material: 'steel', wire: 'brass', areaRate: [[10, 150], [50, 130]] as [number, number][], skimFeedRatio: [0.5], threadingS: 20 };
    const wireRate = { ...rate(1200, 'wire_edm'), wireEdmTech: tech };
    const lines = computeMillingCostSummary({ ...input(600, c), wireEdmRate: wireRate }, '3_axis_mill' as MachineClassId).processLines;
    // At 10 mm the wire cuts 150 mm2/min: 15 mm/min along the path. Each corner: 2.79 / 15 min rough, 2.79 / 7.5 min skim; four of
    // them, and the wire threaded once.
    const seconds = 4 * (2.79 / 15 + 2.79 / 7.5) * 60 + 20;
    const wire = line(lines, 'Wire EDM, inside corners');
    expect(wire.cycleTimeMin).toBeCloseTo(seconds / 60, 6);
    expect(wire.totalCost).toBeCloseTo((seconds / 3600) * 1200, 2);
    expect(wire.physicsGap).toBeUndefined();
    expect((wire.calculationTrace ?? []).map((s) => s.fieldName)).toEqual(expect.arrayContaining(['4 corners through 10 mm: cut path', 'Wire threading', 'Wire EDM, inside corners cycle time']));
    // The corner a wire cannot pass stays the sinker estimate, alone on its line.
    expect(line(lines, 'EDM Electrode Burn, estimated').cycleTimeMin).toBeCloseTo(3, 6);
    // A wire machine with no table of its own: the corners keep the generation's estimate, on the one estimated line.
    const noTable = computeMillingCostSummary({ ...input(600, c), wireEdmRate: rate(1200, 'wire_edm') }, '3_axis_mill' as MachineClassId).processLines;
    expect(noTable.some((l) => l.process === 'Wire EDM, inside corners')).toBe(false);
    expect(line(noTable, 'EDM Electrode Burn, estimated').cycleTimeMin).toBeCloseTo(2.3 + 3, 6);
    // Two openings: one more threading of the wire.
    resultOf(p).generated = { unreachedPct: 0, notGenerated: [], estimated: asWritten([{ what: 'corners', minutes: 4, process: 'edm', basis: 'wire EDM', wire: { cuts: [{ path_mm: 2.79, thickness_mm: 10, count: 8 }], starts: 2 } }]) };
    const two = computeMillingCostSummary({ ...input(600, camTimeOf([p])), wireEdmRate: wireRate }, '3_axis_mill' as MachineClassId).processLines;
    expect(line(two, 'Wire EDM, inside corners').cycleTimeMin).toBeCloseTo((8 * (2.79 / 15 + 2.79 / 7.5) * 60 + 2 * 20) / 60, 6);
  });
});

describe('a CAM-timed line\'s tool wear is its programs\' own tools\', each for the time it is at feed', () => {
  const CALCS = specAsCalculators();
  const HOLES = [{ diameter_mm: 6.8, count: 4, depth_mm: 20 }];
  const rate: MHRRateInput = { rate: 1000, source: 'mhr_database', machineClass: '3_axis_mill', machineName: 'Mill', commodityCode: null, maxSpindleRpm: 10000, rapidTraverseMmPerMin: 30000 };
  const input = (cam: CamTime | null): MachiningCostInput => ({
    volume: 40_000, surfaceArea: 8000, maxLength: 100, maxWidth: 50, maxHeight: 20, holeCount: 4, holeGroups: HOLES, pocketCount: 0,
    materialGrade: 'Aluminum, ANSI 6061', materialCostPerKg: 5, materialDensityKgM3: 2700, materialSource: 'db', threads: [],
    tightestToleranceMm: null, gdtFeatureCount: 0, batchSize: 10, family: 'milled', finishedWeightKg: 0.1,
    mhrRate: rate, tappingRate: rate, deburrRate: rate, inspectionRate: rate, surfaceTreatment: null,
    machiningCalculators: CALCS, featureOps: [], rapidTransferDistanceFactor: 0.5, cam,
    workbook: workbookFixture({ tooling: realMachiningTooling('aluminum') }),
  }) as unknown as MachiningCostInput;
  /** A generated setup as it is kept: each operation's tool number and seconds at feed, and the generation's tool list. */
  const generated = (tools: boolean): StoredNcProgram => ({
    file_name: 'model-setup-1.nc', kind: 'mill', machine: { name: 'Test VMC' },
    result: {
      total_s: 400, complete: true,
      operations: [
        { label: 'ROUGH Z-LEVEL - END MILL D10', tool: '1', total_s: 300, cutting_s: 240 },
        { label: 'SPOT DRILL', tool: '2', total_s: 20, cutting_s: 6, holes: 4 },
        { label: 'DRILL D6.8', tool: '3', total_s: 60, cutting_s: 30, holes: 4 },
      ],
      generated: {
        version: 'cam-gen-14',
        ...(tools ? { tools: [
          { number: 1, kind: 'end', label: 'END MILL D10', diameter_mm: 10, teeth: 4 },
          { number: 2, kind: 'spot', label: 'SPOT DRILL D10', diameter_mm: 10, teeth: 2 },
          { number: 3, kind: 'drill', label: 'DRILL D6.8', diameter_mm: 6.8, teeth: 2 },
        ] } : {}),
      },
    },
  });
  const lineOf = (cam: CamTime | null, process: string): ProcessLineCost =>
    must(computeMillingCostSummary(input(cam), '3_axis_mill' as MachineClassId).processLines.find((l) => l.process === process), `the ${process} line`);

  it('each operation carries its seconds at feed and the tool its generation lists under its number', () => {
    const cam = must(camTimeOf([generated(true)]), 'the CAM time');
    expect(cam.operations.map((o) => [o.name, o.cutSec, o.tool?.kind, o.tool?.diameterMm])).toEqual([
      ['ROUGH Z-LEVEL - END MILL D10', 240, 'end', 10], ['SPOT DRILL', 6, 'spot', 10], ['DRILL D6.8', 30, 'drill', 6.8],
    ]);
  });

  it('the drilling line wears the programs\' spot drill and carbide drill for their seconds at feed, not the calculators\' twist drill', () => {
    const drill = lineOf(camTimeOf([generated(true)]), 'Drilling');
    const tools = drill.tools ?? [];
    expect(tools.map((t) => [t.label, t.toolSeries, t.minutesInCut])).toEqual([
      ['SPOT DRILL D10', 'Center Drill, High Speed Steel', 0.1], ['DRILL D6.8', 'Virtual Drill, Carbide', 0.5],
    ]);
    // the carbide drill: 15 minutes a life at the reference's 2.32 USD for a small solid one (tblDrilling)
    expect(tools[1]).toMatchObject({ toolLifeMin: 15, toolLifeCostUsd: 2.32 });
    expect(tools[1].wearCostUsd).toBeCloseTo(0.5 / 15 * 2.32, 10);
    expect(drill.otherCostPerPartUsd).toBeCloseTo(tools.reduce((t, u) => t + u.wearCostUsd + u.changeCostUsd, 0), 10);
    expect(drill.otherCostDetail).toContain('the CAM programs\' own tools');
    expect(drill.otherCostDetail).not.toContain('scaled');
    // the milling line: the programs' end mill, for its four minutes at feed
    const mill = lineOf(camTimeOf([generated(true)]), '3 Axis Mill');
    expect((mill.tools ?? []).map((t) => [t.label, t.minutesInCut])).toEqual([['END MILL D10', 4]]);
  });

  it('with the catalog operations stated, each line wears its own operations\' tools: the end mill roughing, the spot drill spotting, the drill drilling', () => {
    const p = generated(true);
    resultOf(p).generated = { ...resultOf(p).generated, operations: [
      { operation: 'Rough Milling', faces: [] }, { operation: 'Center Drilling', faces: [3, 4] }, { operation: 'Drilling', faces: [3, 4] },
    ] };
    const cam = camTimeOf([p]);
    expect((lineOf(cam, 'Rough Milling').tools ?? []).map((t) => [t.label, t.minutesInCut])).toEqual([['END MILL D10', 4]]);
    expect((lineOf(cam, 'Center Drilling').tools ?? []).map((t) => [t.label, t.minutesInCut])).toEqual([['SPOT DRILL D10', 0.1]]);
    const drill = lineOf(cam, 'Drilling');
    expect((drill.tools ?? []).map((t) => [t.label, t.minutesInCut])).toEqual([['DRILL D6.8', 0.5]]);
    expect(drill.otherCostDetail).toContain('the CAM programs\' own tools');
    // The wear of the three lines together is what the milling line and its Drilling wore before the operations were stated.
    const before = camTimeOf([generated(true)]);
    const wear = (c: CamTime | null, names: string[]) => names.reduce((s, n) => s + (lineOf(c, n).otherCostPerPartUsd ?? 0), 0);
    expect(wear(cam, ['Rough Milling', 'Center Drilling', 'Drilling'])).toBeCloseTo(wear(before, ['3 Axis Mill', 'Drilling']), 10);
  });

  it('the drilling line the programs time still lists the holes it drills', () => {
    const holes = [{ ...HOLES[0], occurrences: [0, 1, 2, 3].map((occurrenceIndex) => ({ featureId: 'SimpleHole-through_c4', occurrenceIndex })) }];
    const drill = computeMillingCostSummary({ ...input(camTimeOf([generated(true)])), holeGroups: holes }, '3_axis_mill' as MachineClassId)
      .processLines.find((l) => l.process === 'Drilling');
    expect(drill?.camTime?.source).toBe('generated');
    expect(drill?.featureBreakdown).toMatchObject([{ featureType: 'drill', count: 4, featureIds: ['SimpleHole-through_c4'], occurrenceRefs: holes[0].occurrences }]);
  });

  it('programs that name no tools (the shop\'s own) keep the calculators\' tools, scaled to the programs\' time', () => {
    const drill = lineOf(camTimeOf([generated(false)]), 'Drilling');
    expect((drill.tools ?? []).map((t) => t.toolSeries)).toEqual(['Virtual Twist Drill, High Speed Steel']);
    expect(drill.otherCostDetail).toContain('scaled to the CAM program\'s time');
  });

  it('on another mill the tools wear for the time that mill has them at feed', () => {
    const row = generated(true);
    resultOf(row).byMachine = { m2: {
      fingerprint: 'f', machineName: 'Second Mill', total_s: 500, complete: true, spindleHeld: true,
      operations: [
        { label: 'ROUGH Z-LEVEL - END MILL D10', tool: '1', total_s: 380, cutting_s: 300 },
        { label: 'SPOT DRILL', tool: '2', total_s: 20, cutting_s: 6, holes: 4 },
        { label: 'DRILL D6.8', tool: '3', total_s: 80, cutting_s: 45, holes: 4 },
      ],
    } };
    const drill = lineOf(camTimeOn([row], 'm2'), 'Drilling');
    expect((drill.tools ?? []).map((t) => [t.label, t.minutesInCut])).toEqual([['SPOT DRILL D10', 0.1], ['DRILL D6.8', 0.75]]);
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

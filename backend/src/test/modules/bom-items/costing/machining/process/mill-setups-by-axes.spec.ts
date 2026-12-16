// A milled route's setups are the clampings its machine's own axes need for the sides of the part it is given (setup-axis-rule.ts
// clampingsOnMill), not a figure per machine class: a 3 axis mill clamps once per side, a 4 axis mill once for all the sides square to
// its rotary axis, a 5 axis mill once or twice. The same count times the part's loading and turning over (Part Setup), so a machine
// with more axes is quoted the handling it saves.
import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import {
  computeMillingCostSummary,
  type MachineClassId,
  type MachiningCostInput,
} from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { realCapabilityRules } from '../real-reference-tables';
import { workbookFixture } from '../workbook-fixture';

import type { CamTime } from '../../../../../../modules/bom-items/costing/cam/cam-time';
import type { MHRRateInput } from '../../../../../../modules/bom-items/costing/shared/core/cost-engine';

const mc = (s: string) => s as MachineClassId;
const rate = (machineClass: string, over: Partial<MHRRateInput> = {}): MHRRateInput =>
  ({ rate: 900, source: 'mhr_database', machineClass, machineName: `Test ${machineClass}`, commodityCode: null, setupTimeHr: 0.5, maxSpindleRpm: 8000, ...over });
const side = (x: number, y: number, z: number, principal = true) => ({ axis: [x, y, z] as [number, number, number], principal });
const TOP = side(0, 0, 1), BOTTOM = side(0, 0, -1), FRONT = side(0, -1, 0), BACK = side(0, 1, 0), LEFT = side(-1, 0, 0), RIGHT = side(1, 0, 0);
const SIX = [TOP, BOTTOM, FRONT, BACK, LEFT, RIGHT];
// componentLoadTime, the row for a part handled by hand (memory/Machining/lookup), and the machining centre's own clamping times.
const PART_SETUP = {
  loadTable: [{ equipment: 'None', weight_kg: 5, part_max_dimension_mm: 915, load_time_s: 10, unload_time_s: 10, reorientation_time_s: 10 }],
  adjustmentFactor: 1, repetitions: 1, clampingSec: 2, unclampingSec: 2, blowDownSec: 10,
};

// The part's generated CAM programs, 10 min of milling, each setup stating the side it is cut from (cam-time.ts CamTime.approaches).
const camOf = (approaches: ReturnType<typeof side>[]): CamTime => ({
  source: 'generated', programs: approaches.map((_, i) => `model-setup-${i + 1}.nc`), machineName: 'Test mill', millMin: 10, drillMin: 0, tapMin: 0,
  operations: [], unreachedPct: 0, notes: [], notGenerated: [], estimated: [], skipped: [],
  approaches: approaches.map((a, i) => ({ ...a, program: `model-setup-${i + 1}.nc`, name: null })),
});

function quote(
  machineClass: string, sides: ReturnType<typeof side>[] | null, setups: number | null = sides?.length ?? null, cam: CamTime | null = null,
  machine: Partial<MHRRateInput> = {},
) {
  const input: MachiningCostInput = {
    volume: 30_000, surfaceArea: 9_400, maxLength: 50, maxWidth: 40, maxHeight: 20,
    holeCount: 0, holeGroups: [], pocketCount: 0, materialGrade: 'Aluminum, ANSI 6061', materialCostPerKg: 5.875, materialDensityKgM3: 2700,
    materialSource: 'db', threads: [], tightestToleranceMm: null, gdtFeatureCount: 0, batchSize: 100, family: 'milled', finishedWeightKg: 0.081,
    mhrRate: rate(machineClass, machine),
    tappingRate: rate('tapping', { hostMachineClass: machineClass }),
    deburrRate: rate('deburring', { rate: 0, source: 'no_db_rate', machineName: null }),
    inspectionRate: rate('cmm', { rate: 0, source: 'no_db_rate', machineName: null }),
    surfaceTreatment: null, location: 'India', machiningCalculators: specAsCalculators(), millingRemovalRateMm3PerMin: 60_000,
    capabilityRules: realCapabilityRules(), workbook: workbookFixture(),
    partSetup: { ...PART_SETUP, setups, ...(sides ? { approaches: sides, angleToleranceDeg: 0 } : {}) },
    blankResult: { form: 'billet', sizeLabel: '50 x 40 x 20 billet', billetVolMm3: 40_000, utilizationPct: null },
    cam,
  };
  const cost = computeMillingCostSummary(input, mc(machineClass));
  const partSetup = cost.processLines.find((l) => l.process === 'Part Setup');
  const setupsSeed = partSetup?.calculationTrace?.find((s) => s.fieldName === 'Setups');
  return { cost, partSetup, setupsSeed };
}

describe('the setups of a milled route are the clampings its machine needs', () => {
  it('a part cut from six sides: 6 on a 3 axis mill, 3 on a 4 axis mill, 2 on a 5 axis mill', () => {
    expect(['3_axis_mill', '4_axis_mill', '5_axis_mill'].map((cls) => quote(cls, SIX).cost.setupCount)).toEqual([6, 3, 2]);
  });

  it('a part cut from the top and four sides: 5, 2 and 1', () => {
    expect(['3_axis_mill', '4_axis_mill', '5_axis_mill'].map((cls) => quote(cls, [TOP, FRONT, BACK, LEFT, RIGHT]).cost.setupCount)).toEqual([5, 2, 1]);
  });

  it('a part cut from one side is one setup on every mill', () => {
    expect(['3_axis_mill', '4_axis_mill', '5_axis_mill'].map((cls) => quote(cls, [TOP]).cost.setupCount)).toEqual([1, 1, 1]);
  });

  it('the part\'s loading and turning over is timed for those clampings, so more axes are less handling', () => {
    const minutesOn = (cls: string) => quote(cls, SIX).partSetup?.cycleTimeMin ?? 0;
    const [three, four, five] = [minutesOn('3_axis_mill'), minutesOn('4_axis_mill'), minutesOn('5_axis_mill')];
    expect(three).toBeGreaterThan(four);
    expect(four).toBeGreaterThan(five);
    expect(five).toBeGreaterThan(0);
  });

  it('the Part Setup line says the clampings and why, and opens how they were counted', () => {
    const { setupsSeed } = quote('4_axis_mill', SIX);
    expect(setupsSeed).toMatchObject({
      value: 3,
      source: "CAD and the machine's axes: 6 sides to cut: 4 square to the rotary axis of a 4 axis mill share one clamping, the other 2 are a clamping each",
    });
    expect(setupsSeed?.ref).toMatchObject({ kind: 'calculation', steps: [{ fieldName: 'Sides to cut', value: 6 }, { fieldName: 'Setups', value: 3 }] });
  });

  it('the sides the part\'s CAM setups cut from are counted before its features\' tool axes, and where none were read', () => {
    // A part with no tool axes on its analysis (one costed from its drawing), planned from the top, the bottom and its left side.
    const planned = camOf([TOP, BOTTOM, LEFT]);
    expect(['3_axis_mill', '4_axis_mill', '5_axis_mill'].map((cls) => quote(cls, null, null, planned).cost.setupCount)).toEqual([3, 1, 1]);
    const { setupsSeed } = quote('3_axis_mill', null, null, planned);
    expect(setupsSeed).toMatchObject({ value: 3, source: 'CAM programs and the machine\'s axes: 3 sides to cut, each a clamping of its own on a 3 axis mill' });
    // The programs' sides stand where the features' tool axes say fewer (the stock's own faces are planned too).
    expect(quote('3_axis_mill', [TOP], 1, planned).cost.setupCount).toBe(3);
    // Programs that state no side (kept before it was recorded, or the shop's own): the features' tool axes, as before.
    expect(quote('3_axis_mill', [TOP, FRONT], 2, camOf([])).cost.setupCount).toBe(2);
  });

  it('a 3 axis mill given the sides is timed exactly as it was by their count', () => {
    const [bySides, byCount] = [quote('3_axis_mill', [TOP, BOTTOM, FRONT]), quote('3_axis_mill', null, 3)];
    expect(bySides.partSetup?.cycleTimeMin).toBe(byCount.partSetup?.cycleTimeMin);
    expect(bySides.cost.setupCount).toBe(3);
  });

  it('with the part\'s sides not read, the class\'s own figure stands and the handling is timed for the count given', () => {
    expect(['3_axis_mill', '4_axis_mill', '5_axis_mill'].map((cls) => quote(cls, null, null).cost.setupCount)).toEqual([3, 2, 1]);
    expect(quote('4_axis_mill', null, 2).setupsSeed).toMatchObject({ value: 2, source: 'CAD: setups the feature tool axes need' });
    expect(quote('4_axis_mill', null, null).setupsSeed).toMatchObject({ value: 1 });
  });
});

// A 5 axis mill's setups follow its own tilt (mhr_records.specs.max_tilt_angle_deg), and the route says which programs each setup runs.
describe('a 5 axis mill\'s setups are planned from its own tilt, each with the programs run in it', () => {
  const LEANS_30 = side(0, 0.5, 0.866025, false), LEANS_150 = side(0, 0.5, -0.866025, false);
  // Planned from the six sides, a side leaning 150 degrees from the top (30 from the bottom) and one leaning 30 degrees.
  const planned = camOf([...SIX, LEANS_150, LEANS_30]);
  const on = (maxTiltDeg: number | null) => quote('5_axis_mill', null, null, planned, { maxTiltDeg });

  it('a mill that tilts 120 degrees: two setups, the second the bottom and the side that leans towards it', () => {
    const { cost, setupsSeed } = on(120);
    expect(cost.setupCount).toBe(2);
    expect(cost.setupPlan).toEqual({
      from: 'cam',
      setups: [
        { sides: 6, oblique: false, programs: ['model-setup-1.nc', 'model-setup-3.nc', 'model-setup-4.nc', 'model-setup-5.nc', 'model-setup-6.nc', 'model-setup-8.nc'] },
        { sides: 2, oblique: false, programs: ['model-setup-2.nc', 'model-setup-7.nc'] },
      ],
      basis: '8 sides to cut on a 5 axis mill that tilts its tool 120 degrees from the table: 6 are reached in one clamping and 2 after the part is turned over',
      assumed: null,
      maxTiltDeg: 120,
    });
    expect(setupsSeed).toMatchObject({ value: 2, source: `CAM programs and the machine's axes: ${cost.setupPlan!.basis}` });
  });

  it('a mill that tilts only 40 degrees is clamped on every side it must face: eight directions are six setups, not two and not eight', () => {
    const { cost, partSetup } = on(40);
    expect(cost.setupPlan?.setups.map((s) => s.sides)).toEqual([2, 2, 1, 1, 1, 1]);
    expect(cost.setupCount).toBe(6);
    // More clampings are more handling: the Part Setup line is timed for them.
    expect(partSetup?.cycleTimeMin ?? 0).toBeGreaterThan(on(120).partSetup?.cycleTimeMin ?? 0);
  });

  it('a record that states no tilt is planned at 90 degrees, and the Part Setup line says that it was taken', () => {
    const { cost, setupsSeed } = on(null);
    expect(cost.setupCount).toBe(2);
    expect(cost.setupPlan?.assumed).toMatch(/states no tilt limit: 90 degrees is taken/);
    expect(String(setupsSeed?.source)).toContain('(the machine record states no tilt limit: 90 degrees is taken');
  });

  it('sides read from the features\' tool axes are planned the same way, with no programs to name', () => {
    const { cost } = quote('5_axis_mill', [...SIX, LEANS_150, LEANS_30], null, null, { maxTiltDeg: 120 });
    expect(cost.setupPlan).toMatchObject({ from: 'features', setups: [{ sides: 6, programs: [] }, { sides: 2, programs: [] }] });
  });

  it('a mill the rule does not rank, and a part whose sides were not read, state no plan', () => {
    expect(quote('5_axis_mill', null, null).cost.setupPlan).toBeUndefined();
  });
});


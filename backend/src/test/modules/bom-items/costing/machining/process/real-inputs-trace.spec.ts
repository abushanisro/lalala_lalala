import {
  computeDrillCycle,
  computeTurningCostSummary,
  type MachiningCostInput,
  type MachineClassId,
} from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';

const CALCS = specAsCalculators();
import { resolvePartoffParams } from '../../../../../../modules/bom-items/costing/machining/lookup/partoff-table';
import type { MHRRateInput } from '../../../../../../modules/bom-items/costing/shared/core/cost-engine';
import { findRouteDataGaps } from '../../../../../../modules/bom-items/costing/shared/core/engine-kernel';
import { stockReference } from '../../../../../../modules/bom-items/costing/stock/stock-reference';
import { stockBlankResult } from '../../../../../../modules/bom-items/costing/stock-machining/stock-machining-cost-summary';
import { chooseStockMachining } from '../../../../../../modules/bom-items/costing/stock-machining/stock-machining-cost.service';
import { realHobbingReference, realPartoffTable } from '../real-reference-tables';
import { realStockMachiningReference } from '../../stock/stock-test-data';
import { workbookFixture } from '../workbook-fixture';

const mc = (s: string) => s as MachineClassId;
const rate = (r: number, extra: Partial<MHRRateInput> = {}): MHRRateInput =>
  ({
    rate: r,
    source: 'mhr_database',
    machineClass: 'x',
    machineName: 'M',
    commodityCode: null,
    ...extra,
  }) as MHRRateInput;

const MILL_10K = {
  'Max Spindle Speed': { value: 10000, source: 'Machine: test spindle_speed_rpm' },
};
describe("computeDrillCycle — the workbook's drilling data, gaps instead of guesses", () => {
  it('without a CAD depth the hole is not priced and the missing input is named', () => {
    const c = computeDrillCycle(
      4,
      'AL6061-T6',
      undefined,
      workbookFixture(),
      CALCS,
      1,
      undefined,
      MILL_10K,
    );
    expect(c.sec).toBeNull();
    expect(c.missing).toContain('Drilling: Hole Depth');
  });

  it("without the workbook's tables the hole is not priced", () => {
    const c = computeDrillCycle(
      4,
      'AL6061-T6',
      3.029,
      null,
      CALCS,
      1,
      undefined,
      MILL_10K,
    );
    expect(c.sec).toBeNull();
    expect(c.missing.join(' ')).toContain(
      'tblDrillReamData (machining_reference_data) could not be read',
    );
  });

  it('without a machine there is no spindle limit: planned, not timed', () => {
    const c = computeDrillCycle(4, 'AL6061-T6', 3.029, workbookFixture(), CALCS);
    expect(c.sec).toBeNull();
    expect(c.missing.join(' ')).toContain('Max Spindle Speed');
    expect(c.plan?.operation).toBe('Drilling');
  });

  it('times the hole from its CAD depth + 10 mm, whole seconds, and every trace input names its source', () => {
    const c = computeDrillCycle(
      4,
      'AL6061-T6',
      3.029,
      workbookFixture(),
      CALCS,
      1,
      undefined,
      MILL_10K,
    );
    expect(c.sec).toBe(1);
    const step = (name: string) => c.trace.find((s) => s.fieldName === name);
    expect(step('Feed')).toMatchObject({
      value: 0.13,
      source: expect.stringContaining(
        'tblDrillReamData: ALUMINUM ALLOY CAST AND WROUGHT, Hole Diameter 4 in 4-6',
      ),
    });
    expect(step('Cutting Speed')).toMatchObject({ value: 85.5 });
    expect(step('Spindle Speed')).toMatchObject({ value: 6803.87 });
    expect(c.calculatorId).toBe('Machining - Drilling');
    expect(step('Tool Cost per Part')).toBeUndefined();
  });
});

describe('part-off insert selection (tblVirtualPartoffInsertCutData)', () => {
  const rows = realPartoffTable();

  it('picks the narrowest insert whose reach covers the cut', () => {
    const p = resolvePartoffParams(rows, 10, 'aluminum')!;
    const sameMaterial = rows.filter(
      (r) => r.MaterialCutCodeName === p.materialCutCode && r.Hardness === p.hardnessHb,
    );
    const reaching = sameMaterial.filter((r) => r.DepthMaxMm >= 10);
    expect(p.insertWidthMm).toBe(Math.min(...reaching.map((r) => r.LengthMm)));
    expect(p.depthMaxMm).toBeGreaterThanOrEqual(10);
  });

  it('has no parameters for a cut deeper than any real insert reaches', () => {
    const deepest = Math.max(...rows.map((r) => r.DepthMaxMm));
    expect(resolvePartoffParams(rows, deepest + 1, 'aluminum')).toBeNull();
  });
});

describe('turned part costed from CAD geometry (a Ø17.6 × 3.0 mm gear blank)', () => {
  const input = (overrides: Partial<MachiningCostInput> = {}): MachiningCostInput => ({
    volume: 552.64,
    surfaceArea: 704.7,
    maxLength: 17.6,
    maxWidth: 17.6,
    maxHeight: 3,
    holeCount: 1,
    holeGroups: [{ diameter_mm: 4, count: 1, depth_mm: 3.029 }],
    pocketCount: 0,
    materialGrade: 'Aluminum, ANSI 6061',
    materialCostPerKg: 5.875,
    materialDensityKgM3: 2700,
    materialSource: 'db',
    threads: [],
    tightestToleranceMm: null,
    gdtFeatureCount: 0,
    batchSize: 250,
    family: 'turned',
    finishedWeightKg: 0.0015,
    mhrRate: rate(2841.505, {
      machineClass: '2_axis_bar_feed_lathe_with_sub_spindle',
      setupTimeHr: 0.25,
      maxSpindleRpm: 4000,
    }),
    tappingRate: rate(900, { machineClass: 'tapping' }),
    deburrRate: rate(300, { machineClass: 'manual_deburr' }),
    inspectionRate: rate(450, { machineClass: 'machining_inspection' }),
    surfaceTreatment: null,
    machiningCalculators: CALCS,
    turnedGeometry: {
      diameterMm: 17.6,
      lengthMm: 3,
      diameterSource: 'CAD: largest turned outer diameter (Ring feature)',
      lengthSource: 'CAD: bounding-box extent along the turning axis',
    },
    blankResult: {
      form: 'round_bar',
      sizeLabel: 'Ø20 round bar',
      billetVolMm3: Math.PI * 10 ** 2 * 8,
      utilizationPct: 50,
      barDiameterMm: 20,
      endAllowanceMm: 0.5,
    },
    workbook: workbookFixture(),
    partoffTable: realPartoffTable(),
    ...overrides,
  });

  const result = computeTurningCostSummary(
    input(),
    mc('2_axis_bar_feed_lathe_with_sub_spindle'),
  );
  const line = (name: string) => result.processLines.find((l) => l.process === name)!;

  it('turns over the CAD axial length (3.0 mm), not the bounding-box long side (17.6 mm)', () => {
    const trace = line('Finish Turning').calculationTrace!;
    expect(trace.find((s) => s.fieldName === 'Turned Length')).toMatchObject({
      value: 3,
      source: expect.stringContaining('turning axis'),
    });
    expect(line('Finish Turning').calculatorId).toBe('Machining - Finish Turning');
  });

  it('the Ø20 bar leaves 0.7 mm above the finish cut: one whole rough pass, rounded up to whole seconds', () => {
    const rough = line('Rough Turning');
    expect(
      rough.calculationTrace!.find((s) => s.fieldName === 'Finish Start Diameter'),
    ).toMatchObject({ value: 18.6, unit: 'mm' });
    expect(
      rough.calculationTrace!.find((s) => s.fieldName === 'Rough Passes'),
    ).toMatchObject({ value: 1 });
    expect(
      rough.calculationTrace!.find((s) => s.fieldName === 'Spindle Speed'),
    ).toMatchObject({ value: 3151.27 });
    expect(rough.cycleTimeMin * 60).toBeCloseTo(2, 2);
    expect(
      findRouteDataGaps(result.processLines).filter((g) => g.process.includes('Turning')),
    ).toEqual([]);
  });

  it('a bar that leaves no more than the finish cut is not roughed: no Rough Turning line, and that is not a data gap', () => {
    const snug = computeTurningCostSummary(
      input({
        blankResult: {
          form: 'round_bar',
          sizeLabel: 'Ø18.6 round bar',
          billetVolMm3: Math.PI * 9.3 ** 2 * 8,
          utilizationPct: 55,
          barDiameterMm: 18.6,
          endAllowanceMm: 0.5,
        },
      }),
      mc('2_axis_bar_feed_lathe_with_sub_spindle'),
    );
    expect(snug.processLines.find((l) => l.process === 'Rough Turning')).toBeUndefined();
    const finish = snug.processLines.find((l) => l.process === 'Finish Turning')!;
    expect(
      finish.calculationTrace!.find((s) => s.fieldName === 'Finish Start Diameter'),
    ).toMatchObject({ value: 18.6 });
    expect(finish.cycleTimeMin * 60).toBeCloseTo(3, 2);
    expect(
      findRouteDataGaps(snug.processLines).filter((g) => g.process.includes('Turning')),
    ).toEqual([]);
  });

  it('a larger bar is rough turned from its own diameter, by the database calculator', () => {
    const larger = computeTurningCostSummary(
      input({
        blankResult: {
          form: 'round_bar',
          sizeLabel: 'Ø25 round bar',
          billetVolMm3: Math.PI * 12.5 ** 2 * 8,
          utilizationPct: 30,
          barDiameterMm: 25,
          endAllowanceMm: 0.5,
        },
      }),
      mc('2_axis_bar_feed_lathe_with_sub_spindle'),
    );
    const rough = larger.processLines.find((l) => l.process === 'Rough Turning')!;
    expect(
      rough.calculationTrace!.find((s) => s.fieldName === 'Bar Diameter'),
    ).toMatchObject({ value: 25, source: expect.stringContaining('Ø25 round bar') });
    expect(
      rough.calculationTrace!.find((s) => s.fieldName === 'Rough Passes'),
    ).toMatchObject({ value: 2 });
    expect(
      rough.calculationTrace!.find((s) => s.fieldName === 'Spindle Speed'),
    ).toMatchObject({ value: 2521.01, unit: 'rpm' });
    expect(rough.cycleTimeMin * 60).toBeCloseTo(3, 2);
    expect(rough.calculatorId).toBe('Machining - Rough Turning');
  });

  it('drills the Ø4 hole to its real 3.029 mm CAD depth', () => {
    const drilling = line('Drilling');
    expect(drilling.confidence).toBe('derived');
    expect(
      drilling.calculationTrace!.find((s) => s.fieldName === 'Hole Depth'),
    ).toMatchObject({ value: 3.029, source: 'CAD: hole depth' });
    expect(drilling.cycleTimeMin * 60).toBeCloseTo(
      computeDrillCycle(
        4,
        'Aluminum, ANSI 6061',
        3.029,
        workbookFixture(),
        CALCS,
        1,
        undefined,
        { 'Max Spindle Speed': { value: 4000, source: 'test' } },
      ).sec!,
      1,
    );
  });

  it('parts off through the bar radius with a real insert', () => {
    const parting = line('Parting');
    expect(parting.confidence).toBe('derived');
    expect(
      parting.calculationTrace!.find((s) => s.fieldName === 'Cut Depth'),
    ).toMatchObject({ value: 10 });
    expect(parting.cycleTimeMin).toBeGreaterThan(0);
  });

  it("the setup folded into the lathe's first cut (End Facing, the facing) names the machine record it came from", () => {
    const trace = line('End Facing').calculationTrace!;
    expect(trace.find((s) => s.fieldName === 'Setup time')).toMatchObject({
      value: 15,
      source: expect.stringContaining('setup_time_hr'),
    });
    expect(
      result.processLines
        .filter((l) => l.setupTimeSource === 'machine')
        .map((l) => l.process),
    ).toEqual(['End Facing']);
  });

  it('a part analysed before edge measurement shows the deburring gap, not an estimate', () => {
    const deburr = line('Deburring');
    expect(deburr.cycleTimeMin).toBe(0);
    expect(deburr.physicsGap).toMatchObject({
      reason: expect.stringContaining('CAD sharp-edge length'),
    });
  });
});

describe('gear teeth recognised by CAD (AxiGroove) are hobbed from tblHobbing / tblAnsiHobbing', () => {
  const HOBBING = realHobbingReference();
  const turned = (overrides: Record<string, unknown>) =>
    computeTurningCostSummary(
      {
        volume: 552.64,
        surfaceArea: 704.7,
        maxLength: 17.6,
        maxWidth: 17.6,
        maxHeight: 3,
        holeCount: 0,
        holeGroups: [],
        pocketCount: 0,
        materialGrade: 'Aluminum, ANSI 6061',
        materialCostPerKg: 5.875,
        materialDensityKgM3: 2700,
        materialSource: 'db',
        threads: [],
        tightestToleranceMm: null,
        gdtFeatureCount: 0,
        batchSize: 250,
        family: 'turned',
        finishedWeightKg: 0.0015,
        mhrRate: rate(2841.505, {
          machineClass: '2_axis_bar_feed_lathe_with_sub_spindle',
        }),
        tappingRate: rate(900, { machineClass: 'tapping' }),
        deburrRate: rate(300, { machineClass: 'manual_deburr' }),
        inspectionRate: rate(450, { machineClass: 'machining_inspection' }),
        surfaceTreatment: null,
        machiningCalculators: CALCS,
        hobRate: rate(1500, { machineClass: 'hob_machine' }),
        hobbing: HOBBING,
        ...overrides,
      } as any,
      mc('2_axis_bar_feed_lathe_with_sub_spindle'),
    );

  it('prices a module-2 steel gear: ANSI hob, tblHobbing speed/feed at the nearest diametral pitch, face width + approach', () => {
    const r = turned({
      materialGrade: 'AISI 1018',
      toothForms: [
        { tooth_count: 30, tip_diameter_mm: 64, root_diameter_mm: 55, face_width_mm: 20 },
      ],
    });
    const hob = r.processLines.find((l) => l.machineClass === 'hob_machine')!;
    const ansi = HOBBING.ansiRows
      .filter((a: any) => a.num_starts === HOBBING.defaultNumStarts)
      .reduce((b: any, a: any) =>
        Math.abs(a.module_mm - 2) < Math.abs(b.module_mm - 2) ? a : b,
      );
    const row = HOBBING.hobRows.find(
      (h: any) => h['Material Cut Code Name'] === 1 && h['Diametral Pitch'] === 11,
    )!;
    const hobRpm =
      (row['Cutting Speed (m / min)'] * 1000) / (Math.PI * ansi.hob_diameter_mm);
    const travel = 20 + Math.sqrt(4.5 * (ansi.hob_diameter_mm - 4.5));
    const sec =
      ((travel * 30) / (hobRpm * HOBBING.defaultNumStarts * row['Feed (mm / rev)'])) * 60;
    expect(hob.cycleTimeMin).toBeCloseTo(sec / 60, 2);
    expect(
      hob.calculationTrace!.find((st) => st.fieldName === 'Hob Diameter')!.source,
    ).toContain('tblAnsiHobbing: module');
    expect(
      hob.calculationTrace!.find((st) => st.fieldName === 'Axial Feed')!.source,
    ).toContain('diametral pitch 11');
  });

  it('shows the real 40-tooth aluminium gear (module 0.42) as a named gap: below the smallest ANSI hob and the tables have no aluminium hardness', () => {
    const r = turned({
      toothForms: [
        {
          tooth_count: 40,
          tip_diameter_mm: 17.6,
          root_diameter_mm: 15.2,
          face_width_mm: 3,
        },
      ],
    });
    const hob = r.processLines.find((l) => l.machineClass === 'hob_machine')!;
    expect(hob.cycleTimeMin).toBe(0);
    const gap = JSON.stringify(hob.physicsGap ?? r.warnings);
    expect(gap).toContain('tblAnsiHobbing');
    expect(hob.calculationTrace!.find((s) => s.fieldName === 'Teeth')).toMatchObject({
      value: 40,
      source: expect.stringContaining('CAD'),
    });
  });
});

describe('lookup-table viewer: the row a machining input came from is identifiable in the flattened table', () => {
  it("the Drilling match outlines exactly the one row of the workbook's drilling table the feed and speed came from", () => {
    const {
      flattenMachiningLookupTable,
    } = require('../../../../../../modules/bom-items/costing/machining/lookup/machining-lookup-tables');
    const table = workbookFixture();
    const flat = flattenMachiningLookupTable(
      'tblDrillReamData',
      table.tables.tblDrillReamData,
    );
    const c = computeDrillCycle(4, 'AL6061-T6', 3.029, table, CALCS, 1, undefined, {
      'Max Spindle Speed': { value: 10000, source: 'test' },
    });
    const match = c.lookups['Feed']!;
    expect(match.table).toBe('tblDrillReamData');
    const outlined = flat.rows.filter((r: any) =>
      Object.entries(match.row).every(([k, v]) => r[k] === v),
    );
    expect(outlined).toHaveLength(1);
    expect(outlined[0]).toMatchObject({
      WorkMaterial: 'ALUMINUM ALLOY CAST AND WROUGHT',
      Operation: 'Drilling',
      DiameterMinMm: 4,
      FeedMmPerRev: 0.13,
    });
  });
});

describe('a lathe route is priced from the bar the stock model chose (route comparison = Cost tab)', () => {
  const leadNut = (blankResult?: unknown) =>
    computeTurningCostSummary(
      {
        volume: 5539.5,
        surfaceArea: 5563.39,
        maxLength: 30,
        maxWidth: 24.5,
        maxHeight: 21,
        holeCount: 0,
        holeGroups: [],
        pocketCount: 0,
        materialGrade: 'Aluminum, AA 1100',
        materialCostPerKg: 5.981,
        materialDensityKgM3: 2710,
        materialSource: 'db',
        threads: [],
        tightestToleranceMm: null,
        gdtFeatureCount: 0,
        batchSize: 3,
        family: 'turned',
        finishedWeightKg: 0.015,
        mhrRate: rate(60, { machineClass: '3_axis_bar_feed_lathe_with_sub_spindle' }),
        tappingRate: rate(60, { machineClass: 'tapping' }),
        deburrRate: rate(40, { machineClass: 'manual_deburr' }),
        inspectionRate: rate(45, { machineClass: 'machining_inspection' }),
        surfaceTreatment: null,
        machiningCalculators: CALCS,
        partoffTable: realPartoffTable(),
        ...(blankResult ? { blankResult } : {}),
      } as any,
      mc('3_axis_bar_feed_lathe_with_sub_spindle'),
    );
  const barGaps = (r: ReturnType<typeof leadNut>) =>
    findRouteDataGaps(r.processLines).filter((g) =>
      JSON.stringify(g).includes('bar stock for this part'),
    );

  it("without a stock, turning and parting are data gaps and no material is costed: nothing is estimated in the stock's place", () => {
    const r = leadNut();
    expect(barGaps(r).map((g) => g.process)).toEqual(['Rough Turning', 'Parting']);
    expect(barGaps(r).every((g) => g.reason.includes('no stock is chosen'))).toBe(true);
    expect(r.materialCost).toBe(0);
  });

  it('with the round bar the stock model chooses for this turned part, the bar gaps are gone', () => {
    const ref = realStockMachiningReference();
    const { choice } = chooseStockMachining({
      ref,
      stock: stockReference(ref).reference!,
      location: 'India',
      overrides: {},
      part: {
        machiningStock: undefined,
        family: 'turned',
        box: { length: 30, width: 24.5, height: 21 },
        volumeMm3: 5539.5,
        turned: { diameterMm: 24.5, lengthMm: 30 },
      },
    });
    const bar = stockBlankResult(choice!, 'parting')!;
    expect(bar.form).toBe('round_bar');
    expect(bar.barDiameterMm).toBeGreaterThanOrEqual(26.95);
    const r = leadNut(bar);
    expect(barGaps(r)).toEqual([]);
    expect(r.materialCost).toBeGreaterThan(0);
  });
});

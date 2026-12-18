import { BomItemCostingService } from '../../../../../../modules/bom-items/bom-item-costing.service';
import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import {
  buildOperationSequence,
  type MillingFinishingRow,
  type OperationLine,
} from '../../../../../../modules/bom-items/costing/machining/operation/operation-sequencer';
import {
  featureRemovedVolumeMm3,
  stockExcess,
  type StockExcess,
} from '../../../../../../modules/bom-items/costing/machining/operation/stock-excess';
import {
  computeMillingCostSummary,
  computeTurningCostSummary,
  NO_STOCK_WARNING,
  type MachineClassId,
  type MachiningCostInput,
} from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { realPartoffTable } from '../real-reference-tables';

import type { MHRRateInput } from '../../../../../../modules/bom-items/costing/shared/core/cost-engine';
import type { FeatureOp } from '../../../../../../modules/bom-items/dto/cost-breakdown.dto';
import { workbookFixture } from '../workbook-fixture';
import { timeOperations } from '../../../../../../modules/bom-items/costing/machining/operation/time-operations';

const CALCS = specAsCalculators();
const ALUMINIUM: MillingFinishingRow = {
  toolDiameterMm: 10,
  teeth: 3,
  cuttingSpeedMPerMin: 183,
  feedPerToothPerDiameter: 0.008,
};

const POCKETS = {
  id: 'PocketV2-default_c2',
  feature_type: 'PocketV2',
  variant: 'default',
  occurrences: [
    { extents_mm: [30, 20, 0], depth_mm: 5, material_removed_mm3: 3000 },
    { extents_mm: [30, 10, 0], depth_mm: 5, material_removed_mm3: 1500 },
  ],
};
const HOLES = {
  id: 'SimpleHole-through_d6.0_c4',
  feature_type: 'SimpleHole',
  variant: 'through',
  diameter_mm: 6,
  occurrences: Array.from({ length: 4 }, () => ({
    depth_mm: 10,
    material_removed_mm3: 282.74,
  })),
};
const FACE = {
  id: 'PlanarFace-default_c1',
  feature_type: 'PlanarFace',
  variant: 'default',
  occurrences: [{ area_mm2: 2000, material_removed_mm3: 0 }],
};
const FEATURES = [POCKETS, HOLES, FACE];
const PIECE_MM3 = 80 * 50 * 25;
const PART_MM3 = 67785.04;
const AROUND = stockExcess({
  pieceMm3: PIECE_MM3,
  partMm3: PART_MM3,
  featureRemovedMm3: featureRemovedVolumeMm3(FEATURES),
});
const BULK_SEC = 122.2864;

const sequence = (
  features: unknown[] | null,
  stockAround: StockExcess | null,
  removalRate: number | null = 60000,
  machinabilityFactor = 1.0,
) =>
  buildOperationSequence(features, {
    matClass: 'aluminum',
    machinabilityFactor,
    materialGrade: 'Aluminum, ANSI 6061',
    workbook: workbookFixture(),
    calculators: CALCS,
    removalRateMm3PerMin: removalRate,
    finishing: ALUMINIUM,
    stockAround,
  });
const named = (ops: OperationLine[], name: string) => ops.filter((o) => o.name === name);

describe('the sequencer mills away the stock around the part', () => {
  it("the fixture's stock excess is 26 584 mm^3", () => {
    expect(AROUND.featureRemovedMm3).toBeCloseTo(5630.96, 6);
    expect(AROUND.excessMm3).toBeCloseTo(26584, 6);
    expect(AROUND.excessMm3).toBeCloseTo(PIECE_MM3 - 76 * 46 * 21, 6);
  });

  it("as one Bulk Milling operation before the features, timed by the stored calculator on that volume at a quarter of the material's removal rate", () => {
    const ops = sequence(FEATURES, AROUND);
    expect(ops[0]!.name).toBe('Bulk Milling');
    expect(ops[ops.length - 1]!.name).toBe('Deburr');
    const bulk = named(ops, 'Bulk Milling');
    expect(bulk).toHaveLength(1);
    const [op] = bulk;
    expect(op).toMatchObject({ source: 'fixed' });
    expect(op!.cadFeatureType).toBeUndefined();
    expect(op!.featureIds).toBeUndefined();
    expect(op!.missing).toBeUndefined();
    expect(op!.timeSec).toBeCloseTo(BULK_SEC, 6);
    expect(op!.timeSec).toBeCloseTo(
      ((26584 * 0.9) / 15000 + (26584 * 0.1) / (15000 * 0.4)) * 60,
      6,
    );
    expect(op!.calculator).toMatchObject({ id: 'Machining - Bulk Milling' });
    expect(
      op!
        .trace!.filter((s) => s.kind === 'input')
        .map((s) => [s.fieldName, s.value, s.source]),
    ).toEqual([
      [
        'Removed Volume',
        26584,
        'Stock around the part: the piece 100000 mm^3 less the part 67785.04 mm^3 and the 5630.96 mm^3 its features remove',
      ],
      [
        'Material Removal Rate',
        60000,
        'tblMillingRemovalRate: aluminum 60000 mm^3/min x machinability factor 1',
      ],
      [
        'Roughing Share',
        0.9,
        expect.stringMatching(/^Closest published basis: Otsuka et al\., JSAE 1997/),
      ],
      ['Finishing Rate Factor', 0.4, expect.stringMatching(/^No published source found/)],
      [
        'Average Rate Share',
        0.25,
        expect.stringMatching(
          /^The project owner's figure of 2026-12-03: over a whole roughing operation a shop reaches a quarter of the rate in the removal-rate table/,
        ),
      ],
      [
        'Mean Stock Depth',
        0,
        expect.stringMatching(
          /^The stock around the part spread over the part's surface/,
        ),
      ],
      [
        'Standard Cutter Diameter',
        10,
        expect.stringMatching(/^The end mill the removal-rate table's rates are for/),
      ],
      ['Largest Roughing Cutter', 60, expect.stringMatching(/^The workbook's face mill/)],
    ]);
    expect(op!.trace!.find((s) => s.fieldName === 'Average Removal Rate')).toMatchObject({
      kind: 'calculated',
      value: 15000,
      unit: 'mm^3/min',
    });
    expect(op!.calculator!.lookups).toEqual({
      'Material Removal Rate': {
        table: 'tblMillingRemovalRate',
        row: { MaterialClass: 'aluminum' },
      },
    });
  });

  it('changes none of the operations on the features: they are what they are without it', () => {
    const without = sequence(FEATURES, null);
    expect(named(without, 'Bulk Milling')).toEqual([]);
    expect(sequence(FEATURES, AROUND).filter((o) => o.name !== 'Bulk Milling')).toEqual(
      without,
    );
    expect(
      named(without, 'Rough Milling').map((o) => [o.plan?.[0]?.operation, o.count]),
    ).toEqual([
      ['Rough Milling', 1],
      ['Rough Milling', 1],
    ]);
  });

  it("what Facing takes off the piece's top and bottom is faced, and only the rest is bulk milled", () => {
    const facing = {
      faces: 2,
      lengthMm: 80,
      widthMm: 50,
      depthMm: 2,
      volumeMm3: 16000,
      basis: 'the 80 x 50 x 25 mm test piece',
    };
    const faced = stockExcess({
      pieceMm3: PIECE_MM3,
      partMm3: PART_MM3,
      featureRemovedMm3: featureRemovedVolumeMm3(FEATURES),
      facedMm3: facing.volumeMm3,
    });
    expect(faced.excessMm3).toBeCloseTo(10584, 6);
    const ops = buildOperationSequence(FEATURES, {
      matClass: 'aluminum',
      machinabilityFactor: 1,
      materialGrade: 'Aluminum, ANSI 6061',
      workbook: workbookFixture(),
      calculators: CALCS,
      removalRateMm3PerMin: 60000,
      finishing: ALUMINIUM,
      stockAround: faced,
      facing,
    });
    expect(ops.slice(0, 2).map((o) => o.name)).toEqual(['Facing', 'Bulk Milling']);
    expect(named(ops, 'Bulk Milling')[0]!.timeSec).toBeCloseTo(48.6864, 6);
    expect(named(ops, 'Facing')[0]!.plan).toEqual([
      expect.objectContaining({ operation: 'Facing' }),
    ]);
    expect(
      named(ops, 'Bulk Milling')[0]!.trace!.find((s) => s.fieldName === 'Removed Volume'),
    ).toMatchObject({
      value: 10584,
      source:
        'Stock around the part: the piece 100000 mm^3 less the part 67785.04 mm^3, the 16000 mm^3 Facing takes off the piece and the 5630.96 mm^3 its features remove',
    });
  });

  it("the removal rate carries the material's machinability, as the roughing of a pocket does", () => {
    const [op] = named(sequence(FEATURES, AROUND, 60000, 2.0), 'Bulk Milling');
    expect(op!.trace!.find((s) => s.fieldName === 'Material Removal Rate')).toMatchObject(
      { value: 120000 },
    );
    expect(op!.trace!.find((s) => s.fieldName === 'Average Removal Rate')).toMatchObject({
      value: 30000,
    });
    expect(op!.timeSec).toBeCloseTo(61.1432, 6);
  });

  it('a part with no stock chosen, or with nothing left around it, gets no Bulk Milling', () => {
    expect(named(sequence(FEATURES, null), 'Bulk Milling')).toEqual([]);
    const none = stockExcess({
      pieceMm3: PART_MM3 + AROUND.featureRemovedMm3,
      partMm3: PART_MM3,
      featureRemovedMm3: AROUND.featureRemovedMm3,
    });
    expect(none).toMatchObject({ excessMm3: 0, inconsistent: false });
    expect(named(sequence(FEATURES, none), 'Bulk Milling')).toEqual([]);
    const over = stockExcess({
      pieceMm3: 70000,
      partMm3: PART_MM3,
      featureRemovedMm3: AROUND.featureRemovedMm3,
    });
    expect(over).toMatchObject({ excessMm3: 0, inconsistent: true });
    expect(named(sequence(FEATURES, over), 'Bulk Milling')).toEqual([]);
  });

  it('with no removal rate on file for the material it is a named gap, never an estimate', () => {
    const [op] = named(sequence(FEATURES, AROUND, null), 'Bulk Milling');
    expect(op!.timeSec).toBe(0);
    expect(op!.missing).toBe('Bulk Milling: Material Removal Rate');
  });

  it('a part with no feature graph has no sequence at all: the milled engine bulk mills its whole stock-to-part volume instead', () => {
    expect(sequence(null, AROUND)).toEqual([]);
    expect(sequence([], AROUND)).toEqual([]);
  });

  it('a turned diameter costed on a mill is milled out of the stock around the part, once: its own cylinder is not milled', () => {
    const ring = {
      id: 'Ring-outer_diameter_d14.0_c1',
      feature_type: 'Ring',
      variant: 'outer_diameter',
      diameter_mm: 14,
      occurrences: [{ depth_mm: 5.85, material_removed_mm3: 900 }],
    };
    const around = stockExcess({
      pieceMm3: 3000,
      partMm3: 1600,
      featureRemovedMm3: featureRemovedVolumeMm3([ring]),
    });
    expect(around.excessMm3).toBe(1400);
    const bulk = named(sequence([ring], around), 'Bulk Milling');
    expect(
      bulk.map((o) => [o.source, o.featureIds, Math.round(o.timeSec * 1e6) / 1e6]),
    ).toEqual([['fixed', undefined, 6.44]]);
  });
});

const rate = (r: number, extra: Partial<MHRRateInput> = {}): MHRRateInput =>
  ({
    rate: r,
    source: 'mhr_database',
    machineClass: 'x',
    machineName: 'M',
    commodityCode: null,
    ...extra,
  }) as MHRRateInput;
const PIECE = {
  form: 'rectangular_bar',
  sizeLabel: '80 x 25 mm rectangular bar',
  billetVolMm3: PIECE_MM3,
  utilizationPct: null,
};

function milled(
  featureOps: OperationLine[] | undefined,
  blankResult: MachiningCostInput['blankResult'] | null = PIECE,
) {
  const input: MachiningCostInput = {
    volume: PART_MM3,
    surfaceArea: 15000,
    maxLength: 76,
    maxWidth: 46,
    maxHeight: 21,
    holeCount: 0,
    holeGroups: [],
    pocketCount: 2,
    materialGrade: 'Aluminum, ANSI 6061',
    materialCostPerKg: 5.875,
    materialDensityKgM3: 2700,
    materialSource: 'db',
    threads: [],
    tightestToleranceMm: null,
    gdtFeatureCount: 0,
    batchSize: 100,
    family: 'milled',
    finishedWeightKg: 0.183,
    mhrRate: rate(900, {
      machineClass: '3_axis_mill',
      setupTimeHr: 0.5,
      maxSpindleRpm: 8000,
      rapidTraverseMmPerMin: 30000,
    }),
    rapidTransferDistanceFactor: 0.5,
    tappingRate: rate(900, { machineClass: 'tapping' }),
    deburrRate: rate(300, { machineClass: 'manual_deburr' }),
    inspectionRate: rate(450, { machineClass: 'machining_inspection' }),
    surfaceTreatment: null,
    machiningCalculators: CALCS,
    millingRemovalRateMm3PerMin: 60000,
    ...(featureOps ? { featureOps } : {}),
    ...(blankResult ? { blankResult } : {}),
  };
  return computeMillingCostSummary(input, '3_axis_mill' as MachineClassId);
}
const millLineOf = (cost: ReturnType<typeof milled>) =>
  cost.processLines.find((l) => l.process === '3 Axis Mill')!;

describe('on the mill line, the Bulk Milling of the stock around the part', () => {
  const line = millLineOf(milled(sequence(FEATURES, AROUND)));
  const without = millLineOf(milled(sequence(FEATURES, null)));
  const input = (field: string) =>
    line.calculationTrace!.find((s) => s.kind === 'input' && s.fieldName === field)!;

  it("counts toward the station calculator's Rough Milling Time, with the roughing of the pockets", () => {
    expect(line.calculatorId).toBe('Machining - Milling');
    expect(input('Rough Milling Time')).toMatchObject({
      value: 125.29,
      source: 'CAD features: Bulk Milling, Rough Milling (operation sequence)',
      ref: {
        kind: 'features',
        label: 'Rough Milling Time',
        features: [{ featureId: 'PocketV2-default_c2' }],
      },
    });
    expect(
      without.calculationTrace!.find((s) => s.fieldName === 'Rough Milling Time'),
    ).toMatchObject({
      value: 3,
      source: 'CAD features: Rough Milling (operation sequence)',
    });
    for (const field of [
      'Facing Time',
      'Finish Milling Time',
      'Contouring Time',
      'Slot and Groove Milling Time',
      'Hole Making Time',
      'Edge Treatment Time',
      'Other Operations Time',
    ]) {
      expect(input(field).value).toBe(
        without.calculationTrace!.find((s) => s.fieldName === field)!.value,
      );
    }
  });

  it('makes the line longer by its time, one tool change and one rapid move', () => {
    const cutting = (l: typeof line) =>
      l.calculationTrace!.find((s) => s.fieldName === 'Cutting Time')!.value as number;
    expect(cutting(line) - cutting(without)).toBeCloseTo(BULK_SEC, 2);
    expect(line.cycleTimeMin * 60 - without.cycleTimeMin * 60).toBeCloseTo(126.5624, 1);
    expect(line.runCost - without.runCost).toBeCloseTo(31.64, 1);
  });

  it('shows its own calculation on the line, under its name', () => {
    const step = (field: string) =>
      line.calculationTrace!.find((s) => s.fieldName === `Bulk Milling · ${field}`);
    expect(step('Removed Volume')).toMatchObject({
      value: 26584,
      unit: 'mm^3',
      source:
        'Stock around the part: the piece 100000 mm^3 less the part 67785.04 mm^3 and the 5630.96 mm^3 its features remove',
    });
    expect(step('Material Removal Rate')).toMatchObject({ value: 60000 });
    expect(step('Average Rate Share')).toMatchObject({ value: 0.25 });
    expect(step('Average Removal Rate')).toMatchObject({
      value: 15000,
      unit: 'mm^3/min',
    });
    expect(step('Cycle Time')).toMatchObject({ value: 122.29 });
    expect(line.physicsGap).toBeUndefined();
    expect(
      without.calculationTrace!.some((s) => s.fieldName.startsWith('Bulk Milling ·')),
    ).toBe(false);
  });

  it("is listed under the time it counts toward, with each pocket's roughing: the operations add up to that time, and each has its steps", () => {
    const summed = input('Rough Milling Time').sumOf!;
    expect(summed.map((o) => [o.name, o.seconds])).toEqual([
      ['Bulk Milling', 122.2864],
      ['Rough Milling', 2],
      ['Rough Milling', 1],
    ]);
    expect(summed.reduce((t, o) => t + o.seconds, 0)).toBeCloseTo(125.2864, 6);
    expect(summed.reduce((t, o) => t + o.seconds, 0)).toBeCloseTo(
      input('Rough Milling Time').value as number,
      2,
    );
    const stepsOf = (operation: number) =>
      line.calculationTrace!.filter((s) => s.operation === operation);
    for (const o of summed) {
      const steps = stepsOf(o.operation);
      expect(new Set(steps.map((s) => s.group))).toEqual(new Set([o.name]));
      expect(
        steps.find((s) => s.kind === 'calculated' && s.groupField === 'Cycle Time')!
          .value,
      ).toBeCloseTo(o.seconds, 2);
    }
    const [, wide, narrow] = summed;
    expect(
      stepsOf(wide!.operation).find((s) => s.groupField === 'Cut Width')!.value,
    ).toBe(20);
    expect(
      stepsOf(narrow!.operation).find((s) => s.groupField === 'Cut Width')!.value,
    ).toBe(10);
    const listed = line
      .calculationTrace!.filter((s) => s.kind === 'input')
      .flatMap((s) => s.sumOf ?? [])
      .map((o) => o.operation);
    expect(new Set(listed).size).toBe(listed.length);
    expect(
      new Set(
        line.calculationTrace!.flatMap((s) => (s.operation == null ? [] : [s.operation])),
      ),
    ).toEqual(new Set(listed));
    expect(input('Rough Milling Time').operation).toBeUndefined();
    expect(input('Contouring Time').sumOf).toBeUndefined();
  });

  it('an operation the drawing puts a factor on is listed at its time on the line, with the factor', () => {
    const ops = sequence(FEATURES, AROUND);
    const wide = ops.findIndex((o) => o.name === 'Rough Milling');
    const factored = millLineOf(
      milled(ops.map((o, i) => (i === wide ? { ...o, timeFactor: 1.3 } : o))),
    );
    const summed = factored.calculationTrace!.find(
      (s) => s.fieldName === 'Rough Milling Time',
    )!.sumOf!;
    expect(summed.map((o) => [o.name, o.seconds, o.factor])).toEqual([
      ['Bulk Milling', 122.2864, undefined],
      ['Rough Milling', 2.6, 1.3],
      ['Rough Milling', 1, undefined],
    ]);
  });

  it("is a row of the line's feature breakdown, first: named, timed, and tied to no feature", () => {
    const warnings: string[] = [];
    const breakdown = (
      BomItemCostingService.prototype as unknown as {
        buildMachiningFeatureBreakdown(
          ops: OperationLine[],
          machineClass: string,
          categories: Record<string, string[]> | null,
          warnings: string[],
        ): FeatureOp[];
      }
    ).buildMachiningFeatureBreakdown;
    const timed = timeOperations(sequence(FEATURES, AROUND), CALCS, {
      'Max Spindle Speed': { value: 8000, source: 'Machine: test mill' },
    });
    const rows = breakdown(
      timed,
      '3_axis_mill',
      {
        '3_axis_mill': [
          'Facing',
          'Bulk Milling',
          'Rough Milling',
          'Fine Finish Milling',
          'Center Drilling',
          'Drilling',
        ],
      },
      warnings,
    );
    expect(rows[0]).toEqual({
      name: 'Bulk Milling',
      timeSec: 122,
      featureType: '',
      count: 1,
    });
    expect(warnings).toEqual([]);
    expect(
      rows
        .filter((r) => r.name.startsWith('Rough Milling'))
        .map((r) => [r.timeSec, r.featureIds]),
    ).toEqual([[3, ['PocketV2-default_c2']]]);
  });

  it('is on the lines of every milled route, each operation under the line that times it: a route read back from the comparison says what it makes', () => {
    interface Line {
      process: string;
      machineClass: string;
      hostMachineClass?: string;
      featureBreakdown?: FeatureOp[];
    }
    const service = Object.create(BomItemCostingService.prototype) as {
      attachMilledFeatureBreakdown(
        lines: Line[],
        cls: string,
        ops: readonly OperationLine[],
        ctx: {
          rate: undefined;
          location: string;
          calculators: typeof CALCS;
          realOperationCategories: Record<string, string[]> | null;
          warnings: string[];
        },
      ): void;
    };
    const mill: Line = { process: '5 Axis Mill', machineClass: '5_axis_mill' };
    const drilling: Line = {
      process: 'Drilling',
      machineClass: '5_axis_mill',
      hostMachineClass: '5_axis_mill',
    };
    const tapping: Line = { process: 'Tapping', machineClass: 'tapping' };
    const lines = [mill, drilling, tapping];
    const ctx = {
      rate: undefined,
      location: 'India',
      calculators: CALCS,
      warnings: [] as string[],
      realOperationCategories: {
        '5_axis_mill': [
          'Facing',
          'Bulk Milling',
          'Rough Milling',
          'Fine Finish Milling',
          'Center Drilling',
          'Drilling',
        ],
      },
    };
    service.attachMilledFeatureBreakdown(
      lines,
      '5_axis_mill',
      sequence(FEATURES, AROUND),
      ctx,
    );
    const firstWord = (rows: FeatureOp[] | undefined) => [
      ...new Set((rows ?? []).map((r) => r.name.replace(/ (Ø|×).*$/, ''))),
    ];
    expect(firstWord(mill.featureBreakdown)).toEqual(
      expect.arrayContaining(['Bulk Milling', 'Rough Milling', 'Fine Finish Milling']),
    );
    expect(firstWord(mill.featureBreakdown)).not.toEqual(
      expect.arrayContaining(['Drilling']),
    );
    expect(firstWord(drilling.featureBreakdown)).toEqual(['Center Drilling', 'Drilling']);
    expect(
      (drilling.featureBreakdown ?? []).every((r) => (r.featureIds ?? []).length > 0),
    ).toBe(true);
    expect(tapping.featureBreakdown).toBeUndefined();
    const bare: Line[] = [{ process: '3 Axis Mill', machineClass: '3_axis_mill' }];
    service.attachMilledFeatureBreakdown(bare, '3_axis_mill', [], ctx);
    expect(bare[0]).toEqual({ process: '3 Axis Mill', machineClass: '3_axis_mill' });
  });

  it("is not put on another line of the machine where the mill's milling is its CAM programs' catalog operations", () => {
    interface Line {
      process: string;
      machineClass: string;
      hostMachineClass?: string;
      featureBreakdown?: FeatureOp[];
      camTime?: { operations: { operation?: string }[] };
    }
    const service = Object.create(BomItemCostingService.prototype) as {
      attachMilledFeatureBreakdown(
        lines: Line[],
        cls: string,
        ops: readonly OperationLine[],
        ctx: {
          rate: undefined;
          location: string;
          calculators: typeof CALCS;
          realOperationCategories: Record<string, string[]> | null;
          warnings: string[];
        },
      ): void;
    };
    const roughing: Line = {
      process: 'Rough Milling',
      machineClass: '5_axis_mill',
      hostMachineClass: '5_axis_mill',
      camTime: { operations: [{ operation: 'Rough Milling' }] },
    };
    const uncut: Line = {
      process: 'Not cut by the CAM programs',
      machineClass: '5_axis_mill',
    };
    const ctx = {
      rate: undefined,
      location: 'India',
      calculators: CALCS,
      warnings: [] as string[],
      realOperationCategories: {
        '5_axis_mill': [
          'Facing',
          'Bulk Milling',
          'Rough Milling',
          'Fine Finish Milling',
          'Center Drilling',
          'Drilling',
        ],
      },
    };
    service.attachMilledFeatureBreakdown(
      [roughing, uncut],
      '5_axis_mill',
      sequence(FEATURES, AROUND),
      ctx,
    );
    expect(uncut.featureBreakdown).toBeUndefined();
    expect(roughing.featureBreakdown).toBeUndefined();
    const mill: Line = { process: '5 Axis Mill', machineClass: '5_axis_mill' };
    service.attachMilledFeatureBreakdown(
      [mill],
      '5_axis_mill',
      sequence(FEATURES, AROUND),
      ctx,
    );
    expect((mill.featureBreakdown ?? []).length).toBeGreaterThan(0);
  });

  it('that could not be timed makes the mill line a named gap: the route is not fully costed', () => {
    const gap = millLineOf(
      milled(
        sequence(
          [HOLES, FACE],
          stockExcess({
            pieceMm3: PIECE_MM3,
            partMm3: PART_MM3,
            featureRemovedMm3: 1130.96,
          }),
          null,
        ),
      ),
    );
    expect((gap.physicsGap as { reason?: string } | undefined)?.reason).toContain(
      'Bulk Milling: Material Removal Rate',
    );
  });
});

describe('what the Bulk Milling of the stock around the part does not change', () => {
  it("a part with no stock chosen: no Bulk Milling, and no gap beyond the missing stock's own", () => {
    const cost = milled(sequence(FEATURES, null), null);
    const line = millLineOf(cost);
    expect(cost.warnings).toContain(NO_STOCK_WARNING);
    expect(cost.warnings.some((w) => w.includes('Bulk Milling'))).toBe(false);
    expect(
      line.calculationTrace!.some((s) => s.fieldName.startsWith('Bulk Milling ·')),
    ).toBe(false);
    expect(line.physicsGap).toBeUndefined();
    expect(line.cycleTimeMin).toBe(
      millLineOf(milled(sequence(FEATURES, null))).cycleTimeMin,
    );
  });

  it('a part with no feature graph is, as before, one Bulk Milling of the whole stock-to-part volume', () => {
    const line = millLineOf(milled(undefined));
    expect(line.cycleTimeMin * 60).toBeCloseTo(148.188816, 1);
    expect(line.calculatorId).toBeUndefined();
  });

  it("a lathe route: the turning engine reads none of the mill's sequence", () => {
    const shaft = (featureOps?: OperationLine[]): MachiningCostInput => ({
      volume: 4000,
      surfaceArea: 1500,
      maxLength: 32,
      maxWidth: 14,
      maxHeight: 14,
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
      batchSize: 100,
      family: 'turned',
      finishedWeightKg: 0.011,
      mhrRate: rate(900, {
        machineClass: '3_axis_lathe',
        setupTimeHr: 0.5,
        maxSpindleRpm: 4000,
      }),
      tappingRate: rate(900, { machineClass: 'tapping' }),
      deburrRate: rate(300, { machineClass: 'manual_deburr' }),
      inspectionRate: rate(450, { machineClass: 'machining_inspection' }),
      surfaceTreatment: null,
      machiningCalculators: CALCS,
      turnedGeometry: {
        diameterMm: 14,
        lengthMm: 32,
        diameterSource: 'CAD: largest turned outer diameter (Ring feature)',
        lengthSource: 'CAD: bounding-box extent along the turning axis',
        rings: [
          { id: 'od_0', diameterMm: 14, lengthMm: 8, faceIds: [9] },
          { id: 'od_1', diameterMm: 12, lengthMm: 24, faceIds: [17] },
        ],
      },
      blankResult: {
        form: 'round_bar',
        sizeLabel: 'Ø16 round bar',
        billetVolMm3: Math.PI * 8 ** 2 * 33,
        utilizationPct: 60,
        barDiameterMm: 16,
      },
      workbook: workbookFixture(),
      partoffTable: realPartoffTable(),
      ...(featureOps ? { featureOps } : {}),
    });
    const lathe = (input: MachiningCostInput) =>
      computeTurningCostSummary(input, '3_axis_lathe' as MachineClassId);
    const withBulk = sequence(FEATURES, AROUND);
    expect(named(withBulk, 'Bulk Milling')).toHaveLength(1);
    expect(lathe(shaft(withBulk))).toEqual(lathe(shaft()));
    expect(
      lathe(shaft(withBulk)).processLines.some((l) =>
        (l.calculationTrace ?? []).some((s) => s.fieldName.includes('Bulk Milling')),
      ),
    ).toBe(false);
  });
});

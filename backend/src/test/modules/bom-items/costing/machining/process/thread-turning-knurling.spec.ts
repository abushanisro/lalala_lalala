import { readFileSync } from 'fs';
import { join } from 'path';

import {
  computeTurningCostSummary,
  type MachiningCostInput,
  type MachineClassId,
} from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import {
  knurlsOnRings,
  splitExternalThreads,
} from '../../../../../../modules/bom-items/costing/machining/external-threads';
import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { calculatorInputSteps } from '../../../../../../modules/bom-items/costing/machining/process/machining-trace';
import { multiSpindleWork } from '../../../../../../modules/bom-items/costing/multi-spindle/multi-spindle-work';
import { lineDataGap } from '../../../../../../modules/bom-items/costing/shared/core/engine-kernel';
import { realPartoffTable } from '../real-reference-tables';
import { TEST_INR_PER_USD, workbookFixture } from '../workbook-fixture';

import type { TurnedRing } from '../../../../../../modules/bom-items/costing/machining/process/turned-diameters';
import type { MHRRateInput } from '../../../../../../modules/bom-items/costing/shared/core/cost-engine';
import type { ProcessLineCost } from '../../../../../../modules/bom-items/dto/cost-breakdown.dto';

const LATHE = '2_axis_bar_feed_lathe_with_sub_spindle';
const rate = (r: number, extra: Partial<MHRRateInput> = {}): MHRRateInput =>
  ({
    rate: r,
    source: 'mhr_database',
    machineClass: 'x',
    machineName: 'M',
    commodityCode: null,
    ...extra,
  }) as MHRRateInput;

const COLLAR: TurnedRing = { id: 'od_0', diameterMm: 14, lengthMm: 8.145, faceIds: [9] };
const JOURNAL: TurnedRing = {
  id: 'od_1',
  diameterMm: 12,
  lengthMm: 18.329,
  faceIds: [17],
};
const RINGS = [COLLAR, JOURNAL];

function shaft(overrides: Partial<MachiningCostInput> = {}): MachiningCostInput {
  return {
    volume: 4000,
    surfaceArea: 1500,
    maxLength: 27,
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
    mhrRate: rate(900, { machineClass: LATHE, setupTimeHr: 0.5, maxSpindleRpm: 4000 }),
    tappingRate: rate(900, { machineClass: 'tapping' }),
    deburrRate: rate(300, { machineClass: 'manual_deburr' }),
    inspectionRate: rate(450, { machineClass: 'machining_inspection' }),
    surfaceTreatment: null,
    machiningCalculators: specAsCalculators(),
    turnedGeometry: {
      diameterMm: 14,
      lengthMm: 27,
      diameterSource: 'CAD: largest turned outer diameter (Ring feature)',
      lengthSource: 'CAD: bounding-box extent along the turning axis',
      rings: RINGS,
    },
    blankResult: {
      form: 'round_bar',
      sizeLabel: 'Ø16 round bar',
      billetVolMm3: Math.PI * 64 * 28,
      utilizationPct: 60,
      barDiameterMm: 16,
      endAllowanceMm: 0.5,
    },
    workbook: workbookFixture(),
    partoffTable: realPartoffTable(),
    ...overrides,
  };
}

const cost = (input: MachiningCostInput) =>
  computeTurningCostSummary(input, LATHE as MachineClassId);
const lineOf = (lines: ProcessLineCost[], process: string) =>
  lines.find((l) => l.process === process);
const sec = (l: ProcessLineCost | undefined) => (l ? l.cycleTimeMin * 60 : null);

const DRAWN_M12 = [{ size: 'M12', count: 1, pitchMm: 1.75 }];

describe('an M12 x 1.75 external thread on the Ø12 x 18.329 journal', () => {
  const split = splitExternalThreads(DRAWN_M12, RINGS, []);
  const result = cost(
    shaft({ threads: split.internal, externalThreads: split.external }),
  );
  const threading = lineOf(result.processLines, 'Thread Turning')!;

  it('is turned, not tapped: a Thread Turning line, and no Tapping line', () => {
    expect(split.internal).toEqual([]);
    expect(threading).toBeDefined();
    expect(lineOf(result.processLines, 'Tapping')).toBeUndefined();
    expect(
      lineOf(cost(shaft({ threads: DRAWN_M12 })).processLines, 'Tapping'),
    ).toBeDefined();
    expect(
      lineOf(cost(shaft({ threads: DRAWN_M12 })).processLines, 'Tapping')!
        .otherCostPerPart,
    ).toBeUndefined();
  });

  it("timed as the Threading sheet times it, with the thread turning tool's wear", () => {
    expect(sec(threading)).toBeCloseTo(24, 4);
    expect(threading.calculatorId).toBe('Machining - Thread Turning');
    expect(threading.otherCostPerPart).toBeUndefined();
    expect(threading.totalCost).toBeCloseTo((24 * 900) / 3600, 6);
    expect(threading.setupCost).toBe(0);
    expect(lineDataGap(threading)).toBeNull();
    expect(threading.featureBreakdown).toEqual([
      {
        name: 'Thread Turning // Ring Ø12 x 18.33 mm',
        timeSec: expect.closeTo(24, 4),
        featureType: 'Ring',
        count: 1,
        faceIds: [17],
      },
    ]);
  });

  it("every input says where it came from, and the thread's diameter and length open the journal's faces", () => {
    const steps = calculatorInputSteps(threading.calculationTrace!);
    const ref = { kind: 'faces', label: 'Ring Ø12 x 18.33 mm', faceIds: [17] };
    expect(steps.find((s) => s.fieldName === 'Thread Diameter')).toMatchObject({
      value: 12,
      ref,
      source: expect.stringMatching(
        /^CAD: the turned diameter the thread is cut on \(Ring feature\); the M12 callout states no class/,
      ),
    });
    expect(steps.find((s) => s.fieldName === 'Thread Length')).toMatchObject({
      value: 18.329,
      ref,
      source: 'CAD: length of the turned diameter the thread is cut on (Ring feature)',
    });
    expect(steps.find((s) => s.fieldName === 'Pitch')).toMatchObject({
      value: 1.75,
      source: 'Drawing: pitch of the M12 x 1.75 callout',
    });
    expect(steps.find((s) => s.fieldName === 'Threads')).toMatchObject({
      value: 1,
      source: 'Drawing: one M12 thread on this turned diameter',
    });
    expect(steps.find((s) => s.fieldName === 'Max Spindle Speed')).toMatchObject({
      value: 4000,
    });
    expect(steps.find((s) => s.fieldName === 'Approach Length')).toMatchObject({
      value: 4,
      source: expect.stringMatching(/Threading sheet: the length of cut plus 4 mm/),
      ref: { kind: 'calculatorField', field: 'Approach Length' },
    });
  });

  it('an external thread by its class with no Ring: 1.5 x its nominal diameter long, stated as the assumption it is', () => {
    const [m20] = splitExternalThreads(
      [
        {
          size: 'M20',
          count: 1,
          pitchMm: 2.5,
          pitchStated: true,
          threadKind: 'external',
          toleranceClass: '6g',
        },
      ],
      RINGS,
      [],
    ).external;
    const line = lineOf(
      cost(shaft({ externalThreads: [m20!] })).processLines,
      'Thread Turning',
    )!;
    expect(sec(line)).toBeCloseTo(42, 4);
    expect(line.confidence).toBe('derived');
    expect(
      calculatorInputSteps(line.calculationTrace!).find(
        (s) => s.fieldName === 'Thread Length',
      ),
    ).toMatchObject({
      value: 30,
      source: expect.stringMatching(/^Assumption: 1\.5 x the 20 mm nominal diameter/),
    });
    expect(line.featureBreakdown).toBeUndefined();
  });
});

describe('a knurl on the Ø14 x 8.145 collar', () => {
  const knurls = knurlsOnRings(
    [{ pattern: 'diamond', grade: 'medium', text: 'MEDIUM DIAMOND KNURL' }],
    RINGS,
  );
  const result = cost(shaft({ knurls }));
  const knurling = lineOf(result.processLines, 'Knurling')!;

  it('the note names no diameter: the largest turned diameter is knurled, stated as the assumption it is', () => {
    expect(
      calculatorInputSteps(knurling.calculationTrace!).find(
        (s) => s.fieldName === 'Knurl Diameter',
      ),
    ).toMatchObject({
      value: 14,
      ref: { kind: 'faces', label: 'Ring Ø14 x 8.15 mm', faceIds: [9] },
      source: expect.stringMatching(
        /^Assumption: the largest turned diameter; the knurl note names none/,
      ),
    });
    expect(knurling.confidence).toBe('derived');
  });

  it("timed as the Knurling sheet times it, fed the knurl's pitch (25.4 / TPI); the knurling tool is not costed", () => {
    expect(sec(knurling)).toBeCloseTo(27, 4);
    expect(
      calculatorInputSteps(knurling.calculationTrace!).find((s) => s.fieldName === 'TPI'),
    ).toMatchObject({
      value: 32,
      ref: { kind: 'calculatorField', calculator: 'Machining - Knurling', field: 'TPI' },
      source: expect.stringContaining('Knurling!G11'),
    });
    expect(knurling.calculatorId).toBe('Machining - Knurling');
    expect(knurling.otherCostPerPart).toBeUndefined();
    expect(knurling.featureBreakdown).toEqual([
      {
        name: 'Knurling // Ring Ø14 x 8.15 mm',
        timeSec: expect.closeTo(27, 4),
        featureType: 'Ring',
        count: 1,
        faceIds: [9],
      },
    ]);
    expect(lineDataGap(knurling)).toBeNull();
  });

  it('a knurl callout that states its pitch is fed that pitch: 30 TPI, or 0.8 mm as 25.4 / 0.8 TPI', () => {
    const [tpi30] = knurlsOnRings(
      [{ pattern: 'straight', tpi: 30, text: 'STRAIGHT KNURL 30 TPI' }],
      RINGS,
    );
    const byTpi = lineOf(cost(shaft({ knurls: [tpi30!] })).processLines, 'Knurling')!;
    expect(sec(byTpi)).toBeCloseTo(26, 4);
    expect(
      calculatorInputSteps(byTpi.calculationTrace!).find((s) => s.fieldName === 'TPI'),
    ).toMatchObject({
      value: 30,
      source: 'Drawing: the knurl callout "STRAIGHT KNURL 30 TPI" states 30 TPI',
    });
    const [metric] = knurlsOnRings(
      [{ pattern: 'diamond', pitchMm: 0.8, text: 'DIAMOND KNURL 0.8' }],
      RINGS,
    );
    expect(metric).toMatchObject({ tpi: expect.closeTo(31.75, 9), pitchMm: 0.8 });
    const byPitch = lineOf(cost(shaft({ knurls: [metric!] })).processLines, 'Knurling')!;
    expect(sec(byPitch)).toBeCloseTo(27, 4);
    expect(
      calculatorInputSteps(byPitch.calculationTrace!).find((s) => s.fieldName === 'TPI'),
    ).toMatchObject({
      value: expect.closeTo(31.75, 4),
      ref: { kind: 'calculation', name: 'Knurl TPI' },
    });
  });

  it("a knurl with no diameter to knurl is the line's named gap, never a guess", () => {
    const [nowhere] = knurlsOnRings([{ text: 'DIAMOND KNURL' }], []);
    const { processLines, warnings } = cost(shaft({ knurls: [nowhere!] }));
    const line = lineOf(processLines, 'Knurling')!;
    expect(line.cycleTimeMin).toBe(0);
    expect(line.physicsGap).toMatchObject({
      reason: expect.stringContaining(
        'the diameter knurled (the knurl callout "DIAMOND KNURL" names none',
      ),
    });
    expect(
      warnings.some((w) =>
        w.startsWith('Knurling not priced — missing real input: the diameter knurled'),
      ),
    ).toBe(true);
  });

  it('the operation names are the catalog\'s once it has Knurling (migration 1153): no "not database-confirmed" warning', () => {
    const realOperationCategories = {
      [LATHE]: [
        'End Facing',
        'Rough Turning',
        'Finish Turning',
        'Thread Turning',
        'Knurling',
        'Parting',
      ],
    };
    const split = splitExternalThreads(DRAWN_M12, RINGS, []);
    const { warnings } = cost(
      shaft({ knurls, externalThreads: split.external, realOperationCategories }),
    );
    expect(warnings.filter((w) => w.includes('not database-confirmed'))).toEqual([]);
  });
});

describe('with neither an external thread nor a knurl', () => {
  it('the lines are as they were', () => {
    const before = cost(shaft());
    const after = cost(shaft({ externalThreads: [], knurls: [] }));
    expect(after).toEqual(before);
    expect(before.processLines.map((l) => l.process)).not.toContain('Thread Turning');
    expect(before.processLines.map((l) => l.process)).not.toContain('Knurling');
  });

  it('with no bar the turning gap says why, and neither is priced', () => {
    const split = splitExternalThreads(DRAWN_M12, RINGS, []);
    const { processLines } = cost(
      shaft({
        blankResult: undefined,
        externalThreads: split.external,
        knurls: knurlsOnRings([{ text: 'KNURL' }], RINGS),
      }),
    );
    expect(processLines.map((l) => l.process)).not.toContain('Thread Turning');
    expect(processLines.map((l) => l.process)).not.toContain('Knurling');
  });
});

describe('on a multi-spindle', () => {
  it('the thread is chased and the knurl rolled from a cross slide, in the cycle', () => {
    const split = splitExternalThreads(DRAWN_M12, RINGS, []);
    const { processLines } = cost(
      shaft({
        externalThreads: split.external,
        knurls: knurlsOnRings([{ text: 'KNURL' }], RINGS),
      }),
    );
    const work = multiSpindleWork({
      lines: processLines,
      liveMilling: [],
      holes: [],
      threads: [],
      partLengthMm: 27,
      partVolumeMm3: 4000,
      turned: RINGS,
      barSectionAreaMm2: Math.PI * 64,
      stockLengthMm: 28,
    });
    expect(
      work.ops
        .filter((o) => o.name === 'Thread Turning' || o.name === 'Knurling')
        .map((o) => [o.name, o.slide, Math.round(o.seconds)]),
    ).toEqual([
      ['Thread Turning', 'od', 24],
      ['Knurling', 'od', 27],
    ]);
    expect(work.offMachine.map((l) => l.process)).not.toContain('Thread Turning');
  });
});

describe('the costing service', () => {
  const source = readFileSync(
    join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      '..',
      '..',
      'modules',
      'bom-items',
      'bom-item-costing.service.ts',
    ),
    'utf8',
  );
  const methodOf = (signature: string) => {
    const from = source.indexOf(signature);
    return source.slice(from, source.indexOf('\n  private ', from + 1));
  };

  it("the cost summary and the turned route comparison both take a turned part's threads from resolveTurnedThreading", () => {
    const from = source.indexOf('const baseCncInput: Omit<MachiningCostInput');
    const to = source.indexOf("if (family === 'turned' && isMultiSpindle(item)) {", from);
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    expect(source.slice(from, to).replace(/\s+/g, ' ')).toContain(
      'isTurnedFamily(family) ? this.resolveTurnedThreading(item, fg)',
    );
    expect(methodOf('private async buildTurnedRoutes(')).toContain(
      '...this.resolveTurnedThreading(item, fg),',
    );
    expect(source).toContain('turning: baseCncInput,');
  });
});

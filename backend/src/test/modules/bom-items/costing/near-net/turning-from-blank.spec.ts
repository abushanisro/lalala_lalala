import * as fs from 'fs';
import * as path from 'path';

import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { computeTurningCostSummary, holesByBlank, type MachineClassId, type MachiningCostInput } from '../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { cylindersToTurnFromBlank, type BlankTurningStock } from '../../../../../modules/bom-items/costing/machining/process/turned-diameters';
import { realCapabilityRules, realGroovingTable, realPartoffTable } from '../machining/real-reference-tables';
import { workbookFixture } from '../machining/workbook-fixture';

// A turned part that arrives as a near-net blank (a forged shaft): the lathe turns each diameter down from the blank's own surface over
// it, faces the ends the blank leaves stock on, and parts nothing off. The part is the golden case's shaft, so the reference data is real.
const CASE = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../golden/cases/machining-turned-shaft-from-forging.json'), 'utf8')) as {
  input: { part: Omit<MachiningCostInput, 'machiningCalculators' | 'capabilityRules' | 'workbook' | 'partoffTable' | 'groovingTable'> };
};
/** The case's blank and the stock it leaves for the lathe. */
function blankOfCase() {
  const blank = CASE.input.part.blankResult;
  if (!blank?.turningStock) throw new Error('the golden case is a part with a near-net blank');
  return { blank, stock: blank.turningStock };
}
const { blank: BLANK, stock: STOCK } = blankOfCase();

function turned(stock: Partial<BlankTurningStock> = {}, over: Partial<MachiningCostInput> = {}) {
  const part = CASE.input.part;
  return computeTurningCostSummary({
    ...part,
    blankResult: { ...BLANK, turningStock: { ...STOCK, ...stock } },
    machiningCalculators: specAsCalculators(), capabilityRules: realCapabilityRules(), workbook: workbookFixture(),
    partoffTable: realPartoffTable(), groovingTable: realGroovingTable(),
    ...over,
  }, '2_axis_lathe' as MachineClassId);
}
const line = (cost: ReturnType<typeof turned>, process: string) => cost.processLines.find((l) => l.process === process);
/** The minutes of a line the quote must have. */
const minutesOf = (cost: ReturnType<typeof turned>, process: string): number => {
  const found = line(cost, process);
  if (!found) throw new Error(`the quote has no ${process} line`);
  return found.cycleTimeMin;
};
const seed = (cost: ReturnType<typeof turned>, process: string, field: string) =>
  (line(cost, process)?.calculationTrace ?? []).filter((s) => s.fieldName.endsWith(field)).map((s) => s.value);

describe('a turned part machined from its near-net blank', () => {
  it('each diameter is turned down from the blank\'s surface over it: its own diameter plus the stock on each side', () => {
    const cost = turned();
    expect(seed(cost, 'Rough Turning', 'Bar Diameter')).toEqual([45, 36]);
    expect(seed(cost, 'Finish Turning', 'Bar Diameter')).toEqual([45, 36]);
    expect(line(cost, 'Rough Turning')?.cycleTimeMin).toBeGreaterThan(0);
    expect(cost.warnings.filter((w) => w.includes('not priced'))).toEqual([]);
  });

  it('more stock on a diameter is more roughing; the finishing cut does not change', () => {
    const [thin, thick] = [turned(), turned({ radialStockMm: { od_0: 2.5, od_1: 9 } })];
    expect(minutesOf(thick, 'Rough Turning')).toBeGreaterThan(minutesOf(thin, 'Rough Turning'));
    expect(minutesOf(thick, 'Finish Turning')).toBe(minutesOf(thin, 'Finish Turning'));
  });

  it('a diameter the blank already made is not turned', () => {
    const cost = turned({ radialStockMm: { od_0: 2.5 } });
    expect(seed(cost, 'Rough Turning', 'Bar Diameter')).toEqual([45]);
    expect(line(cost, 'Rough Turning')?.featureBreakdown?.map((f) => f.name)).toEqual(['Rough Turning // Ring Ø40 x 80 mm']);
  });

  it('a diameter whose stock was not read is named, and turning is not priced on a guess', () => {
    const cost = turned({ radialStockMm: { od_0: 2.5 }, notReadRingIds: ['od_1'] });
    expect(cost.warnings.find((w) => w.startsWith('Turning not priced'))).toContain("the stock the blank leaves over Ring Ø30 x 40 mm (not read from the blank's model)");
  });

  it('the ends are faced across the blank\'s largest diameter, over the greater of the stock on the two ends', () => {
    const cost = turned();
    expect(seed(cost, 'End Machining', 'Bar Diameter')).toEqual([45]);
    expect(seed(cost, 'End Machining', 'Facing Stock')).toEqual([2.5]);
    expect(seed(cost, 'End Machining', 'Faces')).toEqual([2]);
  });

  it('a blank that carries the part\'s through bore is faced as far as its own bore, then as far as the part\'s', () => {
    const part = CASE.input.part;
    const bored = (stock: Partial<BlankTurningStock>) => turned(stock, { turnedGeometry: part.turnedGeometry ? { ...part.turnedGeometry, throughBoreMm: 12 } : null });
    // The blank carries the Ø12 bore with 2 mm on its wall: its own bore is Ø8. The second end is faced after the bore is made: Ø12.
    const carried = bored({ throughBoreStockMm: 2 });
    expect(seed(carried, 'End Machining', 'Bore Diameter')).toEqual([8, 12]);
    expect(seed(carried, 'End Machining', 'Length of Cut')).toEqual([18.5, 16.5]);
    expect(seed(carried, 'End Machining', 'Faces')).toEqual([1, 1]);
    // A blank that is solid on the axis is faced to the centre first.
    const solid = bored({});
    expect(seed(solid, 'End Machining', 'Bore Diameter')).toEqual([0, 12]);
    expect(seed(solid, 'End Machining', 'Length of Cut')).toEqual([22.5, 16.5]);
    expect(minutesOf(carried, 'End Machining')).toBeLessThan(minutesOf(solid, 'End Machining'));
    expect(minutesOf(solid, 'End Machining')).toBeLessThan(minutesOf(turned(), 'End Machining'));
    // One end only: the first holding's, at the blank's own bore.
    const oneEnd = bored({ throughBoreStockMm: 2, endStockMm: [0, 3] });
    expect(seed(oneEnd, 'End Machining', 'Bore Diameter')).toEqual([8]);
    expect(seed(oneEnd, 'End Machining', 'Faces')).toEqual([1]);
  });

  it('only an end that carries stock is faced', () => {
    const cost = turned({ endStockMm: [0, 3] });
    expect(seed(cost, 'End Machining', 'Faces')).toEqual([1]);
    expect(seed(cost, 'End Machining', 'Facing Stock')).toEqual([3]);
    expect(minutesOf(cost, 'End Machining')).toBeLessThan(minutesOf(turned({ endStockMm: [3, 3] }), 'End Machining'));
  });

  it('a blank that made both ends leaves no facing, and the quote says so', () => {
    const cost = turned({ endStockMm: [0, 0] });
    expect(line(cost, 'End Machining')).toBeUndefined();
    expect(cost.warnings).toContain("The blank leaves no stock on the part's ends: they are left as the blank made them, and no end is faced.");
  });

  it('ends whose stock was not read are named, never faced on a guess', () => {
    const cost = turned({ endStockMm: null });
    expect(line(cost, 'End Machining')?.cycleTimeMin).toBe(0);
    expect(cost.warnings.find((w) => w.startsWith('End facing not priced'))).toContain("the stock the blank leaves on the part's ends");
  });

  it('nothing is parted off: a forging is one piece, not a length of bar', () => {
    expect(line(turned(), 'Parting')).toBeUndefined();
  });

  it('the metal bought is the blank\'s own weight', () => {
    const cost = turned();
    expect(cost.grossWeightKg).toBeCloseTo((173676 / 1e9) * 7850, 3);
  });

  it('a part whose turned diameters are not recognised cannot be turned from a blank, and says why', () => {
    const cost = turned({}, { turnedGeometry: { diameterMm: 40, lengthMm: 120, diameterSource: 'cad', lengthSource: 'cad', rings: [] } });
    expect(cost.warnings.find((w) => w.startsWith('Turning not priced'))).toContain("the part's turned diameters (none is recognised in its analysis");
  });
});

describe('the cylinders a lathe turns on a part from a near-net blank', () => {
  const ring = (id: string, diameterMm: number, lengthMm: number) => ({ id, diameterMm, lengthMm, faceIds: [] });
  const part = { diameterMm: 40, lengthMm: 120, diameterSource: 'cad', lengthSource: 'cad', rings: [ring('od_0', 40, 30), ring('od_1', 30, 60), ring('od_2', 40, 30)] };
  const stock = (radialStockMm: Record<string, number>): BlankTurningStock => ({ radialStockMm, notReadRingIds: [], endStockMm: null, source: 'blank' });

  it('are the Rings the blank leaves stock over, each from its own diameter plus twice that stock', () => {
    expect(cylindersToTurnFromBlank(part, stock({ od_0: 2, od_1: 4.25 })).map((c) => [c.label, c.fromBlank])).toEqual([
      ['Ring Ø40 x 30 mm', { diameterMm: 44, radialStockMm: 2 }],
      ['Ring Ø30 x 60 mm', { diameterMm: 38.5, radialStockMm: 4.25 }],
    ]);
  });

  it('two of one size are told apart, as from a bar', () => {
    expect(cylindersToTurnFromBlank(part, stock({ od_0: 2, od_2: 2 })).map((c) => c.label)).toEqual(['Ring Ø40 x 30 mm', 'Ring Ø40 x 30 mm (2)']);
  });

  it('a part with no Rings has none', () => {
    expect(cylindersToTurnFromBlank({ ...part, rings: [] }, stock({ od_0: 2 }))).toEqual([]);
  });
});

describe('a hole the near-net blank already carries is bored from the blank\'s own bore, not drilled from solid', () => {
  // The case's shaft with a Ø50 x 30 bore on its axis (a hollow shaft), named as one hole instance.
  const BORE = { diameter_mm: 50, count: 1, depth_mm: 30, occurrences: [{ featureId: 'SimpleHole-through_d50.0_c1', occurrenceIndex: 0 }] };
  const KEY = 'SimpleHole-through_d50.0_c1#0';
  const hollow = (boreStockMm?: Record<string, number>) => turned(boreStockMm ? { boreStockMm } : {}, { holeGroups: [BORE], holeCount: 1 });
  const rows = (cost: ReturnType<typeof turned>, process: string) => (line(cost, process)?.featureBreakdown ?? []).map((r) => r.name);

  it('from a blank that is solid there the bore is drilled at the largest drill and bored from it, as from any stock', () => {
    const cost = hollow();
    expect(rows(cost, 'Drilling')).toEqual(['Drilling // Hole Ø50 mm ×1']);
    expect(rows(cost, 'ID Turning')).toEqual(['ID Turning // Hole Ø50 mm ×1']);
    // The boring starts at the largest drill of the material's drilling table.
    expect(Number(seed(cost, 'ID Turning', 'Initial Diameter')[0])).toBeLessThan(50 - 2 * 3);
  });

  it('from a blank that carries the bore with 3 mm on the wall nothing is drilled, and the boring starts at the blank\'s bore', () => {
    const [solid, forged] = [hollow(), hollow({ [KEY]: 3 })];
    expect(line(forged, 'Drilling')).toBeUndefined();
    expect(rows(forged, 'ID Turning')).toEqual(['ID Turning // Hole Ø50 mm ×1']);
    expect(seed(forged, 'ID Turning', 'Initial Diameter')).toEqual([44]);
    const initial = (line(forged, 'ID Turning')?.calculationTrace ?? []).find((s) => s.fieldName.endsWith('Initial Diameter'));
    expect(initial?.source).toContain("the blank's own bore, 3 mm of stock on the radius of the Ø50 mm hole");
    // Less metal to bore, and no drilling: the hole takes less time than from solid.
    expect(minutesOf(forged, 'ID Turning')).toBeLessThan(minutesOf(solid, 'ID Turning'));
    expect(forged.warnings.filter((w) => /^(Drilling|ID Turning) not priced/.test(w))).toEqual([]);
  });

  it('a bore the blank made to size is not machined at all', () => {
    const cost = hollow({ [KEY]: 0 });
    expect(line(cost, 'Drilling')).toBeUndefined();
    expect(line(cost, 'ID Turning')).toBeUndefined();
    expect(cost.warnings.filter((w) => w.includes('Drilling'))).toEqual([]);
  });

  it('the holes of one size are told apart one by one: those the blank carries are bored, the others drilled', () => {
    const two = { diameter_mm: 12, count: 2, depth_mm: 20, occurrences: [{ featureId: 'h', occurrenceIndex: 0 }, { featureId: 'h', occurrenceIndex: 1 }] };
    const split = holesByBlank([two, { diameter_mm: 6, count: 3 }], { 'h#1': 1.5 }, 'the blank');
    expect(split.drilled).toEqual([{ ...two, count: 1, occurrences: [{ featureId: 'h', occurrenceIndex: 0 }] }, { diameter_mm: 6, count: 3 }]);
    expect(split.bored).toEqual([{ diameter_mm: 12, count: 1, depth_mm: 20, occurrences: [{ featureId: 'h', occurrenceIndex: 1 }], fromBlank: { source: 'the blank', stockMm: 1.5 } }]);
    expect(split.carried).toBe(1);
    // With no blank, or a blank that carries no hole, every hole is drilled as it was.
    expect(holesByBlank([two], null, '')).toEqual({ drilled: [two], bored: [], carried: 0 });
    expect(holesByBlank([two], {}, '')).toEqual({ drilled: [two], bored: [], carried: 0 });
  });
});

import { realStockMachiningReference } from './stock-test-data';
import {
  stockReference,
  type StockReference,
} from '../../../../../modules/bom-items/costing/stock/stock-reference';
import {
  autoStockForm,
  isStockOption,
  selectStock,
  stockOption,
  type StockOption,
  type StockPart,
  type StockSelection,
  type StockSettings,
} from '../../../../../modules/bom-items/costing/stock/stock-selection';

const reference = (replace: Record<string, string> = {}): StockReference => {
  const { reference: r, missing } = stockReference(realStockMachiningReference(replace));
  if (!r) throw new Error(missing.join('; '));
  return r;
};
const ref = reference();
const USA: StockSettings = {
  unitSystem: 'US',
  cutOff: 'saw',
  remnantMm: 152.4,
  allowanceMm: null,
};
const INDIA: StockSettings = { ...USA, unitSystem: 'metric' };
const option = (o: ReturnType<typeof stockOption>): StockOption => {
  if (!isStockOption(o)) throw new Error(o.unavailable);
  return o;
};
const chosen = (s: StockSelection): StockOption => {
  if (!s.chosen) throw new Error(s.fallback ?? 'no stock chosen');
  return s.chosen;
};
const cyl = (d: number, l: number) => (Math.PI / 4) * d * d * l;

const SHAFT: StockPart = {
  source: 'measured',
  family: 'mill_turn',
  lengthMm: 32,
  roundOdMm: 14,
  widthMm: 14,
  heightMm: 14,
  hexAcrossFlatsMm: null,
  boreMm: null,
  volumeMm3: 2646,
};
const STIFFENER: StockPart = {
  source: 'measured',
  family: 'milled',
  lengthMm: 159.5,
  roundOdMm: Math.hypot(42, 8),
  widthMm: 42,
  heightMm: 8,
  hexAcrossFlatsMm: null,
  boreMm: null,
  volumeMm3: 15209,
};
const WIDE: StockPart = {
  source: 'measured',
  family: 'milled',
  lengthMm: 300,
  roundOdMm: Math.hypot(200, 20),
  widthMm: 200,
  heightMm: 20,
  hexAcrossFlatsMm: null,
  boreMm: null,
  volumeMm3: 900000,
};
const HEX: StockPart = {
  source: 'measured',
  family: 'milled',
  lengthMm: 40,
  roundOdMm: 48 / Math.sqrt(3),
  widthMm: 48 / Math.sqrt(3),
  heightMm: 24,
  hexAcrossFlatsMm: 24,
  boreMm: null,
  volumeMm3: 18000,
};
const BUSHING: StockPart = {
  source: 'measured',
  family: 'turned',
  lengthMm: 50,
  roundOdMm: 40,
  widthMm: 40,
  heightMm: 40,
  hexAcrossFlatsMm: null,
  boreMm: 20,
  volumeMm3: cyl(40, 50) - cyl(20, 50),
};

describe('the stock rules of memory/Stock Maching and the project owner', () => {
  it('are read from its variables and tables, the allowance from migration 1280', () => {
    expect(ref.allowance).toEqual({ lengthWidthMm: 5, thicknessMm: 2.5 });
    expect(ref.hexAllowance).toEqual({ percent: 0, minMm: 0, maxMm: 3.175 });
    expect(ref).toMatchObject({
      idTrimAllowanceMm: 0,
      barLengthMm: 6096,
      kerfMm: 0.889,
      maxBundle: 18,
      scrapCredit: false,
      roughingTechnique: 'All Bulk Milling',
    });
    expect(ref.plate).toEqual({
      lengthMm: 914.4,
      widthMm: 457.2,
      triggerWidthMm: 152.4,
      triggerHeightOverWidth: 0.25,
    });
    expect(ref.preferredSizes.US).toHaveLength(321);
    expect(ref.preferredSizes.metric).toHaveLength(86);
    expect(ref.preferredSizes.US.find((s) => s.sizeMm === 15.875)?.label).toBe('5/8"');
    expect(ref.partingRings).toEqual([
      { diameterMm: 25, ringWidthMm: 2.5 },
      { diameterMm: 50, ringWidthMm: 5 },
      { diameterMm: 110, ringWidthMm: 8 },
    ]);
  });

  it('names what the data lacks, and the migration that stages the allowance rule', () => {
    const { reference: none, missing } = stockReference(
      realStockMachiningReference({ bandSawKerf: '', stockThicknessAllowance: '' }),
    );
    expect(none).toBeNull();
    expect(missing).toEqual([
      'Stock Machining variable stockThicknessAllowance (migration 1280)',
      'Stock Machining variable bandSawKerf',
    ]);
  });
});

describe("the form a part's shape asks for", () => {
  it('a turned part and a part a circle holds tighter take round bar; a hexagon hex bar; a wide thin part plate; any other a rectangular bar', () => {
    expect(autoStockForm(SHAFT, ref).form).toBe('round_bar');
    expect(autoStockForm(BUSHING, ref).form).toBe('round_bar');
    expect(autoStockForm({ ...SHAFT, family: 'milled' }, ref)).toMatchObject({
      form: 'round_bar',
    });
    expect(autoStockForm(HEX, ref).form).toBe('hex_bar');
    expect(autoStockForm(WIDE, ref).form).toBe('plate');
    expect(autoStockForm(WIDE, ref).basis).toContain('minPlateTriggerWidth 152.4');
    expect(autoStockForm(STIFFENER, ref).form).toBe('rectangular_bar');
    expect(autoStockForm({ ...WIDE, heightMm: 60 }, ref).form).toBe('rectangular_bar');
  });
});

const FLARE: StockPart = {
  source: 'measured',
  family: 'milled',
  lengthMm: 50.9019,
  roundOdMm: Math.hypot(33.5, 32.483),
  widthMm: 33.5,
  heightMm: 32.483,
  hexAcrossFlatsMm: null,
  boreMm: null,
  volumeMm3: 14347.03,
};

describe("the project owner's allowance: 5 mm on each end and each side of the width, 2.5 mm on each face of the thinnest side", () => {
  it('a 50.9 x 33.5 x 32.48 mm part needs 60.9 x 43.5 x 37.48 mm: a 45 x 40 mm bar cut to 65 mm, never a 40 mm square bar', () => {
    const s = selectStock(FLARE, ref, INDIA);
    expect(s.rule.form).toBe('rectangular_bar');
    const bar = chosen(s);
    expect(bar).toMatchObject({
      form: 'rectangular_bar',
      sizeLabel: '45 mm x 40 mm rectangular bar',
      aMm: 45,
      bMm: 40,
      allowance: { endMm: 5, widthMm: 5, heightMm: 2.5, setInCostGuide: false },
    });
    expect(bar.requiredAMm).toBeCloseTo(43.5, 9);
    expect(bar.requiredBMm).toBeCloseTo(37.483, 9);
    expect(bar.requiredLengthMm).toBeCloseTo(60.9019, 9);
    expect(bar.blank.lengthMm).toBe(65);
    expect(bar.endAllowanceMm).toBeCloseTo((65 - 50.9019) / 2, 9);
    const square = chosen(selectStock(FLARE, ref, INDIA, 'square_bar'));
    expect(square).toMatchObject({ sizeLabel: '45 mm x 45 mm square bar', aMm: 45 });
    expect(square.blank.lengthMm).toBe(65);
    for (const o of s.options.filter(isStockOption))
      expect(Math.min(o.aMm, o.bMm ?? o.aMm)).toBeGreaterThan(37.483);
  });

  it("a part whose length is its thinnest side takes the 2.5 mm on its two ends and 5 mm on every side of its section", () => {
    const disc: StockPart = {
      ...STIFFENER,
      lengthMm: 10,
      widthMm: 80,
      heightMm: 60,
      roundOdMm: 100,
    };
    const bar = option(stockOption('rectangular_bar', disc, ref, INDIA));
    expect(bar.allowance).toEqual({
      endMm: 2.5,
      widthMm: 5,
      heightMm: 5,
      setInCostGuide: false,
    });
    expect(bar).toMatchObject({ sizeLabel: '90 mm x 70 mm rectangular bar' });
    expect(bar.blank.lengthMm).toBe(16);
  });
});

describe('bar stock: the size, the piece and what a bar yields', () => {
  it('the shaft on round bar: Ø14 + 2 x 2.5 is 3/4 in in the USA and 20 mm in India; the piece 32 + 2 x 5 is a 1.75 in length; a 6096 mm bar makes 131', () => {
    const usa = selectStock(SHAFT, ref, USA);
    expect(usa.rule.form).toBe('round_bar');
    const bar = chosen(usa);
    expect(bar).toMatchObject({
      form: 'round_bar',
      sizeLabel: '3/4" round bar',
      aMm: 19.05,
      requiredAMm: 19,
      requiredLengthMm: 42,
      allowance: { endMm: 5, widthMm: 2.5, heightMm: 2.5, setInCostGuide: false },
      cutWidthMm: 0.889,
    });
    const area = (Math.PI / 4) * 19.05 ** 2;
    expect(bar.sectionAreaMm2).toBeCloseTo(area, 9);
    expect(bar.blank.lengthMm).toBe(44.45);
    expect(bar.endAllowanceMm).toBeCloseTo((44.45 - 32) / 2, 9);
    expect(bar.blank.volumeMm3).toBeCloseTo(area * 44.45, 6);
    expect(bar.stock).toEqual({
      lengthMm: 6096,
      widthMm: null,
      partsPerStock: 131,
      virtual: false,
    });
    expect(bar.purchasedVolumeMm3).toBeCloseTo((area * 6096) / 131, 6);
    expect(bar.utilizationPct).toBeCloseTo((2646 / ((area * 6096) / 131)) * 100, 6);
    expect(bar.saw).toEqual({ cutAreaMm2: area, widthMm: 19.05, heightMm: 19.05 });
    const india = chosen(selectStock(SHAFT, ref, INDIA));
    expect(india).toMatchObject({ sizeLabel: '20 mm round bar', aMm: 20 });
    expect(india.blank.lengthMm).toBe(45);
  });

  it('the stiffener on rectangular bar: 42 + 10 and 8 + 5 are 2.25 x 9/16 in; the piece 169.5 is 7 in; a bar makes 33', () => {
    const s = selectStock(STIFFENER, ref, USA);
    expect(s.rule).toMatchObject({ form: 'rectangular_bar' });
    expect(s.chosen).toMatchObject({
      form: 'rectangular_bar',
      sizeLabel: '2.25" x 9/16" rectangular bar',
      aMm: 57.15,
      bMm: 14.2875,
      requiredAMm: 52,
      requiredBMm: 13,
    });
    expect(chosen(s).blank.lengthMm).toBe(177.8);
    expect(chosen(s).stock.partsPerStock).toBe(33);
    expect(chosen(s).purchasedVolumeMm3).toBeCloseTo((57.15 * 14.2875 * 6096) / 33, 6);
    expect(chosen(s).saw).toEqual({
      cutAreaMm2: 57.15 * 14.2875,
      widthMm: 57.15,
      heightMm: 14.2875,
    });
    const india = chosen(selectStock(STIFFENER, ref, INDIA));
    expect(india).toMatchObject({ sizeLabel: '55 mm x 16 mm rectangular bar' });
    expect(india.blank.lengthMm).toBe(170);
  });

  it('a rectangular bar whose two sides take the same size is a square bar', () => {
    const s = selectStock(
      {
        ...STIFFENER,
        widthMm: 34,
        heightMm: 34,
        roundOdMm: Math.hypot(34, 34),
        lengthMm: 100,
      },
      ref,
      USA,
    );
    expect(s.rule.form).toBe('square_bar');
    expect(s.chosen).toMatchObject({
      form: 'square_bar',
      sizeLabel: '1.75" x 1.75" square bar',
      aMm: 44.45,
    });
    expect(chosen(s).sectionAreaMm2).toBeCloseTo(44.45 ** 2, 9);
  });

  it("a hex part on hex bar: no stock on the flats (the data's hex rule), the next preferred size across them, 5 mm on each end", () => {
    const hex = chosen(selectStock(HEX, ref, USA));
    expect(hex).toMatchObject({
      form: 'hex_bar',
      sizeLabel: '1" A/F hex bar',
      aMm: 25.4,
      requiredAMm: 24,
      allowance: { endMm: 5, widthMm: 0, heightMm: 0, setInCostGuide: false },
    });
    expect(hex.sectionAreaMm2).toBeCloseTo((Math.sqrt(3) / 2) * 25.4 ** 2, 9);
    expect(hex.blank.lengthMm).toBe(50.8);
    expect(hex.saw.widthMm).toBeCloseTo((2 * 25.4) / Math.sqrt(3), 9);
    expect(hex.saw.heightMm).toBe(25.4);
    expect(selectStock(HEX, ref, INDIA).chosen).toMatchObject({
      sizeLabel: '25 mm A/F hex bar',
      aMm: 25,
    });
  });

  it("a bushing is offered tube beside its round bar: the OD up to a preferred size, the bore down to one inside the part's", () => {
    const s = selectStock(BUSHING, ref, USA);
    expect(s.chosen).toMatchObject({ form: 'round_bar', sizeLabel: '2" round bar' });
    const tube = option(s.options.find((o) => o.form === 'round_tube')!);
    expect(tube).toMatchObject({
      aMm: 50.8,
      bMm: 19.05,
      sizeLabel: '2" x 3/4" bore round tube',
    });
    expect(tube.sectionAreaMm2).toBeCloseTo((Math.PI / 4) * (50.8 ** 2 - 19.05 ** 2), 9);
    expect(
      selectStock(SHAFT, ref, USA).options.find((o) => o.form === 'round_tube'),
    ).toEqual({
      form: 'round_tube',
      unavailable: expect.stringContaining('this part has none'),
    });
  });

  it("a bar-fed lathe parts the piece off: the parting ring's width replaces the kerf", () => {
    const bar = chosen(selectStock(SHAFT, ref, { ...USA, cutOff: 'parting' }));
    expect(bar.cutWidthMm).toBe(2.5);
    expect(bar.stock.partsPerStock).toBe(126);
  });

  it("the Cost Guide's allowance replaces the rule on every side and end, and says so; the sizes stay preferred sizes", () => {
    const exact = chosen(selectStock(SHAFT, ref, { ...USA, allowanceMm: 0 }));
    expect(exact).toMatchObject({
      aMm: 14.2875,
      allowance: { endMm: 0, widthMm: 0, heightMm: 0, setInCostGuide: true },
      sizeLabel: '9/16" round bar',
    });
    expect(exact.blank.lengthMm).toBe(38.1);
    expect(exact.notes).toEqual([
      'Stock on each side and each end set in the Cost Guide: 0 mm.',
    ]);
    expect(
      chosen(selectStock(SHAFT, ref, { ...USA, remnantMm: 300 })).stock.partsPerStock,
    ).toBe(127);
  });
});

describe('plate stock', () => {
  it('a wide thin part: thickness, length and width each the next preferred size, blanks in a grid on the standard plate a kerf apart', () => {
    const s = selectStock(WIDE, ref, USA);
    expect(s.rule.form).toBe('plate');
    const plate = chosen(s);
    expect(plate).toMatchObject({
      form: 'plate',
      aMm: 25.4,
      requiredAMm: 25,
      requiredBMm: 210,
      requiredLengthMm: 310,
      allowance: { endMm: 5, widthMm: 5, heightMm: 2.5, setInCostGuide: false },
      sizeLabel: '1" plate, 12.5" x 8.5" blank',
      sectionAreaMm2: null,
    });
    expect(plate.blank).toEqual({
      lengthMm: 317.5,
      widthMm: 215.9,
      thicknessMm: 25.4,
      volumeMm3: 317.5 * 215.9 * 25.4,
    });
    expect(plate.stock).toEqual({
      lengthMm: 914.4,
      widthMm: 457.2,
      partsPerStock: 4,
      virtual: false,
    });
    expect(plate.purchasedVolumeMm3).toBeCloseTo((914.4 * 457.2 * 25.4) / 4, 6);
    expect(plate.saw.cutAreaMm2).toBeCloseTo(25.4 * (317.5 + 215.9), 9);
    expect(plate.saw.heightMm).toBe(25.4);
    expect(selectStock(WIDE, ref, INDIA).chosen).toMatchObject({
      sizeLabel: '25 mm plate, 320 mm x 220 mm blank',
    });
  });

  it('a blank the standard plate cannot hold is cut from a plate of its own size, and says so', () => {
    const big = chosen(selectStock(
      {
        ...WIDE,
        lengthMm: 1200,
        widthMm: 500,
        heightMm: 20,
        roundOdMm: Math.hypot(500, 20),
      },
      ref,
      USA,
    ));
    expect(big.stock).toMatchObject({
      partsPerStock: 1,
      virtual: true,
      lengthMm: 1219.2,
      widthMm: 533.4,
    });
    expect(big.notes.join(' ')).toContain(
      'larger than the standard 914.4 x 457.2 mm plate',
    );
  });
});

describe('a form that cannot hold the part', () => {
  it('falls back to a billet cut from plate, with the reason; a set form that fits is used as set', () => {
    const long = selectStock({ ...SHAFT, lengthMm: 6100 }, ref, USA);
    expect(long.chosen).toMatchObject({ form: 'billet' });
    expect(long.fallback).toContain(
      "The part's round bar is not available: the part takes 6121.4 mm of bar",
    );
    expect(long.fallback).toContain('Priced as a billet cut from plate.');
    const round = selectStock(STIFFENER, ref, USA, 'round_bar');
    expect(round).toMatchObject({ fallback: null, rule: { form: 'rectangular_bar' } });
    expect(round.chosen).toMatchObject({ form: 'round_bar', sizeLabel: '2" round bar' });
    const tube = selectStock(SHAFT, ref, USA, 'round_tube');
    expect(tube.chosen).toMatchObject({ form: 'billet' });
    expect(tube.fallback).toMatch(
      /^The Cost Guide's round tube is not available: a tube is stock for a part with a bore/,
    );
  });

  it('every form is returned, each with its stock or why it is not offered; every size is a preferred size', () => {
    const s = selectStock(STIFFENER, ref, USA);
    expect(s.options.map((o) => o.form)).toEqual([
      'round_bar',
      'hex_bar',
      'rectangular_bar',
      'square_bar',
      'plate',
      'round_tube',
      'billet',
    ]);
    expect(s.options.filter(isStockOption).map((o) => o.form)).toEqual([
      'round_bar',
      'hex_bar',
      'rectangular_bar',
      'square_bar',
      'plate',
      'billet',
    ]);
    expect(option(s.options.find((o) => o.form === 'billet')!)).toMatchObject({
      sizeLabel: '7" x 2.25" x 9/16" billet',
    });
    const preferred = new Set(ref.preferredSizes.US.map((p) => p.sizeMm));
    for (const o of s.options.filter(isStockOption)) {
      for (const size of [o.aMm, o.bMm, o.blank.lengthMm, o.blank.widthMm])
        if (size != null) expect(preferred.has(size)).toBe(true);
    }
  });
});

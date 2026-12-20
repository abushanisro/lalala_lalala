import {
  measureDrawing,
  sheetMeasureOf,
  sheetShapeOf,
} from '../../../modules/drawing-readings/drawing-measure';
import {
  bendLengthsOf,
  blankWeightG,
  chooseFlat,
  keptSheetFrom,
  rectangleDxf,
  sheetMetalFromAi,
  sheetSummaryKeys,
  SheetMetalReadingError,
  type FlatCandidate,
  type KeptSheetReading,
  type SheetPartFacts,
} from '../../../modules/drawing-readings/drawing-sheet-metal';

const ALUMINIUM = 2700;

const candidate = (over: Partial<FlatCandidate> = {}): FlatCandidate => ({
  page: 2,
  view: 'v1',
  flatTitled: false,
  scaleFrom: 'dimensions',
  lengthMm: 200,
  widthMm: 50,
  areaMm2: 10_000,
  netAreaMm2: 9_500,
  cutLengthMm: 600,
  pierceCount: 2,
  outline: [
    [0, 0],
    [200, 0],
    [200, 50],
    [0, 50],
  ],
  holes: [{ kind: 'circle', x: 20, y: 25, diameterMm: 11 }],
  sizeChecks: [{ text: '(200)', valueMm: 200, along: 'x', measuredMm: 200 }],
  dxf: '0\nSECTION\n0\nEOF\n',
  ...over,
});

const facts = (over: Partial<SheetPartFacts> = {}): SheetPartFacts => ({
  thicknessMm: 5,
  densityKgM3: ALUMINIUM,
  weightG: blankWeightG(9_500, 5, ALUMINIUM),
  stock: { form: 'flat_bar', thicknessMm: 5, widthMm: 50, stated: 'FLAT BAR 5x50' },
  holes: [{ diameterMm: 11, depthMm: null, count: 2, thread: null }],
  envelopeMm: [150, 50],
  flatSizeMm: null,
  bendCount: 2,
  ...over,
});

describe('sheetMetalFromAi', () => {
  it('keeps what the drawing states and clamps the rest', () => {
    const read = sheetMetalFromAi({
      stock: { form: 'flat_bar', thicknessMm: 5, widthMm: 50, stated: ' FLAT 5x50 ' },
      bends: [
        { angleDeg: 90, insideRadiusMm: 8, lengthMm: null, count: 2, stated: 'R8' },
        { angleDeg: 400, insideRadiusMm: -1, lengthMm: 50, count: 0, stated: '' },
      ],
      inserts: [{ kind: 'nut', size: 'M8', count: 3, stated: 'M8 PRESS NUT' }],
      otherWork: [{ kind: 'machined', count: 1, stated: 'milled step' }],
      coating: 'tin plated',
      unsure: ['bend radius'],
    });
    expect(read.stock).toEqual({
      form: 'flat_bar',
      thicknessMm: 5,
      widthMm: 50,
      stated: 'FLAT 5x50',
    });
    expect(read.bends[1]).toEqual({
      angleDeg: null,
      insideRadiusMm: null,
      lengthMm: 50,
      count: 1,
      stated: '',
    });
    expect(read.inserts[0]?.count).toBe(3);
    expect(read.coating).toBe('tin plated');
  });

  it('refuses an answer that is not a sheet metal reading', () => {
    expect(() => sheetMetalFromAi({ bends: [] })).toThrow(SheetMetalReadingError);
  });
});

describe('chooseFlat', () => {
  it('takes the view titled as a flat pattern and checks it against the stated weight', () => {
    const titled = candidate({ flatTitled: true });
    const { flat, dxf } = chooseFlat(
      { version: 'flat_v1', flat: titled, candidates: [titled] },
      facts(),
    );
    expect(flat?.source).toBe('drawing_flat_view');
    expect(flat?.weight?.agrees).toBe(true);
    expect(dxf).toBe(titled.dxf);
  });

  it('says when the titled flat pattern does not weigh what the drawing states', () => {
    const titled = candidate({ flatTitled: true });
    const { flat } = chooseFlat(
      { version: 'flat_v1', flat: titled, candidates: [titled] },
      facts({ weightG: 2 * blankWeightG(9_500, 5, ALUMINIUM) }),
    );
    expect(flat?.weight?.agrees).toBe(false);
    expect(flat?.note).toMatch(/under/);
  });

  it('does not take a titled flat pattern that weighs half or less of what the drawing states: it is a misread view', () => {
    const tiny = candidate({
      flatTitled: true,
      view: 'v9',
      lengthMm: 20,
      widthMm: 13,
      netAreaMm2: 200,
    });
    const blank = candidate({ view: 'v4' });
    const { flat } = chooseFlat(
      { version: 'flat_v1', flat: tiny, candidates: [tiny, blank] },
      facts(),
    );
    expect(flat?.view).toBe('v4');
    expect(flat?.source).toBe('drawing_view');
  });

  it('picks the largest view that weighs what the drawing states, never a side view', () => {
    const side = candidate({ view: 'v2', lengthMm: 200, widthMm: 5, netAreaMm2: 9_500 });
    const plan = candidate({ view: 'v3', lengthMm: 150, widthMm: 50, netAreaMm2: 7_000 });
    const blank = candidate({ view: 'v4' });
    const { flat } = chooseFlat(
      { version: 'flat_v1', flat: null, candidates: [side, plan, blank] },
      facts(),
    );
    expect(flat?.source).toBe('drawing_view');
    expect(flat?.view).toBe('v4');
  });

  it('takes the view of a flat part that has its stated size, also when pressed-in hardware makes it heavier', () => {
    const plan = candidate({
      view: 'v5',
      lengthMm: 785.5,
      widthMm: 120,
      netAreaMm2: 90_000,
    });
    const { flat } = chooseFlat(
      { version: 'flat_v1', flat: null, candidates: [candidate(), plan] },
      facts({
        bendCount: 0,
        flatSizeMm: [785.5, 120],
        weightG: 1.1 * blankWeightG(90_000, 5, ALUMINIUM),
      }),
    );
    expect(flat?.view).toBe('v5');
    expect(flat?.weight?.agrees).toBe(false);
  });

  it("never takes a bent part's view by its size alone", () => {
    const plan = candidate({
      view: 'v5',
      lengthMm: 785.5,
      widthMm: 120,
      netAreaMm2: 90_000,
    });
    const { flat } = chooseFlat(
      { version: 'flat_v1', flat: null, candidates: [plan] },
      facts({ flatSizeMm: [785.5, 120], weightG: null }),
    );
    expect(flat).toBeNull();
  });

  it("works a flat bar's developed length out from its stated weight when no view is the blank", () => {
    const holes = 2 * (Math.PI / 4) * 11 ** 2;
    const net = 12_000;
    const { flat, dxf } = chooseFlat(
      { version: 'flat_v1', flat: null, candidates: [candidate({ netAreaMm2: 7_000 })] },
      facts({ weightG: blankWeightG(net, 5, ALUMINIUM) }),
    );
    expect(flat?.source).toBe('drawing_weight');
    expect(flat?.lengthMm).toBeCloseTo((net + holes) / 50, 1);
    expect(flat?.widthMm).toBe(50);
    expect(flat?.netAreaMm2).toBeCloseTo(net, 0);
    expect(flat?.pierceCount).toBe(2);
    expect(flat?.outline).toBeNull();
    expect(dxf).toContain('OUTLINE');
  });

  it('refuses a developed length shorter than the folded part', () => {
    const { flat, why } = chooseFlat(
      { version: 'flat_v1', flat: null, candidates: [] },
      facts({ weightG: blankWeightG(2_000, 5, ALUMINIUM), envelopeMm: [150, 50] }),
    );
    expect(flat).toBeNull();
    expect(why).toMatch(/No view/);
  });

  it('gives no blank for sheet stock with no flat view', () => {
    const { flat } = chooseFlat(
      { version: 'flat_v1', flat: null, candidates: [] },
      facts({
        stock: { form: 'sheet', thicknessMm: 5, widthMm: null, stated: 'SHEET 5' },
      }),
    );
    expect(flat).toBeNull();
  });
});

const kept = (over: Partial<KeptSheetReading> = {}): KeptSheetReading => ({
  version: '1',
  stock: { form: 'flat_bar', thicknessMm: 5, widthMm: 50, stated: 'FLAT 5x50' },
  thicknessMm: 5,
  bends: [{ angleDeg: 90, insideRadiusMm: 8, lengthMm: null, count: 2, stated: '' }],
  inserts: [],
  otherWork: [],
  coating: null,
  flat: chooseFlat(
    { version: 'flat_v1', flat: candidate({ flatTitled: true }), candidates: [] },
    facts(),
  ).flat,
  flatWhy: '',
  unsure: [],
  readAt: '2026-12-20T00:00:00.000Z',
  ...over,
});

describe('sheetSummaryKeys', () => {
  it("gives the engines the drawing's blank, cut, pierces and bends", () => {
    const keys = sheetSummaryKeys(kept());
    expect(keys).toMatchObject({
      sheetThicknessMm: 5,
      flatPatternAreaMm2: 9_500,
      flatPatternAreaMethod: 'drawing_flat_view',
      flatPatternBoundingLengthMm: 200,
      flatPatternBoundingWidthMm: 50,
      flatPatternOutlineSource: 'drawing_flat_view',
      cutLengthMm: 600,
      pierceCount: 2,
      bendCount: 2,
      bendLengths: [50, 50],
      flatPatternHolesMm: [{ cx_mm: 20, cy_mm: 25, diameter_mm: 11 }],
    });
    expect((keys.flatPatternOutlinePointsMm as number[][]).length).toBe(4);
  });

  it('marks a blank with no outline as unavailable for true-shape nesting', () => {
    const before = kept().flat;
    if (!before) throw new Error('the titled view gives a blank');
    const flat = { ...before, outline: null, source: 'drawing_weight' as const };
    expect(sheetSummaryKeys(kept({ flat })).flatPatternOutlineSource).toBe('unavailable');
  });

  it('takes a bend line as long as the stated bend, else the bar width', () => {
    expect(
      bendLengthsOf(
        kept({
          bends: [
            { angleDeg: 90, insideRadiusMm: 8, lengthMm: 30, count: 1, stated: '' },
          ],
        }),
      ),
    ).toEqual([30]);
  });

  it('is read back as kept', () => {
    const back = keptSheetFrom(JSON.parse(JSON.stringify(kept())));
    expect(back?.flat?.netAreaMm2).toBe(9_500);
    expect(back?.bends[0]?.count).toBe(2);
    expect(keptSheetFrom({ version: 1 })).toBeNull();
  });
});

describe('sheet measure', () => {
  it('measures the part from its flat blank: volume is the net blank times the thickness', () => {
    const sheet = kept();
    const shape = sheetShapeOf(
      { kind: 'block', lengthMm: 150, widthMm: 50, heightMm: 60 },
      sheet,
    );
    expect(shape).toEqual({ kind: 'sheet', lengthMm: 200, widthMm: 50, thicknessMm: 5 });
    const measured = shape ? measureDrawing(shape, []) : null;
    if (!measured) throw new Error('a sheet shape is measured');
    const m = sheetMeasureOf(measured, sheet);
    expect(m.volumeMm3).toBeCloseTo(9_500 * 5, 3);
    expect(m.working.at(-1)?.label).toBe('Flat blank from the drawing');
  });

  it('leaves the measure as it is without a flat blank', () => {
    const m = measureDrawing(
      { kind: 'sheet', lengthMm: 100, widthMm: 40, thicknessMm: 2 },
      [],
    );
    if (!m) throw new Error('a sheet shape is measured');
    expect(sheetMeasureOf(m, kept({ flat: null }))).toBe(m);
  });
});

describe('rectangleDxf', () => {
  it('writes four closed lines', () => {
    const dxf = rectangleDxf(120, 40);
    expect(dxf.match(/\nLINE\n/g)).toHaveLength(4);
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true);
  });
});

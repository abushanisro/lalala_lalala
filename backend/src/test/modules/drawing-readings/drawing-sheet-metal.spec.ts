import {
  measureDrawing,
  sheetMeasureOf,
  sheetShapeOf,
} from '../../../modules/drawing-readings/drawing-measure';
import {
  bendLengthsOf,
  blankWeightG,
  chooseFlat,
  customerDxfPath,
  keptSheetFrom,
  rectangleDxf,
  sheetFeaturesOf,
  sheetMetalFromAi,
  sheetSummaryKeys,
  SheetMetalReadingError,
  type DxfFlatRead,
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
  bends: [{ angleDeg: 90, insideRadiusMm: 8, lengthMm: null, count: 2, stated: '' }],
  legs: [],
  legsMeasuredTo: 'not_stated',
  dxf: null,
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
  legs: [],
  legsMeasuredTo: 'not_stated',
  coating: null,
  flat: chooseFlat(
    { version: 'flat_v1', flat: candidate({ flatTitled: true }), candidates: [] },
    facts(),
  ).flat,
  flatWhy: '',
  dxfPath: null,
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

describe('chooseFlat: a blank developed from the bends (DIN 6935)', () => {
  const none = { version: 'flat_v1', flat: null, candidates: [] };
  const uBar = {
    bends: [{ angleDeg: 90, insideRadiusMm: 8, lengthMm: null, count: 2, stated: '' }],
    legs: [100, 60, 100],
    legsMeasuredTo: 'outside' as const,
  };
  const k = (0.65 + 0.5 * Math.log10(8 / 5)) / 2;
  const length = 260 + 2 * ((Math.PI / 2) * (8 + k * 5) - 2 * 13);
  const holes = 2 * (Math.PI / 4) * 121;
  const net = length * 50 - holes;

  it('develops a U bar from its straight lengths when the weight agrees', () => {
    const { flat, dxf } = chooseFlat(
      none,
      facts({ ...uBar, weightG: blankWeightG(net, 5, ALUMINIUM) }),
    );
    expect(flat?.source).toBe('drawing_bends');
    expect(flat?.lengthMm).toBeCloseTo(length, 1);
    expect(flat?.widthMm).toBe(50);
    expect(flat?.netAreaMm2).toBeCloseTo(net, 0);
    expect(flat?.weight?.agrees).toBe(true);
    expect(flat?.note).toContain('DIN 6935:2011-10');
    expect(flat?.note).toContain('written for cold bending of flat rolled steel');
    expect(dxf).toContain('LINE');
  });

  it('says nothing about steel for a steel part', () => {
    const { flat } = chooseFlat(
      none,
      facts({ ...uBar, densityKgM3: 7850, weightG: null }),
    );
    expect(flat?.source).toBe('drawing_bends');
    expect(flat?.note).not.toContain('written for cold bending');
  });

  it('uses the stated weight when the developed bends do not weigh it', () => {
    const { flat } = chooseFlat(none, facts({ ...uBar }));
    expect(flat?.source).toBe('drawing_weight');
    expect(flat?.note).toMatch(
      /Developed from its bends by DIN 6935:2011-10 it would be [\d.]+ mm long/,
    );
  });

  it('names what is missing instead of guessing a radius', () => {
    const { flat, why } = chooseFlat(
      none,
      facts({
        ...uBar,
        weightG: null,
        bends: [
          { angleDeg: 90, insideRadiusMm: null, lengthMm: null, count: 2, stated: '' },
        ],
      }),
    );
    expect(flat).toBeNull();
    expect(why).toContain(
      'its bends cannot be developed: the drawing states no inside radius for 2 of its 2 bends',
    );
  });
});

describe("chooseFlat: the part's own DXF", () => {
  const read = (over: Partial<DxfFlatRead> = {}): DxfFlatRead => ({
    ok: true,
    why: '',
    units: { unit: 'millimetres', stated: true },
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
    holes: [],
    bendLinesMm: [50, 50],
    unread: [],
    ...over,
  });

  it('comes first and keeps its bend lines', () => {
    const { flat, dxf } = chooseFlat(
      { version: 'flat_v1', flat: candidate({ flatTitled: true }), candidates: [] },
      facts({ dxf: read() }),
    );
    expect(flat?.source).toBe('dxf');
    expect(flat?.bendLinesMm).toEqual([50, 50]);
    expect(dxf).toBeNull();
  });

  it('is not used when its units are not stated and nothing on the drawing confirms them', () => {
    const { flat } = chooseFlat(
      { version: 'flat_v1', flat: candidate({ flatTitled: true }), candidates: [] },
      facts({
        weightG: null,
        dxf: read({ units: { unit: 'not stated', stated: false } }),
      }),
    );
    expect(flat?.source).toBe('drawing_flat_view');
  });

  it('is read as millimetres with no units when the stated weight agrees', () => {
    const { flat } = chooseFlat(
      null,
      facts({ dxf: read({ units: { unit: 'not stated', stated: false } }) }),
    );
    expect(flat?.source).toBe('dxf');
    expect(flat?.note).toContain('read as millimetres because its weight agrees');
  });
});

describe('chooseFlat: a flat part with no outline measured', () => {
  it('takes its stated size as a rectangle, and says so', () => {
    const { flat } = chooseFlat(
      null,
      facts({
        bendCount: 0,
        bends: [],
        weightG: null,
        flatSizeMm: [200, 50],
        stock: { form: 'sheet', thicknessMm: 5, widthMm: null, stated: 'SHEET 5' },
      }),
    );
    expect(flat?.source).toBe('drawing_size');
    expect(flat?.areaMm2).toBe(10_000);
    expect(flat?.note).toContain('costed as its bounding rectangle');
  });
});

describe('customerDxfPath', () => {
  it("is the part's DXF unless this reading wrote it", () => {
    expect(customerDxfPath(null, null)).toBeNull();
    expect(customerDxfPath('a/1_theirs.dxf.gz', null)).toBe('a/1_theirs.dxf.gz');
    expect(customerDxfPath('a/1_part-flat-pattern.dxf.gz', null)).toBeNull();
    expect(customerDxfPath('a/2_mine.dxf.gz', { dxfPath: 'a/2_mine.dxf.gz' })).toBeNull();
    expect(
      customerDxfPath('a/3_part-flat-pattern.dxf.gz', { dxfPath: 'a/2_mine.dxf.gz' }),
    ).toBe('a/3_part-flat-pattern.dxf.gz');
  });
});

describe('sheetMetalFromAi: straight lengths', () => {
  it('keeps the legs only when every one is a length', () => {
    const base = { stock: { form: 'flat_bar' }, bends: [], inserts: [], otherWork: [] };
    expect(
      sheetMetalFromAi({ ...base, legs: [10, 20], legsMeasuredTo: 'inside' }),
    ).toMatchObject({
      legs: [10, 20],
      legsMeasuredTo: 'inside',
    });
    expect(sheetMetalFromAi({ ...base, legs: [10, -1] }).legs).toEqual([]);
    expect(sheetMetalFromAi(base)).toMatchObject({
      legs: [],
      legsMeasuredTo: 'not_stated',
    });
  });
});

describe('sheetFeaturesOf', () => {
  const loop = (l: number, w: number) => ({
    kind: 'loop' as const,
    points: [],
    lengthMm: l,
    widthMm: w,
  });

  it('takes holes and slots from a measured flat view, and threads from the reading', () => {
    const before = kept().flat;
    if (!before) throw new Error('the titled view gives a blank');
    const features = sheetFeaturesOf(
      [
        { diameterMm: 13, count: 2, through: true, thread: null },
        { diameterMm: 4.2, count: 1, through: true, thread: 'M5' },
      ],
      kept({
        flat: {
          ...before,
          holes: [
            loop(20, 13),
            loop(20, 13),
            { kind: 'circle', x: 5, y: 5, diameterMm: 4.2 },
            loop(15.05, 15),
          ],
        },
      }),
    );
    expect(features.map((f) => [f.id, f.occurrences.length])).toEqual([
      ['blank', 1],
      ['hole_d4.2', 1],
      ['hole_d15', 1],
      ['cut_outs', 2],
      ['bend_1', 2],
    ]);
    expect(features[1]?.occurrences[0]).toMatchObject({ spec: 'M5', tapped: true });
  });

  it('takes the holes the reading lists when no flat view was measured', () => {
    const features = sheetFeaturesOf(
      [
        { diameterMm: 13, count: 2, through: true, thread: null },
        { diameterMm: 6, count: 1, through: false, thread: null },
      ],
      kept({ flat: null }),
    );
    expect(features.map((f) => [f.id, f.occurrences.length])).toEqual([
      ['blank', 1],
      ['hole_d13', 2],
      ['bend_1', 2],
    ]);
  });
});

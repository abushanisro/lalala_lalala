import { DRAWING_MEASURE_VERSION, drawingAnalysis, familyOfForm, measureDrawing } from '../../../modules/drawing-readings/drawing-measure';

// A part with only its 2D drawing is measured by hand from the sizes the drawing states: each figure is a formula on the drawing's own
// numbers, kept with its working. These check the formulas against the part worked out on paper.
const QUARTER_PI = Math.PI / 4;

describe('measureDrawing', () => {
  it('measures a ring: the turned diameter less its bore, with its four faces', () => {
    const m = measureDrawing({ kind: 'turned', segments: [{ diameterMm: 74, lengthMm: 8 }], boreDiameterMm: 62 }, [])!;
    expect(m.extractionVersion).toBe(DRAWING_MEASURE_VERSION);
    expect(m.volumeMm3).toBeCloseTo(QUARTER_PI * (74 ** 2 - 62 ** 2) * 8, 1);
    // outside wall + two annular end faces + bore wall
    expect(m.surfaceAreaMm2).toBeCloseTo(Math.PI * 74 * 8 + 2 * QUARTER_PI * (74 ** 2 - 62 ** 2) + Math.PI * 62 * 8, 1);
    expect(m.box).toEqual({ lengthMm: 8, widthMm: 74, heightMm: 74 });
    expect(m.working.map(w => w.label)).toEqual(['Ø74 step', 'Ø62 bore', 'Turned diameters', 'End faces', 'Bore wall', 'Sharp edges']);
    // the rims of both end faces and both ends of the bore
    expect(m.sharpEdgeLengthMm).toBeCloseTo(Math.PI * (2 * 74 + 2 * 62), 1);
  });

  it('measures a stepped shaft with the shoulder between its steps', () => {
    const m = measureDrawing({ kind: 'turned', segments: [{ diameterMm: 40, lengthMm: 50 }, { diameterMm: 25, lengthMm: 30 }], boreDiameterMm: null }, [])!;
    expect(m.volumeMm3).toBeCloseTo(QUARTER_PI * (40 ** 2 * 50 + 25 ** 2 * 30), 1);
    const sides = Math.PI * (40 * 50 + 25 * 30);
    const ends = QUARTER_PI * (40 ** 2 + 25 ** 2);
    const shoulder = QUARTER_PI * (40 ** 2 - 25 ** 2);
    expect(m.surfaceAreaMm2).toBeCloseTo(sides + ends + shoulder, 1);
    expect(m.box).toEqual({ lengthMm: 80, widthMm: 40, heightMm: 40 });
  });

  it('takes through holes out of a block through its thickness, and says so', () => {
    const m = measureDrawing({ kind: 'block', lengthMm: 100, widthMm: 60, heightMm: 20 }, [{ diameterMm: 10, depthMm: null, count: 4, thread: null }])!;
    expect(m.volumeMm3).toBeCloseTo(100 * 60 * 20 - 4 * QUARTER_PI * 100 * 20, 1);
    expect(m.surfaceAreaMm2).toBeCloseTo(2 * (6000 + 2000 + 1200) + 4 * (Math.PI * 10 * 20 - 2 * QUARTER_PI * 100), 1);
    expect(m.holes).toEqual([{ diameterMm: 10, count: 4, depthMm: 20, through: true, thread: null }]);
    expect(m.assumptions).toEqual(["The Ø10 holes are taken through the block's 20 mm thickness."]);
    // the block's twelve edges and a rim at each end of each hole
    expect(m.sharpEdgeLengthMm).toBeCloseTo(4 * (100 + 60 + 20) + 4 * 2 * Math.PI * 10, 1);
  });

  it('adds only the wall of a blind hole to the area: its floor replaces the disc it takes from the face', () => {
    const m = measureDrawing({ kind: 'block', lengthMm: 50, widthMm: 50, heightMm: 30 }, [{ diameterMm: 6, depthMm: 12, count: 1, thread: 'M8x1.25' }])!;
    expect(m.surfaceAreaMm2).toBeCloseTo(2 * (2500 + 1500 + 1500) + Math.PI * 6 * 12, 1);
    expect(m.holes[0]).toEqual({ diameterMm: 6, count: 1, depthMm: 12, through: false, thread: 'M8x1.25' });
    expect(m.assumptions).toEqual([]);
  });

  it('measures nothing when the bore leaves no part', () => {
    expect(measureDrawing({ kind: 'block', lengthMm: 10, widthMm: 10, heightMm: 10 }, [{ diameterMm: 20, depthMm: null, count: 1, thread: null }])).toBeNull();
  });
});

describe('drawingAnalysis', () => {
  it("writes the sheet's flat pattern, cut length and pierces for sheet metal", () => {
    const m = measureDrawing({ kind: 'sheet', lengthMm: 200, widthMm: 100, thicknessMm: 2 }, [{ diameterMm: 5, depthMm: null, count: 3, thread: null }])!;
    const { featureGraph, holeCount } = drawingAnalysis(m, familyOfForm(m.shape));
    const summary = featureGraph['summary'] as Record<string, unknown>;
    expect(holeCount).toBe(3);
    expect((featureGraph['classification'] as { family: string }).family).toBe('sheet_metal');
    expect(summary['sheetThicknessMm']).toBe(2);
    expect(summary['flatPatternAreaMm2']).toBeCloseTo(20000 - 3 * QUARTER_PI * 25, 1);
    expect(summary['cutLengthMm']).toBeCloseTo(600 + 3 * Math.PI * 5, 1);
    expect(summary['pierceCount']).toBe(3);
  });

  it('writes the stock a machined block is cut from', () => {
    const m = measureDrawing({ kind: 'block', lengthMm: 120, widthMm: 80, heightMm: 30 }, [])!;
    const stock = (drawingAnalysis(m, 'milled').featureGraph['summary'] as Record<string, unknown>)['machiningStock'];
    expect(stock).toMatchObject({ extractionVersion: 'stk_v1', lengthMm: 120, rect: { width_mm: 80, height_mm: 30 }, bore: null });
  });
});

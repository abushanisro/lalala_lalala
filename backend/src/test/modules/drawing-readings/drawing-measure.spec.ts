import { DRAWING_MEASURE_VERSION, drawingAnalysis, familyOfForm, measureDrawing } from '../../../modules/drawing-readings/drawing-measure';

import type { DrawingFeature } from '../../../modules/drawing-readings/drawing-reading';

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

  const feature = (over: Partial<DrawingFeature> = {}): DrawingFeature => ({
    kind: 'pocket', face: 'top', lengthMm: 40, widthMm: 30, depthMm: 10, through: false, cornerRadiusMm: null, count: 1, stated: '', unsure: false, ...over,
  });

  it('takes a pocket out of a block: its volume, and its four walls added to the area (its floor replaces what it opens)', () => {
    const m = measureDrawing({ kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 }, [], [feature({ count: 2 })])!;
    expect(m.extractionVersion).toBe('dm_v2');
    expect(m.volumeMm3).toBeCloseTo(100 * 80 * 30 - 2 * 40 * 30 * 10, 1);
    expect(m.surfaceAreaMm2).toBeCloseTo(2 * (8000 + 3000 + 2400) + 2 * 140 * 10, 1);
    expect(m.features).toEqual([feature({ count: 2 })]);
  });

  it('leaves what a pocket\'s round inside corners keep, and rounds a slot\'s ends to its width', () => {
    const corner = measureDrawing({ kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 }, [], [feature({ cornerRadiusMm: 5 })])!;
    expect(corner.volumeMm3).toBeCloseTo(240000 - (1200 - (4 - Math.PI) * 25) * 10, 1);
    const slot = measureDrawing({ kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 }, [], [feature({ kind: 'slot', lengthMm: 50, widthMm: 10, depthMm: 6 })])!;
    expect(slot.volumeMm3).toBeCloseTo(240000 - (500 - (4 - Math.PI) * 25) * 6, 1);
  });

  it('cuts a through feature through the block across its face, and a step adds no wall area', () => {
    const through = measureDrawing({ kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 }, [], [feature({ face: 'front', through: true, depthMm: null })])!;
    expect(through.volumeMm3).toBeCloseTo(240000 - 1200 * 80, 1);
    expect(through.features[0]!.depthMm).toBe(80);
    const step = measureDrawing({ kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 }, [], [feature({ kind: 'step', lengthMm: 100, widthMm: 12, depthMm: 8 })])!;
    expect(step.volumeMm3).toBeCloseTo(240000 - 100 * 12 * 8, 1);
    expect(step.surfaceAreaMm2).toBeCloseTo(2 * (8000 + 3000 + 2400), 1);
  });

  it('leaves out a feature the drawing does not size, and says which size is missing', () => {
    const m = measureDrawing({ kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 }, [], [feature({ depthMm: null, stated: 'POCKET' }), feature({ kind: 'other', stated: 'ENGRAVING' })])!;
    expect(m.volumeMm3).toBeCloseTo(240000, 1);
    expect(m.features).toEqual([]);
    expect(m.assumptions).toEqual(['A pocket (POCKET): not measured, its depth is not dimensioned.', 'A other (ENGRAVING): not measured, it is not a pocket, bore, slot, step, keyway, flat or groove.']);
  });

  it('measures a part without its features when they would take out nearly all of it (misread or overlapping), and says so', () => {
    const m = measureDrawing({ kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 }, [], [feature({ lengthMm: 98, widthMm: 78, depthMm: 29 })])!;
    expect(m.volumeMm3).toBeCloseTo(240000, 1);
    expect(m.features).toEqual([]);
    expect(m.assumptions.at(-1)).toMatch(/would take out nearly all of the part: they overlap or are misread/);
  });

  it('takes a bore round, its diameter both ways', () => {
    const m = measureDrawing({ kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 }, [], [feature({ kind: 'bore', lengthMm: 40, widthMm: 40, depthMm: 10 })])!;
    expect(m.volumeMm3).toBeCloseTo(240000 - QUARTER_PI * 1600 * 10, 1);
  });

  it('takes a blind bore its stated depth, with a floor instead of the far end\'s opening', () => {
    const m = measureDrawing({ kind: 'turned', segments: [{ diameterMm: 40, lengthMm: 30 }, { diameterMm: 25, lengthMm: 40 }], boreDiameterMm: 12, boreDepthMm: 25 }, [])!;
    expect(m.volumeMm3).toBeCloseTo(QUARTER_PI * (40 ** 2 * 30 + 25 ** 2 * 40 - 12 ** 2 * 25), 1);
    const sides = Math.PI * (40 * 30 + 25 * 40), ends = QUARTER_PI * (40 ** 2 + 25 ** 2), shoulder = QUARTER_PI * (40 ** 2 - 25 ** 2);
    expect(m.surfaceAreaMm2).toBeCloseTo(sides + ends + shoulder + Math.PI * 12 * 25 + QUARTER_PI * 144, 1);
    const hole = (drawingAnalysis(m, 'turned').featureGraph['summary'] as { holeGroups: { depth_mm: number }[] }).holeGroups[0];
    expect(hole?.depth_mm).toBe(25);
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

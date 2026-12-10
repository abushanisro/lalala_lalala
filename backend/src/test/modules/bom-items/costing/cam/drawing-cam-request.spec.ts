import { drawingCamRequest, threadOf } from '../../../../../modules/bom-items/costing/cam/drawing-cam-request';
import type { DrawingFeature } from '../../../../../modules/drawing-readings/drawing-reading';

const BLOCK = { kind: 'block' as const, lengthMm: 300, widthMm: 200, heightMm: 50 };
const feature = (over: Partial<DrawingFeature>): DrawingFeature => ({
  kind: 'pocket', face: 'top', lengthMm: 40, widthMm: 20, depthMm: 8, through: false, cornerRadiusMm: null, count: 1, stated: 'a feature', unsure: false, ...over,
});

describe('the drawing CAM request from a kept drawing reading', () => {
  it('reads a thread callout as the engine taps it: the written pitch, a unified size\'s own, else the ISO coarse pitch', () => {
    expect(threadOf('M10x1.25')).toEqual({ size: 'M10x1.25', nominal_mm: 10, pitch_mm: 1.25 });
    expect(threadOf('M8')).toEqual({ size: 'M8', nominal_mm: 8, pitch_mm: 1.25 });
    expect(threadOf('1/4-20 UNC')).toEqual({ size: '1/4-20 UNC', nominal_mm: 6.35, pitch_mm: 1.27 });
    expect(threadOf('G 1/4')).toBeNull();
  });

  it('maps each feature to what the engine plans, and says each one it leaves out instead of guessing a size', () => {
    const request = drawingCamRequest({
      shape: BLOCK,
      holes: [{ diameterMm: 10, depthMm: null, count: 2, thread: null, face: 'bottom' }, { diameterMm: 0.2, depthMm: 1, count: 3, thread: null }, { diameterMm: 5, depthMm: 10, count: 1, thread: 'G 1/8' }],
      features: [
        feature({ kind: 'keyway', lengthMm: 30, widthMm: 8, depthMm: 4 }),
        feature({ kind: 'bore', lengthMm: 60, widthMm: 60, depthMm: 20, face: 'front' }),
        feature({ kind: 'bore', lengthMm: 533.4, widthMm: 533.4, depthMm: null, stated: 'main bore, depth not given' }),
        feature({ kind: 'step', depthMm: null, stated: 'shoulder, depth not given' }),
        feature({ kind: 'groove', stated: 'groove 3 wide' }),
        feature({ kind: 'pocket', through: true, depthMm: 0, face: 'unknown' as never }),
      ],
    });
    if (!request.ok) throw new Error(request.why);
    expect(request.features).toEqual([
      { kind: 'hole', face: 'bottom', count: 2, diameter_mm: 10 },
      { kind: 'hole', face: 'top', count: 1, diameter_mm: 5, depth_mm: 10 },
      { kind: 'slot', face: 'top', count: 1, length_mm: 30, width_mm: 8, depth_mm: 4 },
      { kind: 'pocket', face: 'front', count: 1, length_mm: 60, width_mm: 60, corner_radius_mm: 30, depth_mm: 20 },
      { kind: 'pocket', face: 'top', count: 1, length_mm: 40, width_mm: 20 },
    ]);
    expect(request.assumptions).toEqual([
      '2 hole or feature specifications show no face on the drawing: machined from the top',
      '3 holes with a diameter outside 0.5-500 mm not drilled',
      'threads whose size could not be read, drilled and not tapped: G 1/8',
      'machined features the estimate cannot plan (no size, or a groove, flat or other): main bore, depth not given; shoulder, depth not given; groove 3 wide',
    ]);
  });

  it('cuts a through feature that breaks into the cavity through the wall to it, and says so', () => {
    const request = drawingCamRequest({
      shape: { kind: 'block', lengthMm: 100, widthMm: 100, heightMm: 60 }, holes: [],
      features: [
        feature({ kind: 'bore', lengthMm: 80, widthMm: 80, depthMm: 40, stated: 'main bore' }),
        feature({ face: 'front', lengthMm: 40, widthMm: 20, depthMm: null, through: true, stated: 'window' }),
        feature({ kind: 'slot', face: 'back', lengthMm: 90, widthMm: 10, depthMm: null, through: true, stated: 'long slot' }),
      ],
    });
    if (!request.ok) throw new Error(request.why);
    expect(request.features).toEqual([
      { kind: 'pocket', face: 'top', count: 1, length_mm: 80, width_mm: 80, corner_radius_mm: 40, depth_mm: 40 },
      { kind: 'pocket', face: 'front', count: 1, length_mm: 40, width_mm: 20, depth_mm: 10 },
      { kind: 'slot', face: 'back', count: 1, length_mm: 90, width_mm: 10 },
    ]);
    expect(request.assumptions).toEqual([
      'window is cut through the 10 mm wall to the Ø80 bore 40 deep from the top, not through the whole 100 mm block: a through cut on a hollow part breaks into its cavity (the cavity and the feature taken centred on their faces).',
    ]);
  });

  it('plans nothing without an overall form or for a sheet part, and says why', () => {
    expect(drawingCamRequest({ shape: null, holes: [], features: [] })).toEqual({ ok: false, why: expect.stringContaining('does not give its overall size') as string });
    expect(drawingCamRequest({ shape: { kind: 'sheet', lengthMm: 100, widthMm: 80, thicknessMm: 2 }, holes: [], features: [] })).toEqual({ ok: false, why: expect.stringContaining('sheet part') as string });
  });

  it('plans at most the engine\'s 60 specifications, and says so', () => {
    const holes = Array.from({ length: 65 }, (_, i) => ({ diameterMm: 3 + i / 10, depthMm: 5, count: 1, thread: null, face: 'top' as const }));
    const request = drawingCamRequest({ shape: BLOCK, holes, features: [] });
    if (!request.ok) throw new Error(request.why);
    expect(request.features).toHaveLength(60);
    expect(request.assumptions).toContain('only the first 60 of 65 hole and feature specifications are planned');
  });

  it('drills a hole with no depth stated through the wall to the cavity it breaks into, as a through feature is cut', () => {
    // A 200 x 120 x 80 block with a 100 x 100 pocket 60 deep from the top: a Ø8 hole on the front goes through the 10 mm wall to it.
    const request = drawingCamRequest({
      shape: { kind: 'block', lengthMm: 200, widthMm: 120, heightMm: 80 },
      holes: [{ diameterMm: 8, depthMm: null, count: 2, thread: null, face: 'front' }],
      features: [feature({ kind: 'pocket', face: 'top', lengthMm: 100, widthMm: 100, depthMm: 60 })],
    });
    if (!request.ok) throw new Error(request.why);
    expect(request.features[0]).toEqual({ kind: 'hole', face: 'front', count: 2, diameter_mm: 8, depth_mm: 10 });
    expect(request.assumptions.some((a) => a.startsWith('2 Ø8 holes on the front is cut through the 10 mm wall'))).toBe(true);
  });

  it('leaves out a hole with no depth stated that no standard drill goes through, and says so', () => {
    // A lattice plate 1060 x 910 x 241: Ø3.7 holes on its front, no depth given; through would be 228 mm (62 x D) even to its largest pocket.
    const request = drawingCamRequest({
      shape: { kind: 'block', lengthMm: 1060, widthMm: 910, heightMm: 241 },
      holes: [
        { diameterMm: 3.7, depthMm: null, count: 12, thread: null, face: 'front' },
        { diameterMm: 30, depthMm: null, count: 12, thread: null, face: 'top' },
      ],
      features: [feature({ kind: 'pocket', face: 'top', lengthMm: 454, widthMm: 454, depthMm: 214 })],
    });
    if (!request.ok) throw new Error(request.why);
    expect(request.features.filter((f) => f.kind === 'hole')).toEqual([{ kind: 'hole', face: 'top', count: 12, diameter_mm: 30, depth_mm: 27 }]);
    expect(request.assumptions.join(' ')).toContain('12 Ø3.7 holes on the front (through would be 228 mm, 62 x its diameter)');
  });
});

import { keptSheetFrom } from '../../../modules/drawing-readings/drawing-sheet-metal';
import {
  DRAWING_MEASURE_VERSION,
  drawingAnalysis,
  familyOfForm,
  measureDrawing,
  knownWeightChanged,
  knownWeightOf,
} from '../../../modules/drawing-readings/drawing-measure';

import type { DrawingFeature } from '../../../modules/drawing-readings/drawing-reading';

const QUARTER_PI = Math.PI / 4;

describe('measureDrawing', () => {
  it('measures a ring: the turned diameter less its bore, with its four faces', () => {
    const m = measureDrawing(
      { kind: 'turned', segments: [{ diameterMm: 74, lengthMm: 8 }], boreDiameterMm: 62 },
      [],
    )!;
    expect(m.extractionVersion).toBe(DRAWING_MEASURE_VERSION);
    expect(m.volumeMm3).toBeCloseTo(QUARTER_PI * (74 ** 2 - 62 ** 2) * 8, 1);
    expect(m.surfaceAreaMm2).toBeCloseTo(
      Math.PI * 74 * 8 + 2 * QUARTER_PI * (74 ** 2 - 62 ** 2) + Math.PI * 62 * 8,
      1,
    );
    expect(m.box).toEqual({ lengthMm: 8, widthMm: 74, heightMm: 74 });
    expect(m.working.map((w) => w.label)).toEqual([
      'Ø74 step',
      'Ø62 bore',
      'Turned diameters',
      'End faces',
      'Bore wall',
      'Sharp edges',
    ]);
    expect(m.sharpEdgeLengthMm).toBeCloseTo(Math.PI * (2 * 74 + 2 * 62), 1);
  });

  it('measures a stepped shaft with the shoulder between its steps', () => {
    const m = measureDrawing(
      {
        kind: 'turned',
        segments: [
          { diameterMm: 40, lengthMm: 50 },
          { diameterMm: 25, lengthMm: 30 },
        ],
        boreDiameterMm: null,
      },
      [],
    )!;
    expect(m.volumeMm3).toBeCloseTo(QUARTER_PI * (40 ** 2 * 50 + 25 ** 2 * 30), 1);
    const sides = Math.PI * (40 * 50 + 25 * 30);
    const ends = QUARTER_PI * (40 ** 2 + 25 ** 2);
    const shoulder = QUARTER_PI * (40 ** 2 - 25 ** 2);
    expect(m.surfaceAreaMm2).toBeCloseTo(sides + ends + shoulder, 1);
    expect(m.box).toEqual({ lengthMm: 80, widthMm: 40, heightMm: 40 });
  });

  it('takes through holes out of a block through its thickness, and says so', () => {
    const m = measureDrawing(
      { kind: 'block', lengthMm: 100, widthMm: 60, heightMm: 20 },
      [{ diameterMm: 10, depthMm: null, count: 4, thread: null }],
    )!;
    expect(m.volumeMm3).toBeCloseTo(100 * 60 * 20 - 4 * QUARTER_PI * 100 * 20, 1);
    expect(m.surfaceAreaMm2).toBeCloseTo(
      2 * (6000 + 2000 + 1200) + 4 * (Math.PI * 10 * 20 - 2 * QUARTER_PI * 100),
      1,
    );
    expect(m.holes).toEqual([
      { diameterMm: 10, count: 4, depthMm: 20, through: true, thread: null },
    ]);
    expect(m.assumptions).toEqual([
      "The Ø10 holes are taken through the block's 20 mm thickness.",
    ]);
    expect(m.sharpEdgeLengthMm).toBeCloseTo(
      4 * (100 + 60 + 20) + 4 * 2 * Math.PI * 10,
      1,
    );
  });

  it('adds only the wall of a blind hole to the area: its floor replaces the disc it takes from the face', () => {
    const m = measureDrawing({ kind: 'block', lengthMm: 50, widthMm: 50, heightMm: 30 }, [
      { diameterMm: 6, depthMm: 12, count: 1, thread: 'M8x1.25' },
    ])!;
    expect(m.surfaceAreaMm2).toBeCloseTo(2 * (2500 + 1500 + 1500) + Math.PI * 6 * 12, 1);
    expect(m.holes[0]).toEqual({
      diameterMm: 6,
      count: 1,
      depthMm: 12,
      through: false,
      thread: 'M8x1.25',
    });
    expect(m.assumptions).toEqual([]);
  });

  const feature = (over: Partial<DrawingFeature> = {}): DrawingFeature => ({
    kind: 'pocket',
    face: 'top',
    lengthMm: 40,
    widthMm: 30,
    depthMm: 10,
    through: false,
    cornerRadiusMm: null,
    count: 1,
    stated: '',
    unsure: false,
    ...over,
  });

  it('takes a pocket out of a block: its volume, and its four walls added to the area (its floor replaces what it opens)', () => {
    const m = measureDrawing(
      { kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 },
      [],
      [feature({ count: 2 })],
    )!;
    expect(m.extractionVersion).toBe('dm_v6');
    expect(m.volumeMm3).toBeCloseTo(100 * 80 * 30 - 2 * 40 * 30 * 10, 1);
    expect(m.surfaceAreaMm2).toBeCloseTo(2 * (8000 + 3000 + 2400) + 2 * 140 * 10, 1);
    expect(m.features).toEqual([feature({ count: 2 })]);
  });

  it("leaves what a pocket's round inside corners keep, and rounds a slot's ends to its width", () => {
    const corner = measureDrawing(
      { kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 },
      [],
      [feature({ cornerRadiusMm: 5 })],
    )!;
    expect(corner.volumeMm3).toBeCloseTo(240000 - (1200 - (4 - Math.PI) * 25) * 10, 1);
    const slot = measureDrawing(
      { kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 },
      [],
      [feature({ kind: 'slot', lengthMm: 50, widthMm: 10, depthMm: 6 })],
    )!;
    expect(slot.volumeMm3).toBeCloseTo(240000 - (500 - (4 - Math.PI) * 25) * 6, 1);
  });

  it('cuts a through feature through the block across its face, and a step adds no wall area', () => {
    const through = measureDrawing(
      { kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 },
      [],
      [feature({ face: 'front', through: true, depthMm: null })],
    )!;
    expect(through.volumeMm3).toBeCloseTo(240000 - 1200 * 80, 1);
    expect(through.features[0]!.depthMm).toBe(80);
    const step = measureDrawing(
      { kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 },
      [],
      [feature({ kind: 'step', lengthMm: 100, widthMm: 12, depthMm: 8 })],
    )!;
    expect(step.volumeMm3).toBeCloseTo(240000 - 100 * 12 * 8, 1);
    expect(step.surfaceAreaMm2).toBeCloseTo(2 * (8000 + 3000 + 2400), 1);
  });

  it('keeps a feature it could not measure with the most it could take out: its outline through the part, when only its depth is missing', () => {
    const block = { kind: 'block' as const, lengthMm: 600, widthMm: 600, heightMm: 400 };
    const bore = feature({
      kind: 'bore',
      lengthMm: 500,
      widthMm: 500,
      depthMm: null,
      stated: 'Main bore Ø500',
    });
    const m = measureDrawing(
      block,
      [],
      [
        bore,
        feature({
          kind: 'pocket',
          lengthMm: 40,
          widthMm: null,
          depthMm: 5,
          stated: 'window',
        }),
        feature({ kind: 'other', stated: 'lay pattern' }),
      ],
    )!;
    expect(m.volumeMm3).toBeCloseTo(600 * 600 * 400, 1);
    expect(m.unmeasured).toEqual([
      {
        feature: 'A bore (Main bore Ø500)',
        upToMm3: Math.round((Math.PI / 4) * 500 * 500 * 400 * 10) / 10,
      },
      { feature: 'A pocket (window)', upToMm3: null },
      { feature: 'A other (lay pattern)', upToMm3: null },
    ]);
    expect(measureDrawing(block, [], [feature()])!.unmeasured).toEqual([]);
  });

  describe('how far the measurement can be stood behind', () => {
    const block = { kind: 'block' as const, lengthMm: 200, widthMm: 100, heightMm: 50 };
    const pocket = feature({
      kind: 'pocket',
      face: 'top',
      lengthMm: 80,
      widthMm: 40,
      depthMm: 10,
    });

    it('is complete, and its range is its volume, when every feature read is in it and none can lie in another', () => {
      const m = measureDrawing(block, [], [pocket])!;
      expect(m.status).toBe('complete');
      expect(m.volumeRangeMm3).toEqual({ minMm3: 968_000, maxMm3: 968_000 });
      expect(m.checks).toEqual([]);
    });

    it('is incomplete when a feature is left out: the least it can be is less the most that feature could take', () => {
      const noDepth = feature({
        kind: 'pocket',
        face: 'top',
        lengthMm: 50,
        widthMm: 20,
        depthMm: null,
        stated: 'window',
      });
      const m = measureDrawing(block, [], [pocket, noDepth])!;
      expect(m.status).toBe('incomplete');
      expect(m.unmeasured).toHaveLength(1);
      expect(m.volumeRangeMm3).toEqual({ minMm3: 918_000, maxMm3: 968_000 });
      const noSize = feature({
        kind: 'pocket',
        face: 'top',
        lengthMm: null,
        widthMm: null,
        depthMm: null,
        stated: 'relief',
      });
      const open = measureDrawing(block, [], [pocket, noDepth, noSize])!;
      expect(open.unmeasured).toHaveLength(2);
      expect(open.volumeRangeMm3).toEqual({ minMm3: null, maxMm3: 968_000 });
    });

    it('does not cut a feature that does not fit the part: its sizes are a misreading, and the check says which', () => {
      const wide = feature({
        kind: 'pocket',
        face: 'top',
        lengthMm: 250,
        widthMm: 40,
        depthMm: 10,
        stated: 'slot A',
      });
      const deep = feature({
        kind: 'bore',
        face: 'top',
        lengthMm: 30,
        widthMm: 30,
        depthMm: 80,
        stated: 'Ø30',
      });
      const m = measureDrawing(block, [], [wide, deep])!;
      expect(m.volumeMm3).toBe(1_000_000);
      expect(m.features).toEqual([]);
      expect(m.unmeasured).toEqual([
        { feature: 'A pocket (slot A)', upToMm3: null },
        { feature: 'A bore (Ø30)', upToMm3: null },
      ]);
      expect(m.checks).toEqual([
        'A pocket (slot A): not measured, its 250 × 40 mm outline is larger than the 200 × 100 mm top face it is read on. Check its sizes on the drawing.',
        "A bore (Ø30): not measured, its 80 mm depth is more than the part's 50 mm across the top face. Check its depth on the drawing.",
      ]);
      expect(m.status).toBe('incomplete');
    });

    it('names features that may lie inside a larger pocket or bore on the same face, and how much more the part could then be', () => {
      const inFloor = {
        diameterMm: 10,
        depthMm: 20,
        count: 2,
        thread: null,
        face: 'top' as const,
      };
      const m = measureDrawing(block, [inFloor], [pocket])!;
      expect(m.volumeMm3).toBeCloseTo(964_858.41, 1);
      expect(m.volumeRangeMm3.maxMm3).toBeCloseTo(964_858.41 + 1_570.8, 0);
      expect(m.checks).toHaveLength(1);
      expect(m.checks[0]).toMatch(
        /^One feature may lie inside a larger one on the same face \(2 × Ø10 holes inside pocket\): each is taken out in full, so the part could be up to 1570\.8 mm³ more\.$/,
      );
      expect(m.status).toBe('complete');
      expect(
        measureDrawing(block, [inFloor, { ...inFloor, diameterMm: 20 }], [])!.checks,
      ).toEqual([]);
      expect(
        measureDrawing(block, [{ ...inFloor, face: 'front' as const }], [pocket])!.checks,
      ).toEqual([]);
    });

    it("shows a through cut's walls and the faces it opens as separate lines: a shallow wide one opens more than it adds", () => {
      const thin = { kind: 'block' as const, lengthMm: 200, widthMm: 100, heightMm: 10 };
      const m = measureDrawing(
        thin,
        [{ diameterMm: 60, depthMm: null, count: 1, thread: null }],
        [],
      )!;
      const rows = m.working.filter(
        (w) => w.unit === 'mm²' && w.label.startsWith('Ø60 hole'),
      );
      expect(rows.map((w) => [w.label, w.formula, w.value])).toEqual([
        ['Ø60 hole walls', 'π × 60 × 10', 1885],
        ['Ø60 hole openings', '− 2 × π/4 × 60²', -5654.9],
      ]);
      expect(
        m.working.filter((w) => w.label.endsWith('walls')).every((w) => w.value >= 0),
      ).toBe(true);
      expect(m.surfaceAreaMm2).toBeCloseTo(46_000 + 1884.96 - 5654.87, 1);
    });

    it("takes a bore on a turned part's axis round the part's own bore: only the ring between them, not its disc again", () => {
      const ring = {
        kind: 'turned' as const,
        segments: [{ diameterMm: 52, lengthMm: 11.68 }],
        boreDiameterMm: 42.6,
        boreDepthMm: null,
      };
      const recess = feature({
        kind: 'bore',
        face: 'axis',
        lengthMm: 48,
        widthMm: 48,
        depthMm: 5.18,
        stated: 'Ø48 recess',
      });
      const m = measureDrawing(ring, [], [recess])!;
      expect(m.volumeMm3).toBeCloseTo(8157.4 - 1990.4, 0);
      expect(m.features).toHaveLength(1);
      expect(m.status).toBe('complete');
      expect(m.working.find((w) => w.label === 'bore (Ø48 recess)')).toMatchObject({
        formula: '− π/4 × (48² − 42.6²) × 5.18',
      });
      expect(m.assumptions).toContain(
        "A bore (Ø48 recess) is taken round the part's own Ø42.6 bore, on the axis: only the ring between them is cut.",
      );
      const own = measureDrawing(
        ring,
        [],
        [
          feature({
            kind: 'bore',
            face: 'axis',
            lengthMm: 42.6,
            widthMm: 42.6,
            depthMm: 11.68,
            stated: 'Ø42.6',
          }),
        ],
      )!;
      expect(own.volumeMm3).toBeCloseTo(8157.4, 0);
    });

    it('is not complete when its features are left out for taking out nearly all of the part: each is listed, unbounded', () => {
      const small = { kind: 'block' as const, lengthMm: 20, widthMm: 20, heightMm: 20 };
      const huge = feature({
        kind: 'pocket',
        face: 'top',
        lengthMm: 20,
        widthMm: 19.5,
        depthMm: 19.5,
        stated: 'cavity',
      });
      const m = measureDrawing(small, [], [huge])!;
      expect(m.volumeMm3).toBe(8000);
      expect(m.status).toBe('incomplete');
      expect(m.unmeasured).toEqual([{ feature: 'A pocket (cavity)', upToMm3: null }]);
      expect(m.volumeRangeMm3).toEqual({ minMm3: null, maxMm3: 8000 });
      expect(m.checks).toEqual([
        'The machined features read off the drawing take out nearly all of the part: none of them is in the volume.',
      ]);
    });

    it('names where on the drawing each hole and feature is called out, when the reading says: the sheet, the view, or both', () => {
      const m = measureDrawing(
        block,
        [
          {
            diameterMm: 10,
            depthMm: 20,
            count: 2,
            thread: null,
            sheet: 3,
            view: 'SECTION F-F',
          },
          { diameterMm: 6, depthMm: null, count: 1, thread: null },
        ],
        [
          { ...pocket, sheet: 2 },
          feature({
            kind: 'slot',
            face: 'top',
            lengthMm: 30,
            widthMm: 8,
            depthMm: 5,
            view: 'DETAIL C',
          }),
        ],
      )!;
      const from = (label: string) =>
        m.working.find((w) => w.label === label && w.unit === 'mm³')?.source;
      expect(from('2 × Ø10 holes')).toBe('Sheet 3, SECTION F-F');
      expect(from('Ø6 hole')).toBeUndefined();
      expect(from('pocket')).toBe('Sheet 2');
      expect(from('slot')).toBe('DETAIL C');
      expect(m.working.filter((w) => w.source !== undefined)).toHaveLength(3);
    });

    it("is a known weight's when one sets the volume: nothing is left open", () => {
      const noDepth = feature({
        kind: 'pocket',
        face: 'top',
        lengthMm: 50,
        widthMm: 20,
        depthMm: null,
      });
      const m = measureDrawing(block, [], [noDepth], {
        weightG: 2_500,
        source: 'person',
        densityKgM3: 2700,
        materialGrade: 'AL 6061',
      })!;
      expect(m.status).toBe('weight');
      expect(m.volumeRangeMm3).toEqual({ minMm3: m.volumeMm3, maxMm3: m.volumeMm3 });
    });
  });

  describe('a finished weight known for the part', () => {
    const block = { kind: 'block' as const, lengthMm: 600, widthMm: 600, heightMm: 400 };
    const bore = feature({
      kind: 'bore',
      lengthMm: 500,
      widthMm: 500,
      depthMm: null,
      stated: 'Main bore Ø500',
    });
    const known = (over: Record<string, unknown> = {}) => ({
      weightG: 135_000,
      source: 'person' as const,
      densityKgM3: 2700,
      materialGrade: 'AL 6061',
      ...over,
    });

    it('sets the volume, over the density of the material: what the reading left out is in the weight', () => {
      const m = measureDrawing(block, [], [bore], known())!;
      expect(m.volumeMm3).toBeCloseTo(50_000_000, 0);
      expect(m.volumeBasis).toEqual({
        from: 'weight',
        known: { weightG: 135_000, source: 'person', materialGrade: 'AL 6061' },
        formAndFeaturesMm3: 144_000_000,
      });
      expect(m.unmeasured).toEqual([]);
      expect(
        m.working.find(
          (w) => w.label === 'Volume from the finished weight entered for the part',
        ),
      ).toMatchObject({ formula: '135 kg ÷ 2700 kg/m³ × 10⁹', unit: 'mm³' });
      expect(m.assumptions.at(-1)).toBe(
        'One feature is not measured one by one: what it takes out is in the weight.',
      );
    });

    it('is not used when it is more than the form could weigh, or the part has no material yet; the form and features then stand, and it is said', () => {
      const heavy = measureDrawing(
        block,
        [],
        [bore],
        known({ weightG: 500_000, source: 'drawing' }),
      )!;
      expect(heavy.volumeMm3).toBeCloseTo(144_000_000, 0);
      expect(heavy.volumeBasis).toMatchObject({
        from: 'features',
        known: { weightG: 500_000, source: 'drawing' },
      });
      expect(heavy.unmeasured).toHaveLength(1);
      expect(heavy.assumptions.at(-1)).toBe(
        "The weight the drawing states (500 kg) is not used: at 2700 kg/m³ it is more than the part's overall form can weigh (388.8 kg).",
      );

      const noMaterial = measureDrawing(
        block,
        [],
        [],
        known({ densityKgM3: null, materialGrade: null }),
      )!;
      expect(noMaterial.volumeBasis).toEqual({
        from: 'features',
        known: { weightG: 135_000, source: 'person', materialGrade: null },
        formAndFeaturesMm3: 144_000_000,
      });
      expect(noMaterial.assumptions.at(-1)).toMatch(
        /is not used yet: the part has no material with a density/,
      );
    });

    it('with none known, the volume is the form less what was measured, as before', () => {
      expect(measureDrawing(block, [], [])!.volumeBasis).toEqual({
        from: 'features',
        known: null,
        formAndFeaturesMm3: 144_000_000,
      });
    });

    it("a person's entry stands over the drawing's; what is no weight is none", () => {
      expect(knownWeightOf({ finishedWeightKg: 133 }, 150_000)).toEqual({
        weightG: 133_000,
        source: 'person',
      });
      expect(knownWeightOf({ finishedWeightKg: 0 }, 150_000)).toEqual({
        weightG: 150_000,
        source: 'drawing',
      });
      expect(knownWeightOf(null, null)).toBeNull();
      expect(knownWeightOf({ finishedWeightKg: 'heavy' }, 0)).toBeNull();
    });

    it('the part is measured again when the entry or the material changes, and not otherwise', () => {
      const measured = measureDrawing(block, [], [], known())!;
      expect(knownWeightChanged(measured, { finishedWeightKg: 135 }, 'AL 6061')).toBe(
        false,
      );
      expect(knownWeightChanged(measured, { finishedWeightKg: 140 }, 'AL 6061')).toBe(
        true,
      );
      expect(knownWeightChanged(measured, { finishedWeightKg: 135 }, 'AISI 304')).toBe(
        true,
      );
      expect(knownWeightChanged(measured, {}, 'AL 6061')).toBe(true);
      const plain = measureDrawing(block, [], [])!;
      expect(knownWeightChanged(plain, {}, 'AL 6061')).toBe(false);
      expect(knownWeightChanged(plain, { finishedWeightKg: 135 }, 'AL 6061')).toBe(true);
      const stated = measureDrawing(block, [], [], known({ source: 'drawing' }))!;
      expect(knownWeightChanged(stated, {}, 'AL 6061')).toBe(false);
      expect(knownWeightChanged(stated, {}, 'AISI 304')).toBe(true);
      expect(knownWeightChanged(null, {}, 'AL 6061')).toBe(false);
    });
  });

  it('leaves out a feature the drawing does not size, and says which size is missing', () => {
    const m = measureDrawing(
      { kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 },
      [],
      [
        feature({ depthMm: null, stated: 'POCKET' }),
        feature({ kind: 'other', stated: 'ENGRAVING' }),
      ],
    )!;
    expect(m.volumeMm3).toBeCloseTo(240000, 1);
    expect(m.features).toEqual([]);
    expect(m.assumptions).toEqual([
      'A pocket (POCKET): not measured, its depth is not dimensioned.',
      'A other (ENGRAVING): not measured, it is not a pocket, bore, slot, step, keyway, flat or groove.',
    ]);
  });

  it('measures a part without its features when they would take out nearly all of it (misread or overlapping), and says so', () => {
    const m = measureDrawing(
      { kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 },
      [],
      [feature({ lengthMm: 98, widthMm: 78, depthMm: 29 })],
    )!;
    expect(m.volumeMm3).toBeCloseTo(240000, 1);
    expect(m.features).toEqual([]);
    expect(m.assumptions.at(-1)).toMatch(
      /would take out nearly all of the part: they overlap or are misread/,
    );
  });

  const HOLLOW = { kind: 'block' as const, lengthMm: 100, widthMm: 100, heightMm: 60 };
  const bore = feature({
    kind: 'bore',
    lengthMm: 80,
    widthMm: 80,
    depthMm: 40,
    stated: 'main bore',
  });

  it('cuts a through feature that breaks into the cavity through the wall to it, not a second time through the cavity, and says so', () => {
    const window = feature({
      face: 'front',
      lengthMm: 40,
      widthMm: 20,
      depthMm: null,
      through: true,
      stated: 'window',
    });
    const floor = feature({
      kind: 'bore',
      face: 'bottom',
      lengthMm: 30,
      widthMm: 30,
      depthMm: null,
      through: true,
      stated: 'opening',
    });
    const m = measureDrawing(HOLLOW, [], [bore, window, floor]);
    if (!m) throw new Error('not measured');
    expect(m.volumeMm3).toBeCloseTo(
      600000 - QUARTER_PI * 6400 * 40 - 800 * 10 - QUARTER_PI * 900 * 20,
      1,
    );
    expect(m.features.map((f) => f.depthMm)).toEqual([40, 10, 20]);
    expect(m.assumptions).toEqual([
      'A pocket (window) is cut through the 10 mm wall to the Ø80 bore 40 deep from the top, not through the whole 100 mm block: a through cut on a hollow part breaks into its cavity (the cavity and the feature taken centred on their faces).',
      'A bore (opening) is cut through the 20 mm floor under the Ø80 bore 40 deep from the top, not through the whole 60 mm block: a through cut on a hollow part breaks into its cavity (the cavity and the feature taken centred on their faces).',
    ]);
  });

  it('cuts a through feature through the whole block when it does not fit within the cavity, whichever way it is turned', () => {
    const wide = feature({
      face: 'front',
      lengthMm: 90,
      widthMm: 5,
      depthMm: null,
      through: true,
    });
    const tall = feature({
      face: 'front',
      lengthMm: 50,
      widthMm: 42,
      depthMm: null,
      through: true,
    });
    const m = measureDrawing(HOLLOW, [], [bore, wide, tall]);
    if (!m) throw new Error('not measured');
    expect(m.features.map((f) => f.depthMm)).toEqual([40, 100, 100]);
  });

  it('takes a bore round, its diameter both ways', () => {
    const m = measureDrawing(
      { kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 },
      [],
      [feature({ kind: 'bore', lengthMm: 40, widthMm: 40, depthMm: 10 })],
    )!;
    expect(m.volumeMm3).toBeCloseTo(240000 - QUARTER_PI * 1600 * 10, 1);
  });

  it("takes a blind bore its stated depth, with a floor instead of the far end's opening", () => {
    const m = measureDrawing(
      {
        kind: 'turned',
        segments: [
          { diameterMm: 40, lengthMm: 30 },
          { diameterMm: 25, lengthMm: 40 },
        ],
        boreDiameterMm: 12,
        boreDepthMm: 25,
      },
      [],
    )!;
    expect(m.volumeMm3).toBeCloseTo(
      QUARTER_PI * (40 ** 2 * 30 + 25 ** 2 * 40 - 12 ** 2 * 25),
      1,
    );
    const sides = Math.PI * (40 * 30 + 25 * 40),
      ends = QUARTER_PI * (40 ** 2 + 25 ** 2),
      shoulder = QUARTER_PI * (40 ** 2 - 25 ** 2);
    expect(m.surfaceAreaMm2).toBeCloseTo(
      sides + ends + shoulder + Math.PI * 12 * 25 + QUARTER_PI * 144,
      1,
    );
    const hole = (
      drawingAnalysis(m, 'turned').featureGraph['summary'] as {
        holeGroups: { depth_mm: number }[];
      }
    ).holeGroups[0];
    expect(hole?.depth_mm).toBe(25);
  });

  it('measures nothing when the bore leaves no part', () => {
    expect(
      measureDrawing({ kind: 'block', lengthMm: 10, widthMm: 10, heightMm: 10 }, [
        { diameterMm: 20, depthMm: null, count: 1, thread: null },
      ]),
    ).toBeNull();
  });
});

describe('drawingAnalysis', () => {
  it("does not take a sheet part's overall size as its flat blank", () => {
    const m = measureDrawing(
      { kind: 'sheet', lengthMm: 200, widthMm: 100, thicknessMm: 2 },
      [{ diameterMm: 5, depthMm: null, count: 3, thread: null }],
    );
    if (!m) throw new Error('a dimensioned sheet is measured');
    const { featureGraph, holeCount } = drawingAnalysis(m, familyOfForm(m.shape));
    const summary = featureGraph['summary'] as Record<string, unknown>;
    expect(holeCount).toBe(3);
    expect((featureGraph['classification'] as { family: string }).family).toBe(
      'sheet_metal',
    );
    expect(summary['sheetThicknessMm']).toBe(2);
    expect(summary['flatPatternAreaMm2']).toBeUndefined();
    expect(summary['cutLengthMm']).toBeUndefined();
    expect(summary['bendCount']).toBeUndefined();
  });

  it("lists a sheet part's features from the drawing, so each step shows what it works on", () => {
    const m = measureDrawing(
      { kind: 'sheet', lengthMm: 200, widthMm: 100, thicknessMm: 2 },
      [
        { diameterMm: 5, depthMm: null, count: 3, thread: null },
        { diameterMm: 4.2, depthMm: null, count: 2, thread: 'M5' },
      ],
    );
    if (!m) throw new Error('a dimensioned sheet is measured');
    const sheet = keptSheetFrom({
      version: '2',
      stock: { form: 'sheet', thicknessMm: 2, widthMm: null, stated: 'SHEET 2' },
      thicknessMm: 2,
      bends: [{ angleDeg: 90, insideRadiusMm: 2, lengthMm: 100, count: 2, stated: '' }],
      inserts: [],
      otherWork: [],
      flat: null,
      flatWhy: '',
    });
    const graph = drawingAnalysis(m, 'sheet_metal', sheet).featureGraph as {
      feature_graph_v2: {
        features: { id: string; feature_type: string; occurrences: unknown[] }[];
      };
    };
    expect(
      graph.feature_graph_v2.features.map((f) => [
        f.id,
        f.feature_type,
        f.occurrences.length,
      ]),
    ).toEqual([
      ['blank', 'Blank', 1],
      ['hole_d5', 'SimpleHole', 3],
      ['hole_d4.2', 'SimpleHole', 2],
      ['bend_1', 'StraightBend', 2],
    ]);
    expect(graph.feature_graph_v2.features[2]?.occurrences[0]).toMatchObject({
      spec: 'M5',
      tapped: true,
    });
  });

  it('writes the stock a machined block is cut from', () => {
    const m = measureDrawing(
      { kind: 'block', lengthMm: 120, widthMm: 80, heightMm: 30 },
      [],
    )!;
    const stock = (
      drawingAnalysis(m, 'milled').featureGraph['summary'] as Record<string, unknown>
    )['machiningStock'];
    expect(stock).toMatchObject({
      extractionVersion: 'stk_v3',
      lengthMm: 120,
      rect: { width_mm: 80, height_mm: 30 },
      bore: null,
    });
  });
});

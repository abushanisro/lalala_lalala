import {
  BadGatewayException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';

import {
  DRAWING_DIMENSIONS_SCHEMA,
  DRAWING_DIMENSIONS_SYSTEM,
} from '../../../modules/drawing-readings/drawing-dimension-count';
import {
  DRAWING_MACHINING_SCHEMA,
  DRAWING_MACHINING_SYSTEM,
  DRAWING_READER_VERSION,
  DRAWING_READING_SCHEMA,
  DRAWING_READING_SYSTEM,
  DrawingReadingError,
  drawingFileKind,
  drawingStates,
  featuresFrom,
  machiningFromAi,
  questionsFrom,
  readingFromAi,
  shapeFrom,
  tolerancesFrom,
} from '../../../modules/drawing-readings/drawing-reading';
import {
  DRAWING_READING_MODEL,
  DrawingReadingsService,
} from '../../../modules/drawing-readings/drawing-readings.service';

import { cadEngineHttp } from '../../../common/resilience/engine-http';

import type { AiBudgetService } from '../../../common/ai/ai-budget.service';

beforeEach(() => {
  jest
    .spyOn(cadEngineHttp, 'post')
    .mockRejectedValue(new Error('no engine in this test'));
});
afterEach(() => {
  jest.restoreAllMocks();
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PDF = Buffer.from('%PDF-1.7 ...');

const bracket = (over: Record<string, unknown> = {}) => ({
  isDrawing: true,
  partName: ' Mounting bracket ',
  partNumber: 'TEST-100',
  revision: 'B',
  material: 'AL 6061-T6',
  units: 'mm',
  quantity: 2,
  process: { family: 'machining', reason: 'The title block says MACHINED FROM BILLET.' },
  shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 },
  holes: [
    { diameterMm: 6.6, depthMm: null, count: 4, thread: null },
    { diameterMm: 5, depthMm: 10, count: 2, thread: 'M6x1' },
  ],
  tightestToleranceMm: 0.1,
  surfaceFinishRaUm: 3.2,
  weightG: 412,
  finish: 'Anodise clear, 10 µm',
  notes: ['ANODISE CLEAR'],
  unsure: [],
  ...over,
});

describe('the schema the model answers in', () => {
  it('is one structured outputs can take: every object closed, every property required, no numeric or length limits', () => {
    const banned = [
      'minimum',
      'maximum',
      'multipleOf',
      'minLength',
      'maxLength',
      'minItems',
      'maxItems',
      'pattern',
    ];
    let objects = 0;
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (typeof node !== 'object' || node === null) return;
      const schema = node as Record<string, unknown>;
      for (const key of banned) expect(schema).not.toHaveProperty(key);
      if (schema.type === 'object') {
        objects++;
        expect(schema.additionalProperties).toBe(false);
        expect(schema.required).toEqual(Object.keys(schema.properties as object));
      }
      Object.values(schema).forEach(walk);
    };
    walk(DRAWING_READING_SCHEMA);
    expect(objects).toBe(8);
  });

  it("keeps to the number of fields that may be absent an answer form takes (16): more is refused by the model's API", () => {
    let unions = 0;
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (typeof node !== 'object' || node === null) return;
      const schema = node as Record<string, unknown>;
      if (Array.isArray(schema.anyOf) || Array.isArray(schema.type)) unions++;
      Object.values(schema).forEach(walk);
    };
    walk(DRAWING_READING_SCHEMA);
    expect(unions).toBe(15);
    expect(unions).toBeLessThanOrEqual(16);
  });

  it("holds no machined features or questions: with them the answer form's grammar is larger than the model's API takes, so they are a reading of their own", () => {
    expect(DRAWING_READING_SCHEMA.properties).not.toHaveProperty('features');
    expect(DRAWING_READING_SCHEMA.properties).not.toHaveProperty('questions');
    expect(Object.keys(DRAWING_MACHINING_SCHEMA.properties)).toEqual([
      'features',
      'questions',
    ]);
    expect(JSON.stringify(DRAWING_MACHINING_SCHEMA)).not.toMatch(/anyOf/);
  });
});

describe('drawingFileKind', () => {
  it('knows a drawing file by its first bytes, whatever it is called', () => {
    expect(drawingFileKind(PNG)).toBe('png');
    expect(drawingFileKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(drawingFileKind(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp');
    expect(drawingFileKind(Buffer.from('GIF89a'))).toBe('gif');
    expect(drawingFileKind(PDF)).toBe('pdf');
    expect(drawingFileKind(Buffer.from('ISO-10303-21;'))).toBeNull();
    expect(drawingFileKind(Buffer.from(''))).toBeNull();
  });
});

describe('readingFromAi', () => {
  it('takes a reading as given, trimmed', () => {
    const reading = readingFromAi(bracket());
    expect(reading).toMatchObject({
      isDrawing: true,
      partName: 'Mounting bracket',
      partNumber: 'TEST-100',
      material: 'AL 6061-T6',
      units: 'mm',
      quantity: 2,
      process: { family: 'machining' },
      shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 },
      tightestToleranceMm: 0.1,
      surfaceFinishRaUm: 3.2,
      weightG: 412,
      finish: 'Anodise clear, 10 µm',
      notes: ['ANODISE CLEAR'],
      unsure: [],
    });
    expect(reading.holes).toEqual([
      { diameterMm: 6.6, depthMm: null, count: 4, thread: null, face: null },
      { diameterMm: 5, depthMm: 10, count: 2, thread: 'M6x1', face: null },
    ]);
  });

  it('leaves out a size that cannot be a size, and says so, so no number nobody read reaches the part', () => {
    const reading = readingFromAi(
      bracket({ shape: { kind: 'block', lengthMm: 120, widthMm: -60, heightMm: 12 } }),
    );
    expect(reading.shape).toBeNull();
    expect(reading.unsure).toEqual([
      'The overall size read from the drawing was not usable, so it is left out.',
    ]);
  });

  it('leaves out hole callouts that cannot be holes, and counts them', () => {
    const reading = readingFromAi(
      bracket({
        holes: [
          { diameterMm: 6, depthMm: null, count: 4, thread: null },
          { diameterMm: 0, depthMm: null, count: 1, thread: null },
          { diameterMm: 5, depthMm: null, count: 2.5, thread: null },
          'four holes',
        ],
      }),
    );
    expect(reading.holes).toEqual([
      { diameterMm: 6, depthMm: null, count: 4, thread: null, face: null },
    ]);
    expect(reading.unsure).toEqual([
      '3 hole callouts were not usable, so they are left out.',
    ]);
  });

  it('reads a turned part as its diameter steps, and keeps a bore only when it fits inside the smallest of them', () => {
    const turned = (bore: number | null) =>
      readingFromAi(
        bracket({
          shape: {
            kind: 'turned',
            segments: [
              { diameterMm: 40, lengthMm: 25 },
              { diameterMm: 25, lengthMm: 60 },
            ],
            boreDiameterMm: bore,
          },
        }),
      ).shape;
    expect(turned(10)).toEqual({
      kind: 'turned',
      segments: [
        { diameterMm: 40, lengthMm: 25 },
        { diameterMm: 25, lengthMm: 60 },
      ],
      boreDiameterMm: 10,
      boreDepthMm: null,
    });
    expect(turned(30)).toMatchObject({ boreDiameterMm: null });
    expect(
      readingFromAi(
        bracket({ shape: { kind: 'turned', segments: [], boreDiameterMm: null } }),
      ).shape,
    ).toBeNull();
  });

  it('takes a sheet part, and a process only from the families the app costs', () => {
    expect(
      readingFromAi(
        bracket({
          shape: { kind: 'sheet', lengthMm: 300, widthMm: 200, thicknessMm: 2 },
        }),
      ).shape,
    ).toEqual({ kind: 'sheet', lengthMm: 300, widthMm: 200, thicknessMm: 2 });
    expect(
      readingFromAi(bracket({ process: { family: 'wizardry', reason: 'x' } })).process,
    ).toBeNull();
    expect(
      readingFromAi(bracket({ process: null, quantity: 0, units: 'furlong' })),
    ).toMatchObject({ process: null, quantity: null, units: null });
  });

  it('its own answer carries no dimension count (the form has no room): the count is set from the count reading or the sheets', () => {
    expect(readingFromAi(bracket({ dimensionCount: 42 })).dimensionCount).toBe(42);
    expect(readingFromAi(bracket({})).dimensionCount).toBeNull();
    expect(JSON.stringify(DRAWING_READING_SCHEMA)).not.toContain('dimensionCount');
  });

  it('reads nothing off a file that is not a drawing', () => {
    expect(
      readingFromAi(bracket({ isDrawing: false, unsure: ['A photograph of a cat.'] })),
    ).toEqual({
      isDrawing: false,
      partName: null,
      partNumber: null,
      revision: null,
      material: null,
      units: null,
      quantity: null,
      process: null,
      shape: null,
      holes: [],
      features: [],
      tightestToleranceMm: null,
      tolerances: [],
      generalTolerance: null,
      dimensionCount: null,
      surfaceFinishRaUm: null,
      weightG: null,
      finish: null,
      notes: [],
      unsure: ['A photograph of a cat.'],
      questions: [],
    });
  });

  it('holds facts only: nothing a 3D model would be made from (no kind of image, no outer look, no sketch), whatever the model answers', () => {
    const reading = readingFromAi(
      bracket({
        shows: 'shaded_picture',
        outerForm: {
          corners: 'rounded',
          top: 'domed',
          topEdge: 'rounded',
          taper: 'slight',
          open: 'bottom',
        },
        sketch: { solids: [] },
      }),
    );
    expect(reading).not.toHaveProperty('shows');
    expect(reading).not.toHaveProperty('outerForm');
    expect(reading).not.toHaveProperty('sketch');
    for (const gone of ['shows', 'outerForm', 'sketch'])
      expect(DRAWING_READING_SCHEMA.properties).not.toHaveProperty(gone);
    expect(DRAWING_READING_SYSTEM).not.toMatch(/outerForm|shaded_picture|3D model/);
    expect(DRAWING_READING_SYSTEM).toContain(
      'kept with the part as what its drawing states',
    );
  });

  it('refuses an answer that is not a reading at all', () => {
    expect(() => readingFromAi('a bracket')).toThrow(DrawingReadingError);
    expect(() => readingFromAi({ partName: 'x' })).toThrow(DrawingReadingError);
  });
});

describe('the weight and the finish a drawing states (reader version 2)', () => {
  it('are kept as the drawing gives them: a weight in grams, a finish as written', () => {
    expect(
      readingFromAi(bracket({ weightG: 39, finish: '  VDI 27 ON OUTER SURFACES  ' })),
    ).toMatchObject({ weightG: 39, finish: 'VDI 27 ON OUTER SURFACES' });
    expect(readingFromAi(bracket({ weightG: null, finish: null }))).toMatchObject({
      weightG: null,
      finish: null,
    });
  });

  it('are left out when they cannot be a weight or a finish, so nothing nobody read reaches the part', () => {
    for (const weightG of [0, -5, Number.NaN, 6_000_000, '39 g'])
      expect(readingFromAi(bracket({ weightG })).weightG).toBeNull();
    expect(readingFromAi(bracket({ finish: '   ' })).finish).toBeNull();
    expect(readingFromAi(bracket({ finish: 'x'.repeat(500) })).finish).toHaveLength(120);
    expect(DRAWING_READING_SYSTEM).toContain('Never work a weight out from the size.');
  });
});

describe('the tolerances a drawing states (reader version 3)', () => {
  const said = (over: Record<string, unknown> = {}) => ({
    kind: 'size',
    stated: 'Ø4.46 ±0.01',
    characteristic: 'none',
    nominalMm: 4.46,
    diameter: true,
    bandMm: 0.02,
    fit: '',
    count: 2,
    unsure: false,
    ...over,
  });

  it('are kept as read: a size with its band or its fit class, a geometric tolerance with what it controls and its zone', () => {
    const reading = readingFromAi(
      bracket({
        generalTolerance: ' ISO 2768-mK ',
        tolerances: [
          said(),
          said({ stated: 'Ø10 H7', nominalMm: 10, bandMm: 0, fit: ' H7 ', count: 1 }),
          said({
            kind: 'geometric',
            stated: 'flatness 0.05',
            characteristic: 'flatness',
            nominalMm: 0,
            diameter: false,
            bandMm: 0.05,
            count: 1,
          }),
          said({
            kind: 'geometric',
            stated: 'position Ø0.05 A B',
            characteristic: 'position',
            nominalMm: 4.46,
            bandMm: 0.05,
            unsure: true,
          }),
        ],
      }),
    );
    expect(reading.generalTolerance).toBe('ISO 2768-mK');
    expect(reading.tolerances).toEqual([
      {
        kind: 'size',
        stated: 'Ø4.46 ±0.01',
        characteristic: null,
        nominalMm: 4.46,
        diameter: true,
        bandMm: 0.02,
        fit: null,
        count: 2,
        unsure: false,
      },
      {
        kind: 'size',
        stated: 'Ø10 H7',
        characteristic: null,
        nominalMm: 10,
        diameter: true,
        bandMm: null,
        fit: 'H7',
        count: 1,
        unsure: false,
      },
      {
        kind: 'geometric',
        stated: 'flatness 0.05',
        characteristic: 'flatness',
        nominalMm: null,
        diameter: false,
        bandMm: 0.05,
        fit: null,
        count: 1,
        unsure: false,
      },
      {
        kind: 'geometric',
        stated: 'position Ø0.05 A B',
        characteristic: 'position',
        nominalMm: 4.46,
        diameter: true,
        bandMm: 0.05,
        fit: null,
        count: 2,
        unsure: true,
      },
    ]);
    expect(reading.unsure).toEqual([]);
  });

  it('a reading with none, and one kept by an earlier reader, has an empty list and no general tolerance', () => {
    expect(
      readingFromAi(bracket({ tolerances: [], generalTolerance: '' })),
    ).toMatchObject({ tolerances: [], generalTolerance: null });
    expect(readingFromAi(bracket())).toMatchObject({
      tolerances: [],
      generalTolerance: null,
    });
  });

  it('what the reader was unsure of stays marked, so a person checks it and nothing is decided by it', () => {
    expect(tolerancesFrom([said({ unsure: true })]).tolerances[0]!.unsure).toBe(true);
    expect(tolerancesFrom([said({ unsure: 'yes' })]).tolerances[0]!.unsure).toBe(false);
    expect(DRAWING_READING_SYSTEM).toContain(
      'unsure is true when you could not read its value clearly, or cannot tell which feature it is on.',
    );
  });

  it('leaves out a callout that cannot be a tolerance, and counts it, so no number nobody read reaches the part', () => {
    const unusable = [
      said({ kind: 'other' }),
      said({ stated: '   ' }),
      said({ nominalMm: 0 }),
      said({ bandMm: 0 }),
      said({ bandMm: 0, fit: 'tight' }),
      said({ bandMm: 5, nominalMm: 4.46 }),
      said({ bandMm: 25, nominalMm: 400 }),
      said({ count: 0 }),
      said({ count: 2.5 }),
      said({ kind: 'geometric', characteristic: 'none', bandMm: 0.05 }),
      said({ kind: 'geometric', characteristic: 'flatness', bandMm: 0 }),
      'Ø4.46 ±0.01',
      null,
    ];
    expect(tolerancesFrom(unusable)).toEqual({
      tolerances: [],
      dropped: unusable.length,
    });
    const reading = readingFromAi(bracket({ tolerances: [said(), ...unusable] }));
    expect(reading.tolerances).toHaveLength(1);
    expect(reading.unsure).toEqual([
      `${unusable.length} tolerance callouts were not usable, so they are left out.`,
    ]);
    expect(tolerancesFrom(undefined)).toEqual({ tolerances: [], dropped: 0 });
  });

  it('are still read by reader 4', () => {
    expect(DRAWING_READING_SYSTEM).toContain(
      'Do not list a dimension that has no tolerance of its own, and do not list the general tolerance here.',
    );
  });
});

describe('the machined features, hole faces and open questions a drawing gives (reader version 4)', () => {
  const feature = (over: Record<string, unknown> = {}) => ({
    kind: 'pocket',
    face: 'top',
    lengthMm: 40,
    widthMm: 30,
    depthMm: 8,
    through: false,
    cornerRadiusMm: 5,
    count: 2,
    stated: ' 40 x 30 x 8 DP ',
    unsure: false,
    ...over,
  });

  it('is read again by reader 9, once: a part of one even thickness cut from sheet, plate or flat bar reads as sheet metal and its shape is its flat blank (reader 8: every dimension is counted; reader 7: an insert hole takes its depth from the item list; reader 6: several sheets are read sheet by sheet; reader 5: a geometric tolerance says what it is on, after its frame)', () => {
    expect(DRAWING_READER_VERSION).toBe('9');
    expect(DRAWING_READING_SYSTEM).toContain('is "sheet_metal", also when it is thick');
    expect(DRAWING_READING_SYSTEM).toContain(
      'A geometric tolerance is its feature control frame, then in brackets what the frame is on',
    );
    expect(DRAWING_READING_SYSTEM).toContain('"⊥ 0.5 A (side wall, 241 high)"');
  });

  it('keeps a feature as read, a size not stated as none, and a through feature with no depth of its own', () => {
    const reading = machiningFromAi({
      questions: [],
      features: [
        feature(),
        feature({
          kind: 'slot',
          face: 'unknown',
          depthMm: 0,
          cornerRadiusMm: 0,
          count: 1,
          stated: 'SLOT 12 WIDE',
        }),
        feature({ kind: 'step', face: 'front', through: true, depthMm: 99 }),
      ],
    });
    expect(reading.features).toEqual([
      {
        kind: 'pocket',
        face: 'top',
        lengthMm: 40,
        widthMm: 30,
        depthMm: 8,
        through: false,
        cornerRadiusMm: 5,
        count: 2,
        stated: '40 x 30 x 8 DP',
        unsure: false,
      },
      {
        kind: 'slot',
        face: null,
        lengthMm: 40,
        widthMm: 30,
        depthMm: null,
        through: false,
        cornerRadiusMm: null,
        count: 1,
        stated: 'SLOT 12 WIDE',
        unsure: false,
      },
      {
        kind: 'step',
        face: 'front',
        lengthMm: 40,
        widthMm: 30,
        depthMm: null,
        through: true,
        cornerRadiusMm: 5,
        count: 2,
        stated: '40 x 30 x 8 DP',
        unsure: false,
      },
    ]);
  });

  it('leaves out a feature that cannot be one, and counts it', () => {
    const { features, dropped } = featuresFrom([
      feature({ kind: 'dragon' }),
      feature({ count: 0 }),
      feature({ lengthMm: 0, widthMm: 0, depthMm: 0, stated: '' }),
      'a pocket',
      feature(),
    ]);
    expect(features).toHaveLength(1);
    expect(dropped).toBe(4);
    expect(
      machiningFromAi({ features: [feature({ count: 1.5 })], questions: [] }).dropped,
    ).toBe(1);
    expect(() => machiningFromAi({ features: 'a pocket' })).toThrow(DrawingReadingError);
  });

  it('takes the face each hole is made from, unknown as none', () => {
    const reading = readingFromAi(
      bracket({
        holes: [
          { diameterMm: 6, depthMm: null, count: 4, thread: null, face: 'bottom' },
          { diameterMm: 5, depthMm: 8, count: 1, thread: null, face: 'unknown' },
        ],
      }),
    );
    expect(reading.holes.map((h) => h.face)).toEqual(['bottom', null]);
  });

  it("keeps a blind bore's depth, and takes a depth of 0 or the whole length as through", () => {
    const turned = (boreDepthMm: number) =>
      shapeFrom({
        kind: 'turned',
        segments: [
          { diameterMm: 40, lengthMm: 25 },
          { diameterMm: 25, lengthMm: 60 },
        ],
        boreDiameterMm: 12,
        boreDepthMm,
      });
    expect(turned(30)).toMatchObject({ boreDiameterMm: 12, boreDepthMm: 30 });
    expect(turned(0)).toMatchObject({ boreDepthMm: null });
    expect(turned(85)).toMatchObject({ boreDepthMm: null });
  });

  it('keeps questions with 2 to 4 options and a recommended one among them, at most 8', () => {
    const option = (label: string) => ({ label, reason: `because ${label}` });
    const questions = questionsFrom([
      {
        question: ' How deep is the pocket on the top face? ',
        options: [option('8 mm'), option('12 mm'), option('through')],
        recommended: 1,
      },
      {
        question: 'Which face is the slot on?',
        options: [option('top')],
        recommended: 0,
      },
      {
        question: 'Is the bore through?',
        options: [option('yes'), option('no')],
        recommended: 7,
      },
      ...Array.from({ length: 10 }, (_, i) => ({
        question: `q${i}`,
        options: [option('a'), option('b')],
        recommended: 0,
      })),
    ]);
    expect(questions[0]).toEqual({
      question: 'How deep is the pocket on the top face?',
      options: [option('8 mm'), option('12 mm'), option('through')],
      recommended: 1,
    });
    expect(questions[1]).toMatchObject({
      question: 'Is the bore through?',
      recommended: 0,
    });
    expect(questions).toHaveLength(8);
  });

  it('asks only what the drawing leaves open, each option a value the estimate can be made with, one recommended', () => {
    expect(DRAWING_MACHINING_SYSTEM).toContain('Never ask what the drawing states.');
    expect(DRAWING_MACHINING_SYSTEM).toContain('recommended the index');
    expect(DRAWING_MACHINING_SYSTEM).toContain('never "ask the customer"');
    expect(DRAWING_MACHINING_SYSTEM).toContain(
      'Never fill a gap with a typical or likely value',
    );
  });

  it('reads a round recess as a bore, its diameter both ways', () => {
    expect(
      machiningFromAi({
        questions: [],
        features: [feature({ kind: 'bore', lengthMm: 50, widthMm: 50 })],
      }).features[0],
    ).toMatchObject({ kind: 'bore', lengthMm: 50 });
  });
});

describe('what a kept reading states of its part', () => {
  it('is its material, finish and weight as written, the process it indicates with its evidence, and its notes: never a size', () => {
    const states = drawingStates(
      bracket({
        material: 'POLY CARBONET(UL94 V0 CERTIFIED)',
        weightG: 39,
        finish: 'VDI 27',
        notes: ['12 INSERTS FLUSH WITHIN 0.15'],
        unsure: ['The revision is not legible.'],
      }),
    );
    expect(states).toEqual({
      partName: 'Mounting bracket',
      material: 'POLY CARBONET(UL94 V0 CERTIFIED)',
      finish: 'VDI 27',
      weightG: 39,
      process: expect.stringMatching(/^machining: /) as string,
      notes: ['12 INSERTS FLUSH WITHIN 0.15'],
      unsure: ['The revision is not legible.'],
    });
    expect(JSON.stringify(states)).not.toMatch(/lengthMm|holes|shape/);
  });

  it('is nothing when the file was not a drawing, when it states nothing a plan needs, or when what was kept is not a reading', () => {
    expect(drawingStates(bracket({ isDrawing: false }))).toBeNull();
    expect(
      drawingStates(
        bracket({
          material: null,
          weightG: null,
          finish: null,
          process: null,
          notes: [],
        }),
      ),
    ).toBeNull();
    for (const kept of [null, undefined, 'a reading', [], { material: 'PC' }])
      expect(drawingStates(kept)).toBeNull();
    const { weightG: _weight, finish: _finish, ...older } = bracket();
    expect(drawingStates(older)).toMatchObject({
      material: 'AL 6061-T6',
      weightG: null,
      finish: null,
    });
  });
});

describe('the overall size a drawing states', () => {
  it('is a block, a turned part or a sheet: a hollow body with a wall is not a form a reading has', () => {
    expect(
      shapeFrom({ kind: 'block', lengthMm: 250, widthMm: 120, heightMm: 90 }),
    ).toEqual({ kind: 'block', lengthMm: 250, widthMm: 120, heightMm: 90 });
    expect(
      shapeFrom({
        kind: 'shell',
        lengthMm: 250,
        widthMm: 120,
        heightMm: 90,
        wallMm: 2.5,
      }),
    ).toBeNull();
    expect(JSON.stringify(DRAWING_READING_SCHEMA)).not.toContain('shell');
  });
});

describe('DrawingReadingsService', () => {
  const caller = { userId: 'u', organizationId: 'o', accessToken: 't' };
  interface Sent {
    model: string;
    system: string;
    thinking: unknown;
    output_config: unknown;
    messages: { content: [unknown, { text: string }] }[];
  }
  type StreamCall = [
    Sent,
    (delta: string) => void,
    unknown,
    ((delta: string) => void) | undefined,
  ];
  const sent = (create: jest.Mock): [Sent, unknown] => {
    const found = (create.mock.calls as StreamCall[]).find(
      ([params]) => params.system === DRAWING_READING_SYSTEM,
    );
    if (!found) throw new Error('the model was not asked that');
    return [found[0], found[2]];
  };
  function service(answer: { stop_reason?: string; text?: string }) {
    const create = jest.fn(
      (
        _params: Sent,
        _onText: (delta: string) => void,
        _options: unknown,
        onThinking?: (delta: string) => void,
      ) => {
        onThinking?.('The title block names the part. ');
        onThinking?.('Two holes are dimensioned.');
        return Promise.resolve({
          stop_reason: answer.stop_reason ?? 'end_turn',
          content: [
            { type: 'thinking', thinking: '' },
            { type: 'text', text: answer.text ?? JSON.stringify(bracket()) },
          ],
        });
      },
    );
    const close = jest.fn();
    const open = jest.fn().mockResolvedValue({ stream: create, create, close });
    return {
      readings: new DrawingReadingsService({
        open,
        filesMaySend: () => true,
      } as unknown as AiBudgetService),
      open,
      create,
      close,
    };
  }

  it('reads the machined features in a call of their own, given the form and holes already read, and gives them back checked', async () => {
    const answer = {
      features: [
        {
          kind: 'slot',
          face: 'top',
          lengthMm: 50,
          widthMm: 10,
          depthMm: 6,
          through: false,
          cornerRadiusMm: 0,
          count: 2,
          stated: '',
          unsure: false,
        },
      ],
      questions: [
        {
          question: 'Which face?',
          options: [
            { label: 'top', reason: 'plan view' },
            { label: 'bottom', reason: 'section' },
          ],
          recommended: 0,
        },
      ],
    };
    const { readings, open, create, close } = service({ text: JSON.stringify(answer) });
    const result = await readings.readMachining({ buffer: PNG }, caller, {
      shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 },
      holes: [],
    });
    expect(result).toMatchObject({
      features: [{ kind: 'slot', count: 2, cornerRadiusMm: null }],
      questions: [{ question: 'Which face?' }],
      dropped: 0,
    });
    expect(open).toHaveBeenCalledWith(caller, 'drawing_extraction');
    const params = (create.mock.calls[0] as StreamCall)[0];
    expect(params.system).toBe(DRAWING_MACHINING_SYSTEM);
    expect(params.output_config).toEqual({
      effort: 'high',
      format: { type: 'json_schema', schema: DRAWING_MACHINING_SCHEMA },
    });
    expect(params.messages[0]?.content[1].text).toContain('"lengthMm":120');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('refuses a machining answer that is not one, and reads nothing on a server that sends no files', async () => {
    await expect(
      service({ text: '{"features": 3}' }).readings.readMachining(
        { buffer: PNG },
        caller,
        { shape: null, holes: [] },
      ),
    ).rejects.toThrow('did not return a machining reading');
    const open = jest.fn();
    await expect(
      new DrawingReadingsService({
        open,
        filesMaySend: () => false,
      } as unknown as AiBudgetService).readMachining({ buffer: PNG }, caller, {
        shape: null,
        holes: [],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(open).not.toHaveBeenCalled();
  });

  it('on a server that sends no files to the AI service the drawing is not read: refused before anything is opened, with what to do instead', async () => {
    const open = jest.fn();
    const readings = new DrawingReadingsService({
      open,
      filesMaySend: () => false,
    } as unknown as AiBudgetService);
    const refused = readings.read({ buffer: PNG, originalname: 'bracket.png' }, caller);
    await expect(refused).rejects.toMatchObject({
      status: 403,
      response: { code: 'AI_FILES_NOT_AUTHORIZED' },
    });
    await expect(refused).rejects.toThrow(
      /does not send drawings or pictures to the AI service.*by hand.*STEP file is measured here/,
    );
    expect(open).not.toHaveBeenCalled();
  });

  it('sends the drawing to the strongest reader with the reading schema, and gives back the checked reading', async () => {
    const { readings, open, create, close } = service({});
    const result = await readings.read(
      { buffer: PNG, originalname: 'bracket.png' },
      caller,
      '  500 a year  ',
    );
    expect(result).toMatchObject({
      fileName: 'bracket.png',
      model: 'claude-opus-5-5',
      reading: { partName: 'Mounting bracket' },
    });
    expect(open).toHaveBeenCalledWith(caller, 'drawing_extraction');
    const [params, options] = sent(create);
    expect(params.model).toBe(DRAWING_READING_MODEL);
    expect(params.output_config).toEqual({
      effort: 'high',
      format: { type: 'json_schema', schema: DRAWING_READING_SCHEMA },
    });
    expect(params.messages[0]?.content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') },
    });
    expect(params.messages[0]?.content[1].text).toBe(
      'Read this drawing.\nThe person who uploaded it wrote: "500 a year"',
    );
    expect(options).toEqual({ timeout: 180_000, maxRetries: 1 });
    expect(params.thinking).toEqual({ type: 'adaptive', display: 'omitted' });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("hands on the model's summarized reasoning as it is written, when someone is following it", async () => {
    const { readings, create } = service({});
    const thought: string[] = [];
    const result = await readings.read(
      { buffer: PNG, originalname: 'bracket.png' },
      caller,
      undefined,
      (delta) => {
        thought.push(delta);
      },
    );
    expect(sent(create)[0].thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(thought.join('')).toBe(
      'The title block names the part. Two holes are dimensioned.',
    );
    expect(result.reading).toMatchObject({ partName: 'Mounting bracket' });
  });

  it('reads the file, then counts its dimensions in a call of its own: no call asks how the part is put together, as no model is built from a reading', async () => {
    const { readings, create } = service({});
    const result = await readings.read(
      { buffer: PNG, originalname: 'flange.png' },
      caller,
      'it is machined',
    );
    expect(create).toHaveBeenCalledTimes(2);
    const count = create.mock.calls[1]?.[0] as {
      system: string;
      output_config: { effort: string; format: { schema: unknown } };
      messages: { content: unknown[] }[];
    };
    expect(count.system).toBe(DRAWING_DIMENSIONS_SYSTEM);
    expect(count.output_config).toEqual({
      effort: 'medium',
      format: { type: 'json_schema', schema: DRAWING_DIMENSIONS_SCHEMA },
    });
    expect(count.messages[0]?.content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') },
    });
    expect(result.reading.dimensionCount).toBeNull();
    expect(result.reading).not.toHaveProperty('sketch');
  });

  it('sends a PDF as a document', async () => {
    const { readings, create } = service({});
    await readings.read({ buffer: PDF, originalname: 'shaft.pdf' }, caller);
    const [params] = sent(create);
    expect(params.messages[0]?.content[0]).toEqual({
      type: 'document',
      source: {
        type: 'base64',
        media_type: 'application/pdf',
        data: PDF.toString('base64'),
      },
    });
    expect(params.messages[0]?.content[1].text).toBe('Read this drawing.');
  });

  it('refuses a file that is not a drawing file, or is too large, before any AI budget is spent', async () => {
    const { readings, open } = service({});
    await expect(
      readings.read(
        { buffer: Buffer.from('ISO-10303-21;'), originalname: 'part.step' },
        caller,
      ),
    ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
    await expect(
      readings.read(
        {
          buffer: Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]),
          originalname: 'big.png',
        },
        caller,
      ),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ['a refusal', { stop_reason: 'refusal' }],
    ['an answer cut off at the token limit', { stop_reason: 'max_tokens' }],
    ['an answer that is not JSON', { text: 'I could not read it.' }],
    ['JSON that is not a reading', { text: '{"partName":"x"}' }],
  ])('answers %s with a bad gateway, and frees the session', async (_name, answer) => {
    const { readings, close } = service(answer);
    await expect(
      readings.read({ buffer: PNG, originalname: 'x.png' }, caller),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

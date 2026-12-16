import { BadGatewayException, ForbiddenException } from '@nestjs/common';

import {
  DRAWING_INTERPRETATION_SCHEMA, DRAWING_INTERPRETER_VERSION, DrawingInterpretationError, interpretationFromAi, sheetDigest, tokenViews,
  type ReadSheet,
} from '../../../modules/drawing-readings/drawing-interpretation';
import { DrawingInterpretationService } from '../../../modules/drawing-readings/drawing-interpretation.service';
import { DRAWING_READING_MODEL } from '../../../modules/drawing-readings/drawing-readings.service';

import type { AiBudgetService, AiCaller } from '../../../common/ai/ai-budget.service';

/**
 * A sheet as the engine reads one: a disc 80 across and 10 thick with a 20 bore and four 6 holes on a 60 circle. v1 is the face view, v2
 * the side view, v3 a projection symbol; t9 sits in the title block, t8 is a reference size, d4 disagrees with its view's scale.
 */
const sheet = (): ReadSheet => ({
  version: 'sheet_v1', status: 'ok', pages: 1, page: { index: 0, width: 842, height: 595 },
  scale: { text: '1:2', mmPerPt: 0.705556 }, projection: 'third', notes: [],
  views: [
    { id: 'v1', box: [100, 100, 260, 260], scale: { mmPerPt: 0.705556, from: 'title', dimensions: 3, agree: 2 } },
    { id: 'v2', box: [320, 100, 335, 260], scale: { mmPerPt: 0.705556, from: 'title', dimensions: 1, agree: 1 } },
    { id: 'v3', box: [700, 500, 720, 510], scale: { mmPerPt: null, from: 'title', dimensions: 0, agree: 0 } },
  ],
  tables: [[600, 520, 840, 590]],
  segments: [{ id: 's1', view: 'v1' }, { id: 's2', view: 'v2' }],
  tokens: [
    { id: 't1', text: 'Ø80', box: [150, 80, 170, 88], kind: 'diameter', value: 80 },
    { id: 't2', text: 'Ø20 H7', box: [170, 170, 190, 178], kind: 'diameter', value: 20, tolerance: { fit: 'H7' } },
    { id: 't3', text: '4X Ø6 THRU', box: [200, 270, 240, 278], kind: 'diameter', value: 6, count: 4 },
    { id: 't4', text: 'Ø60', box: [262, 180, 275, 188], kind: 'diameter', value: 60 },
    { id: 't5', text: '10 ±0.05', box: [340, 170, 360, 178], kind: 'linear', value: 10, tolerance: { upper: 0.05, lower: -0.05 } },
    { id: 't6', text: 'A', box: [90, 180, 96, 188], kind: 'note' },
    { id: 't7', text: '0.5X45°', box: [110, 90, 130, 98], kind: 'chamfer', value: 0.5 },
    { id: 't8', text: '(70)', box: [140, 262, 152, 270], kind: 'linear', value: 70, reference: true },
    { id: 't9', text: '1234', box: [700, 560, 720, 568], kind: 'linear', value: 1234, inTable: true },
    { id: 't10', text: 'NOTES: BREAK SHARP EDGES', box: [40, 500, 200, 508], kind: 'note' },
  ],
  dimensions: [
    { id: 'd1', token: 't1', kind: 'diameter', view: 'v1', span: 113.4, mmPerPt: 0.705, agrees: true },
    { id: 'd2', token: 't5', kind: 'linear', view: 'v2', span: 14.17, mmPerPt: 0.705, agrees: true },
    { id: 'd3', token: 't4', kind: 'diameter', view: 'v1', span: 85, mmPerPt: 0.705, agrees: true },
    { id: 'd4', token: 't8', kind: 'linear', view: 'v1', span: 60, mmPerPt: 1.16, agrees: false },
  ],
  leaders: [{ token: 't3', x: 210, y: 240, target: 's1' }, { token: 't2', x: 180, y: 180, target: 's1' }],
});

/** The disc as the model should interpret it. */
const disc = (over: Record<string, unknown> = {}) => ({
  isPartDrawing: true,
  views: [
    { view: 'v1', role: 'front', sectionOf: null, labelToken: null },
    { view: 'v2', role: 'right', sectionOf: null, labelToken: null },
    { view: 'v3', role: 'not_a_view', sectionOf: null, labelToken: null },
  ],
  form: { kind: 'revolve', view: 'v2', sizeTokens: ['t1', 't5'], reason: 'Round face view and a rectangular side view.' },
  features: [
    { kind: 'bore', view: 'v1', sizeTokens: ['t2'], placeTokens: [], countToken: null, onAxis: true, through: true, stated: 'Ø20 H7', unsure: false },
    { kind: 'hole', view: 'v1', sizeTokens: ['t3'], placeTokens: ['t4'], countToken: 't3', onAxis: false, through: true, stated: '4X Ø6 THRU', unsure: false },
    { kind: 'chamfer', view: 'v1', sizeTokens: ['t7'], placeTokens: [], countToken: null, onAxis: false, through: false, stated: '0.5X45°', unsure: false },
  ],
  datums: [{ token: 't6', view: 'v1' }],
  questions: [],
  ...over,
});

describe('the answer form the model interprets in', () => {
  it('is one structured outputs can take, and holds no number: every size comes from the sheet', () => {
    const types: unknown[] = [];
    let objects = 0;
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node !== 'object' || node === null) return;
      const schema = node as Record<string, unknown>;
      if ('type' in schema) types.push(schema.type);
      if (schema.type === 'object') {
        objects++;
        expect(schema.additionalProperties).toBe(false);
        expect(schema.required).toEqual(Object.keys(schema.properties as object));
      }
      Object.values(schema).forEach(walk);
    };
    walk(DRAWING_INTERPRETATION_SCHEMA);
    expect(objects).toBe(6);   // the answer, a view, the form, a feature, a datum, a question
    expect(types).not.toContain('number');
    expect(types).not.toContain('integer');
  });
});

describe('the sheet as the model reads it', () => {
  it('places each token in its view: by its dimension, its leader, or the nearest view box; title-block text in the table', () => {
    const at = tokenViews(sheet());
    expect(at.get('t1')).toBe('v1');      // its dimension's view
    expect(at.get('t3')).toBe('v1');      // its leader touches a line of v1
    expect(at.get('t6')).toBe('v1');      // beside v1's box
    expect(at.has('t9')).toBe(false);     // in the title block
    expect(at.has('t10')).toBe(false);    // far from every view
  });

  it('lists views, tokens, dimensions and leaders by id, with tolerances, counts and disagreements', () => {
    const digest = sheetDigest(sheet());
    expect(digest).toContain('Title-block scale: 1:2. Projection: third.');
    expect(digest).not.toContain('Units:');             // a sheet read without a unit record says nothing of it
    const inches = sheetDigest({ ...sheet(), units: { unit: 'inch', status: 'stated', mmPerUnit: 25.4, converted: true, why: 'The drawing states inches (t10)' } });
    expect(inches).toContain('Units: The drawing states inches (t10). Every value listed is in millimetres, converted at 25.4 mm to the inch; the printed text is unchanged.');
    expect(sheetDigest({ ...sheet(), units: { unit: 'mm', status: 'shown', mmPerUnit: 1, converted: false, why: 'The drawing does not state its unit; the title block\'s scale 1:2 shows millimetres' } }))
      .toContain("Units: The drawing does not state its unit; the title block's scale 1:2 shows millimetres.");
    expect(digest).toContain('v1: 100 100 260 260; 0.7056 mm/pt from title; 2 of 3');
    expect(digest).toContain('t2 | "Ø20 H7" | diameter | 20 fit H7 | v1 |');
    expect(digest).toContain('t3 | "4X Ø6 THRU" | diameter | 6 x4 | v1 |');
    expect(digest).toContain('t5 | "10 ±0.05" | linear | 10 tol +0.05/-0.05 | v2 |');
    expect(digest).toContain('t8 | "(70)" | linear | 70 reference | v1 |');
    expect(digest).toContain('t9 | "1234" | linear | 1234 | table |');
    expect(digest).toContain('t10 | "NOTES: BREAK SHARP EDGES" | note | - | free |');
    expect(digest).toContain('d4: t8, v1, 60 pt, DISAGREES');
    expect(digest).toContain('t3 -> v1');
  });
});

describe("the model's answer, checked against the sheet", () => {
  it('keeps a complete interpretation as it is, with nothing to review', () => {
    const got = interpretationFromAi(disc(), sheet());
    expect(got.interpreter).toBe(DRAWING_INTERPRETER_VERSION);
    expect(got.sheetVersion).toBe('sheet_v1');
    expect(got.form).toEqual({ kind: 'revolve', view: 'v2', sizeTokens: ['t1', 't5'], reason: 'Round face view and a rectangular side view.' });
    expect(got.features.map(f => f.kind)).toEqual(['bore', 'hole', 'chamfer']);
    expect(got.features[1]).toMatchObject({ sizeTokens: ['t3'], placeTokens: ['t4'], countToken: 't3' });
    expect(got.datums).toEqual([{ token: 't6', view: 'v1' }]);
    expect(got.review).toEqual([]);
  });

  it('drops every id that is not on the sheet and says so', () => {
    const got = interpretationFromAi(disc({
      views: [{ view: 'v9', role: 'front', sectionOf: null, labelToken: null }, { view: 'v1', role: 'front', sectionOf: 'v7', labelToken: 't99' }],
      form: { kind: 'revolve', view: 'v2', sizeTokens: ['t1', 't77', 't1'], reason: '' },
    }), sheet());
    expect(got.views).toEqual([{ view: 'v1', role: 'front', sectionOf: null, labelToken: null }]);
    expect(got.form.sizeTokens).toEqual(['t1']);
    expect(got.review).toContain('The answer pointed at 4 ids that are not on the sheet; they were left out.');
  });

  it('never sizes from a geometric tolerance (a value in a feature control frame)', () => {
    const withFrame = sheet();
    withFrame.tokens.push({ id: 't11', text: '0.05', box: [300, 120, 320, 128], kind: 'geometric', value: 0.05 });
    const got = interpretationFromAi(disc({
      features: [
        { kind: 'pocket', view: 'v1', sizeTokens: ['t11', 't4'], placeTokens: [], countToken: null, onAxis: false, through: false, stated: 'pocket', unsure: false },
      ],
    }), withFrame);
    expect(got.features[0].sizeTokens).toEqual(['t4']);
    expect(got.review).toContain('Feature 1 (pocket, "pocket") points at t11 ("0.05"), a geometric tolerance, which sizes nothing.');
  });

  it('never sizes from text that is no number, and sends a reference size, a table value or a disagreeing dimension to review', () => {
    const got = interpretationFromAi(disc({
      features: [
        { kind: 'pocket', view: 'v1', sizeTokens: ['t10', 't8'], placeTokens: ['t9'], countToken: null, onAxis: false, through: false, stated: 'pocket', unsure: false },
      ],
    }), sheet());
    expect(got.features[0].sizeTokens).toEqual(['t8']);
    expect(got.review).toEqual([
      'Feature 1 (pocket, "pocket") points at t10 ("NOTES: BREAK SHARP EDGES"), which is no size.',
      'Feature 1 (pocket, "pocket") is sized by t8 ("(70)"), a reference dimension.',
      'Feature 1 (pocket, "pocket"): the dimension t8 ("(70)") disagrees with its view\'s scale.',
      'Feature 1 (pocket, "pocket") is sized by t9 ("1234"), a value in a table.',
    ]);
  });

  it('sends a feature no dimension sizes or places to review, but not an edge break or a feature on the axis', () => {
    const got = interpretationFromAi(disc({
      features: [
        { kind: 'slot', view: 'v1', sizeTokens: [], placeTokens: [], countToken: null, onAxis: false, through: true, stated: 'SLOT', unsure: true },
        { kind: 'bore', view: 'v1', sizeTokens: ['t2'], placeTokens: [], countToken: null, onAxis: true, through: true, stated: '', unsure: false },
        { kind: 'fillet', view: 'v1', sizeTokens: ['t7'], placeTokens: [], countToken: null, onAxis: false, through: false, stated: '', unsure: false },
      ],
    }), sheet());
    expect(got.review).toEqual([
      'Feature 1 (slot, "SLOT") is sized by no printed dimension.',
      'Feature 1 (slot, "SLOT") is placed by no printed dimension.',
      'Feature 1 (slot, "SLOT"): the reader was unsure which dimensions belong to it.',
    ]);
  });

  it('sends an unknown form, a form with no profile view or size, a non-part drawing and every open question to review', () => {
    expect(interpretationFromAi(disc({ form: { kind: 'unknown', view: null, sizeTokens: [], reason: 'A casting.' } }), sheet()).review)
      .toEqual(['The body is neither a turned nor an extruded form, or which it is could not be told.']);
    expect(interpretationFromAi(disc({ form: { kind: 'extrude', view: null, sizeTokens: [], reason: '' } }), sheet()).review)
      .toEqual(['The body is extruded but no view shows its profile.', 'No printed dimension sizes the body.']);
    expect(interpretationFromAi(disc({ isPartDrawing: false }), sheet()).review).toEqual(['The drawing was read as not a drawing of one part.']);
    const asked = interpretationFromAi(disc({ questions: [{ question: 'Is the bore through?', tokens: ['t2', 'x1'] }] }), sheet());
    expect(asked.questions).toEqual([{ question: 'Is the bore through?', tokens: ['t2'] }]);
    expect(asked.review).toEqual(['Open question: Is the bore through?', 'The answer pointed at 1 id that are not on the sheet; they were left out.']);
  });

  it('throws when the answer is no interpretation at all', () => {
    expect(() => interpretationFromAi({ views: [] }, sheet())).toThrow(DrawingInterpretationError);
    expect(() => interpretationFromAi('text', sheet())).toThrow(DrawingInterpretationError);
  });
});

describe('DrawingInterpretationService', () => {
  const PDF = Buffer.from('%PDF-1.7 ...');
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const caller = { userId: 'u1', organizationId: 'o1', accessToken: 'token' } as AiCaller;
  const answered = (text: string, stop = 'end_turn') => ({ stop_reason: stop, content: [{ type: 'text', text }] });

  const service = (create: jest.Mock, filesMaySend = true) => {
    const close = jest.fn();
    const open = jest.fn().mockResolvedValue({ create, close });
    const it = new DrawingInterpretationService({ open, filesMaySend: () => filesMaySend } as unknown as AiBudgetService);
    return { it, open, close };
  };

  it('never builds from a picture: no sheet is read and nothing is sent', async () => {
    const create = jest.fn();
    const { it: interpreting, open } = service(create);
    const sheetOf = jest.spyOn(interpreting, 'sheetOf');
    await expect(interpreting.interpretSheet({ buffer: PNG }, caller).then((r) => r.result)).resolves.toMatchObject({ status: 'not_vector', sheetVersion: null });
    expect(sheetOf).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('says not_vector when the engine finds nothing to point at, without spending on the model', async () => {
    const { it: interpreting, open } = service(jest.fn());
    jest.spyOn(interpreting, 'sheetOf').mockResolvedValue({ version: 'sheet_v1', status: 'not_vector', reason: 'The page has no text to read.', pages: 1 });
    await expect(interpreting.interpretSheet({ buffer: PDF }, caller).then((r) => r.result)).resolves.toEqual({ status: 'not_vector', reason: 'The page has no text to read.', sheetVersion: 'sheet_v1' });
    expect(open).not.toHaveBeenCalled();
  });

  it('sends the drawing with the sheet by id, and keeps the checked answer', async () => {
    const create = jest.fn().mockResolvedValue(answered(JSON.stringify(disc())));
    const { it: interpreting, open, close } = service(create);
    jest.spyOn(interpreting, 'sheetOf').mockResolvedValue(sheet());
    const got = (await interpreting.interpretSheet({ buffer: PDF }, caller)).result;
    expect(open).toHaveBeenCalledWith(caller, 'drawing_extraction');
    const request = create.mock.calls[0][0];
    expect(request.model).toBe(DRAWING_READING_MODEL);
    expect(request.output_config.format.schema).toBe(DRAWING_INTERPRETATION_SCHEMA);
    expect(request.messages[0].content[0]).toMatchObject({ type: 'document', source: { media_type: 'application/pdf' } });
    expect(request.messages[0].content[1].text).toContain('t2 | "Ø20 H7" | diameter | 20 fit H7 | v1 |');
    expect(got).toMatchObject({ status: 'interpreted', model: DRAWING_READING_MODEL, sheet: { version: 'sheet_v1', views: 3, tokens: 10, dimensions: 4 } });
    expect(got.status === 'interpreted' && got.interpretation.review).toEqual([]);
    expect(close).toHaveBeenCalled();
  });

  it('answers 502 when the model gives no interpretation, and still closes the session', async () => {
    const { it: interpreting, close } = service(jest.fn().mockResolvedValue(answered('not json')));
    jest.spyOn(interpreting, 'sheetOf').mockResolvedValue(sheet());
    await expect(interpreting.interpretSheet({ buffer: PDF }, caller)).rejects.toBeInstanceOf(BadGatewayException);
    expect(close).toHaveBeenCalled();
  });

  it('refuses to send the drawing where files stay on this server', async () => {
    const { it: interpreting, open } = service(jest.fn(), false);
    jest.spyOn(interpreting, 'sheetOf').mockResolvedValue(sheet());
    await expect(interpreting.interpretSheet({ buffer: PDF }, caller)).rejects.toBeInstanceOf(ForbiddenException);
    expect(open).not.toHaveBeenCalled();
  });
});

import { BadGatewayException, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';

import {
  DRAWING_READING_SCHEMA, DRAWING_READING_SYSTEM, DrawingReadingError, drawingFileKind, readingFromAi, shapeFrom,
} from '../../../modules/drawing-readings/drawing-reading';
import { DRAWING_READING_MODEL, DrawingReadingsService } from '../../../modules/drawing-readings/drawing-readings.service';
import { PART_SKETCH_SCHEMA, PART_SKETCH_SYSTEM } from '../../../modules/drawing-readings/part-sketch';

import type { AiBudgetService } from '../../../common/ai/ai-budget.service';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PDF = Buffer.from('%PDF-1.7 ...');

/** A bracket as the model would report it. */
const bracket = (over: Record<string, unknown> = {}) => ({
  isDrawing: true, shows: 'line_drawing', partName: ' Mounting bracket ', partNumber: 'TEST-100', revision: 'B', material: 'AL 6061-T6', units: 'mm', quantity: 2,
  process: { family: 'machining', reason: 'The title block says MACHINED FROM BILLET.' },
  shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 },
  holes: [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }, { diameterMm: 5, depthMm: 10, count: 2, thread: 'M6x1' }],
  tightestToleranceMm: 0.1, surfaceFinishRaUm: 3.2, notes: ['ANODISE CLEAR'], unsure: [], ...over,
});

describe('the schema the model answers in', () => {
  it('is one structured outputs can take: every object closed, every property required, no numeric or length limits', () => {
    const banned = ['minimum', 'maximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'pattern'];
    let objects = 0;
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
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
    expect(objects).toBe(8);          // the reading, the process, three shapes, a turned segment, the outer form, a hole
  });

  it('keeps to the number of fields that may be absent an answer form takes (16): more is refused by the model\'s API', () => {
    let unions = 0;
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node !== 'object' || node === null) return;
      const schema = node as Record<string, unknown>;
      if (Array.isArray(schema.anyOf) || Array.isArray(schema.type)) unions++;
      Object.values(schema).forEach(walk);
    };
    walk(DRAWING_READING_SCHEMA);
    expect(unions).toBe(13);
    expect(unions).toBeLessThanOrEqual(16);
  });
});

describe('drawingFileKind', () => {
  it('knows a drawing file by its first bytes, whatever it is called', () => {
    expect(drawingFileKind(PNG)).toBe('png');
    expect(drawingFileKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(drawingFileKind(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp');
    expect(drawingFileKind(Buffer.from('GIF89a'))).toBe('gif');
    expect(drawingFileKind(PDF)).toBe('pdf');
    expect(drawingFileKind(Buffer.from('ISO-10303-21;'))).toBeNull();           // a STEP file goes to the CAD import, not here
    expect(drawingFileKind(Buffer.from(''))).toBeNull();
  });
});

describe('readingFromAi', () => {
  it('takes a reading as given, trimmed', () => {
    const reading = readingFromAi(bracket());
    expect(reading).toMatchObject({
      isDrawing: true, partName: 'Mounting bracket', partNumber: 'TEST-100', material: 'AL 6061-T6', units: 'mm', quantity: 2,
      process: { family: 'machining' }, shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 },
      tightestToleranceMm: 0.1, surfaceFinishRaUm: 3.2, notes: ['ANODISE CLEAR'], unsure: [],
    });
    expect(reading.holes).toEqual([{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }, { diameterMm: 5, depthMm: 10, count: 2, thread: 'M6x1' }]);
  });

  it('leaves out a size that cannot be a size, and says so, so no number nobody read reaches the part', () => {
    const reading = readingFromAi(bracket({ shape: { kind: 'block', lengthMm: 120, widthMm: -60, heightMm: 12 } }));
    expect(reading.shape).toBeNull();
    expect(reading.unsure).toEqual(['The overall size read from the drawing was not usable, so it is left out.']);
  });

  it('leaves out hole callouts that cannot be holes, and counts them', () => {
    const reading = readingFromAi(bracket({ holes: [{ diameterMm: 6, depthMm: null, count: 4, thread: null }, { diameterMm: 0, depthMm: null, count: 1, thread: null },
      { diameterMm: 5, depthMm: null, count: 2.5, thread: null }, 'four holes'] }));
    expect(reading.holes).toEqual([{ diameterMm: 6, depthMm: null, count: 4, thread: null }]);
    expect(reading.unsure).toEqual(['3 hole callouts were not usable, so they are left out.']);
  });

  it('reads a turned part as its diameter steps, and keeps a bore only when it fits inside the smallest of them', () => {
    const turned = (bore: number | null) => readingFromAi(bracket({ shape: { kind: 'turned', segments: [{ diameterMm: 40, lengthMm: 25 }, { diameterMm: 25, lengthMm: 60 }], boreDiameterMm: bore } })).shape;
    expect(turned(10)).toEqual({ kind: 'turned', segments: [{ diameterMm: 40, lengthMm: 25 }, { diameterMm: 25, lengthMm: 60 }], boreDiameterMm: 10 });
    expect(turned(30)).toMatchObject({ boreDiameterMm: null });
    expect(readingFromAi(bracket({ shape: { kind: 'turned', segments: [], boreDiameterMm: null } })).shape).toBeNull();
  });

  it('takes a sheet part, and a process only from the families the app costs', () => {
    expect(readingFromAi(bracket({ shape: { kind: 'sheet', lengthMm: 300, widthMm: 200, thicknessMm: 2 } })).shape).toEqual({ kind: 'sheet', lengthMm: 300, widthMm: 200, thicknessMm: 2 });
    expect(readingFromAi(bracket({ process: { family: 'wizardry', reason: 'x' } })).process).toBeNull();
    expect(readingFromAi(bracket({ process: null, quantity: 0, units: 'furlong' }))).toMatchObject({ process: null, quantity: null, units: null });
  });

  it('reads nothing off a file that is not a drawing', () => {
    expect(readingFromAi(bracket({ isDrawing: false, unsure: ['A photograph of a cat.'] }))).toEqual({
      isDrawing: false, shows: null, partName: null, partNumber: null, revision: null, material: null, units: null, quantity: null, process: null, shape: null, outerForm: null,
      sketch: null, holes: [], tightestToleranceMm: null, surfaceFinishRaUm: null, notes: [], unsure: ['A photograph of a cat.'],
    });
  });

  it('tells a line drawing from a shaded picture of the part, and neither when it was not told', () => {
    expect(readingFromAi(bracket()).shows).toBe('line_drawing');
    expect(readingFromAi(bracket({ shows: 'shaded_picture' })).shows).toBe('shaded_picture');
    expect(readingFromAi(bracket({ shows: 'cannot_tell' })).shows).toBeNull();
    expect(readingFromAi(bracket({ shows: 'a painting' })).shows).toBeNull();
    const { shows: _left, ...older } = bracket();
    expect(readingFromAi(older).shows).toBeNull();
    // the answer form asks for it, with a word for "not told", and the instructions say what each means
    expect(DRAWING_READING_SCHEMA.properties.shows).toEqual({ type: 'string', enum: ['line_drawing', 'shaded_picture', 'cannot_tell'] });
    expect(DRAWING_READING_SCHEMA.required).toContain('shows');
    expect(DRAWING_READING_SYSTEM).toContain('- shows is what kind of image the file is: "line_drawing"');
  });

  it('takes how the outside of a body looks in words only, and nothing when it says no more than a box', () => {
    const cover = { corners: 'rounded', top: 'domed', topEdge: 'rounded', taper: 'slight', open: null };
    expect(readingFromAi(bracket({ outerForm: { ...cover, open: 'cannot_tell' } })).outerForm).toEqual(cover);   // the reader's word for "not shown" is read as null
    expect(readingFromAi(bracket({ outerForm: { corners: 'cannot_tell', top: 'cannot_tell', topEdge: 'cannot_tell', taper: 'cannot_tell', open: 'cannot_tell' } })).outerForm).toBeNull();
    expect(readingFromAi(bracket({ outerForm: cover })).outerForm).toEqual(cover);
    expect(readingFromAi(bracket({ outerForm: { ...cover, corners: 'wavy', top: 12, radiusMm: 40 } })).outerForm).toEqual({ ...cover, corners: null, top: null });
    expect(readingFromAi(bracket()).outerForm).toBeNull();
    expect(readingFromAi(bracket({ outerForm: { corners: 'sharp', top: 'flat', topEdge: null, taper: 'none', open: 'top' } })).outerForm).toBeNull();
  });

  it('tells the reader the outer form holds no size and is never guessed', () => {
    expect(DRAWING_READING_SYSTEM).toMatch(/outerForm is how the outside of a moulded, cast or formed body looks, only as far as the file shows it\./);
    expect(DRAWING_READING_SYSTEM).toMatch(/Each of its fields is "cannot_tell" when it cannot be seen, and every field is "cannot_tell" for a prismatic machined part, a turned part and a sheet part; never guess one/);
    expect(DRAWING_READING_SYSTEM).toMatch(/It gives no size: sizes are in shape only\./);
  });

  it('refuses an answer that is not a reading at all', () => {
    expect(() => readingFromAi('a bracket')).toThrow(DrawingReadingError);
    expect(() => readingFromAi({ partName: 'x' })).toThrow(DrawingReadingError);
  });
});

describe('a shell: a hollow part open on one side', () => {
  it('is a form a solid can be built from, with its outer size and its wall', () => {
    expect(shapeFrom({ kind: 'shell', lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 })).toEqual({ kind: 'shell', lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 });
    expect(shapeFrom({ kind: 'shell', lengthMm: 250, widthMm: 120, heightMm: 90 })).toBeNull();
    expect(shapeFrom({ kind: 'shell', lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 0 })).toBeNull();
  });

  it('is not something the reader can report: it comes from the person who says the part is hollow', () => {
    expect(JSON.stringify(DRAWING_READING_SCHEMA)).not.toContain('shell');
  });
});

describe('DrawingReadingsService', () => {
  const caller = { userId: 'u', organizationId: 'o', accessToken: 't' };
  /** What the service sent the model for the reading, and for the sketch it asks for beside it: the arguments of each call. */
  interface Sent { model: string; system: string; output_config: unknown; messages: { content: [unknown, { text: string }] }[] }
  const call = (create: jest.Mock, system: string): [Sent, { signal?: AbortSignal }] => {
    const found = (create.mock.calls as [Sent, { signal?: AbortSignal }][]).find(([params]) => params.system === system);
    if (!found) throw new Error('the model was not asked that');
    return found;
  };
  const sent = (create: jest.Mock): [Sent, unknown] => call(create, DRAWING_READING_SYSTEM);
  /** A plate with a boss, as the model would sketch it. */
  const plateWithBoss = { solids: [
    { op: 'add', kind: 'box', axis: 'z', x0: 0, y0: 0, z0: 0, x1: 100, y1: 60, z1: 10, corner: 0, what: 'plate' },
    { op: 'add', kind: 'cylinder', axis: 'z', x0: 35, y0: 15, z0: 10, x1: 65, y1: 45, z1: 40, corner: 0, what: 'boss' },
  ] };
  function service(answer: { stop_reason?: string; text?: string; sketch?: { stop_reason?: string; text?: string } | Error }) {
    const said = (given: { stop_reason?: string; text?: string }, text: string) => ({ stop_reason: given.stop_reason ?? 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: given.text ?? text }] });
    const create = jest.fn((params: Sent) => {
      if (params.system !== PART_SKETCH_SYSTEM) return Promise.resolve(said(answer, JSON.stringify(bracket())));
      return answer.sketch instanceof Error ? Promise.reject(answer.sketch) : Promise.resolve(said(answer.sketch ?? {}, JSON.stringify({ solids: [] })));
    });
    const close = jest.fn();
    const open = jest.fn().mockResolvedValue({ create, close });
    return { readings: new DrawingReadingsService({ open } as unknown as AiBudgetService), open, create, close };
  }

  it('sends the drawing to the strongest reader with the reading schema, and gives back the checked reading', async () => {
    const { readings, open, create, close } = service({});
    const result = await readings.read({ buffer: PNG, originalname: 'bracket.png' }, caller, '  500 a year  ');
    expect(result).toMatchObject({ fileName: 'bracket.png', model: 'claude-opus-5-5', reading: { partName: 'Mounting bracket' } });
    expect(open).toHaveBeenCalledWith(caller, 'drawing_extraction');
    const [params, options] = sent(create);
    expect(params.model).toBe(DRAWING_READING_MODEL);
    expect(params.output_config).toEqual({ effort: 'high', format: { type: 'json_schema', schema: DRAWING_READING_SCHEMA } });
    expect(params.messages[0]?.content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } });
    expect(params.messages[0]?.content[1].text).toBe('Read this drawing.\nThe person who uploaded it wrote: "500 a year"');
    expect(options).toEqual({ timeout: 180_000, maxRetries: 1 });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('asks beside the reading how the part is put together, in a call of its own, and gives the sketch with the reading', async () => {
    const { readings, create } = service({ sketch: { text: JSON.stringify(plateWithBoss) } });
    const result = await readings.read({ buffer: PNG, originalname: 'flange.png' }, caller, '  it is machined  ');
    expect(create).toHaveBeenCalledTimes(2);
    const [params, options] = call(create, PART_SKETCH_SYSTEM);
    expect(params.model).toBe(DRAWING_READING_MODEL);
    expect(params.output_config).toEqual({ effort: 'high', format: { type: 'json_schema', schema: PART_SKETCH_SCHEMA } });
    expect(params.messages[0]?.content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } });
    expect(params.messages[0]?.content[1].text).toBe('Redraw this part.\nThe person who uploaded it wrote: "it is machined"');
    expect(options).toMatchObject({ timeout: 150_000, maxRetries: 0 });
    expect(result.reading.sketch?.solids).toEqual([
      { op: 'add', kind: 'box', axis: 'z', lo: [0, 0, 0], hi: [100, 60, 10], corner: 0, what: 'plate' },
      { op: 'add', kind: 'cylinder', axis: 'z', lo: [35, 15, 10], hi: [65, 45, 40], corner: 0, what: 'boss' },
    ]);
    expect(result.reading.partName).toBe('Mounting bracket');     // the reading is as it was
  });

  it.each([
    ['fails', new Error('529 overloaded')],
    ['is refused', { stop_reason: 'refusal' }],
    ['is cut off at the token limit', { stop_reason: 'max_tokens', text: '{"solids":[' }],
    ['is not JSON', { text: 'It is a flange.' }],
    ['says nothing more than a plain body', { text: JSON.stringify({ solids: [plateWithBoss.solids[0]] }) }],
    ['has no solids (the part is not of that kind)', {}],
  ])('gives the reading with no sketch when the sketch %s: the reading never fails for it', async (_name, sketch) => {
    const { readings, close } = service({ sketch });
    const result = await readings.read({ buffer: PNG, originalname: 'x.png' }, caller);
    expect(result.reading).toMatchObject({ partName: 'Mounting bracket', sketch: null });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('gives no sketch of a file that is not a drawing, and stops waiting for the sketch when the reading fails', async () => {
    const cat = service({ text: JSON.stringify(bracket({ isDrawing: false })), sketch: { text: JSON.stringify(plateWithBoss) } });
    expect((await cat.readings.read({ buffer: PNG, originalname: 'cat.png' }, caller)).reading).toMatchObject({ isDrawing: false, sketch: null });
    const refused = service({ stop_reason: 'refusal' });
    await expect(refused.readings.read({ buffer: PNG, originalname: 'x.png' }, caller)).rejects.toBeInstanceOf(BadGatewayException);
    expect(call(refused.create, PART_SKETCH_SYSTEM)[1].signal?.aborted).toBe(true);
    expect(refused.close).toHaveBeenCalledTimes(1);
  });

  it('sends a PDF as a document', async () => {
    const { readings, create } = service({});
    await readings.read({ buffer: PDF, originalname: 'shaft.pdf' }, caller);
    const [params] = sent(create);
    expect(params.messages[0]?.content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: PDF.toString('base64') } });
    expect(params.messages[0]?.content[1].text).toBe('Read this drawing.');
  });

  it('refuses a file that is not a drawing file, or is too large, before any AI budget is spent', async () => {
    const { readings, open } = service({});
    await expect(readings.read({ buffer: Buffer.from('ISO-10303-21;'), originalname: 'part.step' }, caller)).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
    await expect(readings.read({ buffer: Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]), originalname: 'big.png' }, caller)).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ['a refusal', { stop_reason: 'refusal' }],
    ['an answer cut off at the token limit', { stop_reason: 'max_tokens' }],
    ['an answer that is not JSON', { text: 'I could not read it.' }],
    ['JSON that is not a reading', { text: '{"partName":"x"}' }],
  ])('answers %s with a bad gateway, and frees the session', async (_name, answer) => {
    const { readings, close } = service(answer);
    await expect(readings.read({ buffer: PNG, originalname: 'x.png' }, caller)).rejects.toBeInstanceOf(BadGatewayException);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

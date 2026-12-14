import {
  DRAWING_DOCUMENT_VERSION, READ_PAGE, documentOf, documentView, unreadReason, unreadSheets, type DrawingDocument, type DrawingPageClass,
} from '../../../modules/drawing-readings/drawing-document';

const sha = 'a'.repeat(64);
const page = (n: number, kind: DrawingPageClass, over: Record<string, unknown> = {}) => ({
  page: n, class: kind, readable: kind === 'vector' || kind === 'mixed', widthMm: 420, heightMm: 297, sheet: null,
  why: { strokes: kind === 'vector' ? 587 : 0, chords: kind === 'vector' ? 2833 : 0, textLines: 27, pictures: kind === 'bitmap' ? 1 : 0, pictureShare: kind === 'bitmap' ? 0.64 : 0, pxPerMm: kind === 'bitmap' ? 11.81 : null },
  pictures: kind === 'bitmap' ? [{ box: [10, 10, 800, 500], share: 0.64, widthPx: 4266, heightPx: 2625, pxPerMm: 11.81 }] : [],
  ...over,
});
const engine = (...kinds: DrawingPageClass[]) => ({ version: 'doc_v1', sha256: sha, pageCount: kinds.length, classed: kinds.length, classes: {}, pages: kinds.map((kind, i) => page(i + 1, kind)) });
const document = (...kinds: DrawingPageClass[]) => documentOf(engine(...kinds)) as DrawingDocument;

describe("the engine's answer as a document record", () => {
  it('is kept page by page, with the counts each class was decided from', () => {
    const kept = documentOf(engine('vector', 'bitmap'));
    expect(kept).toMatchObject({ version: DRAWING_DOCUMENT_VERSION, sha256: sha, pageCount: 2, classed: 2 });
    expect(kept?.pages.map(p => [p.page, p.class, p.readable])).toEqual([[1, 'vector', true], [2, 'bitmap', false]]);
    expect(kept?.pages[1].why).toEqual({ strokes: 0, chords: 0, textLines: 27, pictures: 1, pictureShare: 0.64, pxPerMm: 11.81 });
    expect(kept?.pages[1].pictures).toEqual([{ box: [10, 10, 800, 500], share: 0.64, widthPx: 4266, heightPx: 2625, pxPerMm: 11.81 }]);
    expect(kept).not.toHaveProperty('classes');
  });

  it('keeps the sheet number only as a page prints it', () => {
    const answer = engine('vector', 'vector', 'vector');
    answer.pages[0] = page(1, 'vector', { sheet: { n: 1, of: 3 } });
    answer.pages[1] = page(2, 'vector', { sheet: { n: 5, of: 3 } });
    expect(documentOf(answer)?.pages.map(p => p.sheet)).toEqual([{ n: 1, of: 3 }, null, null]);
  });

  it.each([
    ['nothing', null],
    ['no version', { ...engine('vector'), version: undefined }],
    ['a key that is no SHA-256', { ...engine('vector'), sha256: 'abc' }],
    ['a class it does not know', { ...engine('vector'), pages: [page(1, 'vector', { class: 'photo' })] }],
    ['pages out of order', { ...engine('vector', 'bitmap'), pages: [page(2, 'bitmap'), page(1, 'vector')] }],
    ['a page missing', { ...engine('vector', 'bitmap'), pages: [page(1, 'vector')] }],
    ['more pages classed than the file has', { ...engine('vector', 'bitmap'), pageCount: 1 }],
    ['a page with no counts', { ...engine('vector'), pages: [page(1, 'vector', { why: undefined })] }],
    ['a count that is no number', { ...engine('vector'), pages: [page(1, 'vector', { why: { strokes: 'many', chords: 0, textLines: 1, pictures: 0, pictureShare: 0, pxPerMm: null } })] }],
    ['a picture with no box', { ...engine('bitmap'), pages: [page(1, 'bitmap', { pictures: [{ share: 0.5, widthPx: 10, heightPx: 10 }] })] }],
  ])('is no record at all with %s', (_what, answer) => {
    expect(documentOf(answer)).toBeNull();
    expect(documentView(answer)).toBeNull();
  });

  it('a file longer than the engine classes is kept with what was classed', () => {
    const answer = { ...engine('vector', 'vector'), pageCount: 500 };
    expect(documentOf(answer)).toMatchObject({ pageCount: 500, classed: 2 });
  });
});

describe('the sheets a solid was not checked against', () => {
  it('are none for a drawing of one sheet', () => {
    expect(unreadSheets(document('vector'), 1)).toEqual([]);
    expect(unreadSheets(null, 1)).toEqual([]);
  });

  it('are every other sheet that is not blank: a view, a picture, a page of notes', () => {
    expect(unreadSheets(document('vector', 'vector', 'bitmap', 'text_only', 'outlined', 'mixed'), 6)).toEqual([2, 3, 4, 5, 6]);
    expect(unreadSheets(document('vector', 'blank', 'bitmap', 'blank'), 4)).toEqual([3]);
    expect(unreadSheets(document('vector', 'blank'), 2)).toEqual([]);
  });

  it('are every other sheet when the file was not classed: what is not known is not blank', () => {
    expect(unreadSheets(null, 3)).toEqual([2, 3]);
    expect(unreadSheets(undefined, 2)).toEqual([2]);
  });

  it('count the pages the engine did not class, and the larger of the two page counts', () => {
    expect(unreadSheets({ ...document('vector', 'blank'), pageCount: 4 }, 2)).toEqual([3, 4]);
    expect(unreadSheets(document('vector'), 3)).toEqual([2, 3]);
    expect(unreadSheets(document('vector', 'vector'), Number.NaN)).toEqual([2]);
  });

  it('are said in one sentence an engineer can act on', () => {
    expect(READ_PAGE).toBe(1);
    expect(unreadReason([2])).toBe('Only sheet 1 of the drawing was read: sheet 2 is not checked against this solid.');
    expect(unreadReason([2, 3])).toBe('Only sheet 1 of the drawing was read: sheets 2 and 3 are not checked against this solid.');
    expect(unreadReason([2, 3, 4])).toBe('Only sheet 1 of the drawing was read: sheets 2, 3 and 4 are not checked against this solid.');
    expect(unreadReason([2, 3, 4, 5, 6, 7, 8, 9, 10, 11])).toBe('Only sheet 1 of the drawing was read: sheets 2, 3, 4, 5, 6, 7, 8, 9 and 2 more are not checked against this solid.');
  });
});

describe('what the pages show of a document', () => {
  it('is each sheet with its class, the sheet that was read, and the pixels per millimetre of a sheet that is a picture', () => {
    expect(documentView(engine('vector', 'bitmap', 'blank'))).toEqual({
      pageCount: 3, read: 1,
      pages: [
        { page: 1, class: 'vector', readable: true, pxPerMm: null, sheet: null },
        { page: 2, class: 'bitmap', readable: false, pxPerMm: 11.81, sheet: null },
        { page: 3, class: 'blank', readable: false, pxPerMm: null, sheet: null },
      ],
    });
  });
});

import {
  DRAWING_DOCUMENT_VERSION,
  documentOf,
  type DrawingDocument,
  type DrawingPageClass,
} from '../../../modules/drawing-readings/drawing-document';

const sha = 'a'.repeat(64);
const page = (n: number, kind: DrawingPageClass, over: Record<string, unknown> = {}) => ({
  page: n,
  class: kind,
  readable: kind === 'vector' || kind === 'mixed',
  widthMm: 420,
  heightMm: 297,
  sheet: null,
  why: {
    strokes: kind === 'vector' ? 587 : 0,
    chords: kind === 'vector' ? 2833 : 0,
    textLines: 27,
    pictures: kind === 'bitmap' ? 1 : 0,
    pictureShare: kind === 'bitmap' ? 0.64 : 0,
    pxPerMm: kind === 'bitmap' ? 11.81 : null,
  },
  pictures:
    kind === 'bitmap'
      ? [
          {
            box: [10, 10, 800, 500],
            share: 0.64,
            widthPx: 4266,
            heightPx: 2625,
            pxPerMm: 11.81,
          },
        ]
      : [],
  ...over,
});
const engine = (...kinds: DrawingPageClass[]) => ({
  version: 'doc_v1',
  sha256: sha,
  pageCount: kinds.length,
  classed: kinds.length,
  classes: {},
  pages: kinds.map((kind, i) => page(i + 1, kind)),
});
const document = (...kinds: DrawingPageClass[]) =>
  documentOf(engine(...kinds)) as DrawingDocument;

describe("the engine's answer as a document record", () => {
  it('is kept page by page, with the counts each class was decided from', () => {
    const kept = documentOf(engine('vector', 'bitmap'));
    expect(kept).toMatchObject({
      version: DRAWING_DOCUMENT_VERSION,
      sha256: sha,
      pageCount: 2,
      classed: 2,
    });
    expect(kept?.pages.map((p) => [p.page, p.class, p.readable])).toEqual([
      [1, 'vector', true],
      [2, 'bitmap', false],
    ]);
    expect(kept?.pages[1].why).toEqual({
      strokes: 0,
      chords: 0,
      textLines: 27,
      pictures: 1,
      pictureShare: 0.64,
      pxPerMm: 11.81,
    });
    expect(kept?.pages[1].pictures).toEqual([
      {
        box: [10, 10, 800, 500],
        share: 0.64,
        widthPx: 4266,
        heightPx: 2625,
        pxPerMm: 11.81,
      },
    ]);
    expect(kept).not.toHaveProperty('classes');
  });

  it('keeps the sheet number only as a page prints it', () => {
    const answer = engine('vector', 'vector', 'vector');
    answer.pages[0] = page(1, 'vector', { sheet: { n: 1, of: 3 } });
    answer.pages[1] = page(2, 'vector', { sheet: { n: 5, of: 3 } });
    expect(documentOf(answer)?.pages.map((p) => p.sheet)).toEqual([
      { n: 1, of: 3 },
      null,
      null,
    ]);
  });

  it.each([
    ['nothing', null],
    ['no version', { ...engine('vector'), version: undefined }],
    ['a key that is no SHA-256', { ...engine('vector'), sha256: 'abc' }],
    [
      'a class it does not know',
      { ...engine('vector'), pages: [page(1, 'vector', { class: 'photo' })] },
    ],
    [
      'pages out of order',
      { ...engine('vector', 'bitmap'), pages: [page(2, 'bitmap'), page(1, 'vector')] },
    ],
    ['a page missing', { ...engine('vector', 'bitmap'), pages: [page(1, 'vector')] }],
    [
      'more pages classed than the file has',
      { ...engine('vector', 'bitmap'), pageCount: 1 },
    ],
    [
      'a page with no counts',
      { ...engine('vector'), pages: [page(1, 'vector', { why: undefined })] },
    ],
    [
      'a count that is no number',
      {
        ...engine('vector'),
        pages: [
          page(1, 'vector', {
            why: {
              strokes: 'many',
              chords: 0,
              textLines: 1,
              pictures: 0,
              pictureShare: 0,
              pxPerMm: null,
            },
          }),
        ],
      },
    ],
    [
      'a picture with no box',
      {
        ...engine('bitmap'),
        pages: [
          page(1, 'bitmap', { pictures: [{ share: 0.5, widthPx: 10, heightPx: 10 }] }),
        ],
      },
    ],
  ])('is no record at all with %s', (_what, answer) => {
    expect(documentOf(answer)).toBeNull();
  });

  it('a file longer than the engine classes is kept with what was classed', () => {
    const answer = { ...engine('vector', 'vector'), pageCount: 500 };
    expect(documentOf(answer)).toMatchObject({ pageCount: 500, classed: 2 });
  });
});

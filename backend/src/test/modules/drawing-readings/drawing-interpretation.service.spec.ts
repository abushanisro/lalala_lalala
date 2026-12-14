import { DrawingInterpretationService } from '../../../modules/drawing-readings/drawing-interpretation.service';
import { cadEngineHttp } from '../../../common/resilience/engine-http';

const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< >>\nendobj\n');
const answer = {
  version: 'doc_v1', sha256: 'd'.repeat(64), pageCount: 1, classed: 1, classes: { bitmap: 1 },
  pages: [{
    page: 1, class: 'bitmap', readable: false, widthMm: 420, heightMm: 297, sheet: { n: 1, of: 1 },
    why: { strokes: 0, chords: 0, textLines: 27, pictures: 1, pictureShare: 0.64, pxPerMm: 11.81 },
    pictures: [{ box: [10, 10, 800, 500], share: 0.64, widthPx: 4266, heightPx: 2625, pxPerMm: 11.81 }],
  }],
};

describe("the engine's classing of a drawing's pages", () => {
  let post: jest.SpyInstance;
  const service = new DrawingInterpretationService({} as never);
  afterEach(() => post?.mockRestore());

  it('is asked for a PDF and kept as a checked record', async () => {
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue({ data: answer });
    const document = await service.documentOf(pdf);
    expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/drawing\/document$/), { pdfBase64: pdf.toString('base64') }, expect.anything());
    expect(document).toMatchObject({ version: 'doc_v1', pageCount: 1, pages: [{ page: 1, class: 'bitmap', why: { pxPerMm: 11.81 } }] });
  });

  it('is not asked for a file that is no PDF', async () => {
    post = jest.spyOn(cadEngineHttp, 'post');
    expect(await service.documentOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('is no record when the engine cannot say, or answers something else: the build goes on without it', async () => {
    post = jest.spyOn(cadEngineHttp, 'post').mockRejectedValueOnce(new Error('Request failed with status code 404'));
    expect(await service.documentOf(pdf)).toBeNull();
    post.mockResolvedValueOnce({ data: { ...answer, pages: [] } });
    expect(await service.documentOf(pdf)).toBeNull();
  });
});

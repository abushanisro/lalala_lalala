import { FileStorageService } from '../../../modules/bom-items/services/file-storage.service';

jest.mock('@/common/database/database.service', () => ({ DatabaseService: class {} }), {
  virtual: true,
});

describe('FileStorageService: the stored Content-Type', () => {
  const put = jest.fn().mockResolvedValue(undefined);
  const svc = new FileStorageService(
    { getPrivilegedClient: () => ({}) } as never,
    { put } as never,
  );
  const upload = (name: string, mimetype: string, type: '3d' | '2d' | 'nc') =>
    svc.uploadFile(
      { originalname: name, mimetype, buffer: Buffer.from('x'), size: 1 } as never,
      type as never,
      'u',
      'p',
      'b',
    );

  beforeEach(() => put.mockClear());

  it('never stores a client-claimed text/html on a model or NC upload', async () => {
    await upload('a.step', 'text/html', '3d');
    await upload('a.nc', 'text/html', 'nc');
    expect(put.mock.calls.map((c) => c[3].contentType)).toEqual([
      'application/octet-stream',
      'application/octet-stream',
    ]);
  });

  it('keeps a PDF as a PDF', async () => {
    await upload('a.pdf', 'application/pdf', '2d');
    expect(put.mock.calls[0][3].contentType).toBe('application/pdf');
  });
});

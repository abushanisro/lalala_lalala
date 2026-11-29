import { HttpException, NotFoundException } from '@nestjs/common';

import { cadEngineHttp } from '../../../common/resilience/engine-http';
import { LookSolidsService, lookSolidFileName } from '../../../modules/look-models/look-solids.service';

import type { FileStorageService } from '../../../modules/bom-items/services/file-storage.service';
import type { LookRow } from '../../../modules/look-models/look-model';
import type { LookModelStore } from '../../../modules/look-models/look-model.store';

const ITEM = '11111111-1111-4111-8111-111111111111';
const caller = { userId: 'user-1', organizationId: 'org-1', token: 'token' };
const MESH = Buffer.from('glTF: the bytes of a stored look');
const PATH = `u/p/bom-items/${ITEM}/look/1_look.glb`;
const ENGINE = {
  step_base64: Buffer.from('ISO-10303-21;').toString('base64'), volume_mm3: 126439.2, surface_area_mm2: 30658.1,
  bounding_box: { length: 120, width: 81.4, height: 40, diagonal: 150.4 }, size_mm: [120, 81.4, 40], kept: 0.9994, triangles: 200000,
  holes: [{ x_mm: 0.01, y_mm: 0.01, diameter_mm: 17.09, from_mm: 0, to_mm: 39.97 }, { x_mm: 46.34, y_mm: 27.06, diameter_mm: 7.47, from_mm: 0, to_mm: 11 }],
};

const look = (over: Partial<LookRow> = {}): LookRow => ({
  id: 'L1', bomItemId: ITEM, organizationId: 'org-1', createdBy: 'user-1', createdAt: '2026-11-29T10:00:00.000Z', status: 'ready', provider: 'look-engine', model: 'Hunyuan3D-2',
  requestId: 'r', picturePath: 'p', pictureSha256: 'a'.repeat(64), filePath: PATH, fileBytes: MESH.length, failure: null, finishedAt: null, ...over,
});

function service(rows: LookRow[], stored: Record<string, Buffer> = { [PATH]: MESH }) {
  const store = {
    part: jest.fn((id: string) => (id === ITEM ? Promise.resolve({ id: ITEM, bomId: 'bom-1', organizationId: 'org-1', picturePath: 'p' }) : Promise.reject(new NotFoundException('no such part')))),
    list: jest.fn(() => Promise.resolve(rows)),
  };
  const files = { download: jest.fn((path: string) => Promise.resolve(stored[path] ?? null)) };
  return { solids: new LookSolidsService(store as unknown as LookModelStore, files as unknown as FileStorageService), files };
}

const refusalOf = async (run: Promise<unknown>): Promise<{ status: number; code?: string; message?: string }> => run.then(() => { throw new Error('it was not refused'); }, (error: unknown) => {
  if (!(error instanceof HttpException)) throw error;
  const body = error.getResponse() as { code?: string; message?: string };
  return { status: error.getStatus(), code: body.code, message: body.message };
});
const engineError = (status: number | undefined, detail: unknown) => Object.assign(new Error(status ? `Request failed with status code ${status}` : 'connect ECONNREFUSED'), status ? { response: { status, data: { detail } } } : {});

afterEach(() => { jest.restoreAllMocks(); });

describe("a part's 3D model rebuilt as a solid", () => {
  it("sends the part's own stored mesh and the stated size to the CAD engine, and answers the solid with its holes", async () => {
    const post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue({ data: ENGINE });
    const { solids, files } = service([look()]);
    const solid = await solids.build(ITEM, [120, 80, 40], 'FLANGE-01', caller);
    expect(files.download).toHaveBeenCalledWith(PATH);
    const [url, form, options] = post.mock.calls.at(0) ?? [];
    expect(url).toMatch(/\/build\/mesh-solid$/);
    const sent = (form as { getBuffer(): Buffer }).getBuffer().toString('latin1');
    expect(sent).toContain('name="size_mm"');
    expect(sent).toContain('[120,80,40]');
    expect(sent).toContain('filename="look.glb"');
    expect(sent).toContain(MESH.toString('latin1'));
    expect((options as { timeout: number }).timeout).toBeGreaterThanOrEqual(120_000);
    expect(solid).toEqual({
      fileName: 'FLANGE-01 (from 3D model).step', stepBase64: ENGINE.step_base64, volumeMm3: 126439.2, surfaceAreaMm2: 30658.1, boundingBox: ENGINE.bounding_box,
      sizeMm: [120, 81.4, 40], kept: 0.9994, lookId: 'L1',
      holes: [{ xMm: 0.01, yMm: 0.01, diameterMm: 17.09, fromMm: 0, toMm: 39.97 }, { xMm: 46.34, yMm: 27.06, diameterMm: 7.47, fromMm: 0, toMm: 11 }],
    });
  });

  it('is built from the look that is shown: the newest ready one', async () => {
    jest.spyOn(cadEngineHttp, 'post').mockResolvedValue({ data: ENGINE });
    const newer = `u/p/bom-items/${ITEM}/look/2_look.glb`;
    const { solids, files } = service([look({ id: 'L3', status: 'generating', filePath: null }), look({ id: 'L2', filePath: newer }), look({ id: 'L1', status: 'removed', filePath: null })], { [newer]: MESH });
    await expect(solids.build(ITEM, [120, 80, 40], undefined, caller)).resolves.toMatchObject({ lookId: 'L2', fileName: 'part (from 3D model).step' });
    expect(files.download).toHaveBeenCalledWith(newer);
  });

  it('needs a ready model of the part itself, stored on this server', async () => {
    const post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue({ data: ENGINE });
    expect(await refusalOf(service([]).solids.build(ITEM, [120, 80, 40], undefined, caller))).toMatchObject({ status: 409, code: 'look_not_ready' });
    expect(await refusalOf(service([look({ status: 'generating', filePath: null })]).solids.build(ITEM, [120, 80, 40], undefined, caller))).toMatchObject({ status: 409, code: 'look_not_ready' });
    expect(await refusalOf(service([look()], {}).solids.build(ITEM, [120, 80, 40], undefined, caller))).toMatchObject({ status: 409, code: 'look_not_ready' });
    // a row that names a file outside the part's own look folder is not read, whatever it says
    const forged = service([look({ filePath: 'u/p/bom-items/22222222-2222-4222-8222-222222222222/3d/1_their_model.step' })]);
    expect(await refusalOf(forged.solids.build(ITEM, [120, 80, 40], undefined, caller))).toMatchObject({ status: 409, code: 'look_not_ready' });
    expect(forged.files.download).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    await expect(service([look()]).solids.build('22222222-2222-4222-8222-222222222222', [120, 80, 40], undefined, caller)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('says in plain words that a domed or free-form part cannot be rebuilt', async () => {
    jest.spyOn(cadEngineHttp, 'post').mockRejectedValue(engineError(422, { code: 'not_a_stack', message: 'The part is not a stack of levels along one axis (a dome or a free-form body): it is not rebuilt this way.' }));
    const refused = await refusalOf(service([look()]).solids.build(ITEM, [250, 120, 90], undefined, caller));
    expect(refused).toMatchObject({ status: 422, code: 'not_a_stack' });
    expect(refused.message).toMatch(/cannot be rebuilt as a solid/);
  });

  it("keeps the engine's own words out of the answer when it fails", async () => {
    jest.spyOn(cadEngineHttp, 'post').mockRejectedValue(engineError(422, 'the mesh needs KHR_draco_mesh_compression, which this engine does not read: /tmp/tmpx1/look.glb'));
    const refused = await refusalOf(service([look()]).solids.build(ITEM, [120, 80, 40], undefined, caller));
    expect(refused).toMatchObject({ status: 422, code: 'look_not_rebuilt' });
    expect(refused.message).not.toMatch(/draco|tmp/);
    jest.spyOn(cadEngineHttp, 'post').mockRejectedValue(engineError(undefined, undefined));
    expect(await refusalOf(service([look()]).solids.build(ITEM, [120, 80, 40], undefined, caller))).toMatchObject({ status: 503, code: 'cad_engine_unavailable' });
    jest.spyOn(cadEngineHttp, 'post').mockRejectedValue(engineError(500, 'An unexpected error occurred (error 0123456789abcdef0123456789abcdef).'));
    expect(await refusalOf(service([look()]).solids.build(ITEM, [120, 80, 40], undefined, caller))).toMatchObject({ status: 503, code: 'cad_engine_unavailable' });
  });
});

describe('the name of the file a rebuilt model is stored under', () => {
  it('says where the model came from, and holds nothing a file name should not', () => {
    expect(lookSolidFileName('Mechanical Housing')).toBe('Mechanical Housing (from 3D model).step');
    expect(lookSolidFileName('../../etc/passwd')).toBe('.. .. etc passwd (from 3D model).step');
    expect(lookSolidFileName(undefined)).toBe('part (from 3D model).step');
  });
});

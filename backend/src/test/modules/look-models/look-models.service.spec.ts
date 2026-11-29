import { HttpException, NotFoundException } from '@nestjs/common';

import { clearSignedUrls } from '../../../modules/bom-items/services/signed-url-cache';
import { GeneratorError, type GenerationState, type ImageTo3dProvider } from '../../../modules/look-models/image-to-3d.provider';
import { LOOK_TIMEOUT_MS, type LookRow } from '../../../modules/look-models/look-model';
import { LookModelsService } from '../../../modules/look-models/look-models.service';

import type { AuditService } from '../../../common/audit/audit.service';
import type { FileStorageService } from '../../../modules/bom-items/services/file-storage.service';
import type { LookModelStore } from '../../../modules/look-models/look-model.store';
import type { ConfigService } from '@nestjs/config';

const ITEM = '11111111-1111-4111-8111-111111111111';
const caller = { userId: 'user-1', organizationId: 'org-1', token: 'token' };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a picture of a flange')]);
const OTHER_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a picture of a housing')]);

function glb(length = 64): Buffer {
  const bytes = Buffer.alloc(length);
  bytes.writeUInt32LE(0x46546c67, 0);
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(length, 8);
  return bytes;
}

/** One part with its picture, the looks kept of it, a store of files, and a generator that does what the test says. */
function world(options: { perDay?: number; off?: boolean } = {}) {
  const state = {
    part: { id: ITEM, bomId: 'bom-1', organizationId: 'org-1', picturePath: `u/p/bom-items/${ITEM}/2d/1_flange.png` as string | null },
    rows: [] as LookRow[],
    stored: new Map<string, Buffer>([[`u/p/bom-items/${ITEM}/2d/1_flange.png`, PNG]]),
    deleted: [] as string[],
    audits: [] as { action: string; meta?: Record<string, unknown> }[],
    clock: new Date('2026-11-29T10:00:00.000Z').getTime(),
    /** What the generator says of each request, and its mesh. */
    generator: { up: true, model: 'open-model', start: null as Error | null, at: { state: 'running' } as GenerationState | Error, mesh: glb() as Buffer | Error, started: 0, fetched: 0, forgotten: [] as string[] },
    /** The next `begin` finds the part's place taken (another request got there first). */
    raced: false,
  };
  const find = (id: string) => state.rows.find(row => row.id === id);
  const store = {
    part: jest.fn((id: string) => (id === ITEM ? Promise.resolve({ ...state.part }) : Promise.reject(new NotFoundException('no such part')))),
    projectOf: jest.fn(() => Promise.resolve('project-1')),
    list: jest.fn((id: string) => Promise.resolve(state.rows.filter(row => row.bomItemId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(row => ({ ...row })))),
    askedSince: jest.fn((organizationId: string, since: string) => Promise.resolve(state.rows.filter(row => row.organizationId === organizationId && row.createdAt >= since).map(row => ({ status: row.status, requestId: row.requestId })))),
    begin: jest.fn((input: { bomItemId: string; organizationId: string; userId: string; provider: string; model: string; picturePath: string; pictureSha256: string }) => {
      if (state.raced || state.rows.some(row => row.bomItemId === input.bomItemId && row.status === 'generating')) {
        if (state.raced) state.rows.push(made({ id: 'L-other', requestId: 'http://w|job_other00' }));
        state.raced = false;
        return Promise.resolve(null);
      }
      const row = made({ id: `L${state.rows.length + 1}`, provider: input.provider, model: input.model, picturePath: input.picturePath, pictureSha256: input.pictureSha256 });
      state.rows.push(row);
      return Promise.resolve({ ...row });
    }),
    sent: jest.fn((id: string, requestId: string) => { const row = find(id); if (row) row.requestId = requestId; return Promise.resolve(); }),
    finish: jest.fn((id: string, file: { path: string; bytes: number }) => {
      const row = find(id);
      if (!row || row.status !== 'generating') return Promise.resolve(false);
      Object.assign(row, { status: 'ready', filePath: file.path, fileBytes: file.bytes });
      return Promise.resolve(true);
    }),
    fail: jest.fn((id: string, failure: string) => { const row = find(id); if (row?.status === 'generating') Object.assign(row, { status: 'failed', failure }); return Promise.resolve(); }),
    removed: jest.fn((id: string) => { const row = find(id); if (row) Object.assign(row, { status: 'removed', filePath: null }); return Promise.resolve(); }),
    orphans: jest.fn((organizationId: string) => Promise.resolve(state.rows.filter(row => row.organizationId === organizationId && row.bomItemId === null && (row.status === 'ready' || row.status === 'generating')).map(row => ({ ...row })))),
    abandon: jest.fn((id: string) => { const row = find(id); if (row) Object.assign(row, { status: 'failed', failure: 'The part was deleted.' }); return Promise.resolve(); }),
  };
  function made(over: Partial<LookRow>): LookRow {
    state.clock += 1000;
    return {
      id: 'L', bomItemId: ITEM, organizationId: 'org-1', createdBy: 'user-1', createdAt: new Date(state.clock).toISOString(), status: 'generating', provider: 'look-engine',
      model: 'open-model', requestId: null, picturePath: state.part.picturePath ?? '', pictureSha256: 'f'.repeat(64), filePath: null, fileBytes: null, failure: null, finishedAt: null, ...over,
    };
  }
  let uploads = 0, links = 0;
  const files = {
    download: jest.fn((path: string) => Promise.resolve(state.stored.get(path) ?? null)),
    uploadFile: jest.fn((file: { buffer: Buffer; originalname: string }, type: string, userId: string, projectId: string, itemId: string) => {
      const storagePath = `${userId}/${projectId}/bom-items/${itemId}/${type}/${++uploads}_${file.originalname}`;
      state.stored.set(storagePath, file.buffer);
      return Promise.resolve({ storagePath });
    }),
    getSignedUrl: jest.fn((path: string) => Promise.resolve(`https://files.test/${path}?sig=${++links}`)),
    deleteFile: jest.fn((path: string) => { state.deleted.push(path); state.stored.delete(path); return Promise.resolve(); }),
  };
  const provider: ImageTo3dProvider = {
    name: 'look-engine',
    describe: jest.fn(() => (state.generator.up ? Promise.resolve({ model: state.generator.model }) : Promise.reject(new GeneratorError('no worker answered', 'unreachable')))),
    start: jest.fn(() => {
      if (state.generator.start) return Promise.reject(state.generator.start);
      return Promise.resolve({ requestId: `http://w|job_${String(++state.generator.started).padStart(8, '0')}` });
    }),
    check: jest.fn(() => (state.generator.at instanceof Error ? Promise.reject(state.generator.at) : Promise.resolve(state.generator.at))),
    fetchMesh: jest.fn(() => { state.generator.fetched += 1; return state.generator.mesh instanceof Error ? Promise.reject(state.generator.mesh) : Promise.resolve(state.generator.mesh); }),
    forget: jest.fn((requestId: string) => { state.generator.forgotten.push(requestId); return Promise.resolve(); }),
  };
  const audit = { recordBestEffort: jest.fn((event: { action: string; meta?: Record<string, unknown> }) => { state.audits.push(event); return Promise.resolve(); }) };
  const config = { get: (key: string) => (key === 'LOOK_MODELS_PER_DAY' ? options.perDay : undefined) };
  const service = new LookModelsService(
    store as unknown as LookModelStore, files as unknown as FileStorageService, audit as unknown as AuditService, config as unknown as ConfigService, options.off ? null : provider,
  );
  return { state, service, store, files, provider, made, done: (mesh: Buffer | Error = glb()) => { state.generator.at = { state: 'done', meshUrl: 'http://w/looks/job/mesh' }; state.generator.mesh = mesh; } };
}

/** The refusal's status and code, as the page reads them. */
const refusalOf = async (run: Promise<unknown>): Promise<{ status: number; code?: string; message?: string } | 'none'> => run.then(() => 'none' as const, (error: unknown) => {
  if (!(error instanceof HttpException)) throw error;
  const body = error.getResponse() as { code?: string; message?: string };
  return { status: error.getStatus(), code: body.code, message: body.message };
});

// The day and the age of a look are read from the clock: it stands a few minutes after the looks the tests make.
beforeEach(() => { clearSignedUrls(); jest.useFakeTimers({ now: new Date('2026-11-29T10:05:00.000Z') }); });
afterEach(() => { jest.useRealTimers(); });

describe('asking for a look', () => {
  it('answers at once with a look being made, and keeps the generator\'s own id of it', async () => {
    const { service, state } = world();
    const answer = await service.make(ITEM, caller);
    expect(answer).toMatchObject({ enabled: true, picture: true, look: null, reused: false, attempt: { status: 'generating', failure: null } });
    expect(state.rows).toHaveLength(1);
    expect(state.rows.at(0)).toMatchObject({ status: 'generating', provider: 'look-engine', model: 'open-model', requestId: 'http://w|job_00000001', pictureSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(state.audits.map(a => a.action)).toEqual(['look_model.requested']);
  });

  it('is refused with no generator set up, and says so on a read', async () => {
    const { service, state } = world({ off: true });
    expect(await refusalOf(service.make(ITEM, caller))).toMatchObject({ status: 503, code: 'LOOK_MODELS_OFF' });
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ enabled: false, picture: true, look: null, attempt: null });
    expect(state.rows).toEqual([]);
  });

  it('needs a PNG or JPEG picture of the part that is stored and is what its name says', async () => {
    const pdf = world();
    pdf.state.part.picturePath = `u/p/bom-items/${ITEM}/2d/1_drawing.pdf`;
    expect(await refusalOf(pdf.service.make(ITEM, caller))).toMatchObject({ status: 409, code: 'look_no_picture' });
    const none = world();
    none.state.part.picturePath = null;
    expect(await refusalOf(none.service.make(ITEM, caller))).toMatchObject({ status: 409, code: 'look_no_picture' });
    const missing = world();
    missing.state.stored.clear();
    expect(await refusalOf(missing.service.make(ITEM, caller))).toMatchObject({ status: 409, code: 'look_no_picture' });
    const renamed = world();
    renamed.state.stored.set(`u/p/bom-items/${ITEM}/2d/1_flange.png`, Buffer.from('%PDF-1.7 a drawing renamed to .png'));
    expect(await refusalOf(renamed.service.make(ITEM, caller))).toMatchObject({ status: 409, code: 'look_no_picture' });
    for (const one of [pdf, none, missing, renamed]) expect(one.provider.start).not.toHaveBeenCalled();
  });

  it("is a 404 for a part that is not the caller's", async () => {
    await expect(world().service.make('22222222-2222-4222-8222-222222222222', caller)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('hands out the look being made instead of asking twice', async () => {
    const { service, provider, state } = world();
    await service.make(ITEM, caller);
    await expect(service.make(ITEM, caller)).resolves.toMatchObject({ reused: true, attempt: { status: 'generating' } });
    await expect(service.make(ITEM, caller, true)).resolves.toMatchObject({ reused: true });
    expect(provider.start).toHaveBeenCalledTimes(1);
    expect(state.rows).toHaveLength(1);
    // Sent under the look's own id: a send repeated after a lost answer is the same look at the generator, not a second one.
    expect(provider.start).toHaveBeenCalledWith(expect.objectContaining({ type: expect.any(String) }), state.rows[0]?.id);
  });

  it("takes the other request's look when two arrive together", async () => {
    const { service, provider, state } = world();
    state.raced = true;
    await expect(service.make(ITEM, caller)).resolves.toMatchObject({ reused: true, attempt: { id: 'L-other', status: 'generating' } });
    expect(provider.start).not.toHaveBeenCalled();
  });

  it('keeps nothing when the generator is not running', async () => {
    const { service, state } = world();
    state.generator.up = false;
    expect(await refusalOf(service.make(ITEM, caller))).toMatchObject({ status: 503, code: 'look_generator_unreachable', message: expect.stringMatching(/not running/) });
    expect(state.rows).toEqual([]);
  });

  it('a picture the generator refuses, or a full queue, fails the look with words for the person', async () => {
    const refused = world();
    refused.state.generator.start = new GeneratorError('415: unsupported image mode CMYK', 'refused');
    expect(await refusalOf(refused.service.make(ITEM, caller))).toMatchObject({ status: 502, code: 'look_generator_refused' });
    expect(refused.state.rows.at(0)).toMatchObject({ status: 'failed', failure: expect.stringMatching(/refused the picture/) });
    expect(refused.state.rows.at(0)?.failure).not.toMatch(/CMYK/);
    expect(refused.state.audits.at(-1)).toMatchObject({ action: 'look_model.failed', meta: { reason: 'refused' } });
    const busy = world();
    busy.state.generator.start = new GeneratorError('queue full', 'busy');
    expect(await refusalOf(busy.service.make(ITEM, caller))).toMatchObject({ status: 503, code: 'look_generator_busy' });
    // the part's place is free again
    busy.state.generator.start = null;
    await expect(busy.service.make(ITEM, caller)).resolves.toMatchObject({ reused: false });
  });
});

describe("an organization's looks in a day", () => {
  it('are limited, and one refused before it reached the generator is not counted', async () => {
    const { service, state, made, provider } = world({ perDay: 2 });
    state.rows.push(made({ id: 'other-1', bomItemId: 'another-part', status: 'ready', requestId: 'r1', filePath: 'x/bom-items/another-part/look/1.glb' }));
    state.rows.push(made({ id: 'other-2', bomItemId: 'another-part', status: 'failed', requestId: null, failure: 'not reached' }));
    await expect(service.make(ITEM, caller)).resolves.toMatchObject({ reused: false });
    state.rows.forEach(row => { if (row.status === 'generating') row.status = 'failed'; });
    expect(await refusalOf(service.make(ITEM, caller))).toMatchObject({ status: 429, code: 'look_daily_limit', message: expect.stringMatching(/2 3D looks for today/) });
    expect(provider.start).toHaveBeenCalledTimes(1);
  });

  it("do not count yesterday's", async () => {
    const { service, state, made } = world({ perDay: 1 });
    state.rows.push(made({ id: 'old', bomItemId: 'another-part', status: 'ready', requestId: 'r0', filePath: 'x/bom-items/another-part/look/1.glb', createdAt: '2020-01-01T10:00:00.000Z' }));
    await expect(service.make(ITEM, caller)).resolves.toMatchObject({ reused: false });
  });
});

describe('reading a look', () => {
  it('stores the mesh with the part when the generator is done, and links to it', async () => {
    const { service, state, done, files, provider } = world();
    await service.make(ITEM, caller);
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ look: null, attempt: { status: 'generating' } });
    expect(files.uploadFile).not.toHaveBeenCalled();
    done();
    const ready = await service.latest(ITEM, caller);
    const path = `user-1/project-1/bom-items/${ITEM}/look/1_look.glb`;
    expect(ready).toMatchObject({ attempt: null, look: { id: 'L1', url: `https://files.test/${path}?sig=1`, model: 'open-model', stale: false } });
    expect(state.rows.at(0)).toMatchObject({ status: 'ready', filePath: path, fileBytes: 64 });
    expect(state.stored.get(path)?.length).toBe(64);
    expect(state.audits.map(a => a.action)).toEqual(['look_model.requested', 'look_model.ready']);
    expect(provider.forget).toHaveBeenCalledWith('http://w|job_00000001');
  });

  it('hands out the same link on the next read, so a poll does not load the mesh again', async () => {
    const { service, done, files } = world();
    await service.make(ITEM, caller);
    done();
    const first = await service.latest(ITEM, caller), second = await service.latest(ITEM, caller);
    expect(second.look?.url).toBe(first.look?.url);
    expect(files.getSignedUrl).toHaveBeenCalledTimes(1);
  });

  it('fetches and stores a mesh once when two reads arrive together', async () => {
    const { service, state, done, files } = world();
    await service.make(ITEM, caller);
    done();
    const [a, b] = await Promise.all([service.latest(ITEM, caller), service.latest(ITEM, caller)]);
    expect(a.look?.id).toBe('L1');
    expect(b.look?.id).toBe('L1');
    expect(state.generator.fetched).toBe(1);
    expect(files.uploadFile).toHaveBeenCalledTimes(1);
  });

  it('a ready look of the same picture is handed out again, not made again', async () => {
    const { service, done, provider } = world();
    await service.make(ITEM, caller);
    done();
    await service.latest(ITEM, caller);
    await expect(service.make(ITEM, caller)).resolves.toMatchObject({ reused: true, look: { id: 'L1' }, attempt: null });
    expect(provider.start).toHaveBeenCalledTimes(1);
  });

  it('made again on request, the new look replaces the earlier one and its file', async () => {
    const { service, state, done } = world();
    await service.make(ITEM, caller);
    done();
    await service.latest(ITEM, caller);
    state.generator.at = { state: 'running' };
    await expect(service.make(ITEM, caller, true)).resolves.toMatchObject({ reused: false, look: { id: 'L1' }, attempt: { id: 'L2', status: 'generating' } });
    done(glb(128));
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ look: { id: 'L2' }, attempt: null });
    expect(state.deleted).toEqual([`user-1/project-1/bom-items/${ITEM}/look/1_look.glb`]);
    expect(state.rows.map(row => `${row.id}:${row.status}`).sort()).toEqual(['L1:removed', 'L2:ready']);
  });

  it('a new picture makes a new look, and the earlier one is said to be stale meanwhile', async () => {
    const { service, state, done } = world();
    await service.make(ITEM, caller);
    done();
    await service.latest(ITEM, caller);
    state.part.picturePath = `u/p/bom-items/${ITEM}/2d/2_housing.png`;
    state.stored.set(state.part.picturePath, OTHER_PNG);
    state.generator.at = { state: 'running' };
    await expect(service.make(ITEM, caller)).resolves.toMatchObject({ reused: false, look: { id: 'L1', stale: true }, attempt: { id: 'L2' } });
  });

  it('fails the look when the generator made nothing, with the reason', async () => {
    const { service, state } = world();
    await service.make(ITEM, caller);
    state.generator.at = { state: 'failed', reason: 'The 3D generator could not make a model from this picture. Try another picture of the part.' };
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ look: null, attempt: { status: 'failed', failure: expect.stringMatching(/could not make a model/) } });
    expect(state.audits.at(-1)).toMatchObject({ action: 'look_model.failed', meta: { reason: 'generator' } });
  });

  it('keeps nothing that is not a mesh', async () => {
    const { service, state, done, files } = world();
    await service.make(ITEM, caller);
    done(Buffer.from('<html>502 Bad Gateway</html> padded to be long enough'));
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ look: null, attempt: { status: 'failed', failure: expect.stringMatching(/could not be kept: the file is not a GLB mesh/) } });
    expect(files.uploadFile).not.toHaveBeenCalled();
    expect(state.audits.at(-1)).toMatchObject({ action: 'look_model.failed', meta: { reason: 'bad_mesh' } });
  });

  it('leaves the look as it is while the generator cannot be asked or its mesh cannot be reached, and asks again on the next read', async () => {
    const { service, state, done } = world();
    await service.make(ITEM, caller);
    state.generator.at = new GeneratorError('socket hang up', 'unreachable');
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ attempt: { status: 'generating' } });
    done(new GeneratorError('socket hang up', 'unreachable'));
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ attempt: { status: 'generating' } });
    done();
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ look: { id: 'L1' }, attempt: null });
  });

  it('fails the look when its mesh may not be fetched', async () => {
    const { service, done } = world();
    await service.make(ITEM, caller);
    done(new GeneratorError('the mesh is larger than is kept', 'refused'));
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ look: null, attempt: { status: 'failed', failure: expect.stringMatching(/could not be fetched/) } });
  });

  it('gives a look up when the generator has had it too long', async () => {
    const { service, state, provider } = world();
    await service.make(ITEM, caller);
    const row = state.rows.at(0);
    if (row) row.createdAt = new Date(Date.now() - LOOK_TIMEOUT_MS - 60_000).toISOString();
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ attempt: { status: 'failed', failure: expect.stringMatching(/took too long/) } });
    expect(provider.check).not.toHaveBeenCalled();
  });

  it('never links to a file outside the part\'s own look folder, whatever a row says', async () => {
    const { service, state, made, files } = world();
    state.rows.push(made({ id: 'forged', status: 'ready', requestId: 'r', filePath: 'u/p/bom-items/22222222-2222-4222-8222-222222222222/3d/1_their_model.step' }));
    await expect(service.latest(ITEM, caller)).resolves.toMatchObject({ look: null });
    expect(files.getSignedUrl).not.toHaveBeenCalled();
  });

  it("does not delete another process's mesh when that process finished the look first", async () => {
    const { service, state, done, store } = world();
    await service.make(ITEM, caller);
    done();
    store.finish.mockImplementationOnce(() => Promise.resolve(false));
    await service.latest(ITEM, caller);
    expect(state.deleted).toEqual([`user-1/project-1/bom-items/${ITEM}/look/1_look.glb`]);   // only its own upload, which was not needed
    expect(state.audits.map(a => a.action)).toEqual(['look_model.requested']);
  });
});

describe('the looks of deleted parts', () => {
  it('are closed when a look is next asked for: a stored mesh is deleted, one being made is given up', async () => {
    const { service, state, made } = world();
    const gone = 'u/p/bom-items/33333333-3333-4333-8333-333333333333/look/1_look.glb';
    state.stored.set(gone, glb());
    state.rows.push(made({ id: 'orphan-ready', bomItemId: null, status: 'ready', requestId: 'r', filePath: gone }));
    state.rows.push(made({ id: 'orphan-making', bomItemId: null, status: 'generating', requestId: 'r' }));
    state.rows.push(made({ id: 'orphan-odd', bomItemId: null, status: 'ready', requestId: 'r', filePath: 'u/p/bom-items/33333333-3333-4333-8333-333333333333/3d/1_model.step' }));
    await service.make(ITEM, caller);
    expect(state.deleted).toEqual([gone]);                         // never a file that is not a look
    expect(state.rows.filter(row => row.bomItemId === null).map(row => `${row.id}:${row.status}`).sort()).toEqual(['orphan-making:failed', 'orphan-odd:removed', 'orphan-ready:removed']);
  });

  it('never stop a look from being asked for', async () => {
    const { service, store } = world();
    store.orphans.mockImplementationOnce(() => Promise.reject(new Error('database is restarting')));
    await expect(service.make(ITEM, caller)).resolves.toMatchObject({ reused: false });
  });
});

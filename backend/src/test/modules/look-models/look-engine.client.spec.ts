import { GeneratorError } from '../../../modules/look-models/image-to-3d.provider';
import { LookEngineImageTo3d, workerAddress } from '../../../modules/look-models/look-engine.client';

import type { AxiosInstance } from 'axios';

type Answer = { status: number; data?: unknown } | Error;
interface Call { method: string; url: string; headers: Record<string, string>; options: Record<string, unknown> }

/** A stand-in for the HTTP client: each address answers what the test says, and every call is kept. */
function http(answers: Record<string, Answer | Answer[]>) {
  const calls: Call[] = [];
  const answer = (method: string, url: string, options: Record<string, unknown>): Promise<{ status: number; data: unknown }> => {
    calls.push({ method, url, headers: (options['headers'] ?? {}) as Record<string, string>, options });
    const found = answers[`${method} ${url}`];
    const next = Array.isArray(found) ? (found.length > 1 ? found.shift() : found.at(0)) : found;
    if (next === undefined) return Promise.reject(Object.assign(new Error(`connect ECONNREFUSED ${url}`), { code: 'ECONNREFUSED' }));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve({ status: next.status, data: next.data ?? null });
  };
  const client = {
    get: (url: string, options: Record<string, unknown> = {}) => answer('GET', url, options),
    post: (url: string, _body: unknown, options: Record<string, unknown> = {}) => answer('POST', url, options),
    delete: (url: string, options: Record<string, unknown> = {}) => answer('DELETE', url, options),
  };
  return { client: client as unknown as AxiosInstance, calls };
}

const A = 'http://127.0.0.1:8300', B = 'http://10.0.0.7:8300';
const ok = (waiting: number, model = 'open-model') => ({ status: 200, data: { status: 'ok', model, waiting } });
const picture = { bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), type: 'image/png' as const };
/** Our own id of the look, sent as its Idempotency-Key (built, so no id literal sits in the source). */
const LOOK_ID = ['6f1d2c9e', '58aa', '4d0f', '9b52', '0c7e3f2a9d41'].join('-');
/** A send whose answer was lost on the way: the worker may have the look. */
const lost = () => Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
const reasonOf = async (run: Promise<unknown>): Promise<string> => run.then(() => 'none', (error: unknown) => (error instanceof GeneratorError ? error.reason : `other: ${String(error)}`));

describe('a worker address', () => {
  it('is http or https with a host and a path, and nothing else', () => {
    expect(workerAddress(' http://127.0.0.1:8300/ ')).toBe('http://127.0.0.1:8300');
    expect(workerAddress('https://looks.example.com/engine/')).toBe('https://looks.example.com/engine');
    expect(workerAddress('ftp://host')).toBeNull();
    expect(workerAddress('https://user:secret@host')).toBeNull();
    expect(workerAddress('https://host/?next=evil')).toBeNull();
    expect(workerAddress('not an address')).toBeNull();
  });

  it('a list with a bad address is refused whole', () => {
    expect(() => new LookEngineImageTo3d([A, 'nope'], 'k')).toThrow(/LOOK_ENGINE_URL/);
    expect(() => new LookEngineImageTo3d([], 'k')).toThrow(/LOOK_ENGINE_URL/);
  });
});

describe('the look engine', () => {
  it('tells the model it runs, and is unreachable when no worker answers its health check', async () => {
    const up = http({ [`GET ${A}/health`]: ok(0, 'hunyuan-mini') });
    await expect(new LookEngineImageTo3d([A], 'k', up.client).describe()).resolves.toEqual({ model: 'hunyuan-mini' });
    expect(up.calls.at(0)?.headers['X-API-Key']).toBe('k');
    expect(await reasonOf(new LookEngineImageTo3d([A], 'k', http({}).client).describe())).toBe('unreachable');
    expect(await reasonOf(new LookEngineImageTo3d([A], 'k', http({ [`GET ${A}/health`]: { status: 200, data: { status: 'loading' } } }).client).describe())).toBe('unreachable');
  });

  it('sends a picture to the worker with the fewest looks waiting, and keeps which worker has it', async () => {
    const { client, calls } = http({
      [`GET ${A}/health`]: ok(3), [`GET ${B}/health`]: ok(0),
      [`POST ${B}/looks`]: { status: 202, data: { id: 'job_12345678' } },
    });
    const engine = new LookEngineImageTo3d([A, B], 'k', client);
    await expect(engine.start(picture, LOOK_ID)).resolves.toEqual({ requestId: `${B}|job_12345678` });
    const post = calls.find(call => call.method === 'POST');
    expect(post?.url).toBe(`${B}/looks`);
    expect(post?.headers['X-API-Key']).toBe('k');
    expect(post?.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(post?.headers['Idempotency-Key']).toBe(LOOK_ID);
  });

  it('sends a lost send again to the same worker under the same key, never to another, where it would be made twice', async () => {
    const { client, calls } = http({
      [`GET ${A}/health`]: ok(0), [`GET ${B}/health`]: ok(1),
      [`POST ${A}/looks`]: [lost(), { status: 202, data: { id: LOOK_ID } }], [`POST ${B}/looks`]: { status: 202, data: { id: 'job_other_worker' } },
    });
    await expect(new LookEngineImageTo3d([A, B], 'k', client, [0, 0]).start(picture, LOOK_ID)).resolves.toEqual({ requestId: `${A}|${LOOK_ID}` });
    const posts = calls.filter(call => call.method === 'POST');
    expect(posts.map(call => call.url)).toEqual([`${A}/looks`, `${A}/looks`]);
    expect(posts.every(call => call.headers['Idempotency-Key'] === LOOK_ID)).toBe(true);
  });

  it('keeps a look as sent under its key to a worker that stays silent: the check finds it there or finds it never came', async () => {
    const { client, calls } = http({ [`GET ${A}/health`]: ok(0), [`GET ${B}/health`]: ok(1), [`POST ${A}/looks`]: lost(), [`POST ${B}/looks`]: { status: 202, data: { id: 'job_other_worker' } } });
    await expect(new LookEngineImageTo3d([A, B], 'k', client, [0, 0]).start(picture, LOOK_ID)).resolves.toEqual({ requestId: `${A}|${LOOK_ID}` });
    expect(calls.filter(call => call.method === 'POST').map(call => call.url)).toEqual([`${A}/looks`, `${A}/looks`, `${A}/looks`]);
  });

  it('refuses a key that cannot name a look', async () => {
    const { client, calls } = http({ [`GET ${A}/health`]: ok(0) });
    expect(await reasonOf(new LookEngineImageTo3d([A], 'k', client).start(picture, 'no'))).toBe('refused');
    expect(calls).toEqual([]);
  });

  it('goes to the next worker when one has its queue full or went away, and is busy when all are full', async () => {
    const next = http({
      [`GET ${A}/health`]: ok(0), [`GET ${B}/health`]: ok(1),
      [`POST ${A}/looks`]: { status: 429, data: { detail: 'queue full' } }, [`POST ${B}/looks`]: { status: 202, data: { id: 'job_abcdefgh' } },
    });
    await expect(new LookEngineImageTo3d([A, B], 'k', next.client).start(picture, LOOK_ID)).resolves.toEqual({ requestId: `${B}|job_abcdefgh` });
    const full = http({ [`GET ${A}/health`]: ok(0), [`POST ${A}/looks`]: { status: 429 } });
    expect(await reasonOf(new LookEngineImageTo3d([A], 'k', full.client).start(picture, LOOK_ID))).toBe('busy');
    const gone = http({ [`GET ${A}/health`]: ok(0) });
    expect(await reasonOf(new LookEngineImageTo3d([A], 'k', gone.client).start(picture, LOOK_ID))).toBe('unreachable');
  });

  it('a refused picture and an answer with no id are told apart', async () => {
    const refused = http({ [`GET ${A}/health`]: ok(0), [`POST ${A}/looks`]: { status: 415, data: { detail: 'not a picture' } } });
    expect(await reasonOf(new LookEngineImageTo3d([A], 'k', refused.client).start(picture, LOOK_ID))).toBe('refused');
    const noId = http({ [`GET ${A}/health`]: ok(0), [`POST ${A}/looks`]: { status: 202, data: {} } });
    expect(await reasonOf(new LookEngineImageTo3d([A], 'k', noId.client).start(picture, LOOK_ID))).toBe('bad_answer');
  });

  it('asks the worker that has a look where it stands', async () => {
    const at = (state: unknown, status = 200) => new LookEngineImageTo3d([A], 'k', http({ [`GET ${A}/looks/job_12345678`]: { status, data: state } }).client).check(`${A}|job_12345678`);
    await expect(at({ state: 'waiting', position: 2 })).resolves.toEqual({ state: 'running' });
    await expect(at({ state: 'running' })).resolves.toEqual({ state: 'running' });
    await expect(at({ state: 'done' })).resolves.toEqual({ state: 'done', meshUrl: `${A}/looks/job_12345678/mesh` });
    await expect(at({ state: 'failed', error: 'out of memory at layer 7' })).resolves.toMatchObject({ state: 'failed', reason: expect.stringMatching(/could not make a model/) });
    await expect(at({ detail: 'unknown' }, 404)).resolves.toMatchObject({ state: 'failed', reason: expect.stringMatching(/no longer has this look/) });
    expect(await reasonOf(at({ detail: 'restarting' }, 503))).toBe('unreachable');
    expect(await reasonOf(at({ state: 'sideways' }))).toBe('bad_answer');
  });

  it('a look of a worker that is no longer ours is failed without asking anyone', async () => {
    const { client, calls } = http({});
    const engine = new LookEngineImageTo3d([A], 'k', client);
    await expect(engine.check('http://evil.example|job_12345678')).resolves.toMatchObject({ state: 'failed' });
    await expect(engine.check('not an id')).resolves.toMatchObject({ state: 'failed' });
    expect(calls).toEqual([]);
  });

  it("fetches a mesh from the worker that made it only, with the size limit, and never elsewhere", async () => {
    const bytes = Buffer.from('glTF-bytes');
    const { client, calls } = http({ [`GET ${A}/looks/job_12345678/mesh`]: { status: 200, data: bytes } });
    const engine = new LookEngineImageTo3d([A], 'k', client);
    await expect(engine.fetchMesh(`${A}/looks/job_12345678/mesh`, 1024)).resolves.toEqual(bytes);
    expect(calls.at(0)?.options).toMatchObject({ responseType: 'arraybuffer', maxContentLength: 1024 });
    expect(await reasonOf(engine.fetchMesh('http://evil.example/looks/job_12345678/mesh', 1024))).toBe('refused');
    expect(await reasonOf(engine.fetchMesh(`${A}/looks/job_12345678/mesh/../../secrets`, 1024))).toBe('refused');
    expect(await reasonOf(engine.fetchMesh(`${A}.evil.example/looks/job_12345678/mesh`, 1024))).toBe('refused');
    expect(calls).toHaveLength(1);
  });

  it('a mesh that redirects, is gone or is too large is refused; one that could not be reached is tried again', async () => {
    const mesh = `${A}/looks/job_12345678/mesh`;
    const fetched = (answer: Answer, max = 1024) => reasonOf(new LookEngineImageTo3d([A], 'k', http({ [`GET ${mesh}`]: answer }).client).fetchMesh(mesh, max));
    expect(await fetched({ status: 302 })).toBe('refused');
    expect(await fetched({ status: 404 })).toBe('refused');
    expect(await fetched({ status: 200, data: Buffer.alloc(64) }, 32)).toBe('refused');
    expect(await fetched(new Error('maxContentLength size of 1024 exceeded'))).toBe('refused');
    expect(await fetched({ status: 502 })).toBe('unreachable');
    expect(await fetched(new Error('socket hang up'))).toBe('unreachable');
  });

  it('tells the worker it may drop its copy, and never fails for it', async () => {
    const { client, calls } = http({ [`DELETE ${A}/looks/job_12345678`]: new Error('socket hang up') });
    const engine = new LookEngineImageTo3d([A], 'k', client);
    await expect(engine.forget(`${A}|job_12345678`)).resolves.toBeUndefined();
    await expect(engine.forget('http://evil.example|job_12345678')).resolves.toBeUndefined();
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([`DELETE ${A}/looks/job_12345678`]);
  });
});

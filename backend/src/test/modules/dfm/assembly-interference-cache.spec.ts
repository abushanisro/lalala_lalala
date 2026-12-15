import { runWithRequestAuth } from '../../../common/request-context/request-auth-context';
import { cadEngineHttp } from '../../../common/resilience/engine-http';
import { AssemblyInterferenceService, KEEP_MS } from '../../../modules/dfm/assembly-interference.service';

import type { InterferenceResult } from '../../../modules/dfm/assembly-interference';

// The engine's answer is a function of what is sent: the same tree and file bytes are worked once, a change in either is worked again,
// and only an answer is kept.

const at = (x: number) => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, 0, 0];
const ROWS = [
  { id: 'A', parent_item_id: null, name: 'Top', item_type: 'assembly', instance_placements: null, file_step_path: null, file_3d_path: null },
  { id: 'P1', parent_item_id: 'A', name: 'Housing', item_type: 'child_part', instance_placements: [at(0)], file_step_path: 'o/housing.step', file_3d_path: null },
  { id: 'P2', parent_item_id: 'A', name: 'Insert', item_type: 'child_part', instance_placements: [at(5)], file_step_path: 'o/insert.step', file_3d_path: null },
];
const ANSWER: InterferenceResult = {
  version: 'clash_2', status: 'complete', instances: 2, pairs: { apart_by_box: 0, compared: 1, no_shared_volume: 0, failed: 0 },
  interferences: [{ a: { name: 'Housing', path: 'Top > Housing' }, b: { name: 'Insert', path: 'Top > Insert' }, volume_mm3: 12.5, centre_mm: [0, 0, 0], extent_mm: [1, 1, 1] }],
  not_checked: [], skipped_parts: [],
};

describe('the interference check is worked once per input', () => {
  let post: jest.SpyInstance;
  let bytes: Record<string, Buffer>;
  const database = { getUserClient: () => ({ from: () => ({ select: () => ({ eq: async () => ({ data: ROWS, error: null }) }) }) }) };
  const plain = () => new AssemblyInterferenceService(database as never, { download: async (p: string) => bytes[p] ?? null } as never);
  /** The service as a request of organization `org` calls it (the heavy-work slot is counted per organization). */
  const asOrg = (s: AssemblyInterferenceService, org: string) => ({
    check: (id: string, bom: string, token: string) => runWithRequestAuth({ accessToken: token, userId: 'u', organizationId: org }, () => s.check(id, bom, token)),
  });
  const service = () => asOrg(plain(), 'org-1');

  beforeEach(() => {
    bytes = { 'o/housing.step': Buffer.from('ISO-10303-21; housing'), 'o/insert.step': Buffer.from('ISO-10303-21; insert') };
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue({ data: ANSWER });
  });
  afterEach(() => jest.restoreAllMocks());

  it('the same assembly asked again is answered without the engine', async () => {
    const s = service();
    const first = await s.check('A', 'B', 't');
    const second = await s.check('A', 'B', 't');
    expect(first.check.status).toBe('failed');
    expect(second).toEqual(first);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('an answer is kept for the organization that asked: another one with the same files is worked on its own', async () => {
    const s = plain();
    await asOrg(s, 'org-1').check('A', 'B', 't');
    await asOrg(s, 'org-2').check('A', 'B', 't');
    await asOrg(s, 'org-1').check('A', 'B', 't');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('a part file whose bytes changed, at the same path, is worked again', async () => {
    const s = service();
    await s.check('A', 'B', 't');
    bytes['o/insert.step'] = Buffer.from('ISO-10303-21; insert, revised');
    await s.check('A', 'B', 't');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('an engine failure is the check not evaluated, and the next request asks again', async () => {
    post.mockRejectedValueOnce(new Error('engine busy'));
    const s = service();
    expect((await s.check('A', 'B', 't')).check).toMatchObject({ status: 'not_evaluated', detail: 'The CAD engine could not check the assembly now: try again later.' });
    expect((await s.check('A', 'B', 't')).check.status).toBe('failed');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('a kept answer runs out', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    const s = service();
    await s.check('A', 'B', 't');
    now.mockReturnValue(1_000 + KEEP_MS + 1);
    await s.check('A', 'B', 't');
    expect(post).toHaveBeenCalledTimes(2);
  });
});

describe('the interference check holds a heavy-work slot', () => {
  const bytes: Record<string, Buffer> = { 'o/housing.step': Buffer.from('ISO-10303-21; housing'), 'o/insert.step': Buffer.from('ISO-10303-21; insert') };
  const database = { getUserClient: () => ({ from: () => ({ select: () => ({ eq: async () => ({ data: ROWS, error: null }) }) }) }) };
  const asOrg = (s: AssemblyInterferenceService, org: string) =>
    (id: string) => runWithRequestAuth({ accessToken: 't', userId: 'u', organizationId: org }, () => s.check(id, 'B', 't'));
  afterEach(() => jest.restoreAllMocks());

  it('a second check of the same organization while one runs is not evaluated, and the engine is not asked twice', async () => {
    let answer: (v: unknown) => void = () => undefined;
    const post = jest.spyOn(cadEngineHttp, 'post').mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const s = new AssemblyInterferenceService(database as never, { download: async (p: string) => bytes[p] ?? null } as never);
    const check = asOrg(s, 'org-busy');
    const first = check('A');
    await new Promise((r) => setImmediate(r));                 // the first holds the slot and waits on the engine
    const second = await check('A');
    expect(second.check).toMatchObject({ status: 'not_evaluated', detail: 'The server is busy with other large files: try again shortly.' });
    answer({ data: ANSWER });
    expect((await first).check.status).toBe('failed');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('the slot is given back after an answer and after an engine failure', async () => {
    const post = jest.spyOn(cadEngineHttp, 'post').mockRejectedValueOnce(new Error('engine down')).mockResolvedValue({ data: ANSWER });
    const s = new AssemblyInterferenceService(database as never, { download: async (p: string) => bytes[p] ?? null } as never);
    const check = asOrg(s, 'org-freed');
    expect((await check('A')).check.status).toBe('not_evaluated');   // the engine failed
    expect((await check('A')).check.status).toBe('failed');          // the slot was free again, and the engine answered
    expect((await check('A')).check.status).toBe('failed');          // the kept answer, still through a free slot
    expect(post).toHaveBeenCalledTimes(2);
  });
});

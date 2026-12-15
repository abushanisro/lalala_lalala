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
  const service = () => new AssemblyInterferenceService(database as never, { download: async (p: string) => bytes[p] ?? null } as never);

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

  it('requests while the engine works share its one run', async () => {
    const s = service();
    const [a, b] = await Promise.all([s.check('A', 'B', 't'), s.check('A', 'B', 't')]);
    expect(a).toEqual(b);
    expect(post).toHaveBeenCalledTimes(1);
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

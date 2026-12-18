import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const create =
  vi.fn<(bom: { name: string; projectId: string }) => Promise<{ id: string }>>();
const linkChat =
  vi.fn<(chatId: string, bomId: string) => Promise<{ linkedCalls: number }>>();
vi.mock('@/lib/api/bom', () => ({
  bomApi: { create: (bom: { name: string; projectId: string }) => create(bom) },
}));
vi.mock('@/lib/api/ai-usage', () => ({
  aiUsageApi: { linkChat: (chatId: string, bomId: string) => linkChat(chatId, bomId) },
}));
vi.mock('@/lib/api/cad-uploads', () => ({ cadUploadsApi: {} }));
const post = vi.fn<(url: string, body: unknown, options: unknown) => Promise<unknown>>();
const get = vi.fn<(url: string) => Promise<unknown>>();
vi.mock('@/lib/api/client', () => ({
  apiClient: {
    post: (url: string, body: unknown, options: unknown) => post(url, body, options),
    get: (url: string) => get(url),
  },
}));
vi.mock('@/lib/api/hooks/useBOMItems', () => ({ createBOMItem: vi.fn() }));
vi.mock('@/lib/api/projects', () => ({ projectsApi: {} }));

import { provideAiSubject } from '@/lib/ai/subject';
import { analysed, intakeApi, madeStillThere } from '@/lib/intake/api';

beforeEach(() => {
  create.mockReset().mockResolvedValue({ id: 'B1' });
  linkChat.mockReset().mockResolvedValue({ linkedCalls: 2 });
});
afterEach(() => {
  provideAiSubject(null);
});

describe('the New page creating its BOM', () => {
  it("says the open chat made it, so what the chat spent on AI so far is the BOM's", async () => {
    provideAiSubject(() => ({ chatId: 'chat-1', bomId: null }));
    expect(await intakeApi.createBom('P1', 'Parts from drawings')).toEqual({ id: 'B1' });
    expect(create).toHaveBeenCalledWith({ name: 'Parts from drawings', projectId: 'P1' });
    expect(linkChat).toHaveBeenCalledWith('chat-1', 'B1');
  });

  it('says nothing when no chat is open', async () => {
    await intakeApi.createBom('P1', 'Imported parts');
    expect(linkChat).not.toHaveBeenCalled();
  });

  it('creates the BOM all the same when that cannot be said', async () => {
    provideAiSubject(() => ({ chatId: 'chat-1' }));
    linkChat.mockRejectedValue(new Error('offline'));
    await expect(intakeApi.createBom('P1', 'Imported parts')).resolves.toEqual({
      id: 'B1',
    });
  });

  it('links nothing when the BOM itself could not be created', async () => {
    provideAiSubject(() => ({ chatId: 'chat-1' }));
    create.mockRejectedValue(new Error('refused'));
    await expect(intakeApi.createBom('P1', 'Imported parts')).rejects.toThrow('refused');
    expect(linkChat).not.toHaveBeenCalled();
  });
});

describe("a part's analysis, followed to its end", () => {
  const running = { cad: 'none', ready: false, missing: ['cad_features'], running: true };
  const done = { cad: 'ready', ready: true, missing: [], running: false };
  beforeEach(() => {
    post.mockReset();
    get.mockReset();
  });

  it('starts the run without waiting on it, then asks where it is until it has ended: no request stays open for minutes', async () => {
    post.mockResolvedValue({ ran: [], status: running });
    get.mockResolvedValueOnce(running).mockResolvedValueOnce(done);
    const waits: number[] = [];
    const answer = await analysed('i1', (ms) => {
      waits.push(ms);
      return Promise.resolve();
    });
    expect(post).toHaveBeenCalledWith(
      '/bom-items/i1/analysis-runs?wait=false',
      {},
      { retry: false },
    );
    expect(get.mock.calls).toEqual([
      ['/bom-items/i1/analysis-status'],
      ['/bom-items/i1/analysis-status'],
    ]);
    expect(waits).toHaveLength(2);
    expect(answer.status).toEqual(done);
  });

  it('asks nothing more of a part that is already analysed, and hands on why a run failed', async () => {
    post.mockResolvedValue({ ran: [], status: done });
    expect((await analysed('i1')).status.ready).toBe(true);
    expect(get).not.toHaveBeenCalled();

    post.mockResolvedValue({ ran: [], status: running });
    get.mockResolvedValue({
      ...running,
      running: false,
      failure: 'The model holds no solid.',
    });
    expect((await analysed('i1', () => Promise.resolve())).status.failure).toBe(
      'The model holds no solid.',
    );
  });
});

describe('the project and BOM a chat made before', () => {
  const made = { projectId: 'P1', bomId: 'B 1' };
  beforeEach(() => {
    get.mockReset();
  });

  it('are carried on with while the BOM is still there', async () => {
    get.mockResolvedValue({ id: 'B 1' });
    await expect(madeStillThere(made)).resolves.toEqual(made);
    expect(get).toHaveBeenCalledWith('/boms/B%201');
  });

  it('are dropped when the BOM is gone (its project was deleted), so the next part starts a new project', async () => {
    get.mockRejectedValue(Object.assign(new Error('BOM not found'), { statusCode: 404 }));
    await expect(madeStillThere(made)).resolves.toBeUndefined();
  });

  it('are not dropped on any other failure: a lost connection must not make a second project', async () => {
    get.mockRejectedValue(Object.assign(new Error('offline'), { statusCode: 0 }));
    await expect(madeStillThere(made)).rejects.toThrow('offline');
  });

  it('are none for a chat that has made nothing, without asking the server', async () => {
    await expect(madeStillThere(undefined)).resolves.toBeUndefined();
    expect(get).not.toHaveBeenCalled();
  });
});

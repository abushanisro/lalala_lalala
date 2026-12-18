import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  NOT_KEPT,
  type ServerChat,
  type ServerChatSummary,
} from '@/lib/api/intake-chats';
import type { Entry } from '@/lib/intake/conversation';
import type { ChatSummary, DraftStorage, SavedDraft } from '@/lib/intake/draft';
import {
  fromServer,
  keptWithAccount,
  sessionNotKept,
  toServer,
  type ChatServer,
} from '@/lib/intake/server-chats';

const file = (name: string) => new File(['drawing'], name, { type: 'application/pdf' });
const sent = (text: string, files: File[] = []): Entry => ({
  kind: 'user',
  id: 1,
  text,
  files,
});
const draft = (
  thread: Entry[],
  over: Partial<SavedDraft> = {},
): Omit<SavedDraft, 'savedAt'> => ({
  title: 'Bracket',
  note: '',
  files: [],
  thread,
  build: null,
  working: false,
  ...over,
});

function fakeServer(start: ServerChat[] = []) {
  const rows = new Map(start.map((c) => [c.id, c]));
  const at = (ms: number) => new Date(ms).toISOString();
  const keep = vi.fn(
    (
      id: string,
      c: {
        title: string;
        named?: boolean;
        pinned?: boolean;
        made?: string;
        chat: Record<string, unknown>;
      },
    ) => {
      const row: ServerChat = {
        id,
        title: c.title,
        named: c.named ?? false,
        pinned: c.pinned ?? false,
        made: c.made ?? null,
        updatedAt: at(Date.now()),
        chat: c.chat,
      };
      rows.set(id, row);
      return Promise.resolve(row);
    },
  );
  const server: ChatServer & { rows: Map<string, ServerChat>; kept: typeof keep } = {
    rows,
    kept: keep,
    keep,
    list: () =>
      Promise.resolve(
        [...rows.values()].map(({ chat: _chat, ...s }): ServerChatSummary => s),
      ),
    get: (id) => Promise.resolve(rows.get(id) ?? null),
    label: vi.fn((id: string, change: Partial<ServerChat>) => {
      const row = rows.get(id);
      if (row) rows.set(id, { ...row, ...change });
      return Promise.resolve(row ?? null);
    }),
    remove: vi.fn((id: string) => {
      rows.delete(id);
      return Promise.resolve();
    }),
  };
  return server;
}

function fakeBrowser(open = 'chat-1', start: Record<string, SavedDraft> = {}) {
  const records = new Map(Object.entries(start));
  let current = open;
  const browser: DraftStorage = {
    get open() {
      return current;
    },
    load: () => Promise.resolve(records.get(current) ?? null),
    read: (id) => Promise.resolve(records.get(id) ?? null),
    save: (d) => {
      records.set(current, { ...d, savedAt: Date.now() });
    },
    chats: () =>
      Promise.resolve(
        [...records]
          .filter(([, d]) => d.thread.length > 0)
          .map(([id, d]): ChatSummary => ({ id, title: d.title, updatedAt: d.savedAt })),
      ),
    turnTo: (id) => {
      current = id;
      return Promise.resolve(records.get(id) ?? null);
    },
    fresh: () => {
      current = 'chat-new';
    },
    remove: (id) => {
      records.delete(id);
      return Promise.resolve();
    },
    label: (id, change) => {
      const d = records.get(id);
      if (d) records.set(id, { ...d, ...change });
      return Promise.resolve();
    },
    forget: () => {
      records.clear();
      return Promise.resolve();
    },
  };
  return { browser, records };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('chats kept with the account', () => {
  it('keeps the conversation as text, each file by its name, and brings it back with stand-ins under those names', () => {
    const kept = toServer(
      draft([sent('Cost this', [file('bracket.pdf')])], { files: [file('unsent.step')] }),
    );
    expect(JSON.stringify(kept)).not.toContain('unsent.step');
    expect((kept.thread as { files: unknown }[])[0]?.files).toEqual([
      { name: 'bracket.pdf', type: 'application/pdf', size: 7 },
    ]);

    const back = fromServer({
      id: 'a',
      title: 'Bracket',
      named: false,
      pinned: true,
      made: '/projects/p',
      updatedAt: '2026-11-30T10:00:00.000Z',
      chat: kept,
    });
    const first = back.thread[0];
    expect(first?.kind === 'user' && first.files.map((f) => [f.name, f.size])).toEqual([
      ['bracket.pdf', 0],
    ]);
    expect(back).toMatchObject({
      title: 'Bracket',
      pinned: true,
      made: '/projects/p',
      savedAt: Date.parse('2026-11-30T10:00:00.000Z'),
    });
  });

  it('writes a chat to the server once something was sent in it, not while only typing', async () => {
    vi.useFakeTimers();
    const server = fakeServer();
    const kept = keptWithAccount(fakeBrowser().browser, server);
    kept.save(draft([], { note: 'a bra' }));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(server.kept).not.toHaveBeenCalled();

    kept.save(draft([sent('A bracket')]));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(server.rows.get('chat-1')?.title).toBe('Bracket');
  });

  it("lists the account's chats in a browser that has none, and opens one from the server", async () => {
    const chat = toServer(draft([sent('A bracket')]));
    const server = fakeServer([
      {
        id: 'elsewhere',
        title: 'Bracket',
        named: false,
        pinned: false,
        made: null,
        updatedAt: '2026-11-29T10:00:00.000Z',
        chat,
      },
    ]);
    const kept = keptWithAccount(fakeBrowser().browser, server);
    expect((await kept.chats()).map((c) => c.id)).toEqual(['elsewhere']);
    const opened = await kept.turnTo('elsewhere');
    expect(opened?.thread[0]).toMatchObject({ kind: 'user', text: 'A bracket' });
  });

  it('writes a chat this browser alone kept (from before) to the server when the list is read', async () => {
    const server = fakeServer();
    const { browser } = fakeBrowser('chat-1', {
      old: { ...draft([sent('Old chat')]), savedAt: 1 },
    });
    await keptWithAccount(browser, server).chats();
    await vi.waitFor(() => {
      expect(server.rows.has('old')).toBe(true);
    });
  });

  it("prefers the browser's copy, which has the files, unless the server's went on elsewhere", async () => {
    const now = Date.now();
    const local: SavedDraft = { ...draft([sent('Here', [file('a.pdf')])]), savedAt: now };
    const remoteChat = toServer(
      draft([sent('Here'), sent('And more, sent from another machine')]),
    );
    const server = fakeServer([
      {
        id: 'chat-1',
        title: 'Bracket',
        named: false,
        pinned: false,
        made: null,
        updatedAt: new Date(now + 60_000).toISOString(),
        chat: remoteChat,
      },
    ]);
    const kept = keptWithAccount(
      fakeBrowser('chat-1', { 'chat-1': local }).browser,
      server,
    );
    expect((await kept.load())?.thread).toHaveLength(2);

    const row = server.rows.get('chat-1');
    if (row)
      server.rows.set('chat-1', {
        ...row,
        updatedAt: new Date(now - 60_000).toISOString(),
      });
    const loaded = await kept.load();
    expect(loaded?.thread).toHaveLength(1);
    const first = loaded?.thread[0];
    expect(first?.kind === 'user' && first.files[0]?.size).toBe(7);
  });

  it("signing out removes the browser's copy only: the account keeps the chat", async () => {
    vi.useFakeTimers();
    const server = fakeServer();
    const { browser, records } = fakeBrowser();
    const kept = keptWithAccount(browser, server);
    kept.save(draft([sent('A bracket')]));
    await vi.advanceTimersByTimeAsync(1_500);
    await kept.forget();
    expect(records.size).toBe(0);
    expect(server.rows.has('chat-1')).toBe(true);
  });

  it('deleting a chat removes it from both', async () => {
    vi.useFakeTimers();
    const server = fakeServer();
    const { browser, records } = fakeBrowser();
    const kept = keptWithAccount(browser, server);
    kept.save(draft([sent('A bracket')]));
    await vi.advanceTimersByTimeAsync(1_500);
    await kept.remove('chat-1');
    expect(records.has('chat-1')).toBe(false);
    expect(server.rows.has('chat-1')).toBe(false);
  });

  describe('a chat the server does not keep', () => {
    function tabStorage() {
      const items = new Map<string, string>();
      return {
        getItem: (k: string) => items.get(k) ?? null,
        setItem: (k: string, v: string) => {
          items.set(k, v);
        },
      };
    }
    function answeringServer() {
      const server = fakeServer();
      const get = vi.fn((id: string) => Promise.resolve(server.rows.get(id) ?? NOT_KEPT));
      return Object.assign(server, { get, asked: get });
    }

    it('is asked for once in a tab, not again on the next pages', async () => {
      const server = answeringServer();
      const tab = tabStorage();
      for (let page = 0; page < 3; page++) {
        const kept = keptWithAccount(
          fakeBrowser().browser,
          server,
          sessionNotKept('k', tab),
        );
        expect(await kept.load()).toBeNull();
      }
      expect(server.asked).toHaveBeenCalledTimes(1);
    });

    it('is asked for again once this browser has written it there', async () => {
      vi.useFakeTimers();
      const server = answeringServer();
      const tab = tabStorage();
      const { browser } = fakeBrowser();
      const kept = keptWithAccount(browser, server, sessionNotKept('k', tab));
      await kept.load();
      kept.save(draft([sent('A bracket')]));
      await vi.advanceTimersByTimeAsync(1_500);

      const nextPage = keptWithAccount(browser, server, sessionNotKept('k', tab));
      await nextPage.load();
      expect(server.asked).toHaveBeenCalledTimes(2);
    });

    it("is still asked for after a failed answer: only the server's own 'not kept' is remembered", async () => {
      const server = answeringServer();
      server.get.mockResolvedValueOnce(null);
      const tab = tabStorage();
      await keptWithAccount(
        fakeBrowser().browser,
        server,
        sessionNotKept('k', tab),
      ).load();
      await keptWithAccount(
        fakeBrowser().browser,
        server,
        sessionNotKept('k', tab),
      ).load();
      expect(server.asked).toHaveBeenCalledTimes(2);
    });

    it('a new tab asks again', async () => {
      const server = answeringServer();
      await keptWithAccount(
        fakeBrowser().browser,
        server,
        sessionNotKept('k', tabStorage()),
      ).load();
      await keptWithAccount(
        fakeBrowser().browser,
        server,
        sessionNotKept('k', tabStorage()),
      ).load();
      expect(server.asked).toHaveBeenCalledTimes(2);
    });
  });
});

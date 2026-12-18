import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Entry } from '@/lib/intake/conversation';
import type { ChatSummary, DraftStorage, SavedDraft } from '@/lib/intake/draft';

async function freshDraft(stored: Record<string, string> = {}) {
  const store = new Map(Object.entries(stored));
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
  vi.resetModules();
  const { intakeDraft } = await import('@/lib/intake/draft');
  return { intakeDraft, store };
}
const file = (name: string) => new File(['x'], name, { type: 'image/png' });

describe("the prompt's draft", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps what is typed, the files added and the conversation, for whoever reads it next', async () => {
    const { intakeDraft } = await freshDraft();
    intakeDraft.setNote('cooling line flanges');
    intakeDraft.setFiles([file('a.png')]);
    intakeDraft.setFiles((current) => [...current, file('b.png')]);
    intakeDraft.setThread([{ kind: 'user', id: 1, text: 'What is it?', files: [] }]);
    intakeDraft.setThread((current) => [
      ...current,
      { kind: 'say', id: 2, text: 'A flange.' },
    ]);
    intakeDraft.setWorking(true);
    const draft = intakeDraft.get();
    expect(draft.note).toBe('cooling line flanges');
    expect(draft.files.map((f) => f.name)).toEqual(['a.png', 'b.png']);
    expect(draft.thread).toEqual([
      { kind: 'user', id: 1, text: 'What is it?', files: [] },
      { kind: 'say', id: 2, text: 'A flange.' },
    ]);
    expect(draft.working).toBe(true);
  });

  it('is the same object until something changes, and tells its listeners when it does', async () => {
    const { intakeDraft } = await freshDraft();
    const heard = vi.fn();
    const stop = intakeDraft.subscribe(heard);
    const before = intakeDraft.get();
    expect(intakeDraft.get()).toBe(before);
    intakeDraft.setNote('x');
    expect(intakeDraft.get()).not.toBe(before);
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    intakeDraft.setNote('y');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('keeps the text for the tab, so a reload brings it back; files and the conversation are not stored', async () => {
    const first = await freshDraft();
    first.intakeDraft.setNote('gearbox housing, rev B');
    first.intakeDraft.setFiles([file('a.png')]);
    expect([...first.store.entries()]).toEqual([
      ['intake.draft.note', 'gearbox housing, rev B'],
    ]);
    const reloaded = await freshDraft(Object.fromEntries(first.store));
    expect(reloaded.intakeDraft.get()).toEqual({
      note: 'gearbox housing, rev B',
      files: [],
      thread: [],
      build: null,
      working: false,
      stopping: false,
    });
  });

  it('drops the text and the files once they are sent, and everything on a fresh start', async () => {
    const { intakeDraft, store } = await freshDraft();
    intakeDraft.setNote('flanges');
    intakeDraft.setFiles([file('a.png')]);
    intakeDraft.setThread([{ kind: 'say', id: 1, text: 'answer' }]);
    intakeDraft.clearInputs();
    expect(intakeDraft.get()).toMatchObject({ note: '', files: [] });
    expect(intakeDraft.get().thread).toHaveLength(1);
    expect(store.size).toBe(0);
    intakeDraft.clear();
    expect(intakeDraft.get()).toEqual({
      note: '',
      files: [],
      thread: [],
      build: null,
      working: false,
      stopping: false,
    });
  });

  it('works where the browser gives no storage: the draft is then kept for the visit only', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    });
    vi.resetModules();
    const { intakeDraft } = await import('@/lib/intake/draft');
    intakeDraft.setNote('kept in memory');
    expect(intakeDraft.get().note).toBe('kept in memory');
  });
});

describe('the draft across a reload', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const question = (answer: Extract<Entry, { kind: 'question' }>['answer']): Entry => ({
    kind: 'question',
    id: 5,
    answer,
    question: {
      need: { kind: 'grade', part: 'a.png' },
      text: 'Which material is the bracket made of?',
      hint: '',
      options: [],
      pick: null,
      choices: ['ABS'],
      skip: 'Skip.',
    },
  });
  const build = {
    plan: {
      projectName: 'Brackets',
      bomName: 'Parts',
      location: 'India',
      annualVolume: null,
      batchSize: null,
      parts: [],
      cadFiles: [],
    },
    files: [file('a.png')],
    reads: {},
    closed: [],
  };
  const sent: Entry = {
    kind: 'user',
    id: 1,
    text: 'brackets for the pump frame',
    files: [file('a.png')],
  };
  const saved = (over: Partial<SavedDraft>): SavedDraft => ({
    title: '',
    note: '',
    files: [],
    thread: [],
    build: null,
    working: false,
    savedAt: 0,
    ...over,
  });
  const storage = (held: SavedDraft | null, others: Record<string, SavedDraft> = {}) => {
    const kept: Omit<SavedDraft, 'savedAt'>[] = [];
    const records = new Map<string, SavedDraft>(Object.entries(others));
    if (held) records.set('c1', held);
    let open = 'c1',
      made = 1;
    const store: DraftStorage & { kept: typeof kept; records: typeof records } = {
      kept,
      records,
      get open() {
        return open;
      },
      load: () => Promise.resolve(records.get(open) ?? null),
      save: (draft) => {
        kept.push(draft);
        if (draft.thread.length === 0 && draft.note === '' && draft.files.length === 0)
          records.delete(open);
        else records.set(open, { ...draft, savedAt: kept.length });
      },
      chats: () =>
        Promise.resolve(
          [...records]
            .filter(([, r]) => r.thread.length > 0)
            .map(([id, r]): ChatSummary => ({
              id,
              title: r.title,
              updatedAt: r.savedAt,
              ...(r.named ? { named: true } : {}),
              ...(r.pinned ? { pinned: true } : {}),
              ...(r.made ? { made: r.made } : {}),
            })),
        ),
      turnTo: (chat) => {
        open = chat;
        return Promise.resolve(records.get(chat) ?? null);
      },
      fresh: () => {
        open = `c${++made}`;
      },
      remove: (chat) => {
        records.delete(chat);
        return Promise.resolve();
      },
      label: (chat, change) => {
        const record = records.get(chat);
        if (record) records.set(chat, { ...record, ...change });
        return Promise.resolve();
      },
      forget: () => {
        records.clear();
        return Promise.resolve();
      },
    };
    return store;
  };

  it('brings back the text, the files and the conversation as they were when nothing was under way', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const said: Entry = { kind: 'say', id: 2, text: 'This is a bracket.' };
    const back = settled(
      saved({ note: 'and the cover', files: [file('b.png')], thread: [sent, said] }),
    );
    expect(back).toEqual({
      note: 'and the cover',
      files: [expect.objectContaining({ name: 'b.png' })],
      thread: [sent, said],
      build: null,
      working: false,
      stopping: false,
    });
  });

  it('keeps an open question and its build, so it can still be answered', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const back = settled(saved({ thread: [sent, question(null)], build }));
    expect(back.build).toBe(build);
    expect(back.thread).toHaveLength(2);
    expect(
      settled(saved({ thread: [sent, question({ action: 'skip' })], build })).build,
    ).toBeNull();
  });

  it('keeps a review of processes that waits for its OK with its build, and lets the build go once it is approved', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const review = {
      suggestions: [
        {
          part: 'Bracket',
          refs: ['a.step'],
          understood: 'A plate.',
          options: [
            { processGroup: 'Machining', why: 'Milled from plate.', available: true },
          ],
        },
      ],
      sources: [],
    };
    const waiting: Entry = { kind: 'processes', id: 9, review, from: 'build' };
    expect(settled(saved({ thread: [sent, waiting], build })).build).toBe(build);
    expect(
      settled(saved({ thread: [sent, { ...waiting, approved: ['Machining'] }], build }))
        .build,
    ).toBeNull();
    expect(
      settled(saved({ thread: [sent, { ...waiting, from: 'ask' }], build })).build,
    ).toBeNull();
  });

  it('keeps a plan that was waiting to be checked, so it can still be corrected and created', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const ready = { ...build, review: 'ready' as const };
    expect(
      settled(saved({ thread: [sent, question({ action: 'skip' })], build: ready }))
        .build,
    ).toBe(ready);
    expect(
      settled(
        saved({
          thread: [sent, question({ action: 'skip' })],
          build: { ...build, review: 'asking' },
        }),
      ).build,
    ).toBeNull();
  });

  describe('a chat kept from before 3D models stopped being made from pictures and drawings', () => {
    const part = {
      file: 'a.png',
      name: 'Cover',
      partNumber: 'Cover',
      quantity: 1,
      materialRead: null,
      grade: null,
      processGroup: 'Plastic Molding',
      processReason: null,
      shape: null,
      holes: [],
      unsure: [],
    };
    const asked = (kind: string): Entry =>
      ({
        kind: 'question',
        id: 5,
        answer: null,
        question: {
          need: { kind, part: 'a.png' },
          text: 'What is the overall size of Cover?',
          hint: '',
          options: [],
          pick: null,
          choices: [],
          skip: 'Skip.',
        },
      }) as unknown as Entry;
    const model: Entry = {
      kind: 'model',
      id: 3,
      itemId: 'I1',
      projectId: 'P1',
      bomId: 'B1',
      file: 'a.png',
      name: 'Cover',
      state: 'ready',
    };

    it('closes an open question about the size or the wall, lets its build go, and says what to do instead', async () => {
      const { settled, NO_MODEL_FROM_PICTURE } = await import('@/lib/intake/draft');
      for (const kind of ['size', 'wall']) {
        const back = settled(
          saved({
            thread: [sent, asked(kind)],
            build: { ...build, plan: { ...build.plan, parts: [part] } },
          }),
        );
        expect(back.build).toBeNull();
        expect(back.thread[1]).toMatchObject({
          kind: 'question',
          answer: { action: 'skip' },
        });
        expect(back.thread.at(-1)).toEqual({
          kind: 'say',
          id: expect.any(Number) as number,
          text: NO_MODEL_FROM_PICTURE,
        });
        expect(back).toMatchObject({ working: false, stopping: false });
      }
      expect(NO_MODEL_FROM_PICTURE).toMatch(
        /a part is shown and costed from its own CAD file only\. What was made stays as it is\. To cost the part, send its CAD file \(STEP or Parasolid\) in a new message\.$/,
      );
    });

    it('lets go of a build that had created its parts first for their generated models, keeping those parts beside the chat', async () => {
      const { settled, NO_MODEL_FROM_PICTURE } = await import('@/lib/intake/draft');
      const { workspaceParts } = await import('@/lib/workspace/workspace');
      const early = {
        ...build,
        plan: { ...build.plan, parts: [part] },
        made: { projectId: 'P1', bomId: 'B1', items: { 'a.png': 'I1' }, approved: [] },
      };
      const back = settled(
        saved({ thread: [sent, model, question(null)], build: early }),
      );
      expect(back.build).toBeNull();
      expect(back.thread.at(-1)).toMatchObject({
        kind: 'say',
        text: NO_MODEL_FROM_PICTURE,
      });
      expect(workspaceParts(back.thread)).toEqual([
        {
          itemId: 'I1',
          projectId: 'P1',
          bomId: 'B1',
          file: 'a.png',
          costed: false,
          detail: '',
        },
      ]);
    });

    it("lets go of a planner's build for a part that has no CAD file, and keeps one for a part that has", async () => {
      const { settled } = await import('@/lib/intake/draft');
      const planning = {
        ...build,
        plan: { ...build.plan, parts: [part] },
        review: 'ready' as const,
        planner: { searchesUsed: 1, sources: [] },
      };
      expect(settled(saved({ thread: [sent], build: planning })).build).toBeNull();
      const withModel = {
        ...planning,
        plan: { ...planning.plan, parts: [{ ...part, model: 'cover.step' }] },
      };
      expect(settled(saved({ thread: [sent], build: withModel })).build).toBe(withModel);
    });

    it('leaves a build of today as it is: an open question of a kind still asked, a CAD file imported first, a drawn part waiting to be created', async () => {
      const { settled } = await import('@/lib/intake/draft');
      const open = {
        ...build,
        plan: { ...build.plan, parts: [{ ...part, model: 'cover.step' }] },
      };
      expect(settled(saved({ thread: [sent, question(null)], build: open })).build).toBe(
        open,
      );
      const imported = {
        ...build,
        planner: { searchesUsed: 0, sources: [] },
        cad: { uploadId: 'U1', context: { file: 'liner.zip', parts: [], partsTotal: 0 } },
        made: {
          projectId: 'P1',
          bomId: 'B1',
          cad: { file: 'liner.zip', uploadId: 'U1' },
        },
      };
      expect(
        settled(saved({ thread: [sent, question(null)], build: imported })).build,
      ).toBe(imported);
      const drawn = {
        ...build,
        plan: { ...build.plan, parts: [part] },
        review: 'ready' as const,
      };
      expect(settled(saved({ thread: [sent], build: drawn })).build).toBe(drawn);
    });
  });

  it('says a reload cut a turn of the chat beside a part, sends nothing again, and leaves what was written as it is', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const result: Entry = {
      kind: 'result',
      id: 2,
      result: {
        projectId: 'P',
        bomId: 'B',
        parts: [{ file: 'a.png', itemId: 'I1', costed: true, detail: '' }],
        cadImported: 0,
      },
    };
    const asked: Entry = {
      kind: 'user',
      id: 3,
      text: 'make it 50,000 a year',
      files: [],
      agent: true,
    };
    const step: Entry = {
      kind: 'step',
      id: 4,
      key: 'agent:3:s1',
      title: 'Changing the cost inputs',
      state: 'running',
      detail: '',
    };
    const words: Entry = {
      kind: 'agent',
      id: 5,
      text: 'Setting the quan',
      streaming: true,
    };
    const back = settled(
      saved({ thread: [sent, result, asked, step, words], working: true }),
    );
    expect(back.thread.slice(2)).toEqual([
      asked,
      { ...step, state: 'failed', detail: 'Interrupted: the page was reloaded' },
      { kind: 'agent', id: 5, text: 'Setting the quan', streaming: false },
      {
        kind: 'say',
        id: expect.any(Number) as number,
        text: 'The page was reloaded while this was being answered, so it stopped. If a change was being made, it may have been applied: the preview shows the part as it is now.',
      },
    ]);
    expect(back).toMatchObject({ note: '', files: [], working: false, build: null });
    const done = settled(
      saved({ thread: [sent, result, asked, { kind: 'agent', id: 5, text: 'Done.' }] }),
    );
    expect(done.thread).toHaveLength(4);
  });

  it('marks a result that comes back, so the page shows it and does not open it again', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const result: Entry = {
      kind: 'result',
      id: 9,
      result: { projectId: 'P', bomId: 'B', parts: [], cadImported: 0 },
    };
    expect(settled(saved({ thread: [sent, result] })).thread[1]).toEqual({
      ...result,
      restored: true,
    });
  });

  it('says a reading that was under way stopped, and puts what was sent back in the box', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const reading: Entry = {
      kind: 'step',
      id: 2,
      key: 'read:1:a.png',
      title: 'Reading a.png',
      state: 'running',
      detail: 'About a quarter of a minute',
    };
    const back = settled(saved({ thread: [sent, reading], working: true }));
    expect(back.thread[1]).toMatchObject({
      title: 'Reading a.png',
      state: 'failed',
      detail: 'Interrupted: the page was reloaded',
    });
    expect(back.thread[2]).toMatchObject({
      kind: 'say',
      text: 'The page was reloaded while this was being worked on, so it stopped. Nothing was created. What you sent is back in the box below: send it again.',
    });
    expect(back).toMatchObject({
      note: 'brackets for the pump frame',
      files: [{ name: 'a.png' }],
      build: null,
      working: false,
    });
  });

  it('leaves the box as the person has it when they typed something else meanwhile, and says so without the promise', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const back = settled(
      saved({
        note: 'another job',
        thread: [sent, question({ action: 'accept', value: 'ABS' })],
        build,
        working: true,
      }),
    );
    expect(back).toMatchObject({ note: 'another job', files: [], build: null });
    expect(back.thread.at(-1)).toMatchObject({
      text: expect.stringMatching(
        /Nothing was created\. What you sent is back in the box below/,
      ) as string,
    });
  });

  it('does not repeat a creation that was under way: it points to Projects and sends nothing back to the box', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const project: Entry = {
      kind: 'step',
      id: 6,
      key: 'make:6:project',
      title: 'Project "Brackets"',
      state: 'done',
      detail: 'Created',
    };
    const part: Entry = {
      kind: 'step',
      id: 7,
      key: 'make:6:part:a.png',
      title: 'Bracket',
      state: 'running',
      detail: 'Analysing the model for Machining',
    };
    const back = settled(saved({ thread: [sent, project, part], build, working: true }));
    expect(back.thread[2]).toMatchObject({
      state: 'failed',
      detail: 'Interrupted: the page was reloaded',
    });
    expect(back.thread.at(-1)).toMatchObject({
      kind: 'say',
      text: expect.stringMatching(
        /while this was being created.*look there before sending it again/,
      ) as string,
    });
    expect(back).toMatchObject({ note: '', files: [], build: null, working: false });
  });

  it('keeps the parts already in their BOM after a reload while they were costed, and says they can be costed again', async () => {
    const { settled } = await import('@/lib/intake/draft');
    const part: Entry = {
      kind: 'step',
      id: 7,
      key: 'make:6:part:a.png',
      title: 'Bracket',
      state: 'running',
      detail: 'Analysing your 3D model for Machining',
    };
    const kept: Entry = {
      kind: 'result',
      id: 8,
      result: {
        projectId: 'P',
        bomId: 'B',
        cadImported: 0,
        stopped: true,
        parts: [
          {
            file: 'a.png',
            itemId: 'I1',
            costed: false,
            detail: 'In the BOM, to be costed.',
          },
        ],
      },
    };
    const back = settled(saved({ thread: [sent, kept, part], build, working: true }));
    expect(back.thread[1]).toMatchObject({ kind: 'result', restored: true });
    expect(back.thread.at(-1)).toMatchObject({
      kind: 'say',
      text: expect.stringMatching(
        /while the parts were being costed.*Cost again costs them/,
      ) as string,
    });
  });

  it("says what the page's AI calls are spent on: the open chat, and the BOM once the build under way has made one", async () => {
    const { intakeDraft } = await freshDraft();
    const { intakeChats } = await import('@/lib/intake/draft');
    const { aiSubject, aiSubjectHeaders } = await import('@/lib/ai/subject');
    expect(aiSubject()).toEqual({ chatId: null, bomId: null });
    await intakeDraft.keepIn(storage(null));
    expect(aiSubjectHeaders()).toEqual({ 'x-ai-chat-id': 'c1' });
    intakeDraft.setBuild({ ...build, made: { projectId: 'P1', bomId: 'B1' } });
    expect(aiSubjectHeaders()).toEqual({ 'x-ai-chat-id': 'c1', 'x-ai-bom-id': 'B1' });
    intakeDraft.setBuild(null);
    intakeChats.startNew();
    expect(aiSubjectHeaders()).toEqual({ 'x-ai-chat-id': 'c2' });
  });

  it('takes back what the browser kept, once, and keeps every change from then on', async () => {
    const { intakeDraft } = await freshDraft();
    const kept = storage(
      saved({ note: 'from before', files: [file('a.png')], thread: [sent] }),
    );
    let told = 0;
    intakeDraft.subscribe(() => {
      told++;
    });
    await intakeDraft.keepIn(kept);
    expect(intakeDraft.get()).toMatchObject({
      note: 'from before',
      files: [{ name: 'a.png' }],
      thread: [sent],
    });
    expect(told).toBe(1);
    intakeDraft.setNote('from before, and more');
    expect(kept.kept.at(-1)).toMatchObject({
      note: 'from before, and more',
      thread: [sent],
      working: false,
    });
    await intakeDraft.keepIn(storage(saved({ note: "another tab's" })));
    expect(intakeDraft.get().note).toBe('from before, and more');
  });

  it('does not put the kept draft over what the person has begun since, and keeps their text over the kept one', async () => {
    const begun = await freshDraft();
    begun.intakeDraft.setFiles([file('new.png')]);
    await begun.intakeDraft.keepIn(storage(saved({ note: 'old', thread: [sent] })));
    expect(begun.intakeDraft.get()).toMatchObject({
      files: [{ name: 'new.png' }],
      thread: [],
    });

    const typed = await freshDraft({ 'intake.draft.note': 'typed just now' });
    await typed.intakeDraft.keepIn(
      storage(saved({ note: 'older text', thread: [sent] })),
    );
    expect(typed.intakeDraft.get()).toMatchObject({
      note: 'typed just now',
      thread: [sent],
    });
  });

  it('removes what is kept when the draft is cleared', async () => {
    const { intakeDraft } = await freshDraft();
    const kept = storage(null);
    await intakeDraft.keepIn(kept);
    intakeDraft.setNote('x');
    intakeDraft.clear();
    expect(kept.kept.at(-1)).toEqual({
      title: 'New chat',
      note: '',
      files: [],
      thread: [],
      build: null,
      working: false,
    });
  });

  it('calls a chat by the first line of what was first sent, else by its first file', async () => {
    const { chatTitle } = await import('@/lib/intake/draft');
    expect(chatTitle([sent])).toBe('brackets for the pump frame');
    expect(
      chatTitle([
        { kind: 'user', id: 1, text: '  \nsecond line', files: [file('mirror.png')] },
      ]),
    ).toBe('second line');
    expect(
      chatTitle([{ kind: 'user', id: 1, text: '', files: [file('mirror.png')] }]),
    ).toBe('mirror.png');
    expect(
      chatTitle([{ kind: 'user', id: 1, text: 'long '.repeat(30), files: [] }]),
    ).toHaveLength(80);
    expect(chatTitle([])).toBe('New chat');
  });

  it('lists the kept chats, the newest first, and puts the open one on top once something is sent in it', async () => {
    const { intakeDraft } = await freshDraft();
    const { intakeChats } = await import('@/lib/intake/draft');
    const kept = storage(null, {
      old: saved({ title: 'flanges', thread: [sent], savedAt: -2 }),
      older: saved({ title: 'covers', thread: [sent], savedAt: -5 }),
      unsent: saved({ note: 'typed only', savedAt: -1 }),
    });
    await intakeDraft.keepIn(kept);
    expect(intakeChats.get().map((c) => c.title)).toEqual(['flanges', 'covers']);
    expect(intakeChats.openId()).toBe('c1');
    intakeDraft.setNote('typing');
    expect(intakeChats.get()).toHaveLength(2);
    intakeDraft.setThread([sent]);
    expect(intakeChats.get().map((c) => [c.id, c.title])).toEqual([
      ['c1', 'brackets for the pump frame'],
      ['old', 'flanges'],
      ['older', 'covers'],
    ]);
  });

  it('starts a new chat and keeps the one that was open, to go back to as it was left', async () => {
    const { intakeDraft } = await freshDraft();
    const { intakeChats } = await import('@/lib/intake/draft');
    const kept = storage(null);
    await intakeDraft.keepIn(kept);
    intakeDraft.setThread([sent, question(null)]);
    intakeDraft.setBuild(build);
    expect(intakeChats.startNew()).toBe(true);
    expect(intakeDraft.get()).toMatchObject({
      note: '',
      files: [],
      thread: [],
      build: null,
    });
    expect(intakeChats.openId()).toBe('c2');
    expect(intakeChats.get().map((c) => c.id)).toEqual(['c1']);

    expect(await intakeChats.open('c1')).toBe(true);
    expect(intakeDraft.get()).toMatchObject({
      thread: [sent, { kind: 'question', answer: null }],
      build,
    });
    expect(intakeChats.openId()).toBe('c1');
  });

  it('does not leave a chat that is busy: a build under way writes to the chat that is open', async () => {
    const { intakeDraft } = await freshDraft();
    const { intakeChats } = await import('@/lib/intake/draft');
    const kept = storage(null, { old: saved({ title: 'flanges', thread: [sent] }) });
    await intakeDraft.keepIn(kept);
    intakeDraft.setThread([sent]);
    intakeDraft.setWorking(true);
    expect(intakeChats.startNew()).toBe(false);
    expect(await intakeChats.open('old')).toBe(false);
    expect(intakeChats.openId()).toBe('c1');
    expect(intakeDraft.get().thread).toEqual([sent]);
  });

  it('deletes a chat from the list and the storage; deleting the open one leaves a new, empty chat', async () => {
    const { intakeDraft } = await freshDraft();
    const { intakeChats } = await import('@/lib/intake/draft');
    const kept = storage(saved({ title: 'brackets', thread: [sent] }), {
      old: saved({ title: 'flanges', thread: [sent], savedAt: -1 }),
    });
    await intakeDraft.keepIn(kept);
    await intakeChats.remove('old');
    expect(intakeChats.get().map((c) => c.id)).toEqual(['c1']);
    expect(kept.records.has('old')).toBe(false);
    await intakeChats.remove('c1');
    expect(intakeChats.get()).toEqual([]);
    expect(intakeDraft.get().thread).toEqual([]);
    expect(intakeChats.openId()).toBe('c2');
  });

  it('keeps a title that was given over the first line sent, in the list and in what is kept', async () => {
    const { intakeDraft } = await freshDraft();
    const { intakeChats } = await import('@/lib/intake/draft');
    const kept = storage(null, {
      old: saved({ title: 'flanges', thread: [sent], savedAt: -1 }),
    });
    await intakeDraft.keepIn(kept);
    intakeDraft.setThread([sent]);
    await intakeChats.rename('c1', '  Pump Bracket ');
    expect(intakeChats.get()[0]).toMatchObject({
      id: 'c1',
      title: 'Pump Bracket',
      named: true,
    });
    intakeDraft.setThread([sent, { kind: 'say', id: 2, text: 'This is a bracket.' }]);
    expect(intakeChats.get()[0]).toMatchObject({ title: 'Pump Bracket', named: true });
    expect(kept.kept.at(-1)).toMatchObject({ title: 'Pump Bracket', named: true });
    await intakeChats.rename('old', 'Cooling Flanges');
    expect(kept.records.get('old')).toMatchObject({
      title: 'Cooling Flanges',
      named: true,
    });
    await intakeChats.rename('old', '   ');
    expect(intakeChats.get().find((c) => c.id === 'old')?.title).toBe('Cooling Flanges');
  });

  it('keeps a chat in the list, under its title and its pin, when it is cut back to its first message to send that again', async () => {
    const { intakeDraft } = await freshDraft();
    const { intakeChats } = await import('@/lib/intake/draft');
    const { takeBack, cutBack, putBack } = await import('@/lib/intake/take-back');
    const kept = storage(null, {
      old: saved({ title: 'flanges', thread: [sent], savedAt: -1 }),
    });
    await intakeDraft.keepIn(kept);
    const prompt: Extract<Entry, { kind: 'user' }> = {
      kind: 'user',
      id: 1,
      text: 'brackets for the pump frame',
      files: [file('a.png')],
      via: 'build',
    };
    intakeDraft.setThread([prompt, { kind: 'say', id: 2, text: 'This is a bracket.' }]);
    await intakeChats.rename('c1', 'Pump Bracket');
    await intakeChats.pin('c1', true);

    const first = takeBack(prompt, 'build');
    expect(first && putBack(first)).toBe(true);
    expect(intakeDraft.get().thread).toHaveLength(2);

    const taken = takeBack(prompt, 'build');
    if (!taken) throw new Error('the message was not taken back');
    expect(cutBack(taken)).toBe(true);
    expect(intakeDraft.get()).toMatchObject({
      thread: [],
      note: 'brackets for the pump frame',
    });
    expect(intakeChats.get().find((c) => c.id === 'c1')).toMatchObject({
      title: 'Pump Bracket',
      named: true,
      pinned: true,
    });
    expect(kept.kept.at(-1)).toMatchObject({
      title: 'Pump Bracket',
      named: true,
      pinned: true,
      thread: [],
      note: 'brackets for the pump frame',
    });
    expect(
      kept.kept.every(
        (draft) => draft.thread.length > 0 || draft.note !== '' || draft.files.length > 0,
      ),
    ).toBe(true);
    intakeDraft.setThread((thread) => [
      ...thread,
      { ...prompt, id: 9, text: 'brackets for the pump frame, 5,000 a year' },
    ]);
    intakeDraft.clearInputs();
    expect(intakeChats.get().find((c) => c.id === 'c1')).toMatchObject({
      title: 'Pump Bracket',
      named: true,
      pinned: true,
    });

    intakeChats.startNew();
    const other: Extract<Entry, { kind: 'user' }> = {
      ...prompt,
      id: 20,
      text: 'housing for the gearbox',
    };
    intakeDraft.setThread([other]);
    const open = intakeChats.openId();
    expect(intakeChats.get().find((c) => c.id === open)).toMatchObject({
      title: 'housing for the gearbox',
    });
    const again = takeBack(other, 'build');
    expect(again && cutBack(again)).toBe(true);
    expect(intakeChats.get().find((c) => c.id === open)).toMatchObject({
      title: 'housing for the gearbox',
    });
    intakeDraft.clearInputs();
    expect(intakeChats.get().some((c) => c.id === open)).toBe(false);
  });

  it('lists pinned chats first, then the newest, and remembers what a chat made', async () => {
    const { intakeDraft } = await freshDraft();
    const { intakeChats } = await import('@/lib/intake/draft');
    const kept = storage(null, {
      a: saved({ title: 'a', thread: [sent], savedAt: -3 }),
      b: saved({ title: 'b', thread: [sent], savedAt: -2, pinned: true }),
      c: saved({ title: 'c', thread: [sent], savedAt: -1 }),
    });
    await intakeDraft.keepIn(kept);
    expect(intakeChats.get().map((c) => c.id)).toEqual(['b', 'c', 'a']);
    await intakeChats.pin('a', true);
    expect(intakeChats.get().map((c) => c.id)).toEqual(['b', 'a', 'c']);
    expect(kept.records.get('a')).toMatchObject({ pinned: true });
    await intakeChats.pin('b', false);
    expect(intakeChats.get().map((c) => c.id)).toEqual(['a', 'c', 'b']);

    intakeDraft.setThread([
      sent,
      {
        kind: 'result',
        id: 9,
        result: {
          projectId: 'P',
          bomId: 'B',
          parts: [{ file: 'a.png', itemId: 'I1', costed: true, detail: '' }],
          cadImported: 0,
        },
      },
    ]);
    expect(intakeChats.get().find((c) => c.id === 'c1')).toMatchObject({
      made: '/projects/P/bom/B/items/I1/manufacturing-intelligence',
    });
    expect(intakeChats.get().map((c) => c.id)).toEqual(['a', 'c1', 'c', 'b']);
  });

  it('forgets every chat of the person on sign-out', async () => {
    const { intakeDraft } = await freshDraft();
    const { intakeChats } = await import('@/lib/intake/draft');
    const kept = storage(
      saved({ title: 'brackets', note: 'half typed', thread: [sent] }),
      { old: saved({ title: 'flanges', thread: [sent] }) },
    );
    await intakeDraft.keepIn(kept);
    await intakeChats.forget();
    expect(intakeChats.get()).toEqual([]);
    expect(intakeDraft.get()).toMatchObject({ note: '', thread: [] });
    expect(kept.records.size).toBe(0);
  });
});

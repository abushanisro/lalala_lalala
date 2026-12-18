import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  ShownFeatures,
  StudioEvent,
  StudioMessage,
  TurnCostChange,
} from '@/lib/api/cost-studio-turns';
import type { Entry } from '@/lib/intake/conversation';
import { intakeDraft } from '@/lib/intake/draft';
import {
  RETRY_HINT,
  agentBusy,
  historyOf,
  retryOf,
  sendToAgent,
  stopAgent,
  undoChange,
  type AgentDeps,
} from '@/lib/workspace/agent';

const part = { itemId: 'I1' };
const changed: TurnCostChange = {
  checkpointId: 'C1',
  bomItemId: 'I1',
  revision: 4,
  warnings: [],
  before: {
    total: 1.9939,
    material: 0.7429,
    process: 0.7489,
    setup: 0.0524,
    tooling: 0.4496,
  },
  after: {
    total: 1.5878,
    material: 0.7429,
    process: 0.6551,
    setup: 0.012,
    tooling: 0.1778,
  },
  rows: [
    {
      id: 'tooling:T1',
      name: 'Injection mold',
      kind: 'tooling',
      before: 0.4496,
      after: 0.1778,
    },
  ],
};

function deps(turns: StudioEvent[][], over: Partial<AgentDeps> = {}) {
  const sent: { bomItemId: string; messages: StudioMessage[] }[] = [];
  const refreshed: string[] = [];
  const shown: { itemId: string; shown: ShownFeatures }[] = [];
  const opened: { itemId: string; entryId: number }[] = [];
  let i = 0;
  const all: AgentDeps = {
    turn: (body, onEvent) => {
      sent.push(body);
      for (const event of turns[i++] ?? []) onEvent(event);
      return Promise.resolve();
    },
    restore: () =>
      Promise.resolve({
        ...changed,
        before: changed.after,
        after: changed.before,
        revision: 5,
      }),
    changed: (itemId) => {
      refreshed.push(itemId);
    },
    show: (itemId, what) => {
      shown.push({ itemId, shown: what });
    },
    view: (itemId, entryId) => {
      opened.push({ itemId, entryId });
    },
    ...over,
  };
  return { all, sent, refreshed, shown, opened };
}
const thread = () => intakeDraft.get().thread;
const kinds = () => thread().map((e) => e.kind);
const of = <K extends Entry['kind']>(kind: K) =>
  thread().filter((e): e is Extract<Entry, { kind: K }> => e.kind === kind);

describe('the chat beside a part', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });

  it('hands what the chat points at to the 3D model beside it, and a cleared highlight too', async () => {
    const { all, shown, refreshed } = deps([
      [
        {
          type: 'step',
          id: '1',
          tool: 'show_features',
          title: 'Showing it in the 3D model',
          state: 'done',
          detail: 'Simple holes Ø6.6 mm',
        },
        {
          type: 'show',
          label: 'Simple holes Ø6.6 mm',
          faces: [[2], [3]],
          occurrence: 1,
          ids: ['f1'],
        },
        { type: 'text', delta: 'The second of the two holes is highlighted.' },
        { type: 'show', label: '', faces: [], occurrence: null, ids: [] },
        { type: 'done' },
      ],
    ]);
    await sendToAgent('show me the second hole', part, all);
    expect(shown).toEqual([
      {
        itemId: 'I1',
        shown: {
          label: 'Simple holes Ø6.6 mm',
          faces: [[2], [3]],
          occurrence: 1,
          ids: ['f1'],
        },
      },
      { itemId: 'I1', shown: { label: '', faces: [], occurrence: null, ids: [] } },
    ]);
    expect(refreshed).toEqual([]);
    expect(kinds()).toEqual(['user', 'step', 'agent']);
  });

  it('sends what is selected in the 3D model with the message, and says under the message what it was about', async () => {
    const selected: ShownFeatures = {
      label: 'Undrafted Faces',
      faces: [[2], [3], [4], [5]],
      occurrence: 1,
      ids: ['f1'],
    };
    const { all, sent } = deps([
      [{ type: 'text', delta: 'That wall has no draft.' }, { type: 'done' }],
      [{ type: 'text', delta: 'The part costs $1.99.' }, { type: 'done' }],
    ]);
    await sendToAgent('why is this a problem?', part, all, selected);
    expect(sent[0]).toEqual({
      bomItemId: 'I1',
      messages: [{ role: 'user', content: 'why is this a problem?' }],
      about: { ids: ['f1'], occurrence: 1, label: 'Undrafted Faces' },
    });
    expect(of('user')[0]).toMatchObject({
      text: 'why is this a problem?',
      about: 'Undrafted Faces, 2 of 4',
    });
    await sendToAgent('what does it cost?', part, all);
    expect(sent[1]).not.toHaveProperty('about');
    expect(of('user')[1]).not.toHaveProperty('about');
  });

  it("leaves what is lit up in the 3D model alone when the cost's inputs change: the model is the person's own file and is never rebuilt", async () => {
    const { all, shown, refreshed } = deps([
      [{ type: 'change', summary: '50,000 a year', ...changed }, { type: 'done' }],
    ]);
    await sendToAgent('50,000 a year', part, all);
    expect(of('change')[0]).not.toHaveProperty('model');
    expect(shown).toEqual([]);
    expect(refreshed).toEqual(['I1']);
  });

  it("sends the message with what was said so far, and writes the agent's words into the conversation as they come", async () => {
    intakeDraft.setThread(() => [
      { kind: 'user', id: 1, text: 'i want to build costing', files: [] },
      { kind: 'say', id: 2, text: 'This is Car side mirror cover.' },
    ]);
    intakeDraft.setNote('what does it cost?');
    const { all, sent } = deps([
      [
        { type: 'text', delta: 'It costs ' },
        { type: 'text', delta: '$1.99 per part.' },
        { type: 'done' },
      ],
    ]);
    await sendToAgent('  what does it cost?  ', part, all);
    expect(sent).toEqual([
      {
        bomItemId: 'I1',
        messages: [
          { role: 'user', content: 'i want to build costing' },
          { role: 'assistant', content: 'This is Car side mirror cover.' },
          { role: 'user', content: 'what does it cost?' },
        ],
      },
    ]);
    expect(kinds()).toEqual(['user', 'say', 'user', 'agent']);
    expect(thread()[2]).toMatchObject({
      text: 'what does it cost?',
      files: [],
      agent: true,
    });
    expect(of('agent')).toEqual([
      expect.objectContaining({ text: 'It costs $1.99 per part.', streaming: false }),
    ]);
    expect(intakeDraft.get()).toMatchObject({ note: '', working: false });
    expect(agentBusy()).toBe(false);
  });

  it('shows each step in place as it runs and ends, then the change with the stored cost before and after, and has the preview read the part again', async () => {
    const { all, refreshed } = deps([
      [
        {
          type: 'step',
          id: 's1',
          tool: 'get_part',
          title: 'Reading the part',
          state: 'running',
        },
        {
          type: 'step',
          id: 's1',
          tool: 'get_part',
          title: 'Reading the part',
          state: 'done',
          detail: 'Cover',
        },
        {
          type: 'step',
          id: 's2',
          tool: 'change_cost_inputs',
          title: 'Changing the cost inputs',
          state: 'running',
        },
        {
          type: 'step',
          id: 's2',
          tool: 'change_cost_inputs',
          title: 'Changing the cost inputs',
          state: 'done',
          detail: 'Applied (revision 4)',
        },
        { type: 'change', summary: '50,000 a year', ...changed },
        { type: 'text', delta: 'The cost per part went from $1.99 to $1.59.' },
        { type: 'done' },
      ],
    ]);
    await sendToAgent('make it 50,000 a year', part, all);
    expect(kinds()).toEqual(['user', 'step', 'step', 'change', 'agent']);
    expect(of('step').map((s) => [s.title, s.state, s.detail])).toEqual([
      ['Reading the part', 'done', 'Cover'],
      ['Changing the cost inputs', 'done', 'Applied (revision 4)'],
    ]);
    expect(of('change')[0]).toMatchObject({
      itemId: 'I1',
      checkpointId: 'C1',
      summary: '50,000 a year',
      before: changed.before,
      after: changed.after,
      rows: changed.rows,
      warnings: [],
    });
    expect(of('change')[0]).not.toHaveProperty('undone');
    expect(refreshed).toEqual(['I1']);
  });

  it('has the preview read the part again when the chat shows its cost in another currency, and makes no change card: nothing was costed', async () => {
    const { all, refreshed } = deps([
      [
        {
          type: 'step',
          id: 's1',
          tool: 'set_display_currency',
          title: 'Changing the currency',
          state: 'running',
        },
        {
          type: 'step',
          id: 's1',
          tool: 'set_display_currency',
          title: 'Changing the currency',
          state: 'done',
          detail: 'Shown in INR',
        },
        { type: 'display', bomItemId: 'I1', currency: 'INR', symbol: '₹' },
        { type: 'text', delta: 'The cost per part is ₹562.50.' },
        { type: 'done' },
      ],
    ]);
    await sendToAgent('can you show it in rupees', part, all);
    expect(kinds()).toEqual(['user', 'step', 'agent']);
    expect(of('step').map((s) => [s.title, s.state, s.detail])).toEqual([
      ['Changing the currency', 'done', 'Shown in INR'],
    ]);
    expect(refreshed).toEqual(['I1']);
  });

  it('keeps with a change how its cost was shown on each side, for its card', async () => {
    const rupees = {
      currency: 'INR',
      symbol: '₹',
      fromUsd: 89.9,
      note: '1 USD = 89.90 INR, the reference rate of 2026-12-02',
    };
    const display = {
      before: rupees,
      after: {
        ...rupees,
        fromUsd: 83.5,
        note: "1 USD = 83.50 INR, the organization's budget rate",
      },
    };
    const { all } = deps([
      [
        { type: 'change', summary: 'make it in India', ...changed, display },
        { type: 'done' },
      ],
    ]);
    await sendToAgent('make it in India', part, all);
    expect(of('change')[0]?.display).toEqual(display);
  });

  it('keeps a view the chat composed with the conversation, opens it in the panel, and changes nothing of the part', async () => {
    const blocks = [
      {
        kind: 'callout' as const,
        tone: 'warning' as const,
        text: 'The route cannot make the part.',
      },
      {
        kind: 'bars' as const,
        title: 'Cost per part',
        items: [
          { label: 'Route A', value: '$3.50', share: 0.875 },
          { label: 'Route B', value: '$4.00', share: 1 },
        ],
      },
    ];
    const { all, opened, refreshed } = deps([
      [
        {
          type: 'step',
          id: 's1',
          tool: 'show_view',
          title: 'Putting it in the panel',
          state: 'done',
          detail: 'Route A or route B',
        },
        {
          type: 'view',
          bomItemId: 'I1',
          title: 'Route A or route B',
          blocks,
          revision: 3,
        },
        { type: 'text', delta: 'The panel shows the two routes.' },
        { type: 'done' },
      ],
    ]);
    await sendToAgent('compare the two routes', part, all);
    expect(kinds()).toEqual(['user', 'step', 'view', 'agent']);
    const view = of('view')[0];
    expect(view).toMatchObject({
      itemId: 'I1',
      title: 'Route A or route B',
      blocks,
      revision: 3,
    });
    expect(opened).toEqual([{ itemId: 'I1', entryId: view?.id }]);
    expect(refreshed).toEqual([]);
    expect(historyOf(thread()).at(-2)).toEqual({
      role: 'assistant',
      content: '(A view was put in the panel beside the chat: Route A or route B)',
    });
  });

  it('keeps a card the chat made in the conversation, where it is drawn: the panel is not turned, nothing is lit up, and the chat is told what the card says', async () => {
    const holes = {
      label: 'Small holes',
      faces: [[3], [5]],
      occurrence: null,
      ids: ['f1'],
      partial: true as const,
    };
    const blocks = [
      {
        kind: 'list' as const,
        title: 'Findings',
        entries: [
          {
            title: 'Faces without draft',
            text: 'Two faces have too little draft.',
            tone: 'critical' as const,
            tag: 'Critical',
            value: '2 faces',
            shown: {
              label: 'Faces without draft',
              faces: [[0, 1]],
              occurrence: null,
              ids: ['f2'],
              partial: true as const,
            },
          },
          {
            title: 'Small holes',
            text: '',
            tone: 'info' as const,
            tag: 'Minor',
            value: '',
            shown: holes,
          },
        ],
      },
    ];
    const { all, opened, shown, refreshed, sent } = deps([
      [
        {
          type: 'step',
          id: 's1',
          tool: 'show_view',
          title: 'Making a card in the chat',
          state: 'done',
          detail: 'Design for manufacturing',
        },
        {
          type: 'view',
          bomItemId: 'I1',
          title: 'Design for manufacturing',
          place: 'chat',
          blocks,
          revision: 3,
        },
        { type: 'text', delta: 'The card lists what the engine found.' },
        { type: 'done' },
      ],
      [{ type: 'text', delta: 'Open the hole up.' }, { type: 'done' }],
    ]);
    await sendToAgent('any dfm issue i should take care', part, all);
    expect(kinds()).toEqual(['user', 'step', 'view', 'agent']);
    expect(of('view')[0]).toMatchObject({
      itemId: 'I1',
      title: 'Design for manufacturing',
      place: 'chat',
      blocks,
      revision: 3,
    });
    expect(opened).toEqual([]);
    expect(shown).toEqual([]);
    expect(refreshed).toEqual([]);
    await sendToAgent('how do I fix this?', part, all, holes);
    expect(sent.at(-1)).toMatchObject({
      about: { ids: ['f1'], occurrence: null, label: 'Small holes' },
    });
    expect(sent.at(-1)?.messages.at(-3)).toEqual({
      role: 'assistant',
      content:
        '(A card was shown in the chat: Design for manufacturing. Findings: 1. Critical, Faces without draft, 2 faces: Two faces have too little draft. 2. Minor, Small holes)',
    });
  });

  it('starts a new paragraph after a step, so words said before and after a tool are not run together', async () => {
    const { all } = deps([
      [
        { type: 'text', delta: 'One moment.' },
        {
          type: 'step',
          id: 's1',
          tool: 'get_part',
          title: 'Reading the part',
          state: 'done',
        },
        { type: 'text', delta: 'It is ABS.' },
      ],
    ]);
    await sendToAgent('what is it made of?', part, all);
    expect(of('agent').map((a) => a.text)).toEqual(['One moment.', 'It is ABS.']);
  });

  it('shows a question with its answers, and takes the next message as the answer whichever way it is sent', async () => {
    const { all, sent } = deps([
      [
        {
          type: 'question',
          text: 'What quantity a year?',
          options: ['100,000', 'Another number'],
        },
        { type: 'done' },
      ],
      [{ type: 'text', delta: 'Set.' }],
    ]);
    await sendToAgent('double the quantity', part, all);
    expect(of('ask')).toEqual([
      expect.objectContaining({
        text: 'What quantity a year?',
        options: ['100,000', 'Another number'],
      }),
    ]);
    expect(of('ask')[0]).not.toHaveProperty('answered');
    await sendToAgent('100,000', part, all);
    expect(of('ask')[0]).toMatchObject({ answered: true });
    expect(sent[1]?.messages.slice(-3)).toEqual([
      { role: 'user', content: 'double the quantity' },
      { role: 'assistant', content: 'What quantity a year?' },
      { role: 'user', content: '100,000' },
    ]);
  });

  it('says in words why a turn could not be answered, and leaves nothing running', async () => {
    const failing = deps([
      [
        {
          type: 'step',
          id: 's1',
          tool: 'get_part',
          title: 'Reading the part',
          state: 'running',
        },
        { type: 'error', code: 'budget_exhausted' },
      ],
    ]);
    await sendToAgent('what does it cost?', part, failing.all);
    expect(of('say').at(-1)?.text).toBe('The AI allowance for today is used up.');
    expect(of('step')[0]).toMatchObject({ state: 'failed', detail: 'Stopped' });
    intakeDraft.clear();
    const cut = deps([
      [
        { type: 'text', delta: 'The piece cost is made of' },
        { type: 'error', code: 'cut_short' },
      ],
    ]);
    await sendToAgent('what is it made of?', part, cut.all);
    expect(of('say').at(-1)?.text).toMatch(
      /^The answer ran out of room, so what is written above is not whole\./,
    );
    intakeDraft.clear();
    const refused = deps([], {
      turn: () => Promise.reject(new Error('You may not change this part.')),
    });
    await sendToAgent('make it 5', part, refused.all);
    expect(of('say').at(-1)?.text).toBe('You may not change this part.');
    expect(intakeDraft.get().working).toBe(false);
  });

  it('sends nothing for an empty message, or while something is already being worked on', async () => {
    const { all, sent } = deps([[{ type: 'done' }]]);
    await sendToAgent('   ', part, all);
    intakeDraft.setWorking(true);
    await sendToAgent('make it 5', part, all);
    expect(sent).toEqual([]);
    expect(thread()).toEqual([]);
  });

  it('ends the stream when the person stops, says a change may have been applied, and has the preview read the part again', async () => {
    let signal: AbortSignal | undefined;
    const { all, refreshed } = deps([], {
      turn: (_body, onEvent, s) => {
        signal = s;
        onEvent({ type: 'text', delta: 'Setting' });
        return new Promise((_resolve, reject) => {
          s.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        });
      },
    });
    const sending = sendToAgent('make it 50,000 a year', part, all);
    await vi.waitFor(() => {
      expect(agentBusy()).toBe(true);
    });
    expect(intakeDraft.get().working).toBe(true);
    expect(stopAgent()).toBe(true);
    await sending;
    expect(signal?.aborted).toBe(true);
    expect(of('agent')[0]).toMatchObject({ text: 'Setting', streaming: false });
    expect(of('say').at(-1)?.text).toBe(
      'Stopped. If a change was being made, it may have been applied: the preview shows the part as it is now.',
    );
    expect(refreshed).toEqual(['I1']);
    expect(intakeDraft.get().working).toBe(false);
    expect(stopAgent()).toBe(false);
  });
});

describe('what the agent is given of the conversation', () => {
  it("is the person's and the agent's words, its questions and its changes, in order, without the steps and the cards", () => {
    const said: Entry[] = [
      { kind: 'user', id: 1, text: '', files: [new File(['x'], 'mirror.png')] },
      {
        kind: 'step',
        id: 2,
        key: 'read:1',
        title: 'Reviewed mirror.png',
        state: 'done',
        detail: '',
      },
      { kind: 'say', id: 3, text: 'This is a cover.' },
      {
        kind: 'result',
        id: 4,
        result: { projectId: 'P', bomId: 'B', parts: [], cadImported: 0 },
      },
      { kind: 'user', id: 5, text: 'make it 50,000 a year', files: [], agent: true },
      {
        kind: 'change',
        id: 6,
        itemId: 'I1',
        checkpointId: 'C1',
        summary: '50,000 a year',
        before: changed.before,
        after: changed.after,
        rows: [],
        warnings: [],
        undone: true,
      },
      { kind: 'agent', id: 7, text: 'Done.' },
      { kind: 'ask', id: 8, text: 'Which grade?', options: ['ABS'] },
    ];
    expect(historyOf(said)).toEqual([
      { role: 'assistant', content: 'This is a cover.' },
      { role: 'user', content: 'make it 50,000 a year' },
      {
        role: 'assistant',
        content: '(A change was made: 50,000 a year. It was undone since.)',
      },
      { role: 'assistant', content: 'Done.' },
      { role: 'assistant', content: 'Which grade?' },
    ]);
  });

  it('keeps the newest twelve, each cut at what a message may hold', () => {
    const many: Entry[] = Array.from({ length: 20 }, (_, i) => ({
      kind: 'user',
      id: i + 1,
      text: i === 19 ? 'x'.repeat(5000) : `message ${i + 1}`,
      files: [],
    }));
    const history = historyOf(many);
    expect(history).toHaveLength(12);
    expect(history[0]).toEqual({ role: 'user', content: 'message 9' });
    expect(history.at(-1)?.content).toHaveLength(4000);
  });
});

describe('Undo on a change', () => {
  const change = (id: number, checkpointId: string, itemId = 'I1'): Entry => ({
    kind: 'change',
    id,
    itemId,
    checkpointId,
    summary: `change ${id}`,
    before: changed.before,
    after: changed.after,
    rows: [],
    warnings: [],
  });
  beforeEach(() => {
    intakeDraft.clear();
  });

  it('restores the checkpoint, marks the change and every later change of that part undone, says the cost it is back to, and refreshes the preview', async () => {
    intakeDraft.setThread(() => [
      change(1, 'C1'),
      change(2, 'C2', 'I2'),
      change(3, 'C3'),
    ]);
    const restore = vi.fn(() =>
      Promise.resolve({
        ...changed,
        after: changed.before,
        warnings: ['Tooling was priced again.'],
      }),
    );
    const { all, refreshed } = deps([], { restore });
    expect(await undoChange(1, all)).toBeNull();
    expect(restore).toHaveBeenCalledWith('C1', false);
    expect(of('change').map((c) => [c.id, c.undone ?? false])).toEqual([
      [1, true],
      [2, false],
      [3, true],
    ]);
    expect(of('say').at(-1)?.text).toBe(
      'Undone: "change 1". The cost per part is $1.99 again. Tooling was priced again.',
    );
    expect(refreshed).toEqual(['I1']);
    expect(intakeDraft.get().working).toBe(false);
    expect(await undoChange(1, all)).toBeNull();
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('says the cost it is back to in the currency the part is shown in', async () => {
    intakeDraft.setThread(() => [change(1, 'C1')]);
    const rupees = { currency: 'INR', symbol: '₹', fromUsd: 90, note: null };
    const restore = vi.fn(() =>
      Promise.resolve({
        ...changed,
        after: changed.before,
        display: { before: rupees, after: rupees },
      }),
    );
    expect(await undoChange(1, deps([], { restore }).all)).toBeNull();
    expect(of('say').at(-1)?.text).toBe(
      'Undone: "change 1". The cost per part is ₹179.45 again.',
    );
  });

  it('says why it could not be done, offers to undo anyway only when the part was changed elsewhere, and then does so when told', async () => {
    intakeDraft.setThread(() => [change(1, 'C1')]);
    const superseded = Object.assign(
      new Error(
        'The part was changed since, on its own page or in another tab. Undoing now discards that change too.',
      ),
      { code: 'checkpoint_superseded' },
    );
    const restore = vi.fn((_id: string, force?: boolean) =>
      force ? Promise.resolve(changed) : Promise.reject(superseded),
    );
    const { all } = deps([], { restore });
    expect(await undoChange(1, all)).toEqual({ why: superseded.message, canForce: true });
    expect(of('change')[0]).not.toHaveProperty('undone');
    expect(await undoChange(1, all, true)).toBeNull();
    expect(restore).toHaveBeenLastCalledWith('C1', true);
    expect(of('change')[0]).toMatchObject({ undone: true });
    intakeDraft.setThread(() => [change(5, 'C5')]);
    const down = deps([], {
      restore: () => Promise.reject(new Error('The server did not answer.')),
    });
    expect(await undoChange(5, down.all)).toEqual({
      why: 'The server did not answer.',
      canForce: false,
    });
  });
});

describe('retrying a turn that ended without an answer', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const user = (id: number, text: string): Entry => ({
    kind: 'user',
    id,
    text,
    files: [],
    agent: true,
  });
  const say = (id: number, text: string): Entry => ({ kind: 'say', id, text });

  it('repeats the last message to the agent when the turn after it ended with the agent saying why it could not answer', () => {
    expect(
      retryOf([user(1, 'set the batch to 50'), say(2, 'The AI is busy just now.')]),
    ).toBe('set the batch to 50');
  });

  it('offers nothing when the last turn was answered, or the last message was not to the agent', () => {
    expect(
      retryOf([user(1, 'hello'), { kind: 'agent', id: 2, text: 'Hi', streaming: false }]),
    ).toBeNull();
    expect(
      retryOf([
        { kind: 'user', id: 1, text: 'cost this', files: [] },
        say(2, 'Reading the part'),
      ]),
    ).toBeNull();
    expect(retryOf([])).toBeNull();
  });

  it("a retry shows as 'Try again', tells the agent in words only it is given what may be done already, and does not stack the prefix", async () => {
    const first = deps([]);
    intakeDraft.setThread(() => [
      user(1, 'set the batch to 50'),
      say(2, 'The page was reloaded while this was being answered.'),
    ]);
    await sendToAgent(
      retryOf(intakeDraft.get().thread) ?? '',
      part,
      first.all,
      null,
      true,
    );
    const shown = intakeDraft
      .get()
      .thread.filter((e) => e.kind === 'user')
      .at(-1);
    expect(shown?.kind === 'user' && shown.text).toBe('Try again: set the batch to 50');
    const toAgent = first.sent[0]?.messages.at(-1);
    expect(toAgent?.role).toBe('user');
    expect(toAgent?.content).toContain('Try again: set the batch to 50');
    expect(toAgent?.content).toContain(RETRY_HINT);
    intakeDraft.setThread((t) => [...t, say(99, 'The AI is busy just now.')]);
    expect(retryOf(intakeDraft.get().thread)).toBe('set the batch to 50');
  });

  it('an ordinary message carries no retry hint', async () => {
    const plain = deps([]);
    await sendToAgent('set the batch to 50', part, plain.all);
    expect(JSON.stringify(plain.sent[0]?.messages)).not.toContain('retry');
  });
});

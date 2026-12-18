import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NO_BRIEF, type DrawingReading } from '@/lib/api/drawing-readings';
import {
  answerQuestion,
  askQuestion,
  startBuild,
  type BuildDeps,
} from '@/lib/intake/build';
import type { Entry } from '@/lib/intake/conversation';
import { intakeDraft } from '@/lib/intake/draft';
import type { UserEntry } from '@/lib/intake/edit';
import type { IntakePlan } from '@/lib/intake/plan';
import type { IntakeResult } from '@/lib/intake/run';
import { cutBack, holds, putBack, takeBack } from '@/lib/intake/take-back';

const file = (name: string) => new File(['x'], name);
const sending = () => [file('flange.png'), file('flange.step')];
const photo: DrawingReading = {
  isDrawing: true,
  partName: 'Flange with boss',
  partNumber: null,
  revision: null,
  material: null,
  units: null,
  quantity: null,
  process: {
    family: 'machining',
    reason: 'A rectangular flange with a cylindrical boss.',
  },
  shape: null,
  holes: [],
  tightestToleranceMm: null,
  surfaceFinishRaUm: null,
  notes: [],
  unsure: [],
};
const made: IntakeResult = {
  projectId: 'P1',
  bomId: 'B1',
  parts: [{ file: 'flange.png', itemId: 'I1', costed: true, detail: '' }],
  cadImported: 0,
};

function deps(over: Partial<BuildDeps> = {}) {
  const created: IntakePlan[] = [];
  const read = vi.fn((_file: File, _note: string) => Promise.resolve(photo));
  const build: BuildDeps = {
    pick: () => Promise.resolve([]),
    brief: () => Promise.resolve(NO_BRIEF),
    title: () => Promise.resolve('Flange Boss'),
    read,
    groups: ['Machining', 'Plastic Molding'],
    locations: ['India', 'USA'],
    grades: () => Promise.resolve(['Aluminum, ANSI 6061']),
    matchMaterial: (stated) =>
      Promise.resolve({
        found: 'nowhere' as const,
        material: null,
        reason: `"${stated}" is not in the database.`,
        options: [],
      }),
    madeIn: '',
    onePartStep: () => Promise.resolve(true),
    create: (plan) => {
      created.push(plan);
      return Promise.resolve(made);
    },
    ...over,
  };
  const ask = vi.fn((question: string, _drawing?: File) =>
    Promise.resolve({ answer: `Answer to: ${question}`, lookups: [] }),
  );
  return { build, ask, read, created };
}
const draft = () => intakeDraft.get();
const thread = () => draft().thread;
const kinds = () => thread().map((e) => e.kind);
const sent = () => thread().filter((e): e is UserEntry => e.kind === 'user');
const first = () => {
  const entry = sent()[0];
  if (!entry) throw new Error('nothing was sent');
  return entry;
};
const openQuestion = () => {
  const q = thread().find((e) => e.kind === 'question' && e.answer === null);
  if (q?.kind !== 'question') throw new Error('no question is open');
  return q;
};
const taking = (entry: UserEntry, box: 'build' | 'plan' | 'ask' = 'build') => {
  const taken = takeBack(entry, box);
  if (!taken) throw new Error('the message was not taken back');
  return taken;
};

describe('a sent message, taken back to be edited', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });

  it('goes into the prompt box with its files, and the conversation is left as it is until the message is sent again', async () => {
    const { build, read, created } = deps();
    await startBuild('cost this, it is machined', sending(), build);
    expect(kinds()).toEqual(['user', 'step', 'say', 'say', 'question']);
    expect(first()).toMatchObject({ via: 'build' });
    const old = first(),
      asked = openQuestion(),
      was = draft();

    const taken = taking(old, 'ask');
    expect(taken).toMatchObject({ via: 'build', left: false, entry: old });
    expect(thread()).toBe(was.thread);
    expect(draft().build).toBe(was.build);
    expect(draft()).toMatchObject({ note: 'cost this, it is machined', working: false });
    expect(draft().files.map((f) => f.name)).toEqual(['flange.png', 'flange.step']);
    expect(holds(taken)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);

    intakeDraft.setNote('cost this machined flange, 5,000 a year');
    expect(holds(taken)).toBe(true);
    expect(cutBack(taken)).toBe(true);
    expect(thread()).toEqual([]);
    expect(draft().build).toBeNull();
    await startBuild(draft().note, draft().files, build, 'build');
    expect(kinds()).toEqual(['user', 'step', 'say', 'say', 'question']);
    expect(sent()).toHaveLength(1);
    expect(first()).toMatchObject({
      text: 'cost this machined flange, 5,000 a year',
      via: 'build',
    });
    expect(first().files.map((f) => f.name)).toEqual(['flange.png', 'flange.step']);
    expect(read).toHaveBeenLastCalledWith(
      expect.any(File),
      'cost this machined flange, 5,000 a year',
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(openQuestion().id).not.toBe(asked.id);
    expect(draft()).toMatchObject({ note: '', files: [] });
    expect(created).toHaveLength(0);
    expect(holds(taken)).toBe(false);
    expect(putBack(taken)).toBe(false);
    expect(cutBack(taken)).toBe(false);
    expect(sent()).toHaveLength(1);
  });

  it('is cancelled by putting the box back: the conversation and its open question were never touched', async () => {
    const { build } = deps();
    await startBuild('cost this', sending(), build);
    intakeDraft.setNote('Aluminum, ANSI 6061');
    const was = draft(),
      question = openQuestion();

    const taken = taking(first());
    expect(draft()).toMatchObject({ note: 'cost this' });
    intakeDraft.setNote('cost this flange');
    expect(putBack(taken)).toBe(true);
    expect(thread()).toBe(was.thread);
    expect(draft().build).toBe(was.build);
    expect(draft()).toMatchObject({ note: 'Aluminum, ANSI 6061', files: [] });
    expect(
      await answerQuestion(
        question.id,
        { action: 'accept', value: 'Aluminum, ANSI 6061' },
        build,
      ),
    ).toBeNull();
    expect(holds(taken)).toBe(false);
    expect(cutBack(taken)).toBe(false);
  });

  it('says how the message was sent, so the box sends it again the same way: a plan, a question, or to the chat beside a part', async () => {
    const { build, ask } = deps();
    await startBuild('plan this', sending(), build, 'plan');
    expect(takeBack(first(), 'build')).toMatchObject({ via: 'plan' });

    intakeDraft.clear();
    await startBuild('cost this', sending(), build);
    const waiting = openQuestion(),
      state = draft().build;
    await askQuestion('what steel is used for shafts?', [], ask, build.title);
    const question = sent()[1];
    if (!question) throw new Error('the question was not sent');
    const taken = taking(question);
    expect(taken).toMatchObject({ via: 'ask', left: false });
    expect(draft()).toMatchObject({ note: 'what steel is used for shafts?', files: [] });
    expect(cutBack(taken)).toBe(true);
    expect(kinds()).toEqual(['user', 'step', 'say', 'say', 'question']);
    expect(openQuestion().id).toBe(waiting.id);
    expect(draft().build).toBe(state);

    intakeDraft.clear();
    const message: UserEntry = {
      kind: 'user',
      id: 6,
      text: 'make it 50,000 a year',
      files: [],
      agent: true,
    };
    const reply: Entry = { kind: 'agent', id: 7, text: 'It costs $2.00 per part.' };
    intakeDraft.setThread([
      {
        kind: 'user',
        id: 1,
        text: 'cost this',
        files: [file('flange.png')],
        via: 'build',
      },
      { kind: 'result', id: 5, result: made },
      message,
      reply,
    ]);
    const toPart = taking(message);
    expect(toPart).toMatchObject({ via: 'agent', left: false });
    expect(cutBack(toPart)).toBe(true);
    expect(kinds()).toEqual(['user', 'result']);
    expect(draft()).toMatchObject({ note: 'make it 50,000 a year', files: [] });

    intakeDraft.clear();
    intakeDraft.setThread([
      { kind: 'user', id: 1, text: 'cost this', files: [file('flange.png')] },
      { kind: 'say', id: 2, text: 'This is a picture of a part.' },
    ]);
    expect(takeBack(first(), 'plan')).toMatchObject({ via: 'plan' });
  });

  it('takes back a message that parts were already made from, and says the project that was made is left as it is', async () => {
    const { build, created } = deps();
    await startBuild('cost this', [file('flange.png')], build);
    for (let asked = 0; asked < 12 && draft().build; asked++)
      await answerQuestion(openQuestion().id, { action: 'skip' }, build);
    expect(created).toHaveLength(1);
    expect(kinds()).toContain('result');
    const was = draft();

    const taken = taking(first());
    expect(taken).toMatchObject({ via: 'build', left: true });
    expect(thread()).toBe(was.thread);
    expect(draft()).toMatchObject({ note: 'cost this' });
    expect(draft().files.map((f) => f.name)).toEqual(['flange.png']);

    expect(putBack(taken)).toBe(true);
    expect(thread()).toBe(was.thread);
    expect(draft()).toMatchObject({ note: '', files: [] });

    const again = taking(first());
    expect(cutBack(again)).toBe(true);
    expect(thread()).toEqual([]);
    expect(created).toHaveLength(1);
  });

  it('is still edited when the conversation changes meanwhile, and is sent in place of the old conversation, never below it', async () => {
    const { build, created } = deps();
    await startBuild('cost this', [file('flange.png')], build);
    for (let asked = 0; asked < 12 && draft().build; asked++)
      await answerQuestion(openQuestion().id, { action: 'skip' }, build);
    expect(created).toHaveLength(1);

    const taken = taking(first());
    intakeDraft.setThread((entries) =>
      entries.map((e) => (e.kind === 'result' ? { ...e, restored: true } : e)),
    );
    intakeDraft.setThread((entries) => [...entries]);
    expect(holds(taken)).toBe(true);
    expect(cutBack(taken)).toBe(true);
    expect(thread()).toEqual([]);
    await startBuild(draft().note, draft().files, build, 'build');
    expect(sent()).toHaveLength(1);
  });

  it('changes nothing where the message may not be edited', async () => {
    const { build } = deps();
    await startBuild('cost this', [file('flange.png')], build);
    const prompt = first();

    intakeDraft.setWorking(true);
    expect(takeBack(prompt, 'build')).toBeNull();
    intakeDraft.setWorking(false);

    const message: UserEntry = {
      kind: 'user',
      id: 96,
      text: 'make it 50,000 a year',
      files: [],
      agent: true,
    };
    intakeDraft.setThread((entries) => [
      ...entries,
      { kind: 'result', id: 95, result: made },
      message,
      {
        kind: 'change',
        id: 97,
        itemId: 'I1',
        checkpointId: 'C1',
        summary: '50,000 a year',
        rows: [],
        warnings: [],
        before: { total: 2, material: 1, process: 1, setup: 0, tooling: 0 },
        after: { total: 1.5, material: 1, process: 0.5, setup: 0, tooling: 0 },
      },
    ]);
    const before = draft();
    expect(takeBack(message, 'build')).toBeNull();
    expect(draft()).toBe(before);
  });

  it('does not take a question back while a plan waits to be checked, but does take back the message the plan came from', async () => {
    const { build, ask } = deps();
    await startBuild('plan this', [file('flange.png')], build, 'plan');
    await askQuestion('what steel is used for shafts?', [], ask, build.title);
    for (let asked = 0; asked < 12 && draft().build?.review === 'asking'; asked++)
      await answerQuestion(openQuestion().id, { action: 'skip' }, build);
    expect(draft().build?.review).toBe('ready');
    const question = sent()[1];
    if (!question) throw new Error('the question was not sent');
    expect(takeBack(question, 'plan')).toBeNull();
    const taken = taking(first(), 'plan');
    expect(cutBack(taken)).toBe(true);
    expect(draft().build).toBeNull();
    expect(thread()).toEqual([]);
  });
});

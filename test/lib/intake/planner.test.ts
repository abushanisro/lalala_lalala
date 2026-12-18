import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  NO_BRIEF,
  type DrawingReading,
  type ProcessReview,
} from '@/lib/api/drawing-readings';
import type { PlanEvent, PlanState, WrittenPlan } from '@/lib/api/intake-plans';
import {
  answerQuestion,
  approveProcesses,
  askQuestion,
  createPlanned,
  startBuild,
  stopBuild,
  tellPlan,
  type BuildDeps,
} from '@/lib/intake/build';
import type { Entry } from '@/lib/intake/conversation';
import { intakeDraft, type BuildState } from '@/lib/intake/draft';
import { whyNotEditable } from '@/lib/intake/edit';
import type { IntakePlan, PlanPart } from '@/lib/intake/plan';
import {
  PLANNER_SKIP,
  askedInWords,
  planFromWritten,
  plannerFits,
  plannerMessages,
  plannerQuestion,
  plannerState,
  stopPlanner,
} from '@/lib/intake/planner';
import type { IntakeEvent, IntakeResult, Made } from '@/lib/intake/run';

const file = (name: string) => new File(['x'], name);
const photo: DrawingReading = {
  isDrawing: true,
  partName: null,
  partNumber: null,
  revision: null,
  material: null,
  units: null,
  quantity: null,
  process: { family: 'machining', reason: 'A plate with a bored boss.' },
  shape: null,
  holes: [],
  tightestToleranceMm: null,
  surfaceFinishRaUm: null,
  notes: [],
  unsure: ['No material is given.', 'The bore tolerance is not legible.'],
};
const written: WrittenPlan = {
  part: {
    name: 'Flange Boss',
    processGroup: 'Machining',
    materialGrade: 'Aluminum, ANSI 6061',
    location: 'India',
    annualVolume: 1000,
    productionLifeYears: 5,
  },
  understood: 'A machined aluminium flange with a bored boss.',
  decisions: [
    {
      what: 'Process group',
      value: 'Machining',
      from: 'you',
      why: 'You wrote that it is made by machining.',
    },
    {
      what: 'Material',
      value: 'Aluminum, ANSI 6061',
      from: 'web',
      why: 'The usual alloy of flange shaft supports.',
    },
  ],
  costing:
    'A 6061 block is milled around the boss, and the bore and the holes are drilled.',
  open: ['The bore tolerance could not be read.'],
  sources: [{ title: 'Flange shaft supports', url: 'https://example.com/supports' }],
};
const question = {
  text: 'Which aluminium is it?',
  why: 'It sets the price of the stock.',
  options: [
    { label: 'Aluminum, ANSI 6061', why: 'The usual alloy of machined flanges.' },
    { label: 'Aluminum, ANSI 7075', why: 'For a highly loaded one.' },
  ],
};
const ASKED =
  'I asked: Which aluminium is it?\nThe answers I offered, the first my recommendation:\n1. Aluminum, ANSI 6061: The usual alloy of machined flanges.\n2. Aluminum, ANSI 7075: For a highly loaded one.';
const made: IntakeResult = {
  projectId: 'P1',
  bomId: 'B1',
  parts: [{ file: 'Pasted image 1.png', itemId: 'I1', costed: true, detail: '' }],
  cadImported: 0,
};

function deps(turns: PlanEvent[][], over: Partial<BuildDeps> = {}) {
  const sent: { state: PlanState; file: File | undefined }[] = [];
  const created: IntakePlan[] = [];
  let turn = 0;
  const all: BuildDeps = {
    pick: () => Promise.resolve([]),
    brief: () => Promise.resolve({ ...NO_BRIEF, process: 'machining' }),
    title: () => Promise.resolve('Flange Boss'),
    read: () => Promise.resolve(photo),
    groups: ['Die Casting', 'Machining', 'Plastic Molding'],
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
    planner: (state, drawing, onEvent) => {
      sent.push({ state, file: drawing });
      for (const event of turns[Math.min(turn, turns.length - 1)] ?? []) onEvent(event);
      turn++;
      return Promise.resolve();
    },
    ...over,
  };
  return { all, sent, created };
}
const draft = () => intakeDraft.get();
const thread = () => draft().thread;
const kinds = () => thread().map((entry) => entry.kind);
const openQuestion = () => {
  const q = thread().find((e) => e.kind === 'question' && e.answer === null);
  if (q?.kind !== 'question') throw new Error('no question is open');
  return q;
};
const sending = () => [file('Pasted image 1.png'), file('flange.step')];
const start = (all: BuildDeps) =>
  startBuild('What would this part cost? It is machined.', sending(), all, 'plan');

describe('what the planner is sent and what comes of its plan', () => {
  const part = (over: Partial<PlanPart> = {}): PlanPart => ({
    file: 'Pasted image 1.png',
    name: 'Pasted image 1',
    partNumber: 'Pasted image 1',
    quantity: 1,
    materialRead: null,
    grade: null,
    processGroup: 'Machining',
    processReason: 'seen',
    shape: null,
    holes: [],
    unsure: [],
    model: 'flange.step',
    ...over,
  });
  const drawn = (): PlanPart => {
    const { model: _model, ...only } = part();
    return only;
  };
  const job = (parts: PlanPart[], cadFiles: string[] = []): IntakePlan => ({
    projectName: 'Flange',
    bomName: 'Parts from drawings',
    location: '',
    annualVolume: null,
    batchSize: null,
    parts,
    cadFiles,
  });

  it('plans one part that has its own CAD file: a job of several files, or of CAD files, keeps the fixed questions, and a part with only a picture is not planned', () => {
    expect(plannerFits(job([part()]))).toBe(true);
    expect(plannerFits(job([drawn()]))).toBe(false);
    expect(plannerFits(job([part(), part({ file: 'b.png' })]))).toBe(false);
    expect(plannerFits(job([part()], ['a.step']))).toBe(false);
    expect(plannerFits(job([]))).toBe(false);
  });

  it("shows a question of the planner as the conversation's question: its answers with their reasons, the first recommended, any typed answer taken", () => {
    expect(plannerQuestion(question)).toEqual({
      need: { kind: 'ask', part: null },
      text: 'Which aluminium is it?',
      hint: 'It sets the price of the stock.',
      options: [
        { value: 'Aluminum, ANSI 6061', why: 'The usual alloy of machined flanges.' },
        { value: 'Aluminum, ANSI 7075', why: 'For a highly loaded one.' },
      ],
      pick: 'Aluminum, ANSI 6061',
      choices: [],
      skip: 'Skip, and the planner decides it and says what it assumed.',
    });
  });

  it('gives the planner the conversation in words, from the message that began the plan: what it asked with the answers, and a plan it wrote', () => {
    const asked = (
      id: number,
      answer: Extract<Entry, { kind: 'question' }>['answer'],
    ): Entry => ({ kind: 'question', id, question: plannerQuestion(question), answer });
    const said: Entry[] = [
      { kind: 'user', id: 1, text: 'an older question', files: [], via: 'ask' },
      {
        kind: 'user',
        id: 2,
        text: 'What would this part cost? It is machined.',
        files: [file('a.png')],
        via: 'plan',
      },
      {
        kind: 'step',
        id: 3,
        key: 'read:2:a.png',
        title: 'Reviewed a.png',
        state: 'done',
        detail: '',
      },
      { kind: 'say', id: 4, text: 'This is a picture of a part.' },
      { kind: 'agent', id: 5, text: 'I looked up the materials.' },
      asked(6, { action: 'accept', value: 'Aluminum, ANSI 6061' }),
      asked(7, { action: 'skip' }),
      {
        kind: 'plan',
        id: 8,
        written: {
          ...written,
          part: {
            ...written.part,
            size: { kind: 'block', lengthMm: 100, widthMm: 62, heightMm: 34 },
            wallMm: null,
          } as WrittenPlan['part'],
        },
      },
      {
        kind: 'user',
        id: 9,
        text: 'make it 5,000 a year',
        files: [],
        via: 'plan',
        to: 'planner',
      },
    ];
    expect(plannerMessages(said)).toEqual([
      { role: 'user', content: 'What would this part cost? It is machined.' },
      { role: 'assistant', content: `I looked up the materials.\n\n${ASKED}` },
      { role: 'user', content: 'Aluminum, ANSI 6061' },
      { role: 'assistant', content: ASKED },
      { role: 'user', content: PLANNER_SKIP },
      {
        role: 'assistant',
        content:
          'I wrote this plan: {"name":"Flange Boss","processGroup":"Machining","materialGrade":"Aluminum, ANSI 6061","location":"India","annualVolume":1000,"productionLifeYears":5}',
      },
      { role: 'user', content: 'make it 5,000 a year' },
    ]);
    expect(
      plannerMessages([
        { kind: 'user', id: 1, text: '', files: [file('a.png')], via: 'plan' },
      ]),
    ).toEqual([{ role: 'user', content: 'Plan the cost of this part.' }]);
    expect(
      plannerMessages([
        { kind: 'user', id: 1, text: 'cost this', files: [], via: 'build' },
      ]),
    ).toEqual([{ role: 'user', content: 'cost this' }]);
    expect(
      plannerMessages([
        { kind: 'user', id: 1, text: 'what is this?', files: [], via: 'ask' },
      ]),
    ).toEqual([]);
  });

  it('reminds the planner of a question with the answers it offered, each with the start of its reason, within what one turn may be', () => {
    expect(askedInWords({ text: 'How many a year?', options: [] })).toBe(
      'I asked: How many a year?',
    );
    const long =
      'It is the usual alloy of machined flanges of this size, by the two pages found. It also machines well and is stocked everywhere, which keeps the lead time short.';
    expect(
      askedInWords({
        text: 'Which alloy?',
        options: [{ value: '6061', why: long }, { value: '7075' }],
      }),
    ).toBe(
      'I asked: Which alloy?\nThe answers I offered, the first my recommendation:\n1. 6061: It is the usual alloy of machined flanges of this size, by the two pages found.\n2. 7075',
    );
    const cut = askedInWords({
      text: 'Which?',
      options: [{ value: 'A', why: 'word '.repeat(60).trim() }],
    });
    expect(cut.endsWith('word…')).toBe(true);
    expect(cut.split('\n').at(-1)?.length).toBeLessThanOrEqual(3 + 140);
    const turns = plannerMessages([
      { kind: 'user', id: 1, text: 'cost this', files: [], via: 'plan' },
      { kind: 'agent', id: 2, text: 'thinking aloud '.repeat(400) },
      { kind: 'question', id: 3, question: plannerQuestion(question), answer: null },
    ]);
    expect(turns[1]?.content.length).toBeLessThanOrEqual(3900);
    expect(turns[1]?.content.endsWith(ASKED)).toBe(true);
    expect(turns[1]?.content).toContain('…\n\nI asked:');
  });

  it("tells the planner what is known of the part, what the person's words state, and what the platform can cost with", () => {
    const build: BuildState = {
      plan: job([
        part({
          name: 'Flange Boss',
          unsure: ['No material is given.'],
          shape: { kind: 'block', lengthMm: 100, widthMm: 62, heightMm: 34 },
          holes: [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }],
        }),
      ]),
      files: [],
      reads: {},
      closed: [],
      stated: {
        ...NO_BRIEF,
        process: 'machining',
        annualVolume: 5000,
        location: 'India',
      },
      review: 'asking',
      planner: { searchesUsed: 2, sources: written.sources },
    };
    const said: Entry[] = [
      { kind: 'user', id: 1, text: 'cost this', files: [], via: 'plan' },
      {
        kind: 'say',
        id: 2,
        text: 'This is a picture of a part. A plate with a bored boss.',
        points: 'A picture of a part\n- No material and no overall size given.',
      },
    ];
    expect(
      plannerState(said, build, {
        groups: ['Machining'],
        locations: ['India', 'USA'],
        webResearch: false,
      }),
    ).toEqual({
      messages: [{ role: 'user', content: 'cost this' }],
      part: {
        file: 'Pasted image 1.png',
        name: 'Flange Boss',
        seen: 'This is a picture of a part. A plate with a bored boss.',
        unsure: ['No material is given.'],
        materialRead: '',
        sizeRead: 'Block 100 × 62 × 34 mm, 4 holes',
        model: 'flange.step',
        stated: ['made by Machining', '5,000 a year', 'made in India'],
      },
      processGroups: ['Machining'],
      locations: ['India', 'USA'],
      searchesUsed: 2,
      sources: written.sources,
      webResearch: false,
    });
    const work = {
      lookups: [
        { looked: 'Raw Materials: "6061", 1 record', found: 'Aluminum, ANSI 6061' },
      ],
      searches: [
        {
          query: 'flange shaft support sizes',
          found: 'Commonly 100 mm long.',
          pages: written.sources,
        },
      ],
    };
    expect(
      plannerState(
        said,
        { ...build, planner: { searchesUsed: 2, sources: written.sources, work } },
        { groups: ['Machining'], locations: ['India', 'USA'], webResearch: true },
      ).work,
    ).toEqual(work);
  });

  it("makes the job the platform creates from a written plan, keeping the part's CAD file as its model and what was read from the drawing as it was read", () => {
    const read = {
      shape: { kind: 'block' as const, lengthMm: 100, widthMm: 62, heightMm: 34 },
      holes: [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }],
    };
    const before = job([part(read)]);
    const after = planFromWritten(before, written);
    expect(after).toMatchObject({
      location: 'India',
      annualVolume: 1000,
      productionLifeYears: 5,
      projectName: 'Flange',
    });
    expect(after.parts[0]).toEqual({
      ...part(read),
      name: 'Flange Boss',
      processGroup: 'Machining',
      processReason: 'You wrote that it is made by machining.',
      grade: 'Aluminum, ANSI 6061',
    });
    const named = planFromWritten(before, {
      ...written,
      part: {
        ...written.part,
        processGroup: 'Plastic Molding',
        process: 'Vacuum Casting',
      },
    });
    expect(named.parts[0]).toMatchObject({
      processGroup: 'Plastic Molding',
      process: 'Vacuum Casting',
    });
    expect(planFromWritten(named, written).parts[0]?.process).toBeUndefined();
    const older = {
      ...written,
      part: {
        ...written.part,
        size: { kind: 'round', diameterMm: 40, lengthMm: 120 },
        wallMm: 3,
      } as WrittenPlan['part'],
    };
    expect(planFromWritten(before, older).parts[0]).toMatchObject({
      ...read,
      model: 'flange.step',
    });
    expect(planFromWritten(before, older).parts[0]).not.toHaveProperty('sizeAssumed');
    expect(
      planFromWritten(job([part({ name: 'MOUNTING FLANGE' })]), written).parts[0]?.name,
    ).toBe('MOUNTING FLANGE');
  });
});

describe('Plan mode with the planner', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const WORK = {
    lookups: [
      { looked: 'Raw Materials: "6061", 1 record', found: 'Aluminum, ANSI 6061' },
    ],
    searches: [
      {
        query: 'flange shaft support sizes',
        found: 'Commonly 100 mm long.',
        pages: written.sources,
      },
    ],
  };

  it('hands the build to the planner once the file is read: its steps, its words and its question join the conversation', async () => {
    const { all, sent } = deps([
      [
        {
          type: 'step',
          id: 's1',
          tool: 'search_web',
          title: 'Searched the web',
          state: 'done',
          detail: 'flange shaft support sizes',
        },
        { type: 'searches', used: 1, sources: written.sources },
        { type: 'work', work: { lookups: [], searches: WORK.searches } },
        {
          type: 'step',
          id: 's2',
          tool: 'search_raw_materials',
          title: 'Looking up Raw Materials',
          state: 'running',
        },
        {
          type: 'step',
          id: 's2',
          tool: 'search_raw_materials',
          title: 'Looked up Raw Materials: "6061", 1 record',
          state: 'done',
        },
        { type: 'work', work: WORK },
        { type: 'text', delta: 'I looked up what this ' },
        { type: 'text', delta: 'kind of part is.' },
        { type: 'question', question },
        { type: 'done' },
      ],
    ]);
    await start(all);
    expect(kinds()).toEqual([
      'user',
      'step',
      'say',
      'say',
      'say',
      'step',
      'step',
      'agent',
      'question',
    ]);
    expect(thread()[3]).toMatchObject({
      kind: 'say',
      text: 'flange.step is the 3D model of Pasted image 1: the part is analysed and costed from it, and Pasted image 1.png is kept with it as its drawing.',
    });
    expect(
      thread()
        .filter((e): e is Extract<Entry, { kind: 'step' }> => e.kind === 'step')
        .map((e) => `${e.title}${e.detail ? `: ${e.detail}` : ''}`),
    ).toEqual([
      'Reviewed Pasted image 1.png',
      'Searched the web: flange shaft support sizes',
      'Looked up Raw Materials: "6061", 1 record',
    ]);
    expect(thread()[7]).toEqual({
      kind: 'agent',
      id: expect.any(Number) as number,
      text: 'I looked up what this kind of part is.',
      streaming: false,
    });
    expect(openQuestion().question).toEqual(plannerQuestion(question));
    expect(draft()).toMatchObject({
      working: false,
      build: {
        review: 'asking',
        planner: { searchesUsed: 1, sources: written.sources, work: WORK },
      },
    });
    expect(sent[0]?.file?.name).toBe('Pasted image 1.png');
    expect(sent[0]?.state).toMatchObject({
      messages: [{ role: 'user', content: 'What would this part cost? It is machined.' }],
      part: {
        name: 'Flange Boss',
        model: 'flange.step',
        sizeRead: '',
        stated: ['made by Machining'],
        unsure: photo.unsure,
      },
      searchesUsed: 0,
      webResearch: true,
      processGroups: ['Die Casting', 'Machining', 'Plastic Molding'],
    });
    const WHOLE =
      'This is a picture of a part. A plate with a bored boss. It names no material. It gives no overall size. Not clear to me: No material is given. The bore tolerance is not legible.';
    expect(thread()[2]).toMatchObject({
      kind: 'say',
      text: WHOLE,
      points:
        'A picture of a part\n- No material and no overall size given.\n- 2 points to check, first: No material is given.',
    });
    expect(sent[0]?.state.part.seen).toBe(WHOLE);
  });

  it("sends what the planner looked up and searched back with the plan's next turn, and keeps it when the count of searches is told after it", async () => {
    const later = {
      lookups: [
        ...WORK.lookups,
        {
          looked: 'Process: "vacuum casting", 4 of 96 records',
          found: 'No process is named "vacuum casting".',
        },
      ],
      searches: WORK.searches,
    };
    const { all, sent } = deps([
      [
        { type: 'work', work: WORK },
        { type: 'searches', used: 1, sources: written.sources },
        { type: 'question', question },
      ],
      [
        { type: 'work', work: later },
        { type: 'question', question: { ...question, text: 'How many a year?' } },
      ],
      [
        { type: 'text', delta: 'Here is the plan.' },
        { type: 'plan', plan: written },
      ],
    ]);
    await start(all);
    expect(sent[0]?.state.work).toBeUndefined();
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'Aluminum, ANSI 6061' },
      all,
    );
    expect(sent[1]?.state).toMatchObject({
      searchesUsed: 1,
      sources: written.sources,
      work: WORK,
    });
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    expect(sent[2]?.state.work).toEqual(later);
  });

  it('answers a question to the planner, chosen, typed or skipped, and goes on to the written plan', async () => {
    const { all, sent, created } = deps([
      [{ type: 'question', question }],
      [{ type: 'question', question: { ...question, text: 'Which material?' } }],
      [
        { type: 'text', delta: 'Here is the plan.' },
        { type: 'plan', plan: written },
      ],
    ]);
    await start(all);
    expect(
      await answerQuestion(openQuestion().id, { action: 'accept', value: '  ' }, all),
    ).toBe('Choose an answer, or type your own.');
    expect(
      await answerQuestion(
        openQuestion().id,
        { action: 'accept', value: ' 6082, as on the old drawing ' },
        all,
      ),
    ).toBeNull();
    expect(sent[1]?.state.messages.slice(-2)).toEqual([
      { role: 'assistant', content: ASKED },
      { role: 'user', content: '6082, as on the old drawing' },
    ]);
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    expect(sent[2]?.state.messages.at(-1)).toEqual({
      role: 'user',
      content: PLANNER_SKIP,
    });
    expect(kinds().slice(-2)).toEqual(['agent', 'plan']);
    expect(draft().build).toMatchObject({
      review: 'ready',
      plan: {
        location: 'India',
        annualVolume: 1000,
        parts: [
          {
            grade: 'Aluminum, ANSI 6061',
            processGroup: 'Machining',
            model: 'flange.step',
            shape: null,
          },
        ],
      },
    });
    expect(created).toHaveLength(0);
    await createPlanned(all);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      location: 'India',
      productionLifeYears: 5,
      parts: [
        { name: 'Flange Boss', grade: 'Aluminum, ANSI 6061', model: 'flange.step' },
      ],
    });
    expect(kinds()).toContain('result');
  });

  it("shows the planner's review of processes, and tells it what was approved before it plans on", async () => {
    const review: ProcessReview = {
      suggestions: [
        {
          part: 'Flange Boss',
          refs: ['flange.step'],
          understood: 'A plate with a bored boss.',
          options: [
            {
              processGroup: 'Machining',
              why: 'You wrote it is machined.',
              available: true,
            },
            {
              processGroup: 'Die Casting',
              why: 'It would cast well; the die does not pay back at this quantity.',
              available: true,
            },
            {
              processGroup: 'Forging',
              why: 'A forged blank is stronger, and still machined after.',
              available: false,
            },
          ],
        },
      ],
      sources: [],
    };
    const { all, sent, created } = deps([
      [
        { type: 'text', delta: 'Here is how it could be made.' },
        { type: 'processes', review },
        { type: 'done' },
      ],
      [{ type: 'plan', plan: written }],
    ]);
    await start(all);
    expect(kinds().slice(-2)).toEqual(['agent', 'processes']);
    const shown = thread().at(-1);
    if (shown?.kind !== 'processes') throw new Error('no review is shown');
    expect(shown).toMatchObject({ from: 'planner', review });
    expect(draft()).toMatchObject({ working: false, build: { review: 'asking' } });
    expect(sent).toHaveLength(1);
    expect(await approveProcesses(shown.id, ['Forging'], all)).toBeNull();
    expect(thread().find((e) => e.kind === 'processes')).toMatchObject({
      approved: ['Machining'],
    });
    expect(sent[1]?.state.messages.slice(-2)).toEqual([
      {
        role: 'assistant',
        content:
          "Here is how it could be made.\n\nI gave these processes to review, each part's first my recommendation:\n- Flange Boss [flange.step]: Machining, Die Casting, Forging (not available here)",
      },
      {
        role: 'user',
        content: 'I approve these processes:\n- Flange Boss [flange.step]: Machining',
      },
    ]);
    expect(kinds().at(-1)).toBe('plan');
    expect(created).toHaveLength(0);
  });

  it('takes a correction typed while the plan waits: the planner is told the plan it wrote, and writes it again', async () => {
    const corrected = { ...written, part: { ...written.part, annualVolume: 5000 } };
    const { all, sent } = deps([
      [{ type: 'plan', plan: written }],
      [{ type: 'plan', plan: corrected }],
    ]);
    await start(all);
    expect(draft().build?.review).toBe('ready');
    await tellPlan(' make it 5,000 a year ', all);
    expect(thread().at(-2)).toMatchObject({
      kind: 'user',
      text: 'make it 5,000 a year',
      via: 'plan',
      to: 'planner',
    });
    expect(sent[1]?.state.messages.slice(-2)).toEqual([
      {
        role: 'assistant',
        content: expect.stringContaining(
          'I wrote this plan: {"name":"Flange Boss"',
        ) as string,
      },
      { role: 'user', content: 'make it 5,000 a year' },
    ]);
    expect(thread().filter((e) => e.kind === 'plan')).toHaveLength(2);
    expect(draft().build).toMatchObject({
      review: 'ready',
      plan: { annualVolume: 5000 },
    });
    const [first, correction] = thread().filter((e) => e.kind === 'user');
    expect(whyNotEditable(thread(), correction?.id ?? 0, false)).toBe(
      'A correction of the plan is not edited. Type the next correction below.',
    );
    expect(whyNotEditable(thread(), first?.id ?? 0, false)).toBeNull();
  });

  it('takes what is typed while a question is open as its answer', async () => {
    const { all, sent } = deps([
      [{ type: 'question', question }],
      [{ type: 'plan', plan: written }],
    ]);
    await start(all);
    await tellPlan('it is 6082', all);
    expect(thread().filter((e) => e.kind === 'user')).toHaveLength(1);
    expect(thread().find((e) => e.kind === 'question')).toMatchObject({
      answer: { action: 'accept', value: 'it is 6082' },
    });
    expect(sent[1]?.state.messages.at(-1)).toEqual({
      role: 'user',
      content: 'it is 6082',
    });
  });

  it('says why when the planner fails or cannot be reached, and creates nothing', async () => {
    const failed = deps([[{ type: 'error', code: 'budget_exhausted' }]]);
    await start(failed.all);
    expect(thread().at(-1)).toEqual({
      kind: 'say',
      id: expect.any(Number) as number,
      text: 'The AI allowance for today is used up.',
    });
    expect(draft().working).toBe(false);
    intakeDraft.clear();
    const cut = deps([
      [
        { type: 'text', delta: 'The question I would ask is whether' },
        { type: 'error', code: 'cut_short' },
      ],
    ]);
    await start(cut.all);
    expect(thread().at(-1)).toMatchObject({
      kind: 'say',
      text: expect.stringMatching(
        /^The planner ran out of room before it asked its question or wrote the plan.*Nothing was created\. Say "go on"/,
      ) as string,
    });
    expect(cut.created).toHaveLength(0);
    intakeDraft.clear();
    const down = deps([], {
      planner: () => Promise.reject(new Error('The planner could not be reached.')),
    });
    await start(down.all);
    expect(thread().at(-1)).toMatchObject({
      kind: 'say',
      text: 'The planner could not be reached.',
    });
    expect(down.created).toHaveLength(0);
  });

  it('stops a turn under way: what was running is marked stopped, and nothing was created', async () => {
    let release: () => void = () => undefined;
    const { all } = deps([], {
      planner: (_state, _file, onEvent, signal) =>
        new Promise<void>((resolve, reject) => {
          onEvent({
            type: 'step',
            id: 's1',
            tool: 'web_search',
            title: 'Searching the web',
            state: 'running',
          });
          onEvent({ type: 'text', delta: 'Looking' });
          signal.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
          release = resolve;
        }),
    });
    const running = start(all);
    await vi.waitFor(() => {
      expect(kinds()).toContain('agent');
    });
    expect(stopPlanner()).toBe(true);
    await running;
    release();
    expect(
      thread().find((e) => e.kind === 'step' && e.title === 'Searching the web'),
    ).toMatchObject({ state: 'failed', detail: 'Stopped' });
    expect(thread().find((e) => e.kind === 'agent')).toMatchObject({ streaming: false });
    expect(thread().at(-1)).toMatchObject({
      kind: 'say',
      text: 'Stopped. Nothing was created. Say what to do next, or start over.',
    });
    expect(draft().working).toBe(false);
    expect(stopPlanner()).toBe(false);
  });

  it('keeps the fixed questions for a job of several parts, in Build mode, and where the page has no planner', async () => {
    const two = deps([[{ type: 'question', question }]]);
    await startBuild(
      'cost these',
      [
        file('bracket.png'),
        file('bracket.step'),
        file('flange.png'),
        file('flange.step'),
      ],
      two.all,
      'plan',
    );
    expect(two.sent).toHaveLength(0);
    expect(draft().build).not.toHaveProperty('planner');
    expect(draft().build?.plan.parts.map((part) => part.model)).toEqual([
      'bracket.step',
      'flange.step',
    ]);
    intakeDraft.clear();
    const build = deps([[{ type: 'question', question }]]);
    await startBuild('cost this', [file('a.png'), file('a.step')], build.all, 'build');
    expect(build.sent).toHaveLength(0);
    intakeDraft.clear();
    const { planner: _planner, ...without } = deps([]).all;
    await startBuild('cost this', [file('a.png'), file('a.step')], without, 'plan');
    expect(openQuestion().question.need.kind).toBe('grade');
  });

  it('does not plan a part that has only a picture: it has no CAD file, so the planner is never asked; its size is, and skipped it has no cost', async () => {
    const { all, sent, created } = deps([[{ type: 'question', question }]]);
    await startBuild(
      'What would this part cost? It is machined.',
      [file('Pasted image 1.png')],
      all,
      'plan',
    );
    expect(sent).toHaveLength(0);
    expect(draft().build).not.toHaveProperty('planner');
    expect(
      thread().flatMap((e) => (e.kind === 'question' ? [e.question.need.kind] : [])),
    ).toEqual(['overall']);
    expect(
      thread().some(
        (e) =>
          e.kind === 'say' &&
          e.text.includes(
            'has no CAD file and its drawing does not settle its overall size',
          ),
      ),
    ).toBe(true);
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    while (thread().some((e) => e.kind === 'question' && e.answer === null))
      await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    expect(draft().build?.review).toBe('ready');
    expect(created).toHaveLength(0);
    await createPlanned(all);
    expect(created).toHaveLength(1);
    expect(created[0]?.parts[0]).not.toHaveProperty('model');
  });
});

describe('a zip planned before anything is created', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const report = {
    status: 'complete' as const,
    inputs: [],
    problems: [],
    parts: [
      {
        id: '0:2',
        name: 'Sleeve',
        quantityTotal: 1,
        volumeMm3: 450_000,
        boundingBox: { length: 180, width: 120, height: 120 },
      },
      {
        id: '0:3',
        name: 'Flange',
        quantityTotal: 2,
        volumeMm3: 300_000,
        boundingBox: { length: 160, width: 160, height: 20 },
      },
    ],
    assembly: [
      {
        definition: '0:1',
        name: 'Liner',
        kind: 'assembly' as const,
        quantity: 1,
        file: 'liner.step',
        children: [],
      },
    ],
  };
  const plan = {
    name: 'Cylinder liner',
    location: 'India',
    annualVolume: 5000,
    productionLifeYears: 5,
    fallback: { processGroup: 'Machining', materialGrade: 'Aluminum, ANSI 6061' },
    parts: [
      {
        key: '0:2',
        processGroup: 'Die Casting',
        materialGrade: 'Generic Aluminum, AA 380',
        why: 'A thick round sleeve is cast.',
      },
    ],
    understood: 'A two-part liner.',
    decisions: [],
    costing: 'Cast and machined.',
    open: [],
    sources: [],
  };
  const holding = (outcome: 'analysed' | 'failed' = 'analysed') => {
    let asked = 0;
    const holdCad = vi.fn(() =>
      Promise.resolve({ id: 'U1', status: 'queued', errorDetail: null, result: null }),
    );
    const cadUpload = vi.fn(() =>
      Promise.resolve(
        ++asked < 2
          ? { id: 'U1', status: 'running', errorDetail: null, result: null }
          : outcome === 'failed'
            ? { id: 'U1', status: 'failed', errorDetail: 'No solid in it.', result: null }
            : { id: 'U1', status: 'analysed', errorDetail: null, result: { report } },
      ),
    );
    return { holdCad, cadUpload, pause: () => Promise.resolve() };
  };

  it("has the pack's drawings read once its parts are, says what each states, and tells the planner with the part", async () => {
    const kept = {
      path: 'liner/SLEEVE.pdf',
      sizeBytes: 900,
      attached: true,
      pairedWith: 'Sleeve',
      pairedBy: 'same_name' as const,
      bomItemId: null,
      reason: null,
      partKey: '0:2',
      states: null,
      readError: null,
    };
    const other = {
      ...kept,
      path: 'liner/photo.jpg',
      attached: false,
      pairedWith: null,
      pairedBy: null,
      partKey: null,
      reason: 'no part or model file of the pack shares its name',
    };
    const states = {
      partName: 'SLEEVE',
      material: 'POLY CARBONATE (PC 2805)',
      finish: 'VDI 27',
      weightG: 39,
      process: null,
      notes: [],
      unsure: [],
    };
    const held = holding();
    const cadUpload = vi.fn(async () => {
      const answer = await held.cadUpload();
      return answer.status === 'analysed'
        ? { ...answer, drawings: [kept, other] }
        : answer;
    });
    const readDrawings = vi.fn(() =>
      Promise.resolve({ drawings: [{ ...kept, states }, other], note: null }),
    );
    const { all, sent } = deps([[{ type: 'assembly_plan', plan }]], {
      ...held,
      cadUpload,
      readDrawings,
    });
    await startBuild('cost this liner', [file('liner.zip')], all, 'plan');
    expect(readDrawings).toHaveBeenCalledTimes(1);
    expect(readDrawings).toHaveBeenCalledWith('U1');
    const steps = thread()
      .filter((e): e is Extract<Entry, { kind: 'step' }> => e.kind === 'step')
      .map((e) => `${e.title} | ${e.state} | ${e.detail}`);
    expect(steps).toContain(
      'Read 1 drawing of the pack | done | 1 of 1 states something of its part',
    );
    const said = thread()
      .filter((e): e is Extract<Entry, { kind: 'say' }> => e.kind === 'say')
      .map((e) => e.text);
    expect(said.findIndex((text) => text.startsWith('Read liner.zip'))).toBeLessThan(
      said.indexOf(
        'SLEEVE.pdf states of Sleeve: material POLY CARBONATE (PC 2805), finish VDI 27, 39 g.',
      ),
    );
    expect(
      sent[0]?.state.assembly?.parts.find((part) => part.key === '0:2')?.drawing,
    ).toEqual({
      file: 'SLEEVE.pdf',
      material: 'POLY CARBONATE (PC 2805)',
      finish: 'VDI 27',
      weightG: 39,
      process: '',
      notes: [],
    });
    expect(
      sent[0]?.state.assembly?.parts.find((part) => part.key === '0:3'),
    ).not.toHaveProperty('drawing');
  });

  it('plans the pack from its parts when its drawings cannot be read, or it holds none kept with a part, or the page cannot ask', async () => {
    const kept = {
      path: 'liner/SLEEVE.pdf',
      sizeBytes: 900,
      attached: true,
      pairedWith: 'Sleeve',
      pairedBy: 'same_name' as const,
      bomItemId: null,
      reason: null,
      partKey: '0:2',
      states: null,
      readError: null,
    };
    const withDrawings = (drawings: unknown[]) => {
      const held = holding();
      return {
        ...held,
        cadUpload: vi.fn(async () => {
          const answer = await held.cadUpload();
          return answer.status === 'analysed' ? { ...answer, drawings } : answer;
        }),
      };
    };
    const stepsOf = () =>
      thread()
        .filter((e): e is Extract<Entry, { kind: 'step' }> => e.kind === 'step')
        .map((e) => `${e.title} | ${e.state} | ${e.detail}`);

    const refused = deps([[{ type: 'assembly_plan', plan }]], {
      ...withDrawings([kept]),
      readDrawings: vi.fn(() =>
        Promise.reject(new Error("This month's AI budget is used up.")),
      ),
    });
    await startBuild('cost this liner', [file('liner.zip')], refused.all, 'plan');
    expect(stepsOf()).toContain(
      "Could not read 1 drawing of the pack | failed | This month's AI budget is used up. The pack is planned from its parts.",
    );
    expect(
      refused.sent[0]?.state.assembly?.parts.every((part) => !('drawing' in part)),
    ).toBe(true);
    expect(kinds().at(-1)).toBe('assembly_plan');

    intakeDraft.clear();
    const none = deps([[{ type: 'assembly_plan', plan }]], {
      ...withDrawings([kept]),
      readDrawings: vi.fn(() =>
        Promise.resolve({
          drawings: [
            { ...kept, readError: 'The AI service declined to read this file.' },
          ],
          note: null,
        }),
      ),
    });
    await startBuild('cost this liner', [file('liner.zip')], none.all, 'plan');
    expect(stepsOf()).toContain(
      'Read 1 drawing of the pack | failed | 0 of 1 state something of their parts. 1 could not be read',
    );

    intakeDraft.clear();
    const readDrawings = vi.fn(() => Promise.resolve({ drawings: [], note: null }));
    const bare = deps([[{ type: 'assembly_plan', plan }]], {
      ...withDrawings([{ ...kept, attached: false, partKey: null }]),
      readDrawings,
    });
    await startBuild('cost this liner', [file('liner.zip')], bare.all, 'plan');
    expect(readDrawings).not.toHaveBeenCalled();
    expect(stepsOf().some((step) => step.includes('drawing'))).toBe(false);

    intakeDraft.clear();
    const old = deps([[{ type: 'assembly_plan', plan }]], withDrawings([kept]));
    await startBuild('cost this liner', [file('liner.zip')], old.all, 'plan');
    expect(stepsOf().some((step) => step.includes('drawing'))).toBe(false);
    expect(kinds().at(-1)).toBe('assembly_plan');
  });

  it('is read first, said in a sentence, and the planner is told its parts with their true sizes and what the person wrote', async () => {
    const { all, sent } = deps([[{ type: 'assembly_plan', plan }]], holding());
    await startBuild(
      'cost this liner, 5,000 a year in India',
      [file('liner.zip')],
      all,
      'plan',
    );
    expect(all.holdCad).toHaveBeenCalledTimes(1);
    expect(
      thread().some(
        (e) => e.kind === 'say' && e.text.startsWith('Read liner.zip: 2 distinct parts'),
      ),
    ).toBe(true);
    expect(sent[0]?.state.assembly).toEqual({
      file: 'liner.zip',
      partsTotal: 2,
      parts: [
        {
          key: '0:3',
          name: 'Flange',
          quantity: 2,
          sizeMm: [160, 160, 20],
          volumeMm3: 300_000,
          within: '',
        },
        {
          key: '0:2',
          name: 'Sleeve',
          quantity: 1,
          sizeMm: [180, 120, 120],
          volumeMm3: 450_000,
          within: '',
        },
      ],
    });
    expect(sent[0]?.file).toBeUndefined();
    expect(kinds().at(-1)).toBe('assembly_plan');
    expect(draft().build).toMatchObject({ review: 'ready', cad: { uploadId: 'U1' } });
    expect(draft().build?.plan).toMatchObject({
      projectName: 'Cylinder liner',
      location: 'India',
      annualVolume: 5000,
      productionLifeYears: 5,
      assembly: { file: 'liner.zip', uploadId: 'U1', plan: { name: 'Cylinder liner' } },
    });
    const entry = thread().at(-1);
    expect(entry?.kind === 'assembly_plan' ? entry.parts.map((p) => p.key) : []).toEqual([
      '0:3',
      '0:2',
    ]);
    expect(plannerMessages(thread()).at(-1)?.content).toContain(
      '"key":"0:2","processGroup":"Die Casting"',
    );
  });

  it('is imported on Create as before when it cannot be read, or when the page cannot hold one', async () => {
    const failed = deps([[{ type: 'assembly_plan', plan }]], holding('failed'));
    await startBuild('cost this liner', [file('liner.zip')], failed.all, 'plan');
    expect(
      thread().some(
        (e) =>
          e.kind === 'step' &&
          e.title === 'Could not read liner.zip' &&
          e.detail === 'No solid in it.',
      ),
    ).toBe(true);
    expect(failed.sent).toHaveLength(0);
    expect(draft().build?.cad).toBeUndefined();
    intakeDraft.clear();
    const without = deps([[{ type: 'assembly_plan', plan }]]);
    await startBuild('cost this liner', [file('liner.zip')], without.all, 'plan');
    expect(without.sent).toHaveLength(0);
    expect(draft().build?.plan.assembly).toBeUndefined();
  });
});

describe('a zip in Build: imported first, then planned, then costed at once', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const report = {
    status: 'complete' as const,
    inputs: [],
    problems: [],
    parts: [
      {
        id: '0:2',
        name: 'Sleeve',
        quantityTotal: 1,
        volumeMm3: 450_000,
        boundingBox: { length: 180, width: 120, height: 120 },
      },
      {
        id: '0:3',
        name: 'Flange',
        quantityTotal: 2,
        volumeMm3: 300_000,
        boundingBox: { length: 160, width: 160, height: 20 },
      },
    ],
    assembly: [
      {
        definition: '0:1',
        name: 'Liner',
        kind: 'assembly' as const,
        quantity: 1,
        file: 'liner.step',
        children: [],
      },
    ],
  };
  const plan = {
    name: 'Cylinder liner',
    location: 'India',
    annualVolume: 5000,
    productionLifeYears: 5,
    fallback: { processGroup: 'Machining', materialGrade: 'Aluminum, ANSI 6061' },
    parts: [
      {
        key: '0:2',
        processGroup: 'Die Casting',
        materialGrade: 'Generic Aluminum, AA 380',
        why: 'A thick round sleeve is cast.',
      },
    ],
    understood: 'A two-part liner.',
    decisions: [],
    costing: 'Cast and machined.',
    open: [],
    sources: [],
  };
  const asked = {
    text: 'Where are the parts made?',
    why: 'Rates differ by place.',
    options: [
      { label: 'India', why: 'Where your last parts were made.' },
      { label: 'USA', why: 'The other place on file.' },
    ],
  };
  const imported: IntakeResult = {
    projectId: 'P1',
    bomId: 'B1',
    cadImported: 1,
    parts: [
      { file: 'liner.zip', itemId: 'S1', costed: true, detail: '' },
      { file: 'liner.zip', itemId: 'F1', costed: true, detail: '' },
    ],
  };
  function importing(outcome: 'done' | 'failed' = 'done', over: Partial<BuildDeps> = {}) {
    let looks = 0;
    const carried: { plan: IntakePlan; made: Made | undefined }[] = [];
    const begin = vi.fn(
      (planned: IntakePlan, onEvent: (event: IntakeEvent) => void): Promise<Made> => {
        onEvent({
          key: 'project',
          title: `Project "${planned.projectName}"`,
          state: 'done',
          detail: 'Created',
        });
        onEvent({
          key: 'bom',
          title: `BOM "${planned.bomName}"`,
          state: 'done',
          detail: 'Created',
        });
        return Promise.resolve({ projectId: 'P1', bomId: 'B1' });
      },
    );
    const importCad = vi.fn((_bomId: string, _cad: File) =>
      Promise.resolve({ id: 'U1', status: 'queued', errorDetail: null, result: null }),
    );
    const cadUpload = vi.fn(() =>
      Promise.resolve(
        ++looks < 2
          ? {
              id: 'U1',
              status: 'running',
              errorDetail: null,
              result: null,
              createdItemIds: ['A1'],
            }
          : outcome === 'failed'
            ? { id: 'U1', status: 'failed', errorDetail: 'No solid in it.', result: null }
            : {
                id: 'U1',
                status: 'done',
                errorDetail: null,
                result: { report },
                createdItemIds: ['A1', 'S1', 'F1'],
              },
      ),
    );
    const create: BuildDeps['create'] = (planned, _files, _onEvent, _stopped, made) => {
      carried.push({ plan: planned, made });
      return Promise.resolve(imported);
    };
    return {
      carried,
      page: {
        begin,
        importCad,
        cadUpload,
        create,
        pause: () => Promise.resolve(),
        ...over,
      },
    };
  }
  const steps = () =>
    thread().flatMap((e) =>
      e.kind === 'step' ? [`${e.title} | ${e.state} | ${e.detail}`] : [],
    );

  it('makes the project and imports the file before anything is asked, with its BOM beside the chat from then on', async () => {
    const { page, carried } = importing();
    const { all, sent } = deps([[{ type: 'question', question: asked }]], page);
    await startBuild('', [file('liner.zip')], all, 'build');
    expect(page.begin).toHaveBeenCalledTimes(1);
    expect(page.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        projectName: 'Flange Boss',
        bomName: 'Imported parts',
        cadFiles: ['liner.zip'],
      }),
      expect.anything(),
    );
    expect(page.importCad).toHaveBeenCalledWith('B1', expect.any(File));
    expect(steps()).toEqual([
      'Project "Flange Boss" | done | Created',
      'BOM "Imported parts" | done | Created',
      'Imported liner.zip | done | 2 distinct parts, each with its 3D model, in the BOM beside this chat',
    ]);
    expect(draft().build?.made).toEqual({
      projectId: 'P1',
      bomId: 'B1',
      cad: { file: 'liner.zip', uploadId: 'U1' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.state.assembly?.parts.map((p) => p.key)).toEqual(['0:3', '0:2']);
    expect(sent[0]?.state.messages).toEqual([
      { role: 'user', content: 'Plan the cost of this part.' },
    ]);
    expect(openQuestion().question).toMatchObject({
      text: 'Where are the parts made?',
      pick: 'India',
    });
    expect(draft().working).toBe(false);
    expect(draft().build?.review).toBeUndefined();
    expect(carried).toHaveLength(0);
  });

  it("costs every part the moment the plan is written, with the plan's choices, carrying on with what was imported", async () => {
    const { page, carried } = importing();
    const { all } = deps(
      [[{ type: 'question', question: asked }], [{ type: 'assembly_plan', plan }]],
      page,
    );
    await startBuild('cost this liner', [file('liner.zip')], all, 'build');
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'India' }, all);
    expect(carried).toHaveLength(1);
    expect(carried[0]?.made).toEqual({
      projectId: 'P1',
      bomId: 'B1',
      cad: { file: 'liner.zip', uploadId: 'U1' },
    });
    expect(carried[0]?.plan).toMatchObject({
      location: 'India',
      annualVolume: 5000,
      productionLifeYears: 5,
      cadFiles: ['liner.zip'],
      assembly: { file: 'liner.zip', uploadId: 'U1', plan: { name: 'Cylinder liner' } },
    });
    const card = thread().find((e) => e.kind === 'assembly_plan');
    expect(card?.kind === 'assembly_plan' && card.carried).toBe(true);
    expect(kinds().at(-1)).toBe('result');
    expect(draft().build).toBeNull();
    expect(draft().working).toBe(false);
  });

  it('costs nothing before the processes of its parts are approved: the review is one list, and its OK goes on to the plan and the cost', async () => {
    const review: ProcessReview = {
      suggestions: [
        {
          part: 'Sleeve',
          refs: ['0:2'],
          understood: 'A thick round sleeve.',
          options: [
            {
              processGroup: 'Die Casting',
              why: 'A thick round sleeve is cast.',
              available: true,
            },
            {
              processGroup: 'Machining',
              why: 'Turned from bar at a low quantity.',
              available: true,
            },
          ],
        },
        {
          part: 'Flange',
          refs: ['0:3'],
          understood: 'A flat round flange.',
          options: [
            {
              processGroup: 'Machining',
              why: 'Turned faces and a bolt circle.',
              available: true,
            },
          ],
        },
      ],
      sources: [],
    };
    const { page, carried } = importing();
    const { all, sent } = deps(
      [[{ type: 'processes', review }], [{ type: 'assembly_plan', plan }]],
      page,
    );
    await startBuild('cost this liner', [file('liner.zip')], all, 'build');
    const shown = thread().at(-1);
    if (shown?.kind !== 'processes') throw new Error('no review is shown');
    expect(carried).toHaveLength(0);
    expect(draft().working).toBe(false);
    await approveProcesses(shown.id, ['Machining', 'Machining'], all);
    expect(sent[1]?.state.messages.at(-1)).toEqual({
      role: 'user',
      content:
        'I approve these processes:\n- Sleeve [0:2]: Machining\n- Flange [0:3]: Machining',
    });
    expect(carried).toHaveLength(1);
    expect(kinds().at(-1)).toBe('result');
  });

  it('is costed as well when the plan comes at once, or after an answer the person typed', async () => {
    const atOnce = importing();
    await startBuild(
      'cost this liner in India, 5,000 a year',
      [file('liner.zip')],
      deps([[{ type: 'assembly_plan', plan }]], atOnce.page).all,
      'build',
    );
    expect(atOnce.carried).toHaveLength(1);
    intakeDraft.clear();
    const typed = importing();
    const { all } = deps(
      [[{ type: 'question', question: asked }], [{ type: 'assembly_plan', plan }]],
      typed.page,
    );
    await startBuild('cost this liner', [file('liner.zip')], all, 'build');
    await tellPlan('in India, 5,000 a year for 5 years', all);
    expect(typed.carried).toHaveLength(1);
  });

  it('ends when the file cannot be imported: the project stays, and nothing is asked or costed', async () => {
    const { page, carried } = importing('failed');
    const { all, sent } = deps([[{ type: 'assembly_plan', plan }]], page);
    await startBuild('cost this liner', [file('liner.zip')], all, 'build');
    expect(steps().at(-1)).toBe('Could not import liner.zip | failed | No solid in it.');
    expect(sent).toHaveLength(0);
    expect(carried).toHaveLength(0);
    expect(thread().at(-2)).toMatchObject({
      kind: 'result',
      result: { projectId: 'P1', bomId: 'B1', cadImported: 1, parts: [] },
    });
    expect(draft().build).toBeNull();
    expect(draft().working).toBe(false);
  });

  it('stops while it imports: what was made stays beside the chat, and the planner is never asked', async () => {
    const { page, carried } = importing('done', {
      pause: () => {
        stopBuild();
        return Promise.resolve();
      },
    });
    const { all, sent } = deps([[{ type: 'assembly_plan', plan }]], page);
    await startBuild('cost this liner', [file('liner.zip')], all, 'build');
    expect(sent).toHaveLength(0);
    expect(carried).toHaveLength(0);
    expect(
      thread().some(
        (e) =>
          e.kind === 'result' && e.result.bomId === 'B1' && e.result.stopped === true,
      ),
    ).toBe(true);
    expect(thread().at(-1)).toMatchObject({
      kind: 'say',
      text: 'Stopped. The project and the parts of liner.zip stay in its BOM, with no cost.',
    });
    expect(draft().working).toBe(false);
  });

  it('is imported after the questions and left for its material, as before, on a page that cannot import first or has no planner', async () => {
    for (const lacking of ['importCad', 'planner'] as const) {
      intakeDraft.clear();
      const { page } = importing();
      const created: IntakePlan[] = [];
      const { all, sent } = deps([[{ type: 'assembly_plan', plan }]], {
        ...page,
        create: (planned) => {
          created.push(planned);
          return Promise.resolve(imported);
        },
      });
      Reflect.deleteProperty(all, lacking);
      await startBuild('cost this liner', [file('liner.zip')], all, 'build');
      expect(page.begin).not.toHaveBeenCalled();
      expect(sent).toHaveLength(0);
      expect(created).toHaveLength(1);
      expect(created[0]?.assembly).toBeUndefined();
    }
  });

  it('leaves Plan mode as it was: the file is read held, and the plan waits for Create', async () => {
    const { page, carried } = importing();
    let read = 0;
    const holdCad = vi.fn(() =>
      Promise.resolve({ id: 'H1', status: 'queued', errorDetail: null, result: null }),
    );
    const cadUpload = vi.fn(() =>
      Promise.resolve(
        ++read < 2
          ? { id: 'H1', status: 'running', errorDetail: null, result: null }
          : { id: 'H1', status: 'analysed', errorDetail: null, result: { report } },
      ),
    );
    const { all } = deps([[{ type: 'assembly_plan', plan }]], {
      ...page,
      holdCad,
      cadUpload,
    });
    await startBuild('cost this liner', [file('liner.zip')], all, 'plan');
    expect(page.begin).not.toHaveBeenCalled();
    expect(page.importCad).not.toHaveBeenCalled();
    expect(draft().build).toMatchObject({ review: 'ready', cad: { uploadId: 'H1' } });
    expect(carried).toHaveLength(0);
    const card = thread().find((e) => e.kind === 'assembly_plan');
    expect(card?.kind === 'assembly_plan' && card.carried).toBeFalsy();
  });
});

describe('what the person picked from their own work', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const picks = [
    { id: 'bom:11111111-1111-4111-8111-111111111111', name: 'Liner Archive' },
    { id: 'part:22222222-2222-4222-8222-222222222222', name: 'LINEAR BRACKET' },
  ];

  it('goes with the message that began the plan, and with every turn of the planner after it', async () => {
    const { all, sent } = deps([
      [{ type: 'question', question }],
      [{ type: 'plan', plan: written }],
    ]);
    await startBuild(
      'What would this part cost? It is machined.',
      sending(),
      all,
      'plan',
      picks,
    );
    expect(thread().find((e) => e.kind === 'user')).toMatchObject({ picked: picks });
    expect(sent[0]?.state.picked).toEqual(picks);
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'Aluminum, ANSI 6061' },
      all,
    );
    expect(sent[1]?.state.picked).toEqual(picks);
  });

  it('is left out when nothing was picked', async () => {
    const { all, sent } = deps([[{ type: 'question', question }]]);
    await startBuild('What would this part cost?', sending(), all, 'plan');
    expect(sent[0]?.state.picked).toBeUndefined();
    expect(thread().find((e) => e.kind === 'user')).not.toHaveProperty('picked');
  });

  it('goes with a question asked in Ask', async () => {
    const ask = vi.fn(
      (
        question: string,
        _files?: readonly File[],
        chosen?: readonly { id: string; name: string }[],
      ) =>
        Promise.resolve({
          answer: `${chosen?.length ?? 0} picked: ${question}`,
          lookups: ['Your work: BOM Liner Archive, 15 records'],
        }),
    );
    await askQuestion('How does this compare with the liner?', [], ask, undefined, picks);
    expect(ask).toHaveBeenCalledWith('How does this compare with the liner?', [], picks);
    expect(thread().find((e) => e.kind === 'user')).toMatchObject({
      picked: picks,
      via: 'ask',
    });
  });
});

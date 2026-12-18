import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  NO_BRIEF,
  type DrawingReading,
  type IntakeBrief,
  type IntakePick,
  type IntakePickRequest,
  type ProcessReview,
} from '@/lib/api/drawing-readings';
import {
  answerQuestion,
  approveProcesses,
  askQuestion,
  costPartsAgain,
  createPlanned,
  sayOnce,
  startBuild,
  stopBuild,
  type BuildDeps,
} from '@/lib/intake/build';
import type { Entry } from '@/lib/intake/conversation';
import { intakeDraft } from '@/lib/intake/draft';
import type { IntakePlan } from '@/lib/intake/plan';
import type { IntakeResult } from '@/lib/intake/run';

const file = (name: string) => new File(['x'], name);
const photo: DrawingReading = {
  isDrawing: true,
  partName: 'Car side mirror cover',
  partNumber: null,
  revision: null,
  material: null,
  units: null,
  quantity: null,
  process: { family: 'plastic_molding', reason: 'The form is a thin moulded cover.' },
  shape: null,
  holes: [],
  tightestToleranceMm: null,
  surfaceFinishRaUm: null,
  notes: [],
  unsure: [],
};
const drawing: DrawingReading = {
  ...photo,
  partName: 'MOUNTING BRACKET',
  partNumber: 'BRKT-100',
  material: 'AL 6061-T6',
  quantity: 2,
  process: { family: 'machining', reason: 'Note 3 says MACHINE FROM PLATE.' },
  shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 },
};
const made: IntakeResult = {
  projectId: 'P1',
  bomId: 'B1',
  parts: [{ file: 'a.png', itemId: 'I1', costed: true, detail: '' }],
  cadImported: 0,
};
const cover = () => [file('mirror.png'), file('mirror.step')];
const bracket = () => [file('a.png'), file('a.step')];
const NO_CAD =
  'Car side mirror cover has no CAD file and its drawing does not settle its overall size. Its likely size is worked out from the dimensions the drawing does state and offered below: take it, or type the right one. It is then costed from the drawing like a part whose drawing states its size.';

function deps(over: Partial<BuildDeps> = {}) {
  const created: IntakePlan[] = [];
  const all: BuildDeps = {
    pick: () => Promise.resolve([]),
    brief: () => Promise.resolve(NO_BRIEF),
    title: () => Promise.resolve('Mirror Cover'),
    read: () => Promise.resolve(photo),
    groups: [
      'Die Casting',
      'Machining',
      'Plastic Molding',
      'Sand Casting',
      'Sheet Metal',
    ],
    locations: ['India', 'USA'],
    grades: (group) =>
      Promise.resolve(
        group === 'Machining'
          ? ['Aluminum, ANSI 6061', 'Aluminum, ANSI 7050']
          : ['ABS, General Purpose', 'ABS, High Impact', 'PC/ABS Blend'],
      ),
    matchMaterial: (stated, group) =>
      Promise.resolve(
        group === 'Machining' && stated.includes('6061')
          ? {
              found: 'in_process' as const,
              material: 'Aluminum, ANSI 6061',
              reason:
                'Found in the database: designation "6061" in material "Aluminum, ANSI 6061".',
              options: [],
            }
          : {
              found: 'nowhere' as const,
              material: null,
              reason: `"${stated}" is not in the database.`,
              options: [],
            },
      ),
    madeIn: '',
    onePartStep: () => Promise.resolve(true),
    create: (plan, _files, onEvent) => {
      created.push(plan);
      onEvent({
        key: 'project',
        title: `Project "${plan.projectName}"`,
        state: 'running',
        detail: 'Creating the project',
      });
      onEvent({
        key: 'project',
        title: `Project "${plan.projectName}"`,
        state: 'done',
        detail: 'Created',
      });
      return Promise.resolve(made);
    },
    ...over,
  };
  return { all, created };
}
const thread = () => intakeDraft.get().thread;
const kinds = () => thread().map((e) => e.kind);
const says = (start: string) =>
  thread().some((e) => e.kind === 'say' && e.text.startsWith(start));
type QuestionEntry = Extract<Entry, { kind: 'question' }>;
const questions = () => thread().filter((e): e is QuestionEntry => e.kind === 'question');
const openQuestion = () => {
  const q = questions().find((e) => e.answer === null);
  if (!q) throw new Error('no question is open');
  return q;
};
async function skipAll(all: BuildDeps): Promise<void> {
  while (questions().some((e) => e.answer === null))
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
}
async function skipJob(all: BuildDeps): Promise<void> {
  for (const kind of ['volume', 'life'] as const) {
    expect(openQuestion().question.need).toEqual({ kind, part: null });
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
  }
}

describe('a build as a conversation', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });

  it("reads the picture, says what it saw and that the STEP is the part's 3D model, and asks for what a cost still needs, one thing at a time", async () => {
    const { all, created } = deps();
    intakeDraft.setNote('i want to build costing');
    intakeDraft.setFiles(cover());
    await startBuild('i want to build costing', cover(), all);

    expect(kinds()).toEqual(['user', 'step', 'say', 'say', 'question']);
    expect(thread()[1]).toMatchObject({ title: 'Reviewed mirror.png', state: 'done' });
    expect(thread()[2]).toMatchObject({
      text: expect.stringContaining('It gives no overall size.') as string,
    });
    expect(thread()[3]).toMatchObject({
      text: 'mirror.step is the 3D model of Car side mirror cover: the part is analysed and costed from it, and mirror.png is kept with it as its drawing.',
    });
    expect(intakeDraft.get()).toMatchObject({ note: '', files: [], working: false });
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'grade', part: 'mirror.png' },
      choices: ['ABS, General Purpose', 'ABS, High Impact', 'PC/ABS Blend'],
    });
    expect(created).toHaveLength(0);

    expect(
      await answerQuestion(openQuestion().id, { action: 'accept', value: 'abs' }, all),
    ).toMatch(/^Several match "abs"/);
    expect(openQuestion().question.need.kind).toBe('grade');
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'pc abs' }, all);
    expect(openQuestion().question.need).toEqual({ kind: 'location', part: null });
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'India' }, all);
    expect(created).toHaveLength(0);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'volume', part: null },
      text: 'How many are made in a year?',
      pick: null,
      options: [
        { value: '1,000' },
        { value: '10,000' },
        { value: '50,000' },
        { value: '100,000' },
        { value: '500,000' },
      ],
    });
    expect(
      await answerQuestion(openQuestion().id, { action: 'accept', value: 'plenty' }, all),
    ).toMatch(/^Type how many are made in a year/);
    await answerQuestion(openQuestion().id, { action: 'accept', value: '25k' }, all);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'life', part: null },
      text: 'For how many years are they made?',
    });
    await answerQuestion(openQuestion().id, { action: 'accept', value: '5 years' }, all);

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      projectName: 'Mirror Cover',
      projectDescription: 'i want to build costing',
      location: 'India',
      annualVolume: 25_000,
      productionLifeYears: 5,
      cadFiles: [],
      parts: [
        {
          name: 'Car side mirror cover',
          processGroup: 'Plastic Molding',
          grade: 'PC/ABS Blend',
          model: 'mirror.step',
          shape: null,
        },
      ],
    });
    expect(kinds().slice(-2)).toEqual(['step', 'result']);
    expect(questions().map((e) => e.question.need.kind)).toEqual([
      'grade',
      'location',
      'volume',
      'life',
    ]);
    expect(
      questions().map((e) => (e.answer?.action === 'accept' ? e.answer.value : null)),
    ).toEqual(['PC/ABS Blend', 'India', '25,000 a year', '5 years']);
    expect(intakeDraft.get()).toMatchObject({ build: null, working: false });
  });

  it('asks the overall size of a part whose picture does not settle it; skipped, the part is created with its picture and no cost', async () => {
    const pick = vi.fn((): Promise<IntakePick[]> => Promise.resolve([]));
    const { all, created } = deps({ pick });
    await startBuild('cost this cover, 50k a year in India', [file('mirror.png')], all);
    expect(kinds()).toEqual(['user', 'step', 'say', 'say', 'question']);
    expect(thread()[3]).toMatchObject({ kind: 'say', text: NO_CAD });
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'overall', part: 'mirror.png' },
      text: 'What is the overall size of Car side mirror cover?',
      options: [],
      pick: null,
    });
    expect(created).toHaveLength(0);
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    expect(openQuestion().question.need).toEqual({ kind: 'grade', part: 'mirror.png' });
    await skipAll(all);
    expect(created).toHaveLength(1);
    expect(created[0]?.parts[0]).toMatchObject({
      file: 'mirror.png',
      name: 'Car side mirror cover',
      processGroup: 'Plastic Molding',
      grade: null,
      shape: null,
    });
    expect(created[0]?.parts[0]).not.toHaveProperty('model');
    expect(intakeDraft.get()).toMatchObject({ build: null, working: false });
  });

  it('works the likely size out from the drawing and offers it; skipped, the recommended size is taken and the part goes on to a cost', async () => {
    const asked: { drawing: unknown; note: string }[] = [];
    const sizes = (drawing: File | { itemId: string }, note: string) => {
      asked.push({ drawing: drawing instanceof File ? drawing.name : drawing, note });
      return Promise.resolve([
        {
          size: '300 x 120 x 2.5 mm',
          why: 'Length and width from the outline dimensions; the wall from the section.',
        },
        {
          size: '280 x 120 x 2.5 mm',
          why: 'If the 20 mm tab is not part of the length.',
        },
      ]);
    };
    const { all, created } = deps({ sizes, madeIn: 'India' });
    await startBuild('cost this cover', [file('mirror.png')], all);
    expect(asked).toEqual([{ drawing: 'mirror.png', note: 'cost this cover' }]);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'overall', part: 'mirror.png' },
      pick: '300 x 120 x 2.5 mm',
      skip: 'Skip, and the recommended answer is used.',
    });
    expect(openQuestion().question.options.map((o) => o.value)).toEqual([
      '300 x 120 x 2.5 mm',
      '280 x 120 x 2.5 mm',
    ]);
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    expect(questions()[0]?.answer).toEqual({
      action: 'accept',
      value: 'Block 300 × 120 × 2.5 mm (estimated) (recommended, used as you skipped)',
    });
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({
      shape: { kind: 'block', lengthMm: 300, widthMm: 120, heightMm: 2.5 },
      sizeEstimated: true,
    });
    expect(openQuestion().question.need).toEqual({ kind: 'grade', part: 'mirror.png' });
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'PC/ABS Blend' },
      all,
    );
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'location', part: null },
      pick: 'India',
    });
    await skipAll(all);
    expect(created[0]).toMatchObject({
      location: 'India',
      parts: [{ grade: 'PC/ABS Blend', sizeEstimated: true }],
    });
  });

  it("takes the size in the person's own words: the AI writes what they mean in the form the page reads, and what holds no size is refused", async () => {
    const asked: unknown[] = [];
    const pick = vi.fn((request: IntakePickRequest): Promise<IntakePick[]> => {
      if (request.purpose !== 'meant') return Promise.resolve([]);
      asked.push(request);
      const meant: Record<string, string> = {
        'you decide': '300 x 120 x 2.5 mm',
        'the first but 5 thick': '300 x 120 x 5 mm',
        'no idea what you mean': '',
        big: 'quite large',
      };
      const choice = meant[request.said] ?? '';
      return Promise.resolve(choice ? [{ choice, why: 'What they said.' }] : []);
    });
    const sizes = () =>
      Promise.resolve([
        { size: '300 x 120 x 2.5 mm', why: 'From the outline.' },
        { size: '280 x 120 x 2.5 mm', why: 'Without the tab.' },
      ]);
    const { all } = deps({ pick, sizes });
    await startBuild('', [file('mirror.png')], all);
    expect(
      await answerQuestion(
        openQuestion().id,
        { action: 'accept', value: 'no idea what you mean' },
        all,
      ),
    ).toMatch(/^That holds no size I can use\./);
    expect(
      await answerQuestion(openQuestion().id, { action: 'accept', value: 'big' }, all),
    ).toMatch(/^That holds no size I can use\./);
    expect(asked[0]).toEqual({
      purpose: 'meant',
      question: 'What is the overall size of Car side mirror cover?',
      said: 'no idea what you mean',
      choices: ['300 x 120 x 2.5 mm', '280 x 120 x 2.5 mm'],
      recommended: '300 x 120 x 2.5 mm',
      form: expect.stringContaining('"L x W x H mm"') as string,
    });
    expect(
      await answerQuestion(
        openQuestion().id,
        { action: 'accept', value: 'the first but 5 thick' },
        all,
      ),
    ).toBeNull();
    expect(questions()[0]?.answer).toEqual({
      action: 'accept',
      value: 'Block 300 × 120 × 5 mm (from "the first but 5 thick")',
    });
    expect(intakeDraft.get().build?.plan.parts[0]).not.toHaveProperty('sizeEstimated');

    intakeDraft.clear();
    await startBuild('', [file('mirror.png')], all);
    expect(
      await answerQuestion(
        openQuestion().id,
        { action: 'accept', value: 'you decide' },
        all,
      ),
    ).toBeNull();
    expect(questions()[0]?.answer).toEqual({
      action: 'accept',
      value: 'Block 300 × 120 × 2.5 mm (estimated) (from "you decide")',
    });
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({ sizeEstimated: true });
  });

  it('asks the size as before when it cannot be worked out: a failed estimate never stops the build', async () => {
    const { all } = deps({
      sizes: () => Promise.reject(new Error('The AI is not available just now.')),
    });
    await startBuild('', [file('mirror.png')], all);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'overall', part: 'mirror.png' },
      options: [],
      pick: null,
      skip: 'Skip, and the part is created without a cost.',
    });
  });

  it('measures a part from the overall size the person gives, then asks what its cost still needs', async () => {
    const { all, created } = deps();
    await startBuild('', [file('mirror.png')], all);
    expect(
      await answerQuestion(
        openQuestion().id,
        { action: 'accept', value: 'about a foot' },
        all,
      ),
    ).toMatch(/^That holds no size I can use\./);
    expect(openQuestion().question.need.kind).toBe('overall');
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: '300 x 120 x 2.5 mm' },
      all,
    );
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({
      shape: { kind: 'block', lengthMm: 300, widthMm: 120, heightMm: 2.5 },
    });
    expect(questions()[0]?.answer).toEqual({
      action: 'accept',
      value: 'Block 300 × 120 × 2.5 mm',
    });
    expect(openQuestion().question.need).toEqual({ kind: 'grade', part: 'mirror.png' });
    expect(created).toHaveLength(0);
  });

  it("costs a dimensioned drawing with no CAD file from the drawing's own sizes, makes no 3D model, and says so", async () => {
    const { all } = deps({ read: () => Promise.resolve(drawing) });
    await startBuild('', [file('a.pdf')], all);
    expect(thread()[2]).toMatchObject({
      text: expect.stringContaining('Overall: Block 120 × 60 × 12 mm.') as string,
    });
    expect(
      says(
        "MOUNTING BRACKET has no CAD file, so it is costed from the drawing: the volume and surface area are worked out from the sizes and holes it states, and the mass from the material's density. No 3D model is made.",
      ),
    ).toBe(true);
    expect(questions().length + (openQuestion() ? 1 : 0)).toBeGreaterThan(0);
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({
      shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 },
      materialRead: 'AL 6061-T6',
    });
    expect(intakeDraft.get().build?.plan.parts[0]).not.toHaveProperty('model');
  });

  it('says it once for several parts with no CAD file, and still asks about the part that has one', async () => {
    const readings = [
      { ...photo, partName: 'Left cover' },
      { ...photo, partName: 'Right cover' },
      drawing,
    ];
    let read = 0;
    const { all, created } = deps({
      read: () => Promise.resolve(readings[read++] ?? photo),
      madeIn: 'USA',
    });
    await startBuild(
      '',
      [
        file('left.png'),
        file('right.png'),
        file('bracket.png'),
        file('MOUNTING BRACKET.step'),
      ],
      all,
    );
    expect(
      says(
        '2 parts have no CAD file and drawings that do not settle their overall size (Left cover, Right cover), so the likely size of each is worked out from its drawing and offered below: take it, or type the right one. Each is then costed from its drawing.',
      ),
    ).toBe(true);
    for (const cover of ['left.png', 'right.png']) {
      expect(openQuestion().question.need).toEqual({ kind: 'overall', part: cover });
      await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    }
    expect(openQuestion().question.need).toMatchObject({ kind: 'grade' });
    while (openQuestion().question.need.kind !== 'location')
      await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'USA' }, all);
    await skipJob(all);
    expect(created[0]?.parts.map((part) => [part.name, part.model])).toEqual([
      ['Left cover', undefined],
      ['Right cover', undefined],
      ['MOUNTING BRACKET', 'MOUNTING BRACKET.step'],
    ]);
    expect(questions().map((e) => e.question.need.part)).toEqual([
      'left.png',
      'right.png',
      'left.png',
      'right.png',
      null,
      null,
      null,
    ]);
  });

  it("offers the database's closest grades when it holds the drawing's material for another process only, without asking the model", async () => {
    const pick = vi.fn(() => Promise.resolve([]));
    const reason =
      '"AL 6061-T6" is in the database as Aluminum, ANSI 6061 (Forging), which is not a material of this process. These are the process\'s materials closest to it.';
    const { all } = deps({
      read: () => Promise.resolve(drawing),
      pick,
      matchMaterial: () =>
        Promise.resolve({
          found: 'elsewhere',
          material: null,
          reason,
          options: [
            {
              material: 'Aluminum, ANSI 7050',
              why: 'Same type (Aluminum): density 2830 against 2700 kg/m³.',
            },
            {
              material: 'Not a grade of this process',
              why: "Dropped: only the process's own grades are offered.",
            },
          ],
        }),
    });
    await startBuild('', bracket(), all);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'grade' },
      pick: 'Aluminum, ANSI 7050',
      options: [
        {
          value: 'Aluminum, ANSI 7050',
          why: 'Same type (Aluminum): density 2830 against 2700 kg/m³.',
        },
        { value: 'Aluminum, ANSI 6061' },
      ],
      hint: `The drawing says "AL 6061-T6". ${reason}`,
    });
    expect(
      pick.mock.calls.filter(
        ([request]) => (request as { purpose?: string }).purpose === 'material',
      ),
    ).toEqual([]);
  });

  it("asks for the grade, with the model's suggestions, when the database does not hold the drawing's material or cannot be asked", async () => {
    const suggestions = [{ choice: 'Aluminum, ANSI 7050', why: 'A common plate alloy.' }];
    const absent = deps({
      read: () => Promise.resolve({ ...drawing, material: 'AL 6063-T5' }),
      pick: (request) =>
        Promise.resolve(request.purpose === 'material' ? suggestions : []),
    });
    await startBuild('', bracket(), absent.all);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'grade' },
      pick: 'Aluminum, ANSI 7050',
      options: [{ value: 'Aluminum, ANSI 7050', why: 'A common plate alloy.' }],
      hint: 'The drawing says "AL 6063-T5". "AL 6063-T5" is not in the database. These are suggested from what the part is: choose one, or type a grade to search.',
    });

    intakeDraft.clear();
    const down = deps({
      read: () => Promise.resolve(drawing),
      matchMaterial: () => Promise.reject(new Error('offline')),
    });
    await startBuild('', bracket(), down.all);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'grade' },
      pick: null,
      hint: 'The drawing says "AL 6061-T6". Choose the grade it means, or type one to search.',
    });
  });

  it('asks only about the job (where, how many, how long) when the drawing gives everything else, offering the place of the last parts first', async () => {
    const { all, created } = deps({
      read: () => Promise.resolve(drawing),
      madeIn: 'USA',
    });
    await startBuild('', bracket(), all);
    expect(kinds()).toEqual(['user', 'step', 'say', 'say', 'say', 'question']);
    expect(thread()[4]).toMatchObject({
      text: 'Material for MOUNTING BRACKET: Aluminum, ANSI 6061, as the drawing says (AL 6061-T6). Found in the database: designation "6061" in material "Aluminum, ANSI 6061".',
    });
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'location', part: null },
      pick: 'USA',
      options: [
        { value: 'USA', why: 'Where your last parts were made.' },
        { value: 'India' },
      ],
    });
    expect(created).toHaveLength(0);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'USA' }, all);
    await skipJob(all);
    expect(kinds().slice(-2)).toEqual(['step', 'result']);
    expect(created[0]).toMatchObject({
      projectName: 'Mirror Cover',
      location: 'USA',
      annualVolume: null,
      productionLifeYears: null,
      parts: [
        { grade: 'Aluminum, ANSI 6061', processGroup: 'Machining', model: 'a.step' },
      ],
    });
  });

  it('costs a new job in the starting country and region without asking where: it says the place, and the plan names the region', async () => {
    const hosur = {
      location: 'India',
      region: 'Hosur',
      regionName: 'Hosur (Tamil Nadu)',
      currency: 'INR',
    };
    const { all, created } = deps({
      read: () => Promise.resolve(drawing),
      madeIn: 'USA',
      startIn: () => Promise.resolve(hosur),
    });
    await startBuild('', bracket(), all);
    expect(
      says(
        'Costing in India, Hosur (Tamil Nadu), in INR. Tell me if the parts are made somewhere else.',
      ),
    ).toBe(true);
    expect(questions().some((q) => q.question.need.kind === 'location')).toBe(false);
    await skipJob(all);
    expect(created[0]).toMatchObject({
      location: 'India',
      region: 'Hosur',
      regionName: 'Hosur (Tamil Nadu)',
    });
  });

  it('lets the place the person wrote rule over the starting one: its country, and no region of the starting country', async () => {
    const hosur = {
      location: 'India',
      region: 'Hosur',
      regionName: 'Hosur (Tamil Nadu)',
      currency: 'INR',
    };
    const { all, created } = deps({
      read: () => Promise.resolve(drawing),
      startIn: () => Promise.resolve(hosur),
      brief: () => Promise.resolve({ ...NO_BRIEF, location: 'USA' }),
    });
    await startBuild('made in the USA', bracket(), all);
    expect(says('From what you wrote: made in USA.')).toBe(true);
    expect(says('Costing in India')).toBe(false);
    await skipJob(all);
    expect(created[0]?.location).toBe('USA');
    expect(created[0]).not.toHaveProperty('region');
    expect(created[0]).not.toHaveProperty('regionName');
  });

  it('asks where, as before, when there is no starting place, or it cannot be read', async () => {
    const { all } = deps({
      read: () => Promise.resolve(drawing),
      startIn: () => Promise.reject(new Error('offline')),
    });
    await startBuild('', bracket(), all);
    expect(openQuestion().question.need).toEqual({ kind: 'location', part: null });
    expect(says('Costing in')).toBe(false);
  });

  it("takes the material the part's 3D model states when its drawing states none, and says where it is from", async () => {
    const { all } = deps({
      read: () => Promise.resolve({ ...drawing, material: null }),
      stepMaterial: () => Promise.resolve('Aluminum 6061 T6'),
    });
    await startBuild('', bracket(), all);
    expect(thread().map((e) => ('text' in e ? e.text : ''))).toContain(
      'The 3D model of MOUNTING BRACKET states its material: Aluminum 6061 T6.',
    );
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({
      materialRead: 'Aluminum 6061 T6',
      grade: 'Aluminum, ANSI 6061',
    });
  });

  it("says both when the drawing and the 3D model state different materials, and keeps the drawing's; says nothing when they agree", async () => {
    const differ = deps({
      read: () => Promise.resolve(drawing),
      stepMaterial: () => Promise.resolve('Steel'),
    });
    await startBuild('', bracket(), differ.all);
    expect(thread().map((e) => ('text' in e ? e.text : ''))).toContain(
      'The drawing of MOUNTING BRACKET says "AL 6061-T6" and its 3D model says "Steel". The drawing\'s is used: say so if the model\'s is the right one.',
    );
    expect(intakeDraft.get().build?.plan.parts[0]?.materialRead).toBe('AL 6061-T6');

    intakeDraft.clear();
    const agree = deps({
      read: () => Promise.resolve(drawing),
      stepMaterial: () => Promise.resolve('Aluminum 6061 T6 0 Cold Formed'),
    });
    await startBuild('', bracket(), agree.all);
    expect(
      thread()
        .map((e) => ('text' in e ? e.text : ''))
        .filter((text) => /3D model (says|of .* states)/.test(text)),
    ).toEqual([]);

    intakeDraft.clear();
    const silent = deps({
      read: () => Promise.resolve(drawing),
      stepMaterial: () => Promise.reject(new Error('gone')),
    });
    await startBuild('', bracket(), silent.all);
    expect(intakeDraft.get().build?.plan.parts[0]?.materialRead).toBe('AL 6061-T6');
  });

  it('offers the places as they come when no part was made before', async () => {
    const { all } = deps({ read: () => Promise.resolve(drawing) });
    await startBuild('', bracket(), all);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'location' },
      pick: null,
      options: [{ value: 'India' }, { value: 'USA' }],
    });
  });

  it('offers the material the model suggests for a part whose drawing names none, chosen for the person to confirm', async () => {
    const asked: IntakePickRequest[] = [];
    const pick = (request: IntakePickRequest): Promise<IntakePick[]> => {
      asked.push(request);
      return Promise.resolve([
        { choice: 'ABS, High Impact', why: 'Exterior trim takes knocks.' },
      ]);
    };
    const { all, created } = deps({ pick, madeIn: 'USA' });
    await startBuild('a cover for a car mirror', cover(), all);

    expect(asked.filter((request) => request.purpose === 'material')).toEqual([
      {
        purpose: 'material',
        choices: ['ABS, General Purpose', 'ABS, High Impact', 'PC/ABS Blend'],
        part: {
          name: 'Car side mirror cover',
          processGroup: 'Plastic Molding',
          materialRead: '',
          seen: 'The form is a thin moulded cover.',
          note: 'a cover for a car mirror',
        },
      },
    ]);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'grade' },
      pick: 'ABS, High Impact',
      options: [
        { value: 'ABS, High Impact', why: 'Suggested. Exterior trim takes knocks.' },
      ],
    });
    expect(
      thread().some(
        (e) => e.kind === 'step' && e.title.includes('Looking for the likely material'),
      ),
    ).toBe(false);
    expect(created).toHaveLength(0);
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'ABS, High Impact' },
      all,
    );
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'USA' }, all);
    await skipJob(all);
    expect(created[0]?.parts[0]).toMatchObject({ grade: 'ABS, High Impact' });
    expect(
      asked
        .map((request) => request.purpose as string)
        .filter((purpose) => purpose === 'size' || purpose === 'wall'),
    ).toEqual([]);
  });

  it('calls a part its picture left nameless what the chat is called, before it asks about it, and takes the process the person states', async () => {
    const asked: IntakePickRequest[] = [];
    const { all } = deps({
      pick: (request) => {
        asked.push(request);
        return Promise.resolve([]);
      },
      title: () => Promise.resolve('Gearbox Housing'),
      brief: () => Promise.resolve({ ...NO_BRIEF, process: 'machining' }),
      read: () =>
        Promise.resolve({
          ...photo,
          partName: null,
          process: { family: 'casting', reason: 'The form is typical of a cast body.' },
        }),
    });
    await startBuild(
      "What will be the should cost for this part, and it's made up of machining?",
      [file('Pasted image 1.png'), file('housing.step')],
      all,
    );
    const made = intakeDraft.get().build?.plan;
    expect(made).toMatchObject({
      projectName: 'Gearbox Housing',
      parts: [
        {
          name: 'Gearbox Housing',
          partNumber: 'Gearbox Housing',
          processGroup: 'Machining',
          processReason: 'You wrote how it is made: Machining.',
          model: 'housing.step',
        },
      ],
    });
    expect(says('From what you wrote: made by Machining.')).toBe(true);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'grade' },
      text: 'Which material is Gearbox Housing made of?',
    });
    expect(asked.some((request) => request.purpose === 'process')).toBe(false);
    expect(asked.find((request) => request.purpose === 'material')).toMatchObject({
      part: { name: 'Gearbox Housing', processGroup: 'Machining' },
    });
  });

  it("names the project after the chat's title, never the prompt, and keeps the prompt as its description", async () => {
    const pasted = () => [file('Pasted image 1.png'), file('part.step')];
    const { all } = deps({
      title: () => Promise.resolve('Gearbox Housing'),
      read: () => Promise.resolve({ ...photo, partName: null }),
    });
    await startBuild('Maintain the should-cost model for this part', pasted(), all);
    expect(intakeDraft.get().build?.plan).toMatchObject({
      projectName: 'Gearbox Housing',
      projectDescription: 'Maintain the should-cost model for this part',
      parts: [{ name: 'Gearbox Housing' }],
    });
    intakeDraft.clear();
    await startBuild('What would this part cost?', pasted(), all);
    expect(intakeDraft.get().build?.plan.projectName).toBe('Gearbox Housing');
    intakeDraft.clear();
    const untitled = deps({ title: () => Promise.reject(new Error('no AI')) });
    await startBuild(
      'Pump frame housings',
      [file('bracket.png'), file('bracket.step')],
      untitled.all,
    );
    expect(intakeDraft.get().build?.plan.projectName).not.toBe('Pump frame housings');
    expect(intakeDraft.get().build?.plan.projectName).toBe('Car side mirror cover');
  });

  it('asks about a nameless part by its file when the chat cannot be named, as before', async () => {
    const { all } = deps({
      title: () => Promise.reject(new Error('no AI')),
      read: () => Promise.resolve({ ...photo, partName: null }),
    });
    await startBuild('cost this', [file('Pasted image 1.png'), file('part.step')], all);
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({
      name: 'Pasted image 1',
      partNumber: 'Pasted image 1',
    });
  });

  it('asks for the material with no suggestion when the model cannot be asked', async () => {
    const { all } = deps({
      pick: () => Promise.reject(new Error('You have used your daily AI allowance.')),
    });
    await startBuild('', cover(), all);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'grade' },
      pick: null,
      options: [],
    });
    expect(intakeDraft.get().working).toBe(false);
  });

  it('takes words that are no listed answer by spelling as the answer the model says they mean, and says what they were', async () => {
    const asked: IntakePickRequest[] = [];
    const pick = (request: IntakePickRequest): Promise<IntakePick[]> => {
      asked.push(request);
      return Promise.resolve(
        request.purpose === 'answer' && request.said.includes('mould')
          ? [{ choice: 'Plastic Molding', why: 'Another spelling of molding.' }]
          : [],
      );
    };
    const { all } = deps({
      pick,
      read: () => Promise.resolve({ ...photo, process: null }),
    });
    await startBuild('', cover(), all);
    const process = openQuestion();
    expect(process.question.need.kind).toBe('process');

    expect(
      await answerQuestion(process.id, { action: 'accept', value: 'by magic' }, all),
    ).toBe('Nothing here is called "by magic".');
    expect(openQuestion().id).toBe(process.id);
    expect(intakeDraft.get().working).toBe(false);

    expect(
      await answerQuestion(
        process.id,
        { action: 'accept', value: ' injection moulding ' },
        all,
      ),
    ).toBeNull();
    expect(asked.filter((request) => request.purpose === 'answer').at(-1)).toEqual({
      purpose: 'answer',
      question: 'Which process makes Car side mirror cover?',
      said: 'injection moulding',
      choices: all.groups,
    });
    expect(questions()[0]?.answer).toEqual({
      action: 'accept',
      value: 'Plastic Molding (from "injection moulding")',
    });
    expect(intakeDraft.get().build?.plan.parts[0]?.processGroup).toBe('Plastic Molding');
    expect(openQuestion().question.need.kind).toBe('grade');
  });

  it('offers the answers the words could mean when the model names several, and leaves the question open', async () => {
    const family = [
      { choice: 'ABS, General Purpose', why: 'The common ABS.' },
      { choice: 'ABS, High Impact', why: '' },
    ];
    const { all, created } = deps({
      pick: (request) => Promise.resolve(request.purpose === 'answer' ? family : []),
      madeIn: 'USA',
    });
    await startBuild('', cover(), all);
    const material = openQuestion();
    expect(
      await answerQuestion(
        material.id,
        { action: 'accept', value: 'acrylonitrile' },
        all,
      ),
    ).toBe(
      '"acrylonitrile" could be one of these. Choose one, or type more of the name.',
    );
    expect(openQuestion()).toMatchObject({
      id: material.id,
      question: {
        pick: null,
        options: [
          { value: 'ABS, General Purpose', why: 'The common ABS.' },
          { value: 'ABS, High Impact' },
        ],
        hint: 'These are the answers "acrylonitrile" could mean. Choose one, or type more of the name.',
      },
    });
    expect(intakeDraft.get().working).toBe(false);
    await answerQuestion(
      material.id,
      { action: 'accept', value: 'ABS, High Impact' },
      all,
    );
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'USA' }, all);
    await skipJob(all);
    expect(created[0]?.parts[0]).toMatchObject({ grade: 'ABS, High Impact' });
  });

  it('does not ask the model about words a listed answer holds', async () => {
    const pick = vi.fn((): Promise<IntakePick[]> => Promise.resolve([]));
    const { all } = deps({ pick });
    await startBuild('', cover(), all);
    const before = pick.mock.calls.length;
    expect(before).toBe(1);
    expect(
      await answerQuestion(openQuestion().id, { action: 'accept', value: 'abs' }, all),
    ).toMatch(/^Several match "abs"/);
    expect(pick).toHaveBeenCalledTimes(before);
  });

  it('stops at once while a picture is being read: nothing is created, and what the reader still returns is left out', async () => {
    const pending: ((reading: DrawingReading) => void)[] = [];
    const finish = (reading: DrawingReading): void => {
      for (const resolve of pending.splice(0)) resolve(reading);
    };
    const { all, created } = deps({
      read: () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    });
    const building = startBuild('', [file('mirror.png'), file('b.png')], all);
    expect(intakeDraft.get().working).toBe(true);
    stopBuild();
    expect(kinds()).toEqual(['user', 'step', 'step', 'say']);
    expect(thread()[1]).toMatchObject({
      title: 'Reading mirror.png',
      state: 'failed',
      detail: 'Stopped',
    });
    expect(thread()[2]).toMatchObject({
      title: 'Reading b.png',
      state: 'failed',
      detail: 'Stopped',
    });
    expect(thread()[3]).toMatchObject({ text: 'Stopped. Nothing was created.' });
    expect(intakeDraft.get()).toMatchObject({
      working: false,
      stopping: false,
      build: null,
    });

    finish(photo);
    await building;
    expect(kinds()).toEqual(['user', 'step', 'step', 'say']);
    expect(created).toHaveLength(0);
    stopBuild();
    expect(kinds()).toEqual(['user', 'step', 'step', 'say']);
  });

  it('ends the reading requests in flight when it is stopped, so the server stops reading too', async () => {
    const left: AbortSignal[] = [];
    const { all } = deps({
      read: (_file, _note, _onThought, signal) =>
        new Promise<DrawingReading>((_resolve, reject) => {
          if (!signal) return;
          left.push(signal);
          signal.addEventListener('abort', () => {
            reject(new DOMException('The request was ended.', 'AbortError'));
          });
        }),
    });
    const building = startBuild('', [file('mirror.png'), file('b.png')], all);
    expect(left.map((signal) => signal.aborted)).toEqual([false, false]);
    stopBuild();
    expect(left.map((signal) => signal.aborted)).toEqual([true, true]);
    await building;
    expect(thread().at(-1)).toMatchObject({ text: 'Stopped. Nothing was created.' });
  });

  it('leaves the reading requests alone when the build is not stopped', async () => {
    const left: AbortSignal[] = [];
    const { all } = deps({
      read: (_file, _note, _onThought, signal) => {
        if (signal) left.push(signal);
        return Promise.resolve(photo);
      },
    });
    await startBuild('', [file('mirror.png')], all);
    expect(left.map((signal) => signal.aborted)).toEqual([false]);
  });

  it('stops after the step in hand while parts are being created, keeps what was made, and says so', async () => {
    const making: {
      finish: (result: IntakeResult) => void;
      asksToStop: (() => boolean) | null;
    } = { finish: () => undefined, asksToStop: null };
    const { all } = deps({
      read: () => Promise.resolve(drawing),
      madeIn: 'USA',
      create: (_plan, _files, _onEvent, stopped) => {
        making.asksToStop = stopped;
        return new Promise((resolve) => {
          making.finish = resolve;
        });
      },
    });
    await startBuild('', bracket(), all);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'USA' }, all);
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    const building = answerQuestion(openQuestion().id, { action: 'skip' }, all);
    await vi.waitFor(() => {
      expect(making.asksToStop).not.toBeNull();
    });
    expect(making.asksToStop?.()).toBe(false);
    stopBuild();
    expect(intakeDraft.get()).toMatchObject({ working: true, stopping: true });
    expect(making.asksToStop?.()).toBe(true);
    expect(says('Stopped')).toBe(false);

    making.finish({
      ...made,
      parts: [
        {
          file: 'a.png',
          itemId: 'I1',
          costed: false,
          detail: 'Stopped before it was costed.',
        },
      ],
      stopped: true,
    });
    await building;
    expect(kinds().slice(-2)).toEqual(['result', 'say']);
    expect(thread().at(-1)).toMatchObject({
      text: 'Stopped. What was made so far is kept.',
    });
    expect(intakeDraft.get()).toMatchObject({
      working: false,
      stopping: false,
      build: null,
    });
  });

  it('stops while the model is asked what typed words mean, and its late answer changes nothing', async () => {
    let finish: (picks: IntakePick[]) => void = () => undefined;
    const pick = (request: IntakePickRequest): Promise<IntakePick[]> =>
      request.purpose === 'answer'
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve([]);
    const { all } = deps({
      pick,
      read: () => Promise.resolve({ ...photo, process: null }),
    });
    await startBuild('', cover(), all);
    const answering = answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'injection moulding' },
      all,
    );
    expect(intakeDraft.get().working).toBe(true);
    stopBuild();
    finish([{ choice: 'Plastic Molding', why: 'Another spelling.' }]);
    expect(await answering).toBeNull();
    expect(thread().at(-1)).toMatchObject({
      kind: 'say',
      text: 'Stopped. Nothing was created.',
    });
    expect(intakeDraft.get()).toMatchObject({ working: false, build: null });
  });

  it('creates a part without a cost when its question is skipped, and asks nothing more about it', async () => {
    const { all, created } = deps();
    await startBuild('', cover(), all);
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    expect(created).toHaveLength(1);
    expect(created[0]?.parts[0]).toMatchObject({ model: 'mirror.step', grade: null });
    expect(questions()).toHaveLength(1);
  });

  it('asks which process when the picture does not settle it, offering the family it points to', async () => {
    const { all } = deps({
      read: () =>
        Promise.resolve({
          ...photo,
          process: { family: 'casting', reason: 'A cast housing.' },
        }),
    });
    await startBuild('', [file('housing.png'), file('housing.step')], all);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'process' },
      pick: null,
      options: [{ value: 'Die Casting' }, { value: 'Sand Casting' }],
    });
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'Die Casting' },
      all,
    );
    expect(openQuestion().question.need.kind).toBe('grade');
  });

  it('says so when a file cannot be read or is not a part, and creates nothing from nothing', async () => {
    const failing = deps({
      read: () => Promise.reject(new Error('You have used your daily AI allowance.')),
    });
    await startBuild('', [file('a.png')], failing.all);
    expect(thread()[1]).toMatchObject({
      title: 'Could not read a.png',
      state: 'failed',
      detail: 'You have used your daily AI allowance.',
    });
    expect(thread().at(-1)).toMatchObject({
      kind: 'say',
      text: 'Nothing here can be made into a part, so nothing was created.',
    });
    expect(failing.created).toHaveLength(0);
    expect(intakeDraft.get().working).toBe(false);

    intakeDraft.clear();
    const cat = deps({ read: () => Promise.resolve({ ...photo, isDrawing: false }) });
    await startBuild('', [file('cat.png')], cat.all);
    expect(
      thread().some(
        (e) =>
          e.kind === 'say' &&
          e.text.includes('is not a drawing or a picture of a manufactured part'),
      ),
    ).toBe(true);
    expect(thread().find((e) => e.kind === 'say')).not.toHaveProperty('points');
    expect(cat.created).toHaveLength(0);
  });

  it("shows a drawing's reading as its points, and keeps the whole reading as what was said: the chat's naming is given all of it", async () => {
    const title = vi.fn((_said: string, _about: string) =>
      Promise.resolve('Mounting Bracket'),
    );
    const { all } = deps({
      read: () =>
        Promise.resolve({ ...drawing, unsure: ['The drill depth is not stated.'] }),
      title,
    });
    await startBuild('cost it', bracket(), all);
    const WHOLE =
      'This is MOUNTING BRACKET (BRKT-100). Note 3 says MACHINE FROM PLATE. Material on the drawing: AL 6061-T6. Overall: Block 120 × 60 × 12 mm. Not clear to me: The drill depth is not stated.';
    expect(thread()[2]).toEqual({
      kind: 'say',
      id: expect.any(Number) as number,
      text: WHOLE,
      points:
        'MOUNTING BRACKET (BRKT-100)\n- Material: AL 6061-T6. Size: Block 120 × 60 × 12 mm.\n- 1 point to check: The drill depth is not stated.',
    });
    expect(title).toHaveBeenCalledWith('cost it', WHOLE);
    expect(thread()[3]).toMatchObject({
      kind: 'say',
      text: expect.stringContaining(
        'a.step is the 3D model of MOUNTING BRACKET',
      ) as string,
    });
    expect(thread()[3]).not.toHaveProperty('points');
  });

  it('imports CAD files as they are, with no question', async () => {
    const { all, created } = deps();
    await startBuild('Pump frame', [file('frame.step')], all);
    expect(created[0]).toMatchObject({
      projectName: 'Mirror Cover',
      projectDescription: 'Pump frame',
      bomName: 'Imported parts',
      parts: [],
      cadFiles: ['frame.step'],
    });
  });

  it('says why when creating stops', async () => {
    const { all } = deps({
      read: () => Promise.resolve(drawing),
      madeIn: 'USA',
      create: () => Promise.reject(new Error('The project could not be created.')),
    });
    await startBuild('', bracket(), all);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'USA' }, all);
    await skipJob(all);
    expect(thread().at(-1)).toMatchObject({
      kind: 'say',
      text: 'Stopped: The project could not be created.',
    });
    expect(intakeDraft.get()).toMatchObject({ build: null, working: false });
  });

  it('never makes anything first for a picture, and never shows a model card: no 3D model is generated from one', async () => {
    const begin = vi.fn(() => Promise.resolve({ projectId: 'P1', bomId: 'B1' }));
    const { all } = deps({ begin });
    await startBuild('cost this', [file('mirror.png')], all);
    expect(begin).not.toHaveBeenCalled();
    expect(kinds()).not.toContain('model');
    intakeDraft.clear();
    await startBuild('cost this', cover(), all);
    expect(begin).not.toHaveBeenCalled();
    expect(kinds()).not.toContain('model');
    expect(intakeDraft.get().build).not.toHaveProperty('made');
  });
});

describe('what the reader thinks while it reads a drawing', () => {
  beforeEach(() => {
    intakeDraft.clear();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is kept under the drawing's step as it is written, in order, and stays there once the drawing is reviewed", async () => {
    const { all } = deps({
      read: (_file, _note, onThought) => {
        onThought?.('The title block names a mirror cover. ');
        onThought?.('\n\nThe walls look about 2 mm.');
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(photo);
          }, 300);
        });
      },
    });
    const building = startBuild('cost this cover', cover(), all);
    await vi.advanceTimersByTimeAsync(200);
    const reading = thread().find((e) => e.kind === 'step' && e.key.startsWith('read:'));
    expect(reading).toMatchObject({
      state: 'running',
      thought: 'The title block names a mirror cover. \n\nThe walls look about 2 mm.',
    });
    await vi.advanceTimersByTimeAsync(400);
    await building;
    expect(
      thread().find((e) => e.kind === 'step' && e.key.startsWith('read:')),
    ).toMatchObject({
      state: 'done',
      thought: expect.stringContaining('2 mm') as string,
    });
  });
});

describe('a line that several steps of a build can each find out', () => {
  const RULED_OUT =
    'Die Casting makes non-ferrous metal parts; Polycarbonate is plastic or rubber. No grade is suggested: choose a process that makes plastic or rubber parts, or say that the material has changed.';
  const said = (text: string) =>
    thread().filter((e) => e.kind === 'say' && e.text === text).length;

  it('is said once, however many of them say it, and again after the person has written', () => {
    intakeDraft.setThread([{ kind: 'user', id: 1, text: 'two covers', files: [] }]);
    sayOnce(RULED_OUT);
    sayOnce(RULED_OUT);
    sayOnce('Another thing.');
    sayOnce(RULED_OUT);
    expect(said(RULED_OUT)).toBe(1);
    expect(said('Another thing.')).toBe(1);
    intakeDraft.setThread((current) => [
      ...current,
      { kind: 'user', id: 2, text: 'make it a die casting', files: [] },
    ]);
    sayOnce(RULED_OUT);
    expect(said(RULED_OUT)).toBe(2);
  });
});

describe('what a build reasons out before it asks', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });

  it("takes what the person's own words state (place, quantity, life) and says so, asking only for the rest; a size or a wall they state is not taken", async () => {
    const said: { said: string; places: string[] }[] = [];
    const { all, created } = deps({
      brief: (words, places) => {
        said.push({ said: words, places });
        return Promise.resolve({
          annualVolume: 50_000,
          productionLifeYears: 5,
          location: 'India',
          process: null,
          wallMm: 2,
          sizeMm: [250, 120, 90],
        } as IntakeBrief);
      },
    });
    await startBuild(
      'mirror cover 250x120x90, 2 mm wall, 50k a year for 5 years in India',
      cover(),
      all,
    );

    expect(said).toEqual([
      {
        said: 'mirror cover 250x120x90, 2 mm wall, 50k a year for 5 years in India',
        places: ['India', 'USA'],
      },
    ]);
    const told = thread()
      .filter((e) => e.kind === 'say')
      .map((e) => e.text);
    expect(told).toContain(
      'From what you wrote: made in India, 50,000 a year, made for 5 years.',
    );
    expect(told.some((text) => /^(Size|Wall) of /.test(text))).toBe(false);
    expect(
      thread().some((e) => e.kind === 'step' && e.title === 'Reading what you wrote'),
    ).toBe(false);
    expect(questions().map((e) => e.question.need.kind)).toEqual(['grade']);
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'PC/ABS Blend' },
      all,
    );
    expect(questions()).toHaveLength(1);
    expect(created[0]).toMatchObject({
      location: 'India',
      annualVolume: 50_000,
      productionLifeYears: 5,
      parts: [{ grade: 'PC/ABS Blend', model: 'mirror.step', shape: null }],
    });
  });

  it('does not read the words when there are none, and asks everything when they cannot be read', async () => {
    const brief = vi.fn(() => Promise.reject(new Error('AI is off')));
    const { all } = deps({ brief });
    await startBuild('', cover(), all);
    expect(brief).not.toHaveBeenCalled();
    intakeDraft.clear();
    await startBuild('a cover', cover(), all);
    expect(brief).toHaveBeenCalledTimes(1);
    expect(openQuestion().question.need.kind).toBe('grade');
    expect(says('From what you wrote')).toBe(false);
  });

  it('offers the processes, the yearly quantities and the production lives the model reasons out for the part, the likeliest recommended', async () => {
    const asked: IntakePickRequest[] = [];
    const picks: Partial<Record<IntakePickRequest['purpose'], IntakePick[]>> = {
      process: [
        { choice: 'Plastic Molding', why: 'A thin cover made in numbers.' },
        { choice: 'Machining', why: 'For a few prototypes.' },
      ],
      volume: [
        { choice: '100,000', why: 'An exterior car part.' },
        { choice: '50,000', why: 'A smaller model.' },
      ],
      life: [{ choice: '5 years', why: "A car model's run." }],
    };
    const { all, created } = deps({
      read: () => Promise.resolve({ ...photo, process: null }),
      madeIn: 'India',
      pick: (request) => {
        asked.push(request);
        return Promise.resolve(picks[request.purpose] ?? []);
      },
    });
    await startBuild('cover for a car mirror', cover(), all);

    expect(asked[0]).toEqual({
      purpose: 'process',
      choices: [
        'Die Casting',
        'Machining',
        'Plastic Molding',
        'Sand Casting',
        'Sheet Metal',
      ],
      part: {
        name: 'Car side mirror cover',
        processGroup: '',
        materialRead: '',
        seen: '',
        note: 'cover for a car mirror',
        size: '',
      },
    });
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'process' },
      pick: 'Plastic Molding',
      options: [
        { value: 'Plastic Molding', why: 'A thin cover made in numbers.' },
        { value: 'Machining', why: 'For a few prototypes.' },
      ],
    });
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'Plastic Molding' },
      all,
    );
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'PC/ABS Blend' },
      all,
    );
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'India' }, all);

    expect(asked.at(-1)).toMatchObject({
      purpose: 'volume',
      choices: [
        '1',
        '10',
        '100',
        '500',
        '1,000',
        '5,000',
        '10,000',
        '50,000',
        '100,000',
        '500,000',
        '1,000,000',
      ],
      part: {
        name: 'Car side mirror cover',
        processGroup: 'Plastic Molding',
        seen: 'Material: PC/ABS Blend. Made in India.',
        note: 'cover for a car mirror',
        size: '',
      },
    });
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'volume' },
      pick: '100,000',
      options: [{ value: '50,000' }, { value: '100,000' }],
    });
    await answerQuestion(openQuestion().id, { action: 'accept', value: '100,000' }, all);
    expect(asked.at(-1)).toMatchObject({
      purpose: 'life',
      choices: ['1 year', '2 years', '3 years', '5 years', '7 years', '10 years'],
      part: { seen: 'Material: PC/ABS Blend. Made in India. 100,000 are made a year.' },
    });
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'life' },
      pick: '5 years',
      options: [{ value: '5 years' }],
    });
    expect(thread().some((e) => e.kind === 'step' && e.title.startsWith('Looking'))).toBe(
      false,
    );
    expect(created).toHaveLength(0);
    await answerQuestion(openQuestion().id, { action: 'accept', value: '5 years' }, all);
    expect(created[0]).toMatchObject({ annualVolume: 100_000, productionLifeYears: 5 });
  });

  it('tells the suggestions the size the drawing states, as a fact about the part', async () => {
    const asked: IntakePickRequest[] = [];
    const { all } = deps({
      read: () => Promise.resolve(drawing),
      madeIn: 'India',
      pick: (request) => {
        asked.push(request);
        return Promise.resolve([]);
      },
    });
    await startBuild('', bracket(), all);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'India' }, all);
    expect(asked.at(-1)).toMatchObject({
      purpose: 'volume',
      part: { name: 'MOUNTING BRACKET', size: 'Block 120 × 60 × 12 mm' },
    });
  });
});

describe('Plan: the same questions, and nothing created until the plan is checked', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });

  it('asks what a cost needs, then holds the plan for the person to check, correct and create', async () => {
    const { all, created } = deps({
      read: () => Promise.resolve(drawing),
      madeIn: 'USA',
    });
    await startBuild('', bracket(), all, 'plan');
    expect(intakeDraft.get().build?.review).toBe('asking');
    await createPlanned(all);
    expect(created).toHaveLength(0);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'USA' }, all);
    await skipJob(all);

    expect(created).toHaveLength(0);
    expect(intakeDraft.get()).toMatchObject({
      working: false,
      build: {
        review: 'ready',
        plan: {
          location: 'USA',
          parts: [{ grade: 'Aluminum, ANSI 6061', model: 'a.step' }],
        },
      },
    });
    expect(thread().at(-1)).toMatchObject({
      kind: 'say',
      text: 'The plan is below. Check it and correct what is wrong: nothing is created until you click Create project.',
    });

    const build = intakeDraft.get().build;
    if (!build) throw new Error('the plan is gone');
    intakeDraft.setBuild({
      ...build,
      plan: { ...build.plan, projectName: 'Bracket job', annualVolume: 2000 },
    });
    await createPlanned(all);
    expect(created).toEqual([
      expect.objectContaining({
        projectName: 'Bracket job',
        annualVolume: 2000,
        location: 'USA',
      }),
    ]);
    expect(kinds().slice(-2)).toEqual(['step', 'result']);
    expect(intakeDraft.get()).toMatchObject({ build: null, working: false });
    await createPlanned(all);
    expect(created).toHaveLength(1);
  });

  it('shows the plan at once when only CAD files were sent: there is nothing to ask', async () => {
    const { all, created } = deps();
    await startBuild('Pump frame', [file('frame.step')], all, 'plan');
    expect(questions()).toHaveLength(0);
    expect(intakeDraft.get().build).toMatchObject({
      review: 'ready',
      plan: { cadFiles: ['frame.step'], parts: [] },
    });
    expect(created).toHaveLength(0);
  });

  it('asks the size of a part that has only a picture, and with it skipped shows the plan, which waits to be created with no cost', async () => {
    const { all, created } = deps();
    await startBuild('cost this cover', [file('mirror.png')], all, 'plan');
    expect(questions().map((e) => e.question.need)).toEqual([
      { kind: 'overall', part: 'mirror.png' },
    ]);
    expect(
      says(
        'Car side mirror cover has no CAD file and its drawing does not settle its overall size',
      ),
    ).toBe(true);
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    await skipAll(all);
    expect(intakeDraft.get().build).toMatchObject({
      review: 'ready',
      plan: { parts: [{ file: 'mirror.png' }], cadFiles: [] },
    });
    expect(created).toHaveLength(0);
    await createPlanned(all);
    expect(created).toHaveLength(1);
    expect(created[0]?.parts[0]).not.toHaveProperty('model');
  });
});

describe('a question in the conversation', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });

  it('shows the question with its picture, then the answer in its place', async () => {
    const ask = vi.fn(() =>
      Promise.resolve({ answer: 'It is a machined bracket.', lookups: [] }),
    );
    intakeDraft.setNote('What is this part?');
    await askQuestion('What is this part?', [file('a.png')], ask);
    expect(ask).toHaveBeenCalledWith('What is this part?', [expect.any(File)]);
    expect(thread()).toMatchObject([
      { kind: 'user', text: 'What is this part?' },
      { kind: 'say', text: 'It is a machined bracket.' },
    ]);
    expect(intakeDraft.get()).toMatchObject({ note: '', working: false });
  });

  it('shows what was looked up in the Master Data, one line each, above the answer', async () => {
    const lookups = [
      'Raw Materials: "ABS", 3 of 31 records',
      'HR Rates: "injection" in India, 2 records',
    ];
    await askQuestion(
      'What does ABS cost, and an injection machine per hour in India?',
      [],
      () =>
        Promise.resolve({ answer: 'Generic ABS is stored at 2.31 USD per kg.', lookups }),
    );
    expect(thread().slice(1)).toMatchObject([
      {
        kind: 'step',
        state: 'done',
        title: 'Looked up Raw Materials: "ABS", 3 of 31 records',
      },
      {
        kind: 'step',
        state: 'done',
        title: 'Looked up HR Rates: "injection" in India, 2 records',
      },
      { kind: 'say', text: 'Generic ABS is stored at 2.31 USD per kg.' },
    ]);
  });

  it('stops waiting for an answer: the answer that comes later is left out', async () => {
    let finish: (answer: { answer: string; lookups: string[] }) => void = () => undefined;
    const asking = askQuestion(
      'Which process fits?',
      [],
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    stopBuild();
    finish({ answer: 'Machining.', lookups: [] });
    await asking;
    expect(kinds()).toEqual(['user', 'step', 'say']);
    expect(thread()[1]).toMatchObject({
      title: 'Answering',
      state: 'failed',
      detail: 'Stopped',
    });
    expect(thread()[2]).toMatchObject({ text: 'Stopped. Nothing was created.' });
    expect(intakeDraft.get().working).toBe(false);
  });

  it('says why when the question cannot be answered', async () => {
    await askQuestion('And in steel?', [], () =>
      Promise.reject(new Error('AI features are switched off by the operator.')),
    );
    expect(thread().at(-1)).toMatchObject({
      kind: 'step',
      title: 'Could not answer',
      state: 'failed',
      detail: 'AI features are switched off by the operator.',
    });
  });
});

describe('a drawing sent with the STEP of the same part', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const both = () => [file('mirror.png'), file('Car side mirror cover.step')];

  it('is one part with that STEP as its model: it is said, neither its size nor its wall is asked, and the STEP is not imported', async () => {
    const asked: string[] = [];
    const { all, created } = deps({
      onePartStep: (f) => {
        asked.push(f.name);
        return Promise.resolve(true);
      },
    });
    await startBuild('cost this cover', both(), all);
    expect(asked).toEqual(['Car side mirror cover.step']);
    expect(
      says(
        'Car side mirror cover.step is the 3D model of Car side mirror cover: the part is analysed and costed from it, and mirror.png is kept with it as its drawing.',
      ),
    ).toBe(true);
    expect(openQuestion().question.need).toEqual({ kind: 'grade', part: 'mirror.png' });
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'pc abs' }, all);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'India' }, all);
    await skipJob(all);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      cadFiles: [],
      parts: [
        {
          file: 'mirror.png',
          model: 'Car side mirror cover.step',
          processGroup: 'Plastic Molding',
          grade: 'PC/ABS Blend',
          shape: null,
        },
      ],
    });
    expect(questions().map((e) => e.question.need.kind)).toEqual([
      'grade',
      'location',
      'volume',
      'life',
    ]);
  });

  it('asks how the part is made, with the likely answers, when the drawing does not say, and then costs it from the model', async () => {
    const { all, created } = deps({
      read: () => Promise.resolve({ ...photo, process: null }),
      pick: (request) =>
        Promise.resolve(
          request.purpose === 'process'
            ? [
                {
                  choice: 'Plastic Molding',
                  why: 'A thin cover with ribs and bosses is moulded.',
                },
              ]
            : [],
        ),
    });
    await startBuild('cost this cover', both(), all);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'process', part: 'mirror.png' },
      pick: 'Plastic Molding',
    });
    expect(openQuestion().question.options[0]).toMatchObject({
      value: 'Plastic Molding',
    });
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'Plastic Molding' },
      all,
    );
    expect(openQuestion().question.need.kind).toBe('grade');
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'pc abs' }, all);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'India' }, all);
    await skipJob(all);
    expect(created[0]?.parts[0]).toMatchObject({
      model: 'Car side mirror cover.step',
      processGroup: 'Plastic Molding',
      grade: 'PC/ABS Blend',
    });
  });

  it('makes a STEP no drawing is of a part of its own, asks its process and material, and costs it from its model with no drawing', async () => {
    const { all, created } = deps();
    await startBuild(
      'cost these',
      [
        file('mirror.png'),
        file('Car side mirror cover.step'),
        file('Hinge bracket.step'),
      ],
      all,
    );
    expect(
      says(
        'Hinge bracket.step has no drawing of its own: it is a part of its own, Hinge bracket, analysed and costed from its 3D model.',
      ),
    ).toBe(true);
    const need = () => openQuestion().question.need;
    expect(need()).toEqual({ kind: 'grade', part: 'mirror.png' });
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'pc abs' }, all);
    expect(need()).toEqual({ kind: 'process', part: 'Hinge bracket.step' });
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'Machining' },
      all,
    );
    expect(need()).toEqual({ kind: 'grade', part: 'Hinge bracket.step' });
    await answerQuestion(openQuestion().id, { action: 'accept', value: '6061' }, all);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'India' }, all);
    await skipJob(all);
    expect(created[0]).toMatchObject({
      cadFiles: [],
      parts: [
        { file: 'mirror.png', model: 'Car side mirror cover.step' },
        {
          file: 'Hinge bracket.step',
          model: 'Hinge bracket.step',
          name: 'Hinge bracket',
          processGroup: 'Machining',
          grade: 'Aluminum, ANSI 6061',
        },
      ],
    });
  });

  it("leaves an assembly's STEP to the import, and a page that cannot tell pairs nothing: the drawn part then has no CAD file, and with its size skipped is created with no cost", async () => {
    for (const onePartStep of [
      () => Promise.resolve(false),
      () => Promise.reject(new Error('unreadable')),
      undefined,
    ]) {
      intakeDraft.clear();
      const { all, created } = deps({ onePartStep });
      await startBuild('cost this cover', both(), all);
      expect(says('Car side mirror cover.step is the 3D model')).toBe(false);
      expect(thread().some((e) => e.kind === 'say' && e.text === NO_CAD)).toBe(true);
      expect(questions().map((e) => e.question.need)).toEqual([
        { kind: 'overall', part: 'mirror.png' },
      ]);
      await answerQuestion(openQuestion().id, { action: 'skip' }, all);
      await skipAll(all);
      expect(created[0]).toMatchObject({ cadFiles: ['Car side mirror cover.step'] });
      expect(created[0]?.parts[0]).not.toHaveProperty('model');
    }
  });
});

describe('the processes of an upload, reviewed before anything is costed', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const option = (processGroup: string, available = true) => ({
    processGroup,
    why: `Why ${processGroup} fits this cover.`,
    available,
  });
  const review = (
    options = [
      option('Plastic Molding'),
      option('Machining'),
      option('Die Casting'),
      option('Sheet Metal'),
    ],
  ): ProcessReview => ({
    suggestions: [
      {
        part: 'Car side mirror cover',
        refs: ['mirror.step'],
        understood: 'A thin moulded cover, about 2 mm walls.',
        options,
      },
    ],
    sources: [],
  });
  type ReviewEntry = Extract<Entry, { kind: 'processes' }>;
  const shown = () => {
    const entry = thread().find((e): e is ReviewEntry => e.kind === 'processes');
    if (!entry) throw new Error('no review is shown');
    return entry;
  };
  const suggesting = (given: ProcessReview | null = review()) =>
    vi.fn((_note: string, _known: string, _files: File[], _readings?: unknown) =>
      Promise.resolve({
        review: given,
        lookups: ['Web: how mirror covers are made, 2 pages'],
        notRead: [],
      }),
    );

  it('shows one review after the files are read and before any question, and waits for the OK: nothing is asked or created', async () => {
    const processOptions = suggesting();
    const { all, created } = deps({ processOptions });
    await startBuild('cost this cover, it is moulded', cover(), all);
    expect(kinds()).toEqual(['user', 'step', 'say', 'say', 'step', 'processes']);
    expect(thread()[4]).toMatchObject({
      title: 'Looked up Web: how mirror covers are made, 2 pages',
      state: 'done',
    });
    expect(shown()).toMatchObject({ from: 'build', review: review() });
    expect(shown().approved).toBeUndefined();
    expect(questions()).toHaveLength(0);
    expect(created).toHaveLength(0);
    expect(intakeDraft.get()).toMatchObject({
      working: false,
      build: { reviewed: true },
    });
    const [note, known, files] = processOptions.mock.calls[0] ?? [];
    expect(note).toBe('cost this cover, it is moulded');
    expect(known).toContain('mirror.png + mirror.step: Car side mirror cover.');
    expect(known).toContain('The reader saw: The form is a thin moulded cover.');
    expect(files?.map((sent) => sent.name)).toEqual(['mirror.png', 'mirror.step']);
  });

  it("sends each part's drawing reading so every process is judged against it, and says in the thought process what the drawing rules out", async () => {
    const dfm = (critical: number, major: number, title = '') => ({
      critical,
      major,
      minor: 0,
      issues: title
        ? [
            {
              severity: critical ? ('critical' as const) : ('major' as const),
              title,
              recommendation: 'Machine it after casting.',
            },
          ]
        : [],
      unavailable: 4,
      missing: 1,
    });
    const judged = review([
      { ...option('Plastic Molding'), dfm: dfm(0, 0) },
      { ...option('Die Casting'), dfm: dfm(1, 0, 'Ø8 H7: finer than Die Casting holds') },
    ]);
    const processOptions = suggesting(judged);
    const tolerance = {
      kind: 'size' as const,
      stated: 'Ø8 H7',
      characteristic: null,
      nominalMm: 8,
      diameter: true,
      bandMm: null,
      fit: 'H7',
      count: 1,
      unsure: false,
    };
    const { all } = deps({
      processOptions,
      read: () =>
        Promise.resolve({ ...photo, material: 'PA6 GF30', tolerances: [tolerance] }),
    });
    await startBuild('cost this cover, it is moulded', cover(), all);
    const readings = processOptions.mock.calls[0]?.[3] as
      | { ref: string; reading: { material: string | null; tolerances: unknown[] } }[]
      | undefined;
    expect(
      readings?.map((r) => [r.ref, r.reading.material, r.reading.tolerances.length]),
    ).toEqual([['mirror.png', 'PA6 GF30', 1]]);
    const checked = thread().find(
      (e) => e.kind === 'step' && e.title === 'Checked each process against the drawing',
    );
    expect(checked).toMatchObject({
      state: 'done',
      detail: '1 of 2 processes cannot hold a requirement of the drawing',
    });
    expect(checked?.kind === 'step' ? checked.thought : '').toContain(
      'Car side mirror cover, Die Casting + Machining: critical: Ø8 H7: finer than Die Casting holds',
    );
    expect(shown().review.suggestions[0]?.options[1]?.dfm?.critical).toBe(1);
  });

  it("is not shown when the person's own words said how the part is made: that process is the part's, and the build goes on to its questions", async () => {
    const processOptions = suggesting();
    const { all, created } = deps({
      processOptions,
      brief: () => Promise.resolve({ ...NO_BRIEF, process: 'machining' }),
    });
    await startBuild('build me a should cost for this machining', cover(), all);
    expect(processOptions).not.toHaveBeenCalled();
    expect(thread().some((e) => e.kind === 'processes')).toBe(false);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'grade', part: 'mirror.png' },
    });
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({
      processGroup: 'Machining',
    });
    expect(created).toHaveLength(0);
  });

  it('is still shown when only the drawing suggests the process', async () => {
    const processOptions = suggesting();
    const { all } = deps({ processOptions });
    await startBuild('cost this cover', cover(), all);
    expect(processOptions).toHaveBeenCalledTimes(1);
    expect(shown().from).toBe('build');
  });

  it("costs each part with what was approved: a switched process is the part's, its material is asked for that process, and the review is not shown again", async () => {
    const processOptions = suggesting();
    const { all, created } = deps({ processOptions });
    await startBuild('cost this cover', cover(), all);
    expect(await approveProcesses(shown().id, ['Machining'], all)).toBeNull();
    expect(shown().approved).toEqual(['Machining']);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'grade', part: 'mirror.png' },
      choices: ['Aluminum, ANSI 6061', 'Aluminum, ANSI 7050'],
    });
    await answerQuestion(openQuestion().id, { action: 'accept', value: '6061' }, all);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'India' }, all);
    await skipJob(all);
    expect(created[0]?.parts[0]).toMatchObject({
      processGroup: 'Machining',
      processReason: 'Why Machining fits this cover.',
      grade: 'Aluminum, ANSI 6061',
      model: 'mirror.step',
    });
    expect(processOptions).toHaveBeenCalledTimes(1);
    expect(await approveProcesses(shown().id, ['Die Casting'], all)).toBeNull();
    expect(shown().approved).toEqual(['Machining']);
  });

  it('takes a process the person typed by its name, though the review did not offer it, and the part is costed with it', async () => {
    const pick = vi.fn(() => Promise.resolve([]));
    const { all } = deps({
      processOptions: suggesting(
        review([option('Plastic Molding'), option('Machining')]),
      ),
      pick,
    });
    await startBuild('cost this cover', cover(), all);
    expect(
      await approveProcesses(shown().id, ['Plastic Molding'], all, ['sand casting']),
    ).toBeNull();
    expect(pick).not.toHaveBeenCalledWith(expect.objectContaining({ purpose: 'answer' }));
    expect(shown().approved).toEqual(['Sand Casting']);
    expect(shown().review.suggestions[0]?.options.at(-1)).toEqual({
      processGroup: 'Sand Casting',
      why: 'The process you typed for this part.',
      available: true,
    });
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({
      processGroup: 'Sand Casting',
    });
  });

  it("has the AI read a typed process that is no process's name, and takes the one it means", async () => {
    const asked: unknown[] = [];
    const { all } = deps({
      processOptions: suggesting(),
      pick: (request) => {
        asked.push(request);
        return Promise.resolve(
          request.purpose === 'answer'
            ? [{ choice: 'Machining', why: 'Turned from bar is machining.' }]
            : [],
        );
      },
    });
    await startBuild('cost this cover', cover(), all);
    expect(
      await approveProcesses(shown().id, ['Plastic Molding'], all, ['turned from bar']),
    ).toBeNull();
    expect(asked).toContainEqual({
      purpose: 'answer',
      question: 'Which process is Car side mirror cover made by?',
      said: 'turned from bar',
      choices: [
        'Die Casting',
        'Machining',
        'Plastic Molding',
        'Sand Casting',
        'Sheet Metal',
      ],
    });
    expect(shown().approved).toEqual(['Machining']);
  });

  it('says why a typed process cannot be taken, and approves nothing: it names none costed here, or could be several', async () => {
    let meant: { choice: string; why: string }[] = [];
    const { all, created } = deps({
      processOptions: suggesting(),
      pick: (request) => Promise.resolve(request.purpose === 'answer' ? meant : []),
    });
    await startBuild('cost this cover', cover(), all);
    expect(
      await approveProcesses(shown().id, ['Plastic Molding'], all, ['knitting']),
    ).toBe(
      '"knitting" is not a process that is costed here, for Car side mirror cover. The processes costed here: Die Casting, Machining, Plastic Molding, Sand Casting, Sheet Metal.',
    );
    meant = [
      { choice: 'Die Casting', why: '' },
      { choice: 'Sand Casting', why: '' },
    ];
    expect(await approveProcesses(shown().id, ['Plastic Molding'], all, ['cast'])).toBe(
      '"cast" could be Die Casting or Sand Casting for Car side mirror cover: type the one you mean.',
    );
    expect(shown().approved).toBeUndefined();
    expect(questions()).toHaveLength(0);
    expect(created).toHaveLength(0);
  });

  const pair = () => [
    file('mirror.png'),
    file('mirror.step'),
    file('pin.png'),
    file('pin.step'),
  ];
  const reading = (sent: File) =>
    Promise.resolve(
      sent.name.startsWith('pin') ? { ...photo, partName: 'Dowel pin' } : photo,
    );
  const both = (): ProcessReview => ({
    suggestions: [
      {
        part: 'Car side mirror cover',
        refs: ['mirror.step'],
        understood: '',
        options: [option('Plastic Molding'), option('Machining')],
      },
      {
        part: 'Dowel pin',
        refs: ['pin.step'],
        understood: '',
        options: [option('Machining'), option('Die Casting')],
      },
    ],
    sources: [],
  });

  it('leaves out a part the person removed from the review: it is not created or asked about, and the others are costed as approved', async () => {
    const { all, created } = deps({ read: reading, processOptions: suggesting(both()) });
    await startBuild('cost these', pair(), all);
    expect(intakeDraft.get().build?.plan.parts.map((p) => p.name)).toEqual([
      'Car side mirror cover',
      'Dowel pin',
    ]);
    expect(
      await approveProcesses(
        shown().id,
        ['Machining', 'Machining'],
        all,
        [],
        [false, true],
      ),
    ).toBeNull();
    expect(shown()).toMatchObject({ approved: ['Machining'], removed: ['Dowel pin'] });
    expect(shown().review.suggestions.map((s) => s.part)).toEqual([
      'Car side mirror cover',
    ]);
    expect(says('Left out, as you removed it: Dowel pin. It is not costed now.')).toBe(
      true,
    );
    expect(
      intakeDraft.get().build?.plan.parts.map((p) => [p.name, p.processGroup]),
    ).toEqual([['Car side mirror cover', 'Machining']]);
    await skipAll(all);
    expect(created[0]?.parts.map((p) => p.name)).toEqual(['Car side mirror cover']);
    expect(questions().some((q) => q.question.need.part === 'pin.png')).toBe(false);
  });

  it('does not take an OK with every part removed, and ignores what was typed for a removed part', async () => {
    const pick = vi.fn(() => Promise.resolve([]));
    const { all } = deps({ read: reading, processOptions: suggesting(both()), pick });
    await startBuild('cost these', pair(), all);
    expect(await approveProcesses(shown().id, [null, null], all, [], [true, true])).toBe(
      'Every part is removed from this list. Put back the ones to cost, or stop.',
    );
    expect(shown().approved).toBeUndefined();
    expect(shown().review.suggestions).toHaveLength(2);
    expect(
      await approveProcesses(
        shown().id,
        ['Plastic Molding', null],
        all,
        [null, 'knitting'],
        [false, true],
      ),
    ).toBeNull();
    expect(pick).not.toHaveBeenCalledWith(expect.objectContaining({ purpose: 'answer' }));
    expect(shown().approved).toEqual(['Plastic Molding']);
  });

  it('builds the files of a question without the part the person removed from its review', async () => {
    const { all } = deps({ read: reading });
    await askQuestion('how would you make these?', pair(), () =>
      Promise.resolve({
        answer: 'Mould one, turn the other.',
        lookups: [],
        processes: both(),
      }),
    );
    expect(
      await approveProcesses(
        shown().id,
        ['Plastic Molding', 'Machining'],
        all,
        [],
        [false, true],
      ),
    ).toBeNull();
    expect(
      thread()
        .filter((e) => e.kind === 'user')
        .at(-1),
    ).toMatchObject({
      text: 'I approve these processes:\n- Car side mirror cover [mirror.step]: Plastic Molding',
    });
    expect(intakeDraft.get().build?.plan.parts.map((p) => p.name)).toEqual([
      'Car side mirror cover',
    ]);
  });

  it('says why a part that came in a file with other parts cannot be left out after a question, and approves nothing', async () => {
    const { all } = deps();
    const packed: ProcessReview = {
      ...both(),
      suggestions: both().suggestions.map((s) => ({
        ...s,
        refs: [`kit/${s.refs[0] ?? ''}`],
      })),
    };
    await askQuestion('how would you make these?', [file('kit.zip')], () =>
      Promise.resolve({
        answer: 'Mould one, turn the other.',
        lookups: [],
        processes: packed,
      }),
    );
    expect(
      await approveProcesses(
        shown().id,
        ['Plastic Molding', 'Machining'],
        all,
        [],
        [false, true],
      ),
    ).toBe(
      'Dowel pin cannot be left out here: it came in a file that holds other parts too. Approve, then remove it in the list of parts beside the chat.',
    );
    expect(shown().approved).toBeUndefined();
    expect(shown().review.suggestions).toHaveLength(2);
  });

  it('takes the recommended process when nothing is switched, and never one that is not costed here', async () => {
    const { all } = deps({
      processOptions: suggesting(
        review([
          option('Die Casting', false),
          option('Plastic Molding'),
          option('Machining'),
        ]),
      ),
    });
    await startBuild('cost this cover', cover(), all);
    await approveProcesses(shown().id, ['Die Casting'], all);
    expect(shown().approved).toEqual(['Plastic Molding']);
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({
      processGroup: 'Plastic Molding',
    });
  });

  it('creates a part none of whose processes is costed here without a cost, and asks nothing about it', async () => {
    const { all, created } = deps({
      processOptions: suggesting(
        review([option('Die Casting', false), option('Sand Casting', false)]),
      ),
    });
    await startBuild('cost this cover', cover(), all);
    await approveProcesses(shown().id, [null], all);
    expect(shown().approved).toEqual([null]);
    expect(
      says(
        'Car side mirror cover is created without a cost: none of the processes that could make it is costed in this installation.',
      ),
    ).toBe(true);
    expect(questions()).toHaveLength(0);
    expect(created[0]?.parts[0]).toMatchObject({
      processGroup: null,
      grade: null,
      model: 'mirror.step',
    });
  });

  it("offers the common processes, the drawing's own first, when the AI cannot suggest: the review never fails", async () => {
    for (const processOptions of [
      suggesting(null),
      vi.fn(() => Promise.reject(new Error('The AI service is busy.'))),
    ]) {
      intakeDraft.clear();
      const { all } = deps({ processOptions });
      await startBuild('cost this cover', cover(), all);
      expect(shown()).toMatchObject({
        from: 'build',
        review: { suggestions: [{ refs: ['mirror.png', 'mirror.step'] }] },
      });
      expect(shown().review.suggestions[0]?.options[0]).toEqual({
        processGroup: 'Plastic Molding',
        why: 'The form is a thin moulded cover.',
        available: true,
      });
      expect(
        shown().review.suggestions[0]?.options.map((option) => option.processGroup),
      ).toEqual(['Plastic Molding', 'Stock Machining', 'Forging', 'Sheet Metal']);
      expect(thread().some((e) => e.kind === 'step' && e.state === 'failed')).toBe(false);
      expect(
        thread().some(
          (e) =>
            e.kind === 'step' &&
            e.state === 'done' &&
            e.title === 'Processes suggested without the AI' &&
            e.detail.includes('choose the one it is made by'),
        ),
      ).toBe(true);
      expect(await approveProcesses(shown().id, ['Plastic Molding'], all)).toBeNull();
      expect(openQuestion().question.need).toEqual({ kind: 'grade', part: 'mirror.png' });
    }
  });

  it('offers the common processes to a part whose drawing named none, when the AI cannot suggest', async () => {
    const processOptions = vi.fn(() =>
      Promise.reject(new Error('The AI service is busy.')),
    );
    const { all } = deps({
      processOptions,
      read: () =>
        Promise.resolve({
          ...photo,
          process: { family: 'casting', reason: 'A cast housing.' },
        }),
    });
    await startBuild('cost this cover', cover(), all);
    expect(
      shown().review.suggestions[0]?.options.map((option) => option.processGroup),
    ).toEqual(['Stock Machining', 'Forging', 'Sheet Metal', 'Plastic Molding']);
  });

  it('suggests nothing for a part that has only a picture: it has no CAD file and no cost', async () => {
    const processOptions = suggesting();
    const { all } = deps({ processOptions });
    await startBuild('cost this cover', [file('mirror.png')], all);
    expect(processOptions).not.toHaveBeenCalled();
    expect(thread().some((e) => e.kind === 'processes')).toBe(false);
  });

  it('builds the files of a question once its review is approved: the parts are created and costed with the approved processes, and not reviewed again', async () => {
    const processOptions = suggesting();
    const { all, created } = deps({ processOptions });
    const ask = vi.fn(() =>
      Promise.resolve({
        answer: 'I recommend moulding it.',
        lookups: [],
        processes: review(),
      }),
    );
    await askQuestion('how would you make this?', cover(), ask);
    expect(kinds()).toEqual(['user', 'say', 'processes']);
    expect(shown()).toMatchObject({ from: 'ask' });
    expect(intakeDraft.get().build).toBeNull();
    expect(await approveProcesses(shown().id, ['Machining'], all)).toBeNull();
    expect(shown().approved).toEqual(['Machining']);
    expect(
      thread()
        .filter((e) => e.kind === 'user')
        .at(-1),
    ).toMatchObject({
      text: 'I approve these processes:\n- Car side mirror cover [mirror.step]: Machining',
    });
    expect(processOptions).not.toHaveBeenCalled();
    expect(thread().filter((e) => e.kind === 'processes')).toHaveLength(1);
    expect(openQuestion().question.need).toEqual({ kind: 'grade', part: 'mirror.png' });
    await answerQuestion(openQuestion().id, { action: 'accept', value: '6061' }, all);
    await answerQuestion(openQuestion().id, { action: 'accept', value: 'India' }, all);
    await skipJob(all);
    expect(created[0]?.parts[0]).toMatchObject({
      processGroup: 'Machining',
      grade: 'Aluminum, ANSI 6061',
      model: 'mirror.step',
    });
  });

  it('says why when the files of a question are no longer in the chat, and approves nothing', async () => {
    const { all, created } = deps();
    const kept = [new File([], 'mirror.png'), new File([], 'mirror.step')];
    await askQuestion('how would you make this?', kept, () =>
      Promise.resolve({ answer: 'Moulded.', lookups: [], processes: review() }),
    );
    expect(await approveProcesses(shown().id, ['Machining'], all)).toBe(
      'The files of these parts are not in this chat any more. Add them again and send them in Build.',
    );
    expect(shown().approved).toBeUndefined();
    expect(created).toHaveLength(0);
  });
});

describe('drawings read two at a time', () => {
  it('reads two drawings at once, never more, and tells their readings in the order of the files', async () => {
    let running = 0,
      most = 0;
    const order: string[] = [];
    const { all } = deps({
      read: async (f: File) => {
        running++;
        most = Math.max(most, running);
        await new Promise<void>((r) => setTimeout(r, f.name === 'a.png' ? 15 : 2));
        running--;
        order.push(f.name);
        return photo;
      },
    });
    await startBuild(
      '',
      [file('a.png'), file('b.png'), file('c.png'), file('d.png')],
      all,
    );
    expect(most).toBe(2);
    expect(order[0]).not.toBe('a.png');
    const reviewed = thread()
      .filter((e) => (e as { title?: string }).title?.startsWith('Reviewed'))
      .map((e) => (e as { title: string }).title);
    expect(reviewed.slice(0, 4)).toEqual([
      'Reviewed a.png',
      'Reviewed b.png',
      'Reviewed c.png',
      'Reviewed d.png',
    ]);
  });
});

describe('3D models sent after the chat made its parts from drawings', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const before = [
    {
      itemId: 'D1',
      name: 'RING-01',
      partNumber: 'BRKT-P01',
      has3d: false,
      has2d: true,
      grade: 'Titanium, Ti-6Al-4V',
      processGroup: 'Machining',
      location: 'India',
      annualVolume: 500,
      productionLifeYears: 5,
    },
    {
      itemId: 'D2',
      name: 'RING-02',
      partNumber: 'BRKT-P02',
      has3d: false,
      has2d: true,
      grade: 'Titanium, Ti-6Al-4V',
      processGroup: 'Machining',
      location: 'India',
      annualVolume: 500,
      productionLifeYears: 5,
    },
  ];
  const models = () => [file('BRKT-P01-R2.step'), file('BRKT-P02-R1.step')];

  it("costs each model with its drawn part's material, process, place and quantities, in the chat's BOM, and asks nothing", async () => {
    const { all, created } = deps({ earlierParts: () => Promise.resolve(before) });
    await startBuild('now do the same for these', models(), all);
    expect(questions()).toHaveLength(0);
    expect(created).toHaveLength(1);
    const [plan] = created;
    if (!plan) throw new Error('nothing was created');
    expect(plan).toMatchObject({
      bomName: 'Parts from drawings',
      location: 'India',
      annualVolume: 500,
      productionLifeYears: 5,
      cadFiles: [],
    });
    expect(plan.parts.map((p) => [p.model, p.grade, p.processGroup, p.earlier])).toEqual([
      [
        'BRKT-P01-R2.step',
        'Titanium, Ti-6Al-4V',
        'Machining',
        { itemId: 'D1', name: 'RING-01', attach: false },
      ],
      [
        'BRKT-P02-R1.step',
        'Titanium, Ti-6Al-4V',
        'Machining',
        { itemId: 'D2', name: 'RING-02', attach: false },
      ],
    ]);
    expect(
      says(
        'All 2 3D models are of parts drawn earlier in this chat (BRKT-P01-R2.step is RING-01; BRKT-P02-R1.step is RING-02)',
      ),
    ).toBe(true);
    expect(says("They are added to this chat's BOM as parts of their own")).toBe(true);
  });

  it('adds each model to its drawn part when the person asks, in the BOM the drawings are in', async () => {
    const { all, created } = deps({ earlierParts: () => Promise.resolve(before) });
    await startBuild(
      'add this 3D also in the 2D and give me the final cost',
      models(),
      all,
    );
    const [plan] = created;
    if (!plan) throw new Error('nothing was created');
    expect(plan.parts.map((p) => [p.name, p.earlier?.attach])).toEqual([
      ['RING-01', true],
      ['RING-02', true],
    ]);
    expect(says('Each is added to its drawn part as its 3D model')).toBe(true);
  });

  it('asks the process of a model that is of no drawn part, and only of it', async () => {
    const { all, created } = deps({ earlierParts: () => Promise.resolve(before) });
    await startBuild('now these', [...models(), file('COVER-9.step')], all);
    expect(says('COVER-9.step is of no part drawn in this chat')).toBe(true);
    expect(openQuestion().question.need).toEqual({
      kind: 'process',
      part: 'COVER-9.step',
    });
    expect(created).toHaveLength(0);
  });

  it("offers the materials this chat's parts were costed with for a model of no drawn part, and says it is the model that names none", async () => {
    const { all } = deps({
      earlierParts: () => Promise.resolve(before),
      grades: () => Promise.resolve(['Aluminum, ANSI 6061', 'Titanium, Ti-6Al-4V']),
    });
    await startBuild('now these', [file('COVER-9.step')], all);
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'Machining' },
      all,
    );
    const question = openQuestion().question;
    expect(question.need).toEqual({ kind: 'grade', part: 'COVER-9.step' });
    expect(question.options[0]).toEqual({
      value: 'Titanium, Ti-6Al-4V',
      why: 'Suggested. The material of RING-01, costed in this chat.',
    });
    expect(question.hint).toMatch(
      /^Its 3D model names no material\. These are suggested/,
    );
  });

  it('imports the files as they are in a chat that made nothing before', async () => {
    const { all, created } = deps({ earlierParts: () => Promise.resolve([]) });
    await startBuild('', models(), all);
    expect(created[0]?.cadFiles).toEqual(['BRKT-P01-R2.step', 'BRKT-P02-R1.step']);
    expect(created[0]?.parts).toEqual([]);
  });
});

describe('a drawing sent after the chat made its part from the 3D model', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const modelled = {
    itemId: 'M1',
    name: 'BRKT-100 Mounting Bracket',
    partNumber: 'BRKT-100 Mounting Bracket',
    has3d: true,
    has2d: false,
    grade: 'Aluminum, ANSI 6061',
    processGroup: 'Machining',
    location: 'India',
    annualVolume: 1000,
    productionLifeYears: 5,
  };
  const sent = (over: Partial<BuildDeps> = {}) =>
    deps({
      read: () => Promise.resolve(drawing),
      earlierParts: () => Promise.resolve([modelled]),
      ...over,
    });

  it("is that part's drawing: no second part is made, nothing is asked, and the part is costed again where it is, as it was costed before", async () => {
    const { all, created } = sent();
    await startBuild('', [file('bracket.pdf')], all);
    expect(questions()).toHaveLength(0);
    const [plan] = created;
    if (!plan) throw new Error('nothing was created');
    expect(plan).toMatchObject({
      location: 'India',
      annualVolume: 1000,
      productionLifeYears: 5,
    });
    expect(plan.parts).toHaveLength(1);
    expect(plan.parts[0]).toMatchObject({
      file: 'bracket.pdf',
      name: 'BRKT-100 Mounting Bracket',
      grade: 'Aluminum, ANSI 6061',
      processGroup: 'Machining',
      materialRead: 'AL 6061-T6',
      inBom: { itemId: 'M1', addDrawing: true },
      earlier: { itemId: 'M1', name: 'BRKT-100 Mounting Bracket', attach: true },
    });
    expect(
      says(
        'bracket.pdf is the drawing of BRKT-100 Mounting Bracket, which this chat made from its 3D model: it is added to that part, and the part is costed again from its 3D model.',
      ),
    ).toBe(true);
    expect(says('MOUNTING BRACKET has no CAD file')).toBe(false);
    expect(says('BRKT-100 Mounting Bracket has no CAD file')).toBe(false);
  });

  it('is a part of its own when the person asks for it apart, when the modelled part has a drawing already, and when it is of no part made before', async () => {
    const apart = sent();
    await startBuild('cost this as a separate part', [file('bracket.pdf')], apart.all);
    expect(says('bracket.pdf is the drawing of')).toBe(false);
    expect(
      says('MOUNTING BRACKET has no CAD file, so it is costed from the drawing'),
    ).toBe(true);
    intakeDraft.clear();
    const drawnAlready = sent({
      earlierParts: () => Promise.resolve([{ ...modelled, has2d: true }]),
    });
    await startBuild('', [file('bracket.pdf')], drawnAlready.all);
    expect(says('bracket.pdf is the drawing of')).toBe(false);
    expect(
      says('MOUNTING BRACKET has no CAD file, so it is costed from the drawing'),
    ).toBe(true);
    intakeDraft.clear();
    const another = sent({
      earlierParts: () =>
        Promise.resolve([{ ...modelled, name: 'Cover plate', partNumber: 'CVR-7' }]),
    });
    await startBuild('', [file('bracket.pdf')], another.all);
    expect(says('bracket.pdf is the drawing of')).toBe(false);
    expect(
      says('MOUNTING BRACKET has no CAD file, so it is costed from the drawing'),
    ).toBe(true);
  });
});

describe('what is made is kept as it is made, and a part without a cost is costed again', () => {
  beforeEach(() => {
    intakeDraft.clear();
  });
  const results = () =>
    thread().filter((e): e is Extract<Entry, { kind: 'result' }> => e.kind === 'result');

  it('keeps the BOM and its parts in the conversation as soon as they are in it, and puts the result in their place at the end', async () => {
    const sofar: IntakeResult = {
      projectId: 'P1',
      bomId: 'B1',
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
    };
    let seen: number | undefined;
    const before = [
      {
        itemId: 'D1',
        name: 'RING-01',
        partNumber: 'BRKT-P01',
        has3d: false,
        has2d: true,
        grade: 'Titanium, Ti-6Al-4V',
        processGroup: 'Machining',
        location: 'India',
        annualVolume: 500,
        productionLifeYears: 5,
      },
    ];
    const { all } = deps({
      earlierParts: () => Promise.resolve(before),
      create: (_plan, _files, _onEvent, _stopped, _made, placed) => {
        placed?.(sofar);
        seen = results().length;
        expect(results()[0]?.result).toEqual(sofar);
        return Promise.resolve(made);
      },
    });
    await startBuild('now these', [file('BRKT-P01-R2.step')], all);
    expect(seen).toBe(1);
    expect(results().map((r) => r.result)).toEqual([made]);
  });

  const ring = {
    name: 'Ring',
    grade: 'Titanium, Ti-6Al-4V',
    processGroup: 'Machining',
    location: 'India',
    costRegion: null,
    annualVolume: 500,
    productionLifeYears: 5,
    batchSize: null,
    hasFile: true,
  };

  it('goes in the chat: the AI says why the parts have no cost, what is missing is asked with suggestions, then each is costed where it is', async () => {
    const summarized: { question: string; picked: unknown }[] = [];
    const { all, created } = deps({
      readPart: (id) =>
        Promise.resolve(id === 'I2' ? { ...ring, name: 'Spacer', grade: null } : ring),
      grades: () => Promise.resolve(['Aluminum, ANSI 6061', 'Titanium, Ti-6Al-4V']),
      summarize: (question, picked) => {
        summarized.push({ question, picked });
        return Promise.resolve(
          'Ring was stopped by a reload. Spacer has no material: Ti-6Al-4V is recommended.',
        );
      },
    });
    await costPartsAgain(
      [
        { id: 'I1', name: 'Ring' },
        { id: 'I2', name: 'Spacer' },
      ],
      { projectId: 'P1', bomId: 'B1' },
      all,
    );
    expect(thread()[0]).toMatchObject({
      kind: 'user',
      text: 'Cost again: Ring, Spacer',
      picked: [
        { id: 'part:I1', name: 'Ring' },
        { id: 'part:I2', name: 'Spacer' },
      ],
    });
    expect(summarized[0]?.picked).toEqual([
      { id: 'part:I1', name: 'Ring' },
      { id: 'part:I2', name: 'Spacer' },
    ]);
    expect(summarized[0]?.question).toContain(
      '- Spacer [part:I2]: files: attached; process: Machining; material: not set; made in: India',
    );
    expect(says('Ring was stopped by a reload.')).toBe(true);
    const question = openQuestion().question;
    expect(question.need).toEqual({ kind: 'grade', part: 'Spacer' });
    expect(question.options[0]?.value).toBe('Titanium, Ti-6Al-4V');
    expect(created).toHaveLength(0);
    await answerQuestion(
      openQuestion().id,
      { action: 'accept', value: 'Titanium, Ti-6Al-4V' },
      all,
    );
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      location: 'India',
      annualVolume: 500,
      productionLifeYears: 5,
      cadFiles: [],
    });
    expect(
      created[0]?.parts.map((p) => [p.file, p.grade, p.processGroup, p.inBom]),
    ).toEqual([
      ['Ring', 'Titanium, Ti-6Al-4V', 'Machining', { itemId: 'I1' }],
      ['Spacer', 'Titanium, Ti-6Al-4V', 'Machining', { itemId: 'I2' }],
    ]);
  });

  it('does not review the processes of parts that are in the BOM with one: their files are not in this chat, so the AI is not asked to read them', async () => {
    const processOptions = vi.fn(() =>
      Promise.reject(new Error('Attach the files of the parts as "file".')),
    );
    const { all, created } = deps({
      readPart: () => Promise.resolve(ring),
      processOptions,
    });
    await costPartsAgain(
      [{ id: 'I1', name: 'Ring' }],
      { projectId: 'P1', bomId: 'B1' },
      all,
    );
    expect(processOptions).not.toHaveBeenCalled();
    expect(thread().some((e) => e.kind === 'processes')).toBe(false);
    expect(
      thread().some(
        (e) => e.kind === 'step' && e.title === 'Processes suggested without the AI',
      ),
    ).toBe(false);
    expect(created[0]?.parts.map((p) => [p.processGroup, p.inBom])).toEqual([
      ['Machining', { itemId: 'I1' }],
    ]);
  });

  it("asks the AI about many parts within the longest question it takes: the parts are named, and it reads each one's record", async () => {
    const summarized: string[] = [];
    const many = Array.from({ length: 30 }, (_, n) => ({
      id: `I${n}`,
      name: `INSERT_THREADED_HELICOIL_NITRONIC_60_LONG_NAME_${n}`,
    }));
    const { all } = deps({
      readPart: (id) =>
        Promise.resolve({
          ...ring,
          name: many.find((part) => part.id === id)?.name ?? '',
        }),
      summarize: (question) => {
        summarized.push(question);
        return Promise.resolve('Read.');
      },
    });
    await costPartsAgain(many, { projectId: 'P1', bomId: 'B1' }, all);
    expect(summarized).toHaveLength(1);
    expect(summarized[0]?.length).toBeLessThanOrEqual(2000);
    expect(summarized[0]).toContain(
      'The parts:\n- INSERT_THREADED_HELICOIL_NITRONIC_60_LONG_NAME_0 [part:I0]',
    );
    expect(says('Read.')).toBe(true);
  });

  it('costs a part made without a cost with what this chat already settled, and its size worked out from its stored drawing: nothing is asked twice', async () => {
    const bare = {
      name: 'Mount',
      grade: 'Aluminum, ANSI 6061',
      processGroup: 'Machining',
      location: null,
      costRegion: null,
      annualVolume: 1000,
      productionLifeYears: null,
      batchSize: null,
      hasFile: true,
      drawingOnly: {
        shape: null,
        holes: [],
        tolerances: [],
        generalTolerance: null,
        unsure: ['Overall length, width and height of the part are not dimensioned.'],
        material: '6061',
      },
    };
    const asked: unknown[] = [];
    const summarized: string[] = [];
    const { all, created } = deps({
      readPart: () => Promise.resolve(bare),
      summarize: (question) => {
        summarized.push(question);
        return Promise.resolve('Mount has no overall size.');
      },
      sizes: (drawing) => {
        asked.push(drawing);
        return Promise.resolve([
          { size: '90 x 60 x 25 mm', why: 'From the hole pattern and the side view.' },
        ]);
      },
    });
    const before: IntakeResult = {
      projectId: 'P1',
      bomId: 'B1',
      cadImported: 0,
      parts: [{ file: 'mount.pdf', itemId: 'I1', costed: false, detail: 'No size.' }],
      job: {
        location: 'India',
        region: 'pune',
        regionName: 'Pune (Maharashtra)',
        annualVolume: 1000,
        productionLifeYears: 3,
        batchSize: null,
      },
    };
    intakeDraft.setThread(() => [{ kind: 'result', id: 1, result: before }]);
    await costPartsAgain(
      [{ id: 'I1', name: 'Mount' }],
      { projectId: 'P1', bomId: 'B1' },
      all,
    );
    expect(summarized[0]).toContain(
      'overall size: not stated on its drawing, which is its only file',
    );
    expect(asked).toEqual([{ itemId: 'I1' }]);
    expect(openQuestion().question).toMatchObject({
      need: { kind: 'overall', part: 'Mount' },
      pick: '90 x 60 x 25 mm',
    });
    await answerQuestion(openQuestion().id, { action: 'skip' }, all);
    expect(questions()).toHaveLength(1);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      location: 'India',
      region: 'pune',
      regionName: 'Pune (Maharashtra)',
      annualVolume: 1000,
      productionLifeYears: 3,
    });
    expect(created[0]?.parts[0]).toMatchObject({
      shape: { kind: 'block', lengthMm: 90, widthMm: 60, heightMm: 25 },
      sizeEstimated: true,
      inBom: { itemId: 'I1', drawingOnly: true },
    });
  });

  it('says the facts itself when the AI cannot be asked', async () => {
    const { all } = deps({
      readPart: () => Promise.resolve(ring),
      summarize: () => Promise.reject(new Error('busy')),
    });
    await costPartsAgain(
      [{ id: 'I1', name: 'Ring' }],
      { projectId: 'P1', bomId: 'B1' },
      all,
    );
    expect(
      says(
        'This part has no cost yet. What each holds:\n- Ring: files: attached; process: Machining; material: Titanium, Ti-6Al-4V',
      ),
    ).toBe(true);
  });
});

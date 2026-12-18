import { describe, expect, it } from 'vitest';

import {
  NO_BRIEF,
  type DrawingReading,
  type DrawingTolerance,
} from '@/lib/api/drawing-readings';
import {
  answerForm,
  answeredFromList,
  applyAnswer,
  matchChoice,
  matchesNone,
  narrative,
  narrativePoints,
  NEED_KINDS,
  needKey,
  nextNeed,
  quantityFrom,
  questionFor,
  sizeFrom,
  withBrief,
  type Lists,
  type Need,
} from '@/lib/intake/conversation';
import type { IntakePlan, PlanPart } from '@/lib/intake/plan';

const LISTS: Lists = {
  groups: [
    'Die Casting',
    'Forging',
    'Machining',
    'Plastic Molding',
    'Roto & Blow Molding',
    'Sand Casting',
    'Sheet Metal',
    'Stock Machining',
  ],
  grades: [
    'ABS, General Purpose',
    'ABS, High Impact',
    'PC/ABS Blend',
    'Polypropylene, Homopolymer',
    'Aluminum, ANSI 6061',
    'Generic Aluminum, ANSI 6061 (LD30)',
  ],
  locations: ['India', 'USA', 'Germany'],
};
const drawn = (over: Partial<PlanPart> = {}): PlanPart => ({
  file: 'mirror.png',
  name: 'Car side mirror cover',
  partNumber: 'mirror',
  quantity: 1,
  materialRead: null,
  grade: null,
  processGroup: null,
  processReason: null,
  shape: null,
  holes: [],
  unsure: [],
  ...over,
});
const part = (over: Partial<PlanPart> = {}): PlanPart =>
  drawn({ model: 'Mirror cover.step', ...over });
const plan = (parts: PlanPart[], over: Partial<IntakePlan> = {}): IntakePlan => ({
  projectName: 'Mirror',
  bomName: 'Parts from drawings',
  location: '',
  annualVolume: null,
  batchSize: null,
  parts,
  cadFiles: [],
  ...over,
});
const block = { kind: 'block', lengthMm: 250, widthMm: 120, heightMm: 90 } as const;

describe('nextNeed', () => {
  it('asks for the process and the material of a part that has its own CAD file, then where it is made, how many a year and for how long', () => {
    expect(nextNeed(plan([part()]), [])).toEqual({ kind: 'process', part: 'mirror.png' });
    expect(nextNeed(plan([part({ processGroup: 'Plastic Molding' })]), [])).toEqual({
      kind: 'grade',
      part: 'mirror.png',
    });
    const costable = [
      part({ processGroup: 'Plastic Molding', grade: 'ABS, General Purpose' }),
    ];
    expect(nextNeed(plan(costable), [])).toEqual({ kind: 'location', part: null });
    expect(nextNeed(plan(costable, { location: 'India' }), [])).toEqual({
      kind: 'volume',
      part: null,
    });
    expect(
      nextNeed(plan(costable, { location: 'India', annualVolume: 10_000 }), []),
    ).toEqual({ kind: 'life', part: null });
    expect(
      nextNeed(
        plan(costable, {
          location: 'India',
          annualVolume: 10_000,
          productionLifeYears: 5,
        }),
        [],
      ),
    ).toBeNull();
  });

  it('never asks the size or the wall of a part: both are in its CAD file, whatever the drawing states and however it is made', () => {
    expect(NEED_KINDS).toEqual([
      'overall',
      'process',
      'grade',
      'location',
      'volume',
      'life',
      'ask',
    ]);
    for (const processGroup of [
      'Plastic Molding',
      'Die Casting',
      'Machining',
      'Sheet Metal',
    ]) {
      for (const shape of [null, block])
        expect(nextNeed(plan([part({ processGroup, shape })]), [])).toEqual({
          kind: 'grade',
          part: 'mirror.png',
        });
    }
  });

  it('asks the overall size of a part that has only a drawing that does not settle it, and goes on to the job once that is skipped', () => {
    expect(nextNeed(plan([drawn()]), [])).toEqual({
      kind: 'overall',
      part: 'mirror.png',
    });
    const skipped = [needKey({ kind: 'overall', part: 'mirror.png' })];
    expect(
      nextNeed(
        plan([drawn({ processGroup: 'Plastic Molding', grade: 'ABS, General Purpose' })]),
        skipped,
      ),
    ).toEqual({ kind: 'location', part: null });
    expect(nextNeed(plan([drawn({ shape: block })]), [])).toEqual({
      kind: 'process',
      part: 'mirror.png',
    });
    expect(
      nextNeed(
        plan([
          drawn({
            shape: block,
            processGroup: 'Plastic Molding',
            grade: 'ABS, General Purpose',
          }),
        ]),
        [],
      ),
    ).toEqual({ kind: 'location', part: null });
    const two = plan([
      drawn(),
      part({ file: 'bracket.pdf', name: 'Bracket', model: 'bracket.step' }),
    ]);
    expect(nextNeed(two, [])).toEqual({ kind: 'overall', part: 'mirror.png' });
    expect(nextNeed(two, skipped)).toEqual({ kind: 'process', part: 'mirror.png' });
  });

  it('takes the size as people type it, and measures the part from it', () => {
    expect(sizeFrom('584 x 584 x 417 mm')).toEqual({
      kind: 'block',
      lengthMm: 584,
      widthMm: 584,
      heightMm: 417,
    });
    expect(sizeFrom('16.4 × 23 × 23 in')).toEqual({
      kind: 'block',
      lengthMm: 584.2,
      widthMm: 584.2,
      heightMm: 416.56,
    });
    expect(sizeFrom('23" x 23" x 16.40"')).toEqual({
      kind: 'block',
      lengthMm: 584.2,
      widthMm: 584.2,
      heightMm: 416.56,
    });
    expect(sizeFrom('20 x 10 x 5 cm')).toEqual({
      kind: 'block',
      lengthMm: 200,
      widthMm: 100,
      heightMm: 50,
    });
    expect(sizeFrom('Ø80 x 120 mm')).toEqual({
      kind: 'turned',
      segments: [{ diameterMm: 80, lengthMm: 120 }],
      boreDiameterMm: null,
      boreDepthMm: 0,
    });
    expect(sizeFrom('dia 3 x 5 in')).toEqual({
      kind: 'turned',
      segments: [{ diameterMm: 76.2, lengthMm: 127 }],
      boreDiameterMm: null,
      boreDepthMm: 0,
    });
    for (const wrong of [
      '',
      'about a foot',
      '584 x 584',
      '0 x 10 x 10',
      '1 x 2 x 3 x 4',
      '30000 x 10 x 10',
    ])
      expect(sizeFrom(wrong)).toBeNull();
    const question = questionFor(
      { kind: 'overall', part: 'mirror.png' },
      plan([
        drawn({
          unsure: [
            'Overall size not clearly established: 23.00 in is the overall length.',
            'Ra 0.8 on the bores.',
          ],
        }),
      ]),
      { groups: [], grades: [], locations: [] },
    );
    expect(question.text).toBe('What is the overall size of Car side mirror cover?');
    expect(question.hint).toBe(
      'The drawing does not state it. Say it in your own words, like 120 x 80 x 40 mm or Ø80 x 120 mm.',
    );
    expect(question.options).toEqual([]);
    const answered = applyAnswer(plan([drawn()]), question, '23 x 23 x 16.4 in');
    if ('error' in answered) throw new Error(answered.error);
    expect(answered.said).toBe('Block 584.2 × 584.2 × 416.56 mm');
    expect(answered.plan.parts[0]?.shape).toEqual({
      kind: 'block',
      lengthMm: 584.2,
      widthMm: 584.2,
      heightMm: 416.56,
    });
    const refused = applyAnswer(plan([drawn()]), question, 'big');
    expect(
      'error' in refused && refused.error.startsWith('That holds no size I can use.'),
    ).toBe(true);
  });

  it('goes on to the production life when the yearly quantity is skipped, and asks neither once the place is skipped: there is then no cost', () => {
    const costable = [
      part({ processGroup: 'Plastic Molding', grade: 'ABS, General Purpose' }),
    ];
    expect(nextNeed(plan(costable, { location: 'India' }), ['volume:'])).toEqual({
      kind: 'life',
      part: null,
    });
    expect(
      nextNeed(plan(costable, { location: 'India' }), ['volume:', 'life:']),
    ).toBeNull();
    expect(nextNeed(plan(costable), ['location:'])).toBeNull();
  });

  it('asks nothing more about a part the person skipped a question for, and does not ask where when no part can be costed', () => {
    const skipped = [needKey({ kind: 'process', part: 'mirror.png' })];
    expect(nextNeed(plan([part()]), skipped)).toBeNull();
    const two = plan([part(), part({ file: 'b.png', name: 'Bracket', model: 'b.step' })]);
    expect(nextNeed(two, skipped)).toEqual({ kind: 'process', part: 'b.png' });
    expect(
      nextNeed(plan([part({ processGroup: 'Plastic Molding' })]), [
        needKey({ kind: 'grade', part: 'mirror.png' }),
      ]),
    ).toBeNull();
  });

  it('does not ask again where the parts are made once that was skipped', () => {
    const ready = plan([
      part({ processGroup: 'Machining', grade: 'Aluminum, ANSI 6061' }),
    ]);
    expect(nextNeed(ready, [needKey({ kind: 'location', part: null })])).toBeNull();
  });
});

describe('questionFor', () => {
  it('offers the processes of the family the drawing points to, with the one it means as the pick and its reason', () => {
    const q = questionFor(
      { kind: 'process', part: 'mirror.png' },
      plan([part()]),
      LISTS,
      { family: 'plastic_molding', reason: 'The form is a moulded cover.' },
    );
    expect(q.text).toBe('Which process makes Car side mirror cover?');
    expect(q.options.map((o) => o.value)).toEqual([
      'Plastic Molding',
      'Roto & Blow Molding',
    ]);
    expect(q.pick).toBe('Plastic Molding');
    expect(q.options[0]).toEqual({
      value: 'Plastic Molding',
      why: 'The form is a moulded cover.',
    });
    expect(q.choices).toEqual(LISTS.groups);
  });

  it('offers the casting processes with no pick, and the common processes when the drawing points to none', () => {
    const casting = questionFor(
      { kind: 'process', part: 'mirror.png' },
      plan([part()]),
      LISTS,
      { family: 'casting', reason: 'Cast boss.' },
    );
    expect(casting.options.map((o) => o.value)).toEqual(['Die Casting', 'Sand Casting']);
    expect(casting.pick).toBeNull();
    const none = questionFor(
      { kind: 'process', part: 'mirror.png' },
      plan([part()]),
      LISTS,
      null,
    );
    expect(none.options.map((o) => o.value)).toEqual([
      'Stock Machining',
      'Sheet Metal',
      'Plastic Molding',
      'Die Casting',
      'Sand Casting',
    ]);
    expect(none.pick).toBeNull();
  });

  it("offers the processes suggested for the part, the likeliest first and recommended, each with why; the drawing's own stays first", () => {
    const ranked = [
      { choice: 'Sand Casting', why: 'A large housing in small numbers.' },
      { choice: 'Die Casting', why: 'If many are made.' },
      { choice: 'Welding', why: 'Not a process here.' },
    ];
    const cast = questionFor(
      { kind: 'process', part: 'mirror.png' },
      plan([part()]),
      LISTS,
      { family: 'casting', reason: 'Cast boss.' },
      ranked,
    );
    expect(cast.options).toEqual([
      { value: 'Sand Casting', why: 'A large housing in small numbers.' },
      { value: 'Die Casting', why: 'If many are made.' },
    ]);
    expect(cast.pick).toBe('Sand Casting');
    expect(cast.hint).toMatch(/^These fit what the part is, the likeliest first\./);
    const moulded = questionFor(
      { kind: 'process', part: 'mirror.png' },
      plan([part()]),
      LISTS,
      { family: 'plastic_molding', reason: 'A thin moulded cover.' },
      [{ choice: 'Roto & Blow Molding', why: 'If it is hollow all round.' }],
    );
    expect(moulded.options).toEqual([
      { value: 'Plastic Molding', why: 'A thin moulded cover.' },
      { value: 'Roto & Blow Molding', why: 'If it is hollow all round.' },
    ]);
    expect(moulded.pick).toBe('Plastic Molding');
  });

  it('asks how many are made a year and for how long with the numbers suggested for the part, smallest first and the likeliest recommended, else the usual ones with none picked', () => {
    const job = plan(
      [part({ processGroup: 'Plastic Molding', grade: 'ABS, General Purpose' })],
      { location: 'India' },
    );
    const usual = questionFor({ kind: 'volume', part: null }, job, LISTS);
    expect(usual).toMatchObject({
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
    expect(usual.skip).toBe(
      'Skip, and it is costed with no yearly quantity: as a batch of one.',
    );
    const car = questionFor({ kind: 'volume', part: null }, job, LISTS, null, [
      { choice: '100,000', why: 'A car part.' },
      { choice: '50,000', why: 'A smaller model.' },
      { choice: '7', why: 'Not on the list.' },
    ]);
    expect(car.options).toEqual([{ value: '50,000' }, { value: '100,000' }]);
    expect(car.pick).toBe('100,000');
    expect(car.hint).toBe('Choose a quantity, or type the number.');
    const life = questionFor({ kind: 'life', part: null }, job, LISTS, null, [
      { choice: '5 years', why: "A car model's run." },
      { choice: '7 years', why: '' },
      { choice: '3 years', why: '' },
    ]);
    expect(life).toMatchObject({
      text: 'For how many years are they made?',
      pick: '5 years',
      options: [{ value: '3 years' }, { value: '5 years' }, { value: '7 years' }],
    });
    expect(
      questionFor({ kind: 'life', part: null }, job, LISTS).options.map((o) => o.value),
    ).toEqual(['1 year', '3 years', '5 years', '7 years', '10 years']);
  });

  it("lists the grades that share a word with the drawing's material, picking none by itself; with no material, it asks to search", () => {
    const named = questionFor(
      { kind: 'grade', part: 'mirror.png' },
      plan([part({ materialRead: 'AL 6061-T6', processGroup: 'Machining' })]),
      LISTS,
    );
    expect(named.pick).toBeNull();
    expect(named.options).toEqual([
      { value: 'Aluminum, ANSI 6061' },
      { value: 'Generic Aluminum, ANSI 6061 (LD30)' },
    ]);
    const silent = questionFor(
      { kind: 'grade', part: 'mirror.png' },
      plan([part({ processGroup: 'Plastic Molding' })]),
      LISTS,
    );
    expect(silent.options).toEqual([]);
    expect(silent.pick).toBeNull();
    expect(silent.hint).toMatch(/names no material/);
    expect(silent.choices).toEqual(LISTS.grades);
  });

  it('asks the place from the list', () => {
    const where = questionFor({ kind: 'location', part: null }, plan([part()]), LISTS);
    expect(where.options.map((o) => o.value)).toEqual(['India', 'USA', 'Germany']);
    expect(where.skip).toBe('Skip, and the parts are created without a cost.');
  });

  it('offers the grades the model suggests first, the first one picked, when the drawing names no material', () => {
    const moulded = plan([part({ processGroup: 'Plastic Molding' })]);
    const lists = {
      ...LISTS,
      grades: ['ABS, General Purpose', 'ABS, High Impact', 'PC/ABS Blend'],
    };
    const suggested = [
      { choice: 'ABS, High Impact', why: 'Exterior trim takes knocks.' },
      { choice: 'Unobtainium', why: 'Not a grade here.' },
      { choice: 'PC/ABS Blend', why: '' },
    ];
    const asked = questionFor(
      { kind: 'grade', part: 'mirror.png' },
      moulded,
      lists,
      null,
      suggested,
    );
    expect(asked.pick).toBe('ABS, High Impact');
    expect(asked.options).toEqual([
      { value: 'ABS, High Impact', why: 'Suggested. Exterior trim takes knocks.' },
      { value: 'PC/ABS Blend', why: 'Suggested.' },
    ]);
    expect(asked.hint).toBe(
      'The drawing names no material. These are suggested: choose one, or type one to search the Plastic Molding materials.',
    );
    expect(questionFor({ kind: 'grade', part: 'mirror.png' }, moulded, lists).hint).toBe(
      'The drawing names no material. Type a grade to search the Plastic Molding materials.',
    );
  });

  it('offers what the database gives in place of a stated material it could not decide: its closest grades first, in its own words', () => {
    const stated = plan([
      part({ processGroup: 'Machining', materialRead: 'AL 6063-T5' }),
    ]);
    const lists = {
      ...LISTS,
      grades: ['Aluminum, ANSI 6061', 'Aluminum, ANSI 7050'],
      stated:
        '"AL 6063-T5" is in the database as Aluminum, ANSI 6063 (Sheet Metal), which is not a material of this process. These are the process\'s materials closest to it.',
    };
    const closest = [
      {
        choice: 'Aluminum, ANSI 6061',
        why: 'Same type (Aluminum): density 2700 against 2700 kg/m³.',
      },
      {
        choice: 'Aluminum, ANSI 7050',
        why: 'Same type (Aluminum): density 2830 against 2700 kg/m³.',
      },
    ];
    const asked = questionFor(
      { kind: 'grade', part: 'mirror.png' },
      stated,
      lists,
      null,
      closest,
    );
    expect(asked.pick).toBe('Aluminum, ANSI 6061');
    expect(asked.options).toEqual([
      { value: 'Aluminum, ANSI 6061', why: closest[0]!.why },
      { value: 'Aluminum, ANSI 7050', why: closest[1]!.why },
    ]);
    expect(asked.hint).toBe(`The drawing says "AL 6063-T5". ${lists.stated}`);
  });

  it('matches no grade to a stated material by itself: a grade is offered only as the database, or a suggestion, gave it', () => {
    const named = plan([part({ processGroup: 'Machining', materialRead: 'AL 6061-T6' })]);
    const lists = { ...LISTS, grades: ['Aluminum, ANSI 6061', 'Aluminum, ANSI 7050'] };
    const asked = questionFor({ kind: 'grade', part: 'mirror.png' }, named, lists, null, [
      { choice: 'Aluminum, ANSI 7050', why: 'Stronger.' },
    ]);
    expect(asked.pick).toBe('Aluminum, ANSI 7050');
    expect(asked.options[0]).toEqual({
      value: 'Aluminum, ANSI 7050',
      why: 'Suggested. Stronger.',
    });
    expect(asked.hint).toBe(
      'The drawing says "AL 6061-T6". Choose the grade it means, or type one to search.',
    );
  });

  it('knows which typed words are worth asking the model about: no listed answer holds them, and the answers are a list', () => {
    const groups = ['Machining', 'Plastic Molding', 'Sheet Metal'];
    expect(
      ['injection moulding', 'CNC', '  plastic moulding '].map((typed) =>
        matchesNone(typed, groups),
      ),
    ).toEqual([true, true, true]);
    expect(
      ['plastic', 'molding', 'Sheet Metal', '', '   '].map((typed) =>
        matchesNone(typed, groups),
      ),
    ).toEqual([false, false, false, false, false]);
    const sized = plan([part({ processGroup: 'Plastic Molding', shape: block })]);
    const listed = (kind: Need['kind']) =>
      answeredFromList(
        questionFor(
          { kind, part: kind === 'process' || kind === 'grade' ? 'mirror.png' : null },
          sized,
          LISTS,
        ),
      );
    expect(
      (['process', 'grade', 'location', 'volume', 'life'] as const).map(listed),
    ).toEqual([true, true, true, false, false]);
  });
});

describe('matchChoice', () => {
  it('takes the same text whatever its case, or the only choice holding every word typed', () => {
    expect(matchChoice('plastic molding', LISTS.groups)).toEqual({
      value: 'Plastic Molding',
    });
    expect(matchChoice('  pc abs ', LISTS.grades)).toEqual({ value: 'PC/ABS Blend' });
    expect(matchChoice('abs', LISTS.grades)).toEqual({
      error:
        'Several match "abs": ABS, General Purpose; ABS, High Impact; PC/ABS Blend. Type more of the name.',
    });
    expect(matchChoice('titanium', LISTS.grades)).toEqual({
      error: 'Nothing here is called "titanium".',
    });
    expect(matchChoice('  ', LISTS.grades)).toEqual({
      error: 'Choose an answer, or type one.',
    });
  });
});

describe('the overall size a drawing does not state, worked out from it', () => {
  const need = { kind: 'overall', part: 'mirror.png' } as const;
  const none = { groups: [], grades: [], locations: [] };
  const estimates = [
    {
      choice: '120 x 80 x 40 mm',
      why: 'Length from the 4 x 30 hole pitch; height scaled from the side view.',
    },
    { choice: 'about a hand', why: 'Not a size.' },
    { choice: 'Ø80 x 120 mm', why: 'The largest diameter and the stepped lengths.' },
  ];

  it('offers the estimates that are sizes, the likeliest recommended, each said to be an estimate; a skip takes the recommended one', () => {
    const question = questionFor(need, plan([drawn()]), none, null, estimates);
    expect(question.options).toEqual([
      {
        value: '120 x 80 x 40 mm',
        why: 'Length from the 4 x 30 hole pitch; height scaled from the side view.',
      },
      { value: 'Ø80 x 120 mm', why: 'The largest diameter and the stepped lengths.' },
    ]);
    expect(question.pick).toBe('120 x 80 x 40 mm');
    expect(question.skip).toBe('Skip, and the recommended answer is used.');
    expect(question.hint).toBe(
      'The drawing does not state it, so these are estimated from the dimensions it does state. Choose one, or say the size in your own words.',
    );
  });

  it('with no estimate asks for the size to be typed, and a skip leaves the part without a cost', () => {
    const question = questionFor(need, plan([drawn()]), none);
    expect(question).toMatchObject({
      options: [],
      pick: null,
      skip: 'Skip, and the part is created without a cost.',
    });
    expect(question.hint).toContain('Say it in your own words');
  });

  it("keeps an estimate that is taken with the part as a point to check, and a typed size as the person's own", () => {
    const start = plan([drawn({ unsure: ['Overall length is not dimensioned.'] })]);
    const question = questionFor(need, start, none, null, estimates);
    const taken = applyAnswer(start, question, '120 x 80 x 40 mm');
    if ('error' in taken) throw new Error(taken.error);
    expect(taken.said).toBe('Block 120 × 80 × 40 mm (estimated)');
    expect(taken.plan.parts[0]).toMatchObject({
      shape: { kind: 'block', lengthMm: 120, widthMm: 80, heightMm: 40 },
      sizeEstimated: true,
      unsure: [
        'Overall length is not dimensioned.',
        'Overall size taken as Block 120 × 80 × 40 mm: an estimate, as the drawing does not state it. Length from the 4 x 30 hole pitch; height scaled from the side view.',
      ],
    });
    const typed = applyAnswer(start, question, '125 x 80 x 40 mm');
    if ('error' in typed) throw new Error(typed.error);
    expect(typed.said).toBe('Block 125 × 80 × 40 mm');
    expect(typed.plan.parts[0]?.unsure).toEqual(['Overall length is not dimensioned.']);
    expect(typed.plan.parts[0]).not.toHaveProperty('sizeEstimated');
  });
});

describe('the form a value is read in', () => {
  it('is told for a size, a yearly quantity and a production life, and not for an answer chosen from a list', () => {
    const ready = plan([
      part({ processGroup: 'Plastic Molding', grade: 'ABS, General Purpose' }),
    ]);
    const of = (kind: 'overall' | 'volume' | 'life' | 'process' | 'grade' | 'location') =>
      answerForm(
        questionFor(
          {
            kind,
            part:
              kind === 'volume' || kind === 'life' || kind === 'location'
                ? null
                : 'mirror.png',
          },
          ready,
          LISTS,
        ),
      );
    expect(of('overall')).toContain('"L x W x H mm"');
    expect(of('volume')).toContain('whole number');
    expect(of('life')).toContain('number of years');
    for (const listed of ['process', 'grade', 'location'] as const)
      expect(of(listed)).toBeNull();
  });
});

describe('skipping a question', () => {
  it("takes the recommended answer where there is one, and says so on the card; with none it keeps the question's own skip", () => {
    const ready = plan([
      part({ processGroup: 'Plastic Molding', grade: 'ABS, General Purpose' }),
    ]);
    expect(
      questionFor({ kind: 'location', part: null }, ready, LISTS, null, [
        { choice: 'India', why: 'Where your last parts were made.' },
      ]),
    ).toMatchObject({ pick: 'India', skip: 'Skip, and the recommended answer is used.' });
    expect(questionFor({ kind: 'location', part: null }, ready, LISTS)).toMatchObject({
      pick: null,
      skip: 'Skip, and the parts are created without a cost.',
    });
    expect(
      questionFor({ kind: 'volume', part: null }, ready, LISTS, null, [
        { choice: '10,000', why: '' },
      ]),
    ).toMatchObject({
      pick: '10,000',
      skip: 'Skip, and the recommended answer is used.',
    });
    expect(questionFor({ kind: 'volume', part: null }, ready, LISTS).skip).toBe(
      'Skip, and it is costed with no yearly quantity: as a batch of one.',
    );
  });
});

describe('applyAnswer', () => {
  const q = (kind: 'process' | 'grade' | 'location', p: IntakePlan) =>
    questionFor({ kind, part: kind === 'location' ? null : 'mirror.png' }, p, LISTS);

  it('sets the process (and forgets a grade chosen for another one), the grade and the place', () => {
    const start = plan([part({ grade: 'Aluminum, ANSI 6061' })]);
    const processed = applyAnswer(start, q('process', start), 'plastic molding');
    expect(processed).toMatchObject({
      said: 'Plastic Molding',
      plan: { parts: [{ processGroup: 'Plastic Molding', grade: null }] },
    });
    if ('error' in processed) throw new Error(processed.error);
    const graded = applyAnswer(
      processed.plan,
      q('grade', processed.plan),
      'ABS, High Impact',
    );
    expect(graded).toMatchObject({
      said: 'ABS, High Impact',
      plan: { parts: [{ grade: 'ABS, High Impact', model: 'Mirror cover.step' }] },
    });
    if ('error' in graded) throw new Error(graded.error);
    expect(applyAnswer(graded.plan, q('location', graded.plan), 'india')).toMatchObject({
      said: 'India',
      plan: { location: 'India' },
    });
  });

  it('says why an answer cannot be used, and leaves the plan as it was', () => {
    const start = plan([part({ processGroup: 'Plastic Molding' })]);
    expect(applyAnswer(start, q('grade', start), 'unobtainium')).toEqual({
      error: 'Nothing here is called "unobtainium".',
    });
    expect(applyAnswer(start, q('process', start), 'welding')).toEqual({
      error: 'Nothing here is called "welding".',
    });
  });
});

describe('narrative', () => {
  const reading = (over: Partial<DrawingReading> = {}): DrawingReading => ({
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
    ...over,
  });

  it('says what the part is, what indicates its process, and what the picture does not give', () => {
    expect(narrative(reading(), 'mirror.png')).toBe(
      'This is Car side mirror cover. The form is a thin moulded cover. It names no material. It gives no overall size.',
    );
  });

  it('says nothing of a 3D model: none is made from what was seen, whatever a reading kept from before still holds', () => {
    const older = {
      ...reading({
        partName: null,
        process: { family: 'machining', reason: 'A plate with a bored boss.' },
        unsure: ['No size is given.'],
      }),
      sketch: { solids: [{ what: 'boss' }] },
      shows: 'shaded_picture',
    } as DrawingReading;
    expect(narrative(older, 'flange.png')).toBe(
      'This is a picture of a part. A plate with a bored boss. It names no material. It gives no overall size. Not clear to me: No size is given.',
    );
  });

  it('gives the material and the size when the drawing has them, and what was not clear', () => {
    const text = narrative(
      reading({
        partNumber: 'BRKT-1',
        material: 'AL 6061-T6',
        process: null,
        shape: block,
        unsure: ['The drill depth is not stated.'],
      }),
      'b.png',
    );
    expect(text).toBe(
      'This is Car side mirror cover (BRKT-1). Material on the drawing: AL 6061-T6. Overall: Block 250 × 120 × 90 mm. Not clear to me: The drill depth is not stated.',
    );
  });

  it('says when a file is not a part at all', () => {
    expect(narrative(reading({ isDrawing: false }), 'cat.png')).toBe(
      'cat.png is not a drawing or a picture of a manufactured part, so it is left out.',
    );
  });

  it('says the tolerances the drawing states, as written, and names apart the ones it could not read clearly', () => {
    const tolerance = (over: object) => ({
      kind: 'size' as const,
      stated: 'Ø4.46 ±0.01',
      characteristic: null,
      nominalMm: 4.46,
      diameter: true,
      bandMm: 0.02,
      fit: null,
      count: 2,
      unsure: false,
      ...over,
    });
    const text = narrative(
      reading({
        generalTolerance: 'ISO 2768-mK',
        tolerances: [
          tolerance({}),
          tolerance({
            kind: 'geometric',
            stated: 'flatness 0.05',
            characteristic: 'flatness',
            nominalMm: null,
            diameter: false,
            bandMm: 0.05,
            count: 1,
          }),
          tolerance({
            kind: 'geometric',
            stated: 'position Ø0.05 A B',
            characteristic: 'position',
            bandMm: 0.05,
            count: 1,
            unsure: true,
          }),
        ],
      }),
      'bracket.pdf',
    );
    expect(text).toContain(
      ' Tolerances: Ø4.46 ±0.01 (×2), flatness 0.05; general ISO 2768-mK. To check: position Ø0.05 A B (on Ø4.46 mm).',
    );
    const shown = tolerance({
      kind: 'geometric',
      stated: '⌖ 0.05 A B C (36X Ø4,46 - 15 DEEP)',
      characteristic: 'position',
      bandMm: 0.05,
      count: 36,
    });
    expect(narrative(reading({ tolerances: [shown] }), 'bracket.pdf')).toContain(
      ' Tolerances: ⌖ 0.05 A B C (36X Ø4,46 - 15 DEEP) (×36).',
    );
    expect(
      narrative(reading({ tolerances: [], generalTolerance: null }), 'bracket.pdf'),
    ).not.toContain('Tolerances');
    expect(narrative(reading(), 'bracket.pdf')).not.toContain('Tolerances');
  });
});

describe('narrativePoints', () => {
  const reading = (over: Partial<DrawingReading> = {}): DrawingReading => ({
    isDrawing: true,
    partName: 'Hinge bracket',
    partNumber: 'HB-204',
    revision: null,
    material: 'AL 6061-T6',
    units: 'mm',
    quantity: null,
    process: {
      family: 'machining',
      reason: 'Note 2 calls for all machined surfaces to Ra 1.6.',
    },
    shape: block,
    holes: [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }],
    tightestToleranceMm: null,
    surfaceFinishRaUm: null,
    notes: [],
    unsure: [],
    ...over,
  });
  const tolerance = (over: Partial<DrawingTolerance> = {}): DrawingTolerance => ({
    kind: 'size',
    stated: 'Ø4.46 ±0.01',
    characteristic: null,
    nominalMm: 4.46,
    diameter: true,
    bandMm: 0.02,
    fit: null,
    count: 2,
    unsure: false,
    ...over,
  });
  const geometric = (
    stated: string,
    bandMm: number,
    over: Partial<DrawingTolerance> = {},
  ): DrawingTolerance =>
    tolerance({
      kind: 'geometric',
      stated,
      characteristic: 'position',
      nominalMm: null,
      diameter: false,
      bandMm,
      count: 1,
      ...over,
    });
  const UNSURE = [
    'The depth of the four counterbores is not dimensioned in any view, so they are read as through holes.',
    'Datum C is called out in the feature control frame but is not marked on any view of the drawing.',
    'The radius in detail B reads as either R3 or R8: the print is smudged there.',
    'The revision block gives two dates and it is not clear which one applies to this sheet.',
    'Note 5 refers to a finishing specification that is not attached to the drawing.',
  ];
  const everything = reading({
    surfaceFinishRaUm: 1.6,
    generalTolerance:
      'UNLESS OTHERWISE SPECIFIED: X.X ±0.2 MM, X.XX ±0.1 MM, ANGLES ±1°, BREAK ALL SHARP EDGES',
    tolerances: [
      geometric('⊥ 0.05 A', 0.05),
      tolerance(),
      geometric('⏥ 0.05', 0.05),
      geometric('All holes to ⌖ 0.05 A-B-C', 0.05, { count: 5, unsure: true }),
    ],
    unsure: UNSURE,
  });
  const sentences = (text: string): string[] =>
    text
      .split('\n')
      .flatMap((line) => line.replace(/^- /, '').split(/(?<=[.…]) (?=[A-Z0-9])/));

  it('names the part, then gives three points of a drawing that has everything: what it is made of and its size, its tightest tolerance, and what to check', () => {
    expect(narrativePoints(everything, 'hinge.pdf')).toBe(
      [
        'Hinge bracket (HB-204)',
        '- Material: AL 6061-T6. Size: Block 250 × 120 × 90 mm, 4 holes.',
        '- Tightest tolerance: Ø4.46 ±0.01 (×2). General: X.X ±0.2 MM, X.XX ±0.1 MM, ANGLES ±1°…',
        '- 6 points to check, first: All holes to ⌖ 0.05 A-B-C (×5).',
      ].join('\n'),
    );
    expect(narrativePoints(everything, 'hinge.pdf')).not.toContain('⊥ 0.05 A');
    expect(narrativePoints(everything, 'hinge.pdf')).not.toContain('Datum C');
    const whole = narrative(everything, 'hinge.pdf');
    expect(whole).toContain(
      ' Tolerances: ⊥ 0.05 A, Ø4.46 ±0.01 (×2), ⏥ 0.05; general UNLESS OTHERWISE SPECIFIED: X.X ±0.2 MM, X.XX ±0.1 MM, ANGLES ±1°, BREAK ALL SHARP EDGES. To check: All holes to ⌖ 0.05 A-B-C (×5).',
    );
    expect(whole.endsWith(` Not clear to me: ${UNSURE.join(' ')}`)).toBe(true);
  });

  it('gives no point to check when nothing was unclear, and the surface finish when the drawing states no tolerance', () => {
    expect(
      narrativePoints(
        reading({ surfaceFinishRaUm: 1.6, generalTolerance: 'ISO 2768-mK', holes: [] }),
        'hinge.pdf',
      ),
    ).toBe(
      [
        'Hinge bracket (HB-204)',
        '- Material: AL 6061-T6. Size: Block 250 × 120 × 90 mm.',
        '- Surface finish: Ra 1.6 µm. General: ISO 2768-mK.',
      ].join('\n'),
    );
    expect(narrativePoints(reading({ holes: [] }), 'hinge.pdf')).toBe(
      'Hinge bracket (HB-204)\n- Material: AL 6061-T6. Size: Block 250 × 120 × 90 mm.',
    );
  });

  it('says that the drawing gives no material and no overall size, and names the only point to check', () => {
    expect(
      narrativePoints(
        reading({
          material: null,
          shape: null,
          holes: [],
          unsure: ['The drill depth is not stated.'],
        }),
        'hinge.pdf',
      ),
    ).toBe(
      [
        'Hinge bracket (HB-204)',
        '- No material and no overall size given.',
        '- 1 point to check: The drill depth is not stated.',
      ].join('\n'),
    );
    expect(narrativePoints(reading({ shape: null, holes: [] }), 'hinge.pdf')).toBe(
      'Hinge bracket (HB-204)\n- Material: AL 6061-T6. No overall size given.',
    );
    expect(narrativePoints(reading({ material: null, holes: [] }), 'hinge.pdf')).toBe(
      'Hinge bracket (HB-204)\n- No material named. Size: Block 250 × 120 × 90 mm.',
    );
    expect(
      narrativePoints(
        reading({
          partName: null,
          partNumber: null,
          material: null,
          shape: null,
          holes: [],
        }),
        'photo.png',
      ),
    ).toBe('A picture of a part\n- No material and no overall size given.');
    expect(
      narrativePoints(
        reading({ shape: { kind: 'shell' } as never, holes: [] }),
        'hinge.pdf',
      ),
    ).toBe('Hinge bracket (HB-204)\n- Material: AL 6061-T6. No overall size given.');
  });

  it('says in the same one sentence as before that a file is not a part at all', () => {
    expect(narrativePoints(reading({ isDrawing: false }), 'cat.png')).toBe(
      'cat.png is not a drawing or a picture of a manufactured part, so it is left out.',
    );
    expect(narrativePoints(reading({ isDrawing: false }), 'cat.png')).toBe(
      narrative(reading({ isDrawing: false }), 'cat.png'),
    );
  });

  it('names one thing the drawing calls for: the narrowest band read clearly, else what there is to go by', () => {
    const called = (over: Partial<DrawingReading>): string | undefined =>
      narrativePoints(reading({ holes: [], ...over }), 'hinge.pdf').split('\n')[2];
    expect(
      narrativePoints(
        reading({
          holes: [],
          tolerances: [
            geometric('⌖ 0.01 A', 0.01, { unsure: true }),
            geometric('⏥ 0.05', 0.05),
          ],
        }),
        'hinge.pdf',
      )
        .split('\n')
        .slice(2),
    ).toEqual(['- Tightest tolerance: ⏥ 0.05.', '- 1 point to check: ⌖ 0.01 A.']);
    expect(
      called({
        tolerances: [tolerance({ stated: 'Ø20 H7', bandMm: null, fit: 'H7', count: 1 })],
      }),
    ).toBe('- Tolerance: Ø20 H7.');
    expect(called({ tightestToleranceMm: 0.005, surfaceFinishRaUm: 0.8 })).toBe(
      '- Tightest tolerance band: 0.005 mm.',
    );
    expect(called({ finish: 'VDI 27' })).toBe('- Finish: VDI 27.');
    expect(called({ generalTolerance: 'unless otherwise stated ±0.1' })).toBe(
      '- General tolerance: ±0.1.',
    );
    expect(called({})).toBeUndefined();
  });

  it('keeps every point to one short line, however much the drawing writes: a long value is cut at a word', () => {
    const wordy = reading({
      partName:
        'Housing, gearbox, front, machined from the casting, with the bearing seats and the cover face finished',
      partNumber: 'GH-7781-REV-C',
      material:
        'ALUMINIUM ALLOY 6061-T6 TO BS EN 573-3, SOLUTION TREATED AND ARTIFICIALLY AGED, OR AN APPROVED EQUIVALENT',
      generalTolerance:
        'UNLESS OTHERWISE STATED, LINEAR DIMENSIONS\n±0.25, ANGULAR DIMENSIONS ±0.5°, SURFACE ROUGHNESS Ra 3.2',
      tolerances: [
        tolerance({
          stated:
            'Ø62 +0.030/0 BEARING SEAT, CONCENTRIC TO DATUM A WITHIN 0.02, BOTH ENDS OF THE BORE',
          count: 1,
        }),
      ],
      unsure: UNSURE,
    });
    const points = narrativePoints(wordy, 'housing.pdf');
    expect(points.split('\n')).toEqual([
      'Housing, gearbox, front, machined from the casting, with the bearing seats and the cover…',
      '- Material: ALUMINIUM ALLOY 6061-T6 TO BS EN 573-3, SOLUTION… Size: Block 250 × 120 × 90 mm, 4 holes.',
      '- Tightest tolerance: Ø62 +0.030/0 BEARING SEAT, CONCENTRIC TO DATUM A… General: LINEAR DIMENSIONS ±0.25, ANGULAR…',
      '- 5 points to check, first: The depth of the four counterbores is not dimensioned in any…',
    ]);
    for (const text of [points, narrativePoints(everything, 'hinge.pdf')]) {
      expect(text.split('\n').length).toBeLessThanOrEqual(4);
      for (const sentence of sentences(text))
        expect(sentence.length).toBeLessThanOrEqual(90);
    }
  });
});

describe('the yearly quantity and the production life', () => {
  const job = plan(
    [part({ processGroup: 'Plastic Molding', grade: 'ABS, General Purpose' })],
    { location: 'India' },
  );
  const volume = questionFor({ kind: 'volume', part: null }, job, LISTS),
    life = questionFor({ kind: 'life', part: null }, job, LISTS);

  it('reads a quantity as people write it', () => {
    expect(
      [
        '10000',
        '10,000',
        '10k',
        '1.5 lakh',
        '2 million',
        'about 5000 pieces',
        '25 K per year',
      ].map(quantityFrom),
    ).toEqual([10_000, 10_000, 10_000, 150_000, 2_000_000, 5000, 25_000]);
    expect(['many', '', '0'].map(quantityFrom)).toEqual([null, null, null]);
  });

  it('takes a chosen or a typed quantity, and says what cannot be read', () => {
    expect(applyAnswer(job, volume, '50,000')).toMatchObject({
      plan: { annualVolume: 50_000 },
      said: '50,000 a year',
    });
    expect(applyAnswer(job, volume, '2 lakh')).toMatchObject({
      plan: { annualVolume: 200_000 },
      said: '200,000 a year',
    });
    expect(applyAnswer(job, volume, 'a lot')).toEqual({
      error: 'Type how many are made in a year as a number, like 10000, 10k or 1 lakh.',
    });
  });

  it('takes a production life in years or months, within what a cost request takes', () => {
    expect(applyAnswer(job, life, '5 years')).toMatchObject({
      plan: { productionLifeYears: 5 },
      said: '5 years',
    });
    expect(applyAnswer(job, life, '1')).toMatchObject({
      plan: { productionLifeYears: 1 },
      said: '1 year',
    });
    expect(applyAnswer(job, life, '18 months')).toMatchObject({
      plan: { productionLifeYears: 1.5 },
      said: '1.5 years',
    });
    expect(applyAnswer(job, life, '500')).toEqual({
      error: 'Type the number of years it is made for, between 0.1 and 100.',
    });
    expect(applyAnswer(job, life, 'long')).toEqual({
      error: 'Type the number of years it is made for, between 0.1 and 100.',
    });
  });
});

describe("what the person's own words state", () => {
  const brief = { annualVolume: 50_000, productionLifeYears: 5, location: 'India' };

  it('is put into the plan and told, so it is not asked again', () => {
    const stated = withBrief(plan([part()]), brief, LISTS.locations);
    expect(stated.plan).toMatchObject({
      location: 'India',
      annualVolume: 50_000,
      productionLifeYears: 5,
    });
    expect(stated.taken).toEqual(['made in India', '50,000 a year', 'made for 5 years']);
  });

  it('takes how the person says the part is made over what the picture suggests, and does not ask the process', () => {
    const seen = plan([
      part({
        processGroup: 'Sand Casting',
        processReason: 'The form is typical of a cast body.',
      }),
    ]);
    const stated = withBrief(
      seen,
      { ...NO_BRIEF, process: 'machining' },
      LISTS.locations,
      LISTS.groups,
    );
    expect(stated.plan.parts[0]).toMatchObject({
      processGroup: 'Stock Machining',
      processReason: 'You wrote how it is made: Stock Machining.',
    });
    expect(stated.taken).toEqual(['made by Stock Machining']);
    expect(
      nextNeed(
        withBrief(
          plan([part({ processGroup: null })]),
          { ...NO_BRIEF, process: 'machining' },
          LISTS.locations,
          LISTS.groups,
        ).plan,
        [],
      )?.kind,
    ).not.toBe('process');
    expect(
      withBrief(seen, { ...NO_BRIEF, process: 'forging' }, LISTS.locations, ['Machining'])
        .plan,
    ).toEqual(seen);
    const { process: _process, ...old } = NO_BRIEF;
    expect(withBrief(seen, old, LISTS.locations, LISTS.groups)).toEqual({
      plan: seen,
      taken: [],
    });
  });

  it('leaves the plan as it is when nothing is stated, and takes no place the parts cannot be made in', () => {
    const empty = plan([part()]);
    expect(withBrief(empty, NO_BRIEF, LISTS.locations)).toEqual({
      plan: empty,
      taken: [],
    });
    expect(
      withBrief(empty, { ...NO_BRIEF, location: 'Atlantis' }, LISTS.locations),
    ).toEqual({ plan: empty, taken: [] });
  });

  it('takes no size and no wall from the words, also from a brief kept from before: neither is part of a plan', () => {
    const older = { ...brief, wallMm: 2, sizeMm: [250, 120, 90] };
    const stated = withBrief(plan([part({ shape: block })]), older, LISTS.locations);
    expect(stated.plan.parts[0]?.shape).toEqual(block);
    expect(stated.taken).toEqual(['made in India', '50,000 a year', 'made for 5 years']);
  });
});

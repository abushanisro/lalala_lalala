import { describe, expect, it } from 'vitest';

import type { ProcessReview, ProcessSuggestion } from '@/lib/api/drawing-readings';
import type { Entry } from '@/lib/intake/conversation';
import type { IntakePlan, PlanPart } from '@/lib/intake/plan';
import {
  approvedFrom,
  approvedInWords,
  fromFile,
  passedBy,
  planWithout,
  preselection,
  processName,
  processNamed,
  reviewFromReadings,
  reviewInWords,
  suggestionFor,
  withApproved,
  withFlatPatterns,
  withProcess,
  withoutRemoved,
} from '@/lib/intake/process-review';

const option = (processGroup: string, available = true) => ({
  processGroup,
  why: `Why ${processGroup} fits.`,
  available,
});
const review: ProcessReview = {
  suggestions: [
    {
      part: 'Sleeve',
      refs: ['liner/Sleeve.STEP'],
      understood: 'A thin steel sleeve.',
      options: [option('Die Casting', false), option('Machining'), option('Forging')],
    },
    {
      part: 'Cover',
      refs: ['cover.x_t (as STEP)'],
      understood: 'A thin plastic cover.',
      options: [option('Plastic Molding', false), option('Rapid Prototyping', false)],
    },
  ],
  sources: [],
};
const part = (over: Partial<PlanPart> = {}): PlanPart => ({
  file: 'sleeve.pdf',
  name: 'Sleeve',
  partNumber: 'S-1',
  quantity: 1,
  materialRead: null,
  grade: 'Steel, AISI 1045',
  processGroup: 'Machining',
  processReason: 'The drawing says so.',
  shape: null,
  holes: [],
  unsure: [],
  model: 'sleeve.step',
  ...over,
});
const plan = (parts: PlanPart[]): IntakePlan => ({
  projectName: 'Liner',
  bomName: 'Parts',
  location: '',
  annualVolume: null,
  batchSize: null,
  parts,
  cadFiles: [],
});

describe('a process the person typed for a part', () => {
  const groups = ['Die Casting', 'Forging', 'Sheet Metal', 'Stock Machining'];

  it('is the process costed here that the words name outright, however they are written', () => {
    expect(processNamed('stock machining', groups)).toBe('Stock Machining');
    expect(processNamed('  Sheet-metal ', groups)).toBe('Sheet Metal');
    expect(processNamed('forging + machining', groups)).toBe('Forging');
    expect(processNamed('turned from bar', groups)).toBeNull();
    expect(processNamed('machining', groups)).toBeNull();
  });

  it("joins the part's own processes, as one that can be approved; a process the part offers already is left as it is", () => {
    const added = withProcess(review, 1, 'Sheet Metal');
    expect(added.suggestions[1]?.options.at(-1)).toEqual({
      processGroup: 'Sheet Metal',
      why: 'The process you typed for this part.',
      available: true,
    });
    expect(added.suggestions[0]).toBe(review.suggestions[0]);
    expect(approvedFrom(added, ['Machining', 'Sheet Metal'])).toEqual([
      'Machining',
      'Sheet Metal',
    ]);
    expect(withProcess(review, 0, 'Forging')).toBe(review);
    expect(withProcess(review, 5, 'Forging')).toBe(review);
  });
});

describe('a part the person removed from a review', () => {
  it('is taken out of the review by its place, and named; a review nothing was removed from is as it was', () => {
    expect(withoutRemoved(review, [true, false])).toEqual({
      review: { ...review, suggestions: [review.suggestions[1]] },
      names: ['Sleeve'],
    });
    expect(withoutRemoved(review, []).review).toBe(review);
  });

  it('is left out of the plan, by the file the review names it with; a part the review does not speak of stays', () => {
    const cover = part({ file: 'cover.pdf', name: 'Cover', model: 'cover.x_t' });
    const again = part({
      file: 'sleeve-r2.step',
      name: 'Sleeve R2',
      model: 'sleeve-r2.step',
      earlier: { itemId: 'I9', name: 'Sleeve' } as never,
    });
    const sleeve = part({ model: 'Sleeve.STEP' });
    expect(
      planWithout(plan([sleeve, cover, again]), review, [true, false]).parts.map(
        (p) => p.name,
      ),
    ).toEqual(['Cover', 'Sleeve R2']);
    expect(planWithout(plan([sleeve, cover]), review, [false, false]).parts).toHaveLength(
      2,
    );
  });

  it('is known by the file it came from, whatever folder the review names it in', () => {
    const sleeve = review.suggestions[0];
    if (!sleeve) throw new Error('no suggestion');
    expect(fromFile(sleeve, 'sleeve.step')).toBe(true);
    expect(fromFile(sleeve, 'cover.x_t')).toBe(false);
  });
});

describe('a review of processes on the page', () => {
  it("preselects each part's first process that is costed here, and none where none is", () => {
    expect(preselection(review)).toEqual(['Machining', null]);
  });

  it('takes only a process of the part that is costed here as approved: anything else is the preselected one', () => {
    expect(approvedFrom(review, ['Forging', 'Plastic Molding'])).toEqual([
      'Forging',
      null,
    ]);
    expect(approvedFrom(review, ['Die Casting', null])).toEqual(['Machining', null]);
    expect(approvedFrom(review, ['Sheet Metal'])).toEqual(['Machining', null]);
  });

  it("finds a part's suggestion by its drawing or its CAD file, whatever the folder, the case or a converted file's note", () => {
    expect(suggestionFor(review, part(), 2)).toBe(0);
    expect(
      suggestionFor(review, part({ file: 'cover.png', model: 'Cover.x_t' }), 2),
    ).toBe(1);
    expect(
      suggestionFor(review, part({ file: 'other.png', model: 'other.step' }), 2),
    ).toBe(-1);
    const one: ProcessReview = {
      suggestions: review.suggestions
        .slice(0, 1)
        .map((suggestion) => ({ ...suggestion, refs: ['the bracket'] })),
      sources: [],
    };
    expect(suggestionFor(one, part(), 1)).toBe(0);
    expect(suggestionFor(one, part(), 2)).toBe(-1);
  });

  it('gives each part of the plan what was approved, with the reason it was suggested for, and asks its grade again when the process changed', () => {
    const { model: _model, ...photo } = part({ file: 'photo.png', name: 'Photo' });
    const parts: PlanPart[] = [
      part(),
      part({
        file: 'cover.png',
        name: 'Cover',
        model: 'cover.x_t',
        processGroup: 'Plastic Molding',
        grade: 'ABS',
      }),
      photo,
    ];
    const kept = withApproved(plan(parts), review, ['Machining', null]);
    expect(kept.plan.parts[0]).toMatchObject({
      processGroup: 'Machining',
      processReason: 'Why Machining fits.',
      grade: 'Steel, AISI 1045',
    });
    expect(kept.plan.parts[1]).toMatchObject({ processGroup: null, grade: null });
    expect(kept.left.map((left) => left.name)).toEqual(['Cover']);
    expect(kept.plan.parts[2]).toEqual(parts[2]);
    const switched = withApproved(plan(parts), review, ['Forging', null]);
    expect(switched.plan.parts[0]).toMatchObject({
      processGroup: 'Forging',
      processReason: 'Why Forging fits.',
      grade: null,
    });
  });

  it("is passed by once the person wrote to the planner instead of approving, or the plan was written: only a planner's open review", () => {
    const shown = (over: Partial<Extract<Entry, { kind: 'processes' }>> = {}): Entry => ({
      kind: 'processes',
      id: 5,
      review,
      from: 'planner',
      ...over,
    });
    const typed: Entry = {
      kind: 'user',
      id: 6,
      text: 'forge the sleeve',
      files: [],
      via: 'plan',
      to: 'planner',
    };
    expect(passedBy([shown()], 5)).toBe(false);
    expect(passedBy([shown(), { kind: 'say', id: 6, text: 'Read.' }], 5)).toBe(false);
    expect(passedBy([shown(), typed], 5)).toBe(true);
    expect(passedBy([shown({ approved: ['Machining', null] }), typed], 5)).toBe(false);
    expect(passedBy([shown({ from: 'ask' }), typed], 5)).toBe(false);
    expect(passedBy([typed], 5)).toBe(false);
  });

  it('says the review and what was approved in words, for the planner and for the build that follows an Ask', () => {
    expect(reviewInWords(review)).toBe(
      "I gave these processes to review, each part's first my recommendation:\n- Sleeve [liner/Sleeve.STEP]: Die Casting (not available here), Machining, Forging\n- Cover [cover.x_t (as STEP)]: Plastic Molding (not available here), Rapid Prototyping (not available here)",
    );
    expect(approvedInWords(review, ['Forging', null])).toBe(
      'I approve these processes:\n- Sleeve [liner/Sleeve.STEP]: Forging\n- Cover [cover.x_t (as STEP)]: none of them is costed here, so leave it without a cost',
    );
  });
});

describe('a process as the review names it', () => {
  it('names a forging and a casting with the machining they are costed with, and any other process as it is', () => {
    expect(
      ['Stock Machining', 'Forging', 'Casting', 'Sand Casting', 'Sheet Metal'].map(
        processName,
      ),
    ).toEqual([
      'Stock Machining',
      'Forging + Machining',
      'Casting + Machining',
      'Sand Casting + Machining',
      'Sheet Metal',
    ]);
  });
});

describe('a review made without the AI when it cannot suggest', () => {
  const COMMON = ['Stock Machining', 'Forging', 'Sheet Metal', 'Plastic Molding'];
  const groupsOf = (suggestion: ProcessSuggestion | undefined) =>
    suggestion?.options.map((option) => option.processGroup);

  it("offers every part to cost the common processes, the one its drawing was read as first with the reader's reason", () => {
    const got = reviewFromReadings(
      [
        part({ materialRead: 'Ti 6Al 4V', processGroup: 'Stock Machining' }),
        part({
          file: 'cell.pdf',
          name: 'Cell',
          model: undefined,
          processGroup: null,
          shape: { kind: 'block', lengthMm: 10, widthMm: 10, heightMm: 5 },
        }),
        part({
          file: 'plate.pdf',
          name: 'Plate',
          model: 'plate.step',
          processGroup: 'Sand Casting',
          processReason: null,
        }),
        part({
          file: 'sheet.pdf',
          name: 'Bracket',
          model: 'sheet.step',
          processGroup: null,
          shape: { kind: 'sheet', lengthMm: 80, widthMm: 40, thicknessMm: 2 },
        }),
      ],
      [...COMMON],
    );
    const [sleeve, cell, plate, bracket] = got?.suggestions ?? [];
    expect(sleeve).toMatchObject({ part: 'Sleeve', refs: ['sleeve.pdf', 'sleeve.step'] });
    expect(
      sleeve?.understood.startsWith('Ti 6Al 4V. No overall size on the drawing. '),
    ).toBe(true);
    expect(sleeve?.options[0]).toEqual({
      processGroup: 'Stock Machining',
      why: 'The drawing says so.',
      available: true,
    });
    expect(groupsOf(sleeve)).toEqual(COMMON);
    expect(groupsOf(cell)).toEqual(COMMON);
    expect(plate?.options[0]).toEqual({
      processGroup: 'Sand Casting',
      why: 'Its drawing was read as made by Sand Casting.',
      available: false,
    });
    expect(groupsOf(bracket)?.[0]).toBe('Sheet Metal');
    if (!got) throw new Error('no review');
    const approved = withApproved(
      plan([
        part({ processGroup: null }),
        part({ file: 'plate.pdf', model: 'plate.step', processGroup: 'Sand Casting' }),
      ]),
      got,
      approvedFrom(got, []),
    );
    expect(approved.plan.parts.map((p) => p.processGroup)).toEqual([
      'Stock Machining',
      'Stock Machining',
    ]);
    expect(approved.left).toEqual([]);
  });

  it('is none only when there is no part to cost', () => {
    expect(reviewFromReadings([part({ model: undefined })], COMMON)).toBeNull();
  });
});

describe('a part given its flat pattern DXF, in the process review', () => {
  const flatPart = {
    file: 'bar.pdf',
    name: 'Bar',
    partNumber: 'BAR-0101',
    quantity: 1,
    materialRead: null,
    grade: null,
    processGroup: 'Sheet Metal',
    processReason: null,
    shape: null,
    holes: [],
    unsure: [],
    flatDxf: 'bar.dxf',
  } satisfies PlanPart;
  const suggested = (groups: string[]): ProcessReview => ({
    suggestions: [
      {
        part: 'Bar',
        refs: ['bar.pdf'],
        understood: 'A bent bar.',
        options: groups.map((g) => option(g)),
      },
    ],
    sources: [],
  });

  it('has Sheet Metal first, recommended and chosen, with the DXF as its reason', () => {
    const review = withFlatPatterns(
      suggested(['Stock Machining', 'Sheet Metal']),
      [flatPart],
      ['Sheet Metal', 'Stock Machining'],
    );
    expect(review.suggestions[0]?.options.map((o) => o.processGroup)).toEqual([
      'Sheet Metal',
      'Stock Machining',
    ]);
    expect(review.suggestions[0]?.options[0]?.why).toMatch(/flat pattern DXF/);
    expect(preselection(review)).toEqual(['Sheet Metal']);
  });

  it('adds Sheet Metal when the suggestions left it out, and changes nothing where it is not costed', () => {
    expect(
      withFlatPatterns(
        suggested(['Stock Machining']),
        [flatPart],
        ['Sheet Metal'],
      ).suggestions[0]?.options.map((o) => o.processGroup),
    ).toEqual(['Sheet Metal', 'Stock Machining']);
    const plain = suggested(['Stock Machining']);
    expect(withFlatPatterns(plain, [flatPart], ['Stock Machining'])).toBe(plain);
  });
});

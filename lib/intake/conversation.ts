import type {
  TurnCostChange,
  TurnCostRowChange,
  TurnCostTotals,
} from '@/lib/api/cost-studio-turns';
import type {
  AskReport,
  DrawingReading,
  DrawingShape,
  IntakeBrief,
  IntakePick,
  ProcessFamily,
  ProcessReview,
} from '@/lib/api/drawing-readings';
import type {
  AssemblyPartContext,
  PickedWork,
  WrittenAssemblyPlan,
  WrittenPlan,
} from '@/lib/api/intake-plans';
import type { Place, ViewBlock } from '@/lib/workspace/view';

import {
  hasOwnCad,
  modelOnly,
  processGroupFor,
  shapeSummary,
  sized,
  toleranceAsWritten,
  tolerancesSummary,
  type IntakePlan,
  type PlanPart,
} from './plan';

import type { IntakeResult, StepState } from './run';

export type NeedKind =
  'overall' | 'process' | 'grade' | 'location' | 'volume' | 'life' | 'ask';
export const NEED_KINDS: readonly NeedKind[] = [
  'overall',
  'process',
  'grade',
  'location',
  'volume',
  'life',
  'ask',
];
export interface Need {
  kind: NeedKind;
  part: string | null;
}
export const needKey = (need: Need): string => `${need.kind}:${need.part ?? ''}`;

export interface Option {
  value: string;
  why?: string;
}
export interface Question {
  need: Need;
  text: string;
  hint: string;
  options: Option[];
  pick: string | null;
  choices: string[];
  list?: string;
  skip: string;
}
export type Answer = { action: 'accept'; value: string } | { action: 'skip' };

export type Entry =
  | {
      kind: 'user';
      id: number;
      text: string;
      files: File[];
      agent?: true;
      picked?: PickedWork[];
      about?: string;
      via?: 'build' | 'plan' | 'ask';
      to?: 'planner';
    }
  | { kind: 'agent'; id: number; text: string; streaming?: boolean }
  | {
      kind: 'change';
      id: number;
      itemId: string;
      checkpointId: string;
      summary: string;
      before: TurnCostTotals;
      after: TurnCostTotals;
      display?: TurnCostChange['display'];
      rows: TurnCostRowChange[];
      warnings: string[];
      undone?: boolean;
    }
  | {
      kind: 'view';
      id: number;
      itemId: string;
      title: string;
      place?: Place;
      blocks: ViewBlock[];
      revision: number;
    }
  | { kind: 'ask'; id: number; text: string; options: string[]; answered?: boolean }
  | {
      kind: 'step';
      id: number;
      key: string;
      title: string;
      state: StepState;
      detail: string;
      thought?: string;
    }
  | {
      kind: 'model';
      id: number;
      itemId: string;
      projectId: string;
      bomId: string;
      file: string;
      name: string;
      state: string;
      failure?: string;
    }
  | { kind: 'say'; id: number; text: string; points?: string }
  | { kind: 'report'; id: number; report: AskReport }
  | {
      kind: 'processes';
      id: number;
      review: ProcessReview;
      from: 'build' | 'planner' | 'ask';
      approved?: (string | null)[];
      removed?: string[];
    }
  | { kind: 'question'; id: number; question: Question; answer: Answer | null }
  | { kind: 'plan'; id: number; written: WrittenPlan }
  | {
      kind: 'assembly_plan';
      id: number;
      written: WrittenAssemblyPlan;
      parts: AssemblyPartContext[];
      partsTotal: number;
      carried?: true;
    }
  | { kind: 'result'; id: number; result: IntakeResult; restored?: boolean };

const NEEDED_FOR_A_COST: readonly NeedKind[] = ['process', 'grade'];

export function nextNeed(plan: IntakePlan, closed: readonly string[]): Need | null {
  for (const part of plan.parts) {
    const size: Need = { kind: 'overall', part: part.file };
    if (!sized(part) && !hasOwnCad(part) && !closed.includes(needKey(size))) return size;
  }
  for (const part of plan.parts) {
    if (
      NEEDED_FOR_A_COST.some((kind) =>
        closed.includes(needKey({ kind, part: part.file })),
      )
    )
      continue;
    if (!part.processGroup) return { kind: 'process', part: part.file };
    if (!part.grade) return { kind: 'grade', part: part.file };
  }
  if (!plan.parts.some((p) => p.processGroup && p.grade)) return null;
  const job = (kind: NeedKind): Need => ({ kind, part: null });
  const left = (kind: NeedKind): boolean => !closed.includes(needKey(job(kind)));
  if (!plan.location) return left('location') ? job('location') : null;
  if (plan.annualVolume == null && left('volume')) return job('volume');
  if (plan.productionLifeYears == null && left('life')) return job('life');
  return null;
}

const FAMILY_GROUPS: Partial<Record<ProcessFamily, RegExp>> = {
  machining: /machining/i,
  sheet_metal: /^sheet metal/i,
  casting: /casting/i,
  forging: /forging/i,
  plastic_molding: /mold/i,
};
const COMMON_GROUPS = [
  'Stock Machining',
  'Sheet Metal',
  'Plastic Molding',
  'Die Casting',
  'Sand Casting',
  'Forging',
];
const OFFERED = 5;
export const VOLUMES = [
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
];
export const LIVES = ['1 year', '2 years', '3 years', '5 years', '7 years', '10 years'];
const USUAL = {
  volume: ['1,000', '10,000', '50,000', '100,000', '500,000'],
  life: ['1 year', '3 years', '5 years', '7 years', '10 years'],
} as const;
const NO_COST = 'Skip, and the part is created without a cost.';
const SKIP_TAKES_PICK = 'Skip, and the recommended answer is used.';

export interface Lists {
  groups: readonly string[];
  grades: readonly string[];
  locations: readonly string[];
  stated?: string;
}

export function questionFor(
  need: Need,
  plan: IntakePlan,
  lists: Lists,
  read?: { family: ProcessFamily; reason: string } | null,
  suggested: readonly IntakePick[] = [],
): Question {
  const question = asked(need, plan, lists, read, suggested);
  return question.pick === null ? question : { ...question, skip: SKIP_TAKES_PICK };
}

function asked(
  need: Need,
  plan: IntakePlan,
  lists: Lists,
  read: { family: ProcessFamily; reason: string } | null | undefined,
  suggested: readonly IntakePick[],
): Question {
  const part = plan.parts.find((p) => p.file === need.part);
  const named = part?.name.trim() ?? '';
  const name = named !== '' ? named : (need.part ?? 'the part');
  if (need.kind === 'overall') {
    const estimated = suggested
      .filter((s) => sizeFrom(s.choice) !== null)
      .map((s) => ({ value: s.choice, ...(s.why ? { why: s.why } : {}) }));
    const options = [
      ...estimated,
      ...overallOptions(part).filter((o) => !estimated.some((e) => e.value === o.value)),
    ].slice(0, OFFERED);
    return {
      need,
      text: `What is the overall size of ${name}?`,
      hint:
        options.length > 0
          ? 'The drawing does not state it, so these are estimated from the dimensions it does state. Choose one, or say the size in your own words.'
          : 'The drawing does not state it. Say it in your own words, like 120 x 80 x 40 mm or Ø80 x 120 mm.',
      options,
      pick: options[0]?.value ?? null,
      choices: [],
      skip: NO_COST,
    };
  }
  if (need.kind === 'process') {
    const pattern = read?.family ? FAMILY_GROUPS[read.family] : undefined;
    const likely = pattern ? lists.groups.filter((g) => pattern.test(g)) : [];
    const ranked = suggested.filter((s) => lists.groups.includes(s.choice));
    const drawn = processGroupFor(read?.family, lists.groups);
    const known = [
      ...new Set([...(drawn ? [drawn] : []), ...ranked.map((s) => s.choice), ...likely]),
    ];
    const offered = (
      known.length > 0 ? known : COMMON_GROUPS.filter((g) => lists.groups.includes(g))
    ).slice(0, OFFERED);
    const pick = drawn ?? ranked[0]?.choice ?? null;
    const whyOf = (value: string): string | undefined =>
      value === drawn && read?.reason
        ? read.reason
        : ranked.find((s) => s.choice === value)?.why;
    return {
      need,
      text: `Which process makes ${name}?`,
      hint:
        ranked.length > 0
          ? 'These fit what the part is, the likeliest first. Choose the one that is used, or type another process.'
          : likely.length > 1
            ? 'The drawing points to this family of processes. Choose the one that is used.'
            : 'Choose one, or type another process.',
      options: offered.map((value) => {
        const why = whyOf(value);
        return { value, ...(why ? { why } : {}) };
      }),
      pick: pick && offered.includes(pick) ? pick : null,
      choices: [...lists.groups],
      skip: NO_COST,
    };
  }
  if (need.kind === 'grade') {
    const likely = suggested.filter((s) => lists.grades.includes(s.choice));
    const pick = likely[0]?.choice ?? null;
    const words = (part?.materialRead ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2);
    const near =
      words.length > 0
        ? lists.grades.filter((g) => words.some((w) => g.toLowerCase().includes(w)))
        : [];
    const offered = [...new Set([...likely.map((s) => s.choice), ...near])].slice(
      0,
      OFFERED,
    );
    const whyOf = (value: string): string | undefined => {
      const why = likely.find((s) => s.choice === value)?.why;
      return why === undefined
        ? undefined
        : lists.stated
          ? why
          : `Suggested. ${why}`.trim();
    };
    const search = `type one to search the ${part?.processGroup ?? 'process'} materials`;
    const source =
      part && modelOnly(part)
        ? 'Its 3D model names no material.'
        : 'The drawing names no material.';
    return {
      need,
      text: `Which material is ${name} made of?`,
      hint: part?.materialRead
        ? `The drawing says "${part.materialRead}". ${lists.stated ?? 'Choose the grade it means, or type one to search.'}`
        : likely.length > 0
          ? `${source} These are suggested: choose one, or ${search}.`
          : `${source} Type a grade to search the ${part?.processGroup ?? 'process'} materials.`,
      options: offered.map((value) => {
        const why = whyOf(value);
        return { value, ...(why ? { why } : {}) };
      }),
      pick,
      choices: [...lists.grades],
      ...(part?.processGroup ? { list: `${part.processGroup} materials` } : {}),
      skip: NO_COST,
    };
  }
  if (need.kind === 'volume' || need.kind === 'life') {
    const ladder = need.kind === 'volume' ? VOLUMES : LIVES;
    const likely = suggested
      .map((s) => s.choice)
      .filter((choice) => ladder.includes(choice))
      .slice(0, OFFERED);
    const offered =
      likely.length > 0
        ? ladder.filter((value) => likely.includes(value))
        : USUAL[need.kind];
    const asked =
      need.kind === 'volume'
        ? {
            text: 'How many are made in a year?',
            hint: 'Choose a quantity, or type the number.',
            skip: 'Skip, and it is costed with no yearly quantity: as a batch of one.',
          }
        : {
            text: 'For how many years are they made?',
            hint: 'Choose it, or type the number of years.',
            skip: "Skip, and the engine's own production life is used.",
          };
    return {
      need,
      ...asked,
      options: offered.map((value) => ({ value })),
      pick: likely[0] ?? null,
      choices: [...ladder],
    };
  }
  const last = suggested.find((s) => lists.locations.includes(s.choice));
  const places = [...new Set([...(last ? [last.choice] : []), ...lists.locations])].slice(
    0,
    OFFERED,
  );
  return {
    need,
    text: 'Where are the parts made?',
    hint: "The cost uses this place's machine and labour rates.",
    options: places.map((value) => ({
      value,
      ...(value === last?.choice && last.why ? { why: last.why } : {}),
    })),
    pick: last?.choice ?? null,
    choices: [...lists.locations],
    skip: 'Skip, and the parts are created without a cost.',
  };
}

export function matchChoice(
  typed: string,
  choices: readonly string[],
): { value: string } | { error: string } {
  const text = typed.trim().toLowerCase();
  if (text === '') return { error: 'Choose an answer, or type one.' };
  const exact = choices.find((c) => c.toLowerCase() === text);
  if (exact) return { value: exact };
  const words = text.split(/\s+/);
  const holding = choices.filter((c) => words.every((w) => c.toLowerCase().includes(w)));
  if (holding.length === 1 && holding[0]) return { value: holding[0] };
  if (holding.length === 0) return { error: `Nothing here is called "${typed.trim()}".` };
  return {
    error: `Several match "${typed.trim()}": ${holding.slice(0, 4).join('; ')}${holding.length > 4 ? '; and more' : ''}. Type more of the name.`,
  };
}

export function answerForm(question: Question): string | null {
  const { kind } = question.need;
  if (kind === 'overall')
    return 'A size in millimetres, in digits: "L x W x H mm" for a block, largest first (like "120 x 80 x 40 mm"), or "ØD x L mm" for a part that is round about one axis (like "Ø80 x 120 mm").';
  if (kind === 'volume')
    return 'How many are made in a year: a whole number in digits, like "10000".';
  if (kind === 'life')
    return 'For how many years it is made: a number of years in digits, like "3" or "1.5".';
  return null;
}

export const answeredFromList = (question: Question): boolean =>
  ['process', 'grade', 'location'].includes(question.need.kind) &&
  question.choices.length > 0;
export const matchesNone = (typed: string, choices: readonly string[]): boolean => {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (
    words.length > 0 &&
    !choices.some((c) => words.every((w) => c.toLowerCase().includes(w)))
  );
};

const TIMES: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  lakh: 1e5,
  lakhs: 1e5,
  lac: 1e5,
  lacs: 1e5,
  million: 1e6,
  mn: 1e6,
  m: 1e6,
  crore: 1e7,
  crores: 1e7,
};
export function quantityFrom(typed: string): number | null {
  const found =
    /(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?|million|mn|m|crores?)?(?![a-z])/i.exec(
      typed,
    );
  if (!found) return null;
  const quantity =
    Number((found[1] ?? '').replace(/,/g, '')) *
    (TIMES[(found[2] ?? '').toLowerCase()] ?? 1);
  return Number.isFinite(quantity) && quantity >= 1 && quantity <= 1e9
    ? Math.round(quantity)
    : null;
}

const yearsSaid = (years: number): string => `${years} ${years === 1 ? 'year' : 'years'}`;

export function withBrief(
  plan: IntakePlan,
  brief: IntakeBrief,
  locations: readonly string[],
  groups: readonly string[] = [],
): { plan: IntakePlan; taken: string[] } {
  const location =
    brief.location !== null && locations.includes(brief.location) ? brief.location : null;
  const { annualVolume, productionLifeYears } = brief;
  const processGroup = brief.process ? processGroupFor(brief.process, groups) : null;
  const parts = processGroup
    ? plan.parts.map((part) => ({
        ...part,
        processGroup,
        processReason: `You wrote how it is made: ${processGroup}.`,
      }))
    : plan.parts;
  return {
    plan: {
      ...plan,
      parts,
      ...(location ? { location } : {}),
      ...(annualVolume !== null ? { annualVolume } : {}),
      ...(productionLifeYears !== null ? { productionLifeYears } : {}),
    },
    taken: [
      ...(processGroup && plan.parts.length > 0 ? [`made by ${processGroup}`] : []),
      ...(location ? [`made in ${location}`] : []),
      ...(annualVolume !== null
        ? [`${annualVolume.toLocaleString('en-US')} a year`]
        : []),
      ...(productionLifeYears !== null
        ? [`made for ${yearsSaid(productionLifeYears)}`]
        : []),
    ],
  };
}

function overallOptions(part: PlanPart | undefined): Option[] {
  const sizes = (part?.tolerances ?? []).filter(
    (t) => t.kind === 'size' && t.nominalMm !== null && t.nominalMm > 0,
  );
  const across = Math.max(
    0,
    ...sizes.filter((t) => t.diameter).map((t) => t.nominalMm ?? 0),
  );
  if (across <= 0) return [];
  const lengths = [
    ...new Set(sizes.filter((t) => !t.diameter).map((t) => t.nominalMm ?? 0)),
  ]
    .sort((a, b) => b - a)
    .slice(0, 3);
  return lengths.map((length) => ({
    value: `Ø${across} x ${length} mm`,
    why: `The largest diameter (Ø${across}) and a length (${length}) the drawing states.`,
  }));
}

const SIZE_MAX_MM = 20_000;

export function sizeFrom(typed: string): DrawingShape | null {
  const text = typed.trim();
  const numbers = [...text.matchAll(/\d+(?:\.\d+)?|\.\d+/g)].map((m) => Number(m[0]));
  const scale = /\d\s*("|in\b|inch|inches)|\b(in|inch|inches)\b/i.test(text)
    ? 25.4
    : /\bcm\b/i.test(text)
      ? 10
      : 1;
  const mm = numbers.map((n) => Math.round(n * scale * 1000) / 1000);
  if (mm.some((n) => !(n > 0 && n <= SIZE_MAX_MM))) return null;
  if (/[Øø⌀]|\bdia(meter)?\b|\bd\s*\d/i.test(text) && mm.length === 2) {
    const [diameterMm = 0, lengthMm = 0] = mm;
    return {
      kind: 'turned',
      segments: [{ diameterMm, lengthMm }],
      boreDiameterMm: null,
      boreDepthMm: 0,
    };
  }
  if (mm.length !== 3) return null;
  const [lengthMm = 0, widthMm = 0, heightMm = 0] = [...mm].sort((a, b) => b - a);
  return { kind: 'block', lengthMm, widthMm, heightMm };
}

export function applyAnswer(
  plan: IntakePlan,
  question: Question,
  value: string,
): { plan: IntakePlan; said: string } | { error: string } {
  const { need } = question;
  const setPart = (change: Partial<PlanPart>): IntakePlan => ({
    ...plan,
    parts: plan.parts.map((p) => (p.file === need.part ? { ...p, ...change } : p)),
  });
  if (need.kind === 'overall') {
    const shape = sizeFrom(value);
    if (!shape)
      return {
        error:
          'That holds no size I can use. Say it like 120 x 80 x 40 mm or Ø80 x 120 mm, or choose one above.',
      };
    const part = plan.parts.find((p) => p.file === need.part);
    const said = shapeSummary(shape, part?.holes ?? []);
    const offered = question.options.find((option) => option.value === value.trim());
    if (!offered) return { plan: setPart({ shape }), said };
    const note =
      `Overall size taken as ${said}: an estimate, as the drawing does not state it. ${offered.why ?? ''}`.trim();
    return {
      plan: setPart({
        shape,
        sizeEstimated: true,
        unsure: [...(part?.unsure ?? []), note],
      }),
      said: `${said} (estimated)`,
    };
  }
  if (need.kind === 'volume') {
    const annualVolume = quantityFrom(value);
    if (annualVolume === null)
      return {
        error: 'Type how many are made in a year as a number, like 10000, 10k or 1 lakh.',
      };
    return {
      plan: { ...plan, annualVolume },
      said: `${annualVolume.toLocaleString('en-US')} a year`,
    };
  }
  if (need.kind === 'life') {
    const number = Number(/\d+(?:\.\d+)?/.exec(value)?.[0] ?? NaN);
    const years = /month/i.test(value) ? Math.round((number / 12) * 100) / 100 : number;
    if (!(years >= 0.1 && years <= 100))
      return { error: 'Type the number of years it is made for, between 0.1 and 100.' };
    return { plan: { ...plan, productionLifeYears: years }, said: yearsSaid(years) };
  }
  const matched = matchChoice(value, question.choices);
  if ('error' in matched) return matched;
  if (need.kind === 'process')
    return {
      plan: setPart({ processGroup: matched.value, grade: null }),
      said: matched.value,
    };
  if (need.kind === 'grade')
    return { plan: setPart({ grade: matched.value }), said: matched.value };
  return { plan: { ...plan, location: matched.value }, said: matched.value };
}

export function narrative(reading: DrawingReading, file: string): string {
  if (!reading.isDrawing)
    return `${file} is not a drawing or a picture of a manufactured part, so it is left out.`;
  const what = reading.partName
    ? `This is ${reading.partName}${reading.partNumber ? ` (${reading.partNumber})` : ''}.`
    : 'This is a picture of a part.';
  const made = reading.process ? ` ${reading.process.reason}` : '';
  const material = reading.material
    ? ` Material on the drawing: ${reading.material}.`
    : ' It names no material.';
  const size = reading.shape
    ? ` Overall: ${shapeSummary(reading.shape, reading.holes)}.`
    : ' It gives no overall size.';
  const stated = tolerancesSummary(reading);
  const tolerances = stated ? ` Tolerances: ${stated}.` : '';
  const unsure =
    reading.unsure.length > 0 ? ` Not clear to me: ${reading.unsure.join(' ')}` : '';
  return `${what}${made}${material}${size}${tolerances}${unsure}`;
}

const POINT_VALUE_MAX = 48;

function inFewWords(text: string, max = POINT_VALUE_MAX): string {
  const line = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;:,]+$/, '');
  if (line.length <= max) return line;
  const cut = line.lastIndexOf(' ', max);
  return `${line.slice(0, cut > max / 2 ? cut : max).replace(/[.;:,\s]+$/, '')}…`;
}
const closed = (words: string): string => (words.endsWith('…') ? words : `${words}.`);
const generalClass = (note: string): string =>
  note
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^unless otherwise (?:specified|stated|noted)[:,]? ?/i, '');
const exact = (value: number): string => String(Number(value.toFixed(4)));

export function narrativePoints(reading: DrawingReading, file: string): string {
  if (!reading.isDrawing) return narrative(reading, file);
  const what = reading.partName
    ? inFewWords(
        `${reading.partName}${reading.partNumber ? ` (${reading.partNumber})` : ''}`,
        90,
      )
    : 'A picture of a part';

  const material = reading.material
    ? `Material: ${closed(inFewWords(reading.material))}`
    : '';
  const sized = shapeSummary(reading.shape, reading.holes);
  const size = sized === shapeSummary(null, []) ? '' : `Size: ${sized}.`;
  const given =
    material && size
      ? `${material} ${size}`
      : material
        ? `${material} No overall size given.`
        : size
          ? `No material named. ${size}`
          : 'No material and no overall size given.';

  const clear = (reading.tolerances ?? []).filter((t) => !t.unsure);
  const tightest = clear
    .filter((t) => t.bandMm !== null)
    .sort((a, b) => (a.bandMm ?? 0) - (b.bandMm ?? 0))[0];
  const stated = tightest ?? clear[0];
  const demand = stated
    ? `${tightest ? 'Tightest tolerance' : 'Tolerance'}: ${closed(inFewWords(toleranceAsWritten(stated)))}`
    : reading.tightestToleranceMm != null
      ? `Tightest tolerance band: ${exact(reading.tightestToleranceMm)} mm.`
      : reading.surfaceFinishRaUm != null
        ? `Surface finish: Ra ${exact(reading.surfaceFinishRaUm)} µm.`
        : reading.finish
          ? `Finish: ${closed(inFewWords(reading.finish))}`
          : '';
  const general = reading.generalTolerance
    ? inFewWords(generalClass(reading.generalTolerance), 40)
    : '';
  const called = [
    demand,
    general ? `${demand ? 'General' : 'General tolerance'}: ${closed(general)}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const open = [
    ...(reading.tolerances ?? []).filter((t) => t.unsure).map(toleranceAsWritten),
    ...reading.unsure,
  ];
  const check =
    open.length === 0
      ? ''
      : `${open.length === 1 ? '1 point to check:' : `${open.length} points to check, first:`} ${closed(inFewWords(open[0] ?? '', 60))}`;

  return [
    what,
    ...[given, called, check].filter(Boolean).map((point) => `- ${point}`),
  ].join('\n');
}

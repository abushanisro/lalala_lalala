import type { CostChangeResult } from './cost-change.service';
import type { CostChange } from './cost-change';
import type { StudioView } from './studio-view';

export interface StudioUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  iterations: number;
}
export type StudioErrorCode =
  | 'rate_limited'
  | 'budget_exhausted'
  | 'upstream_unavailable'
  | 'refused'
  | 'tool_limit'
  | 'cut_short'
  | 'internal';

export type StudioEvent =
  | { type: 'text'; delta: string }
  | {
      type: 'step';
      id: string;
      tool: string;
      title: string;
      state: 'running' | 'done' | 'failed';
      detail?: string;
    }
  | ({ type: 'change'; summary: string } & CostChangeResult)
  | { type: 'question'; text: string; options: string[] }
  | ({ type: 'show' } & ShownFeatures)
  | { type: 'display'; bomItemId: string; currency: string; symbol: string }
  | ({ type: 'view'; bomItemId: string } & StudioView)
  | { type: 'usage'; usage: StudioUsage }
  | { type: 'done'; usage: StudioUsage }
  | { type: 'error'; code: StudioErrorCode };

export interface ShownFeatures {
  label: string;
  faces: number[][];
  occurrence: number | null;
  ids: string[];
  partial?: true;
}

export const MAX_ROUNDS = 6;
export const MAX_CHANGES_PER_TURN = 2;
export const MAX_CHANGES_IN_TURN = 6;
export const MAX_MESSAGES = 12;
export const MAX_MESSAGE_CHARS = 4000;

const TIMES: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  lakh: 1e5,
  lakhs: 1e5,
  lac: 1e5,
  lacs: 1e5,
  million: 1e6,
  mn: 1e6,
  crore: 1e7,
  crores: 1e7,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
};

const SCALES = [
  'k',
  'thousand',
  'lakhs',
  'lakh',
  'lacs',
  'lac',
  'million',
  'mn',
  'crores',
  'crore',
];
const TIME_SCALES = [
  'minutes',
  'minute',
  'mins',
  'min',
  'hours',
  'hour',
  'hrs',
  'hr',
  'h',
];
const LENGTH_UNITS = ['mm', 'um', 'microns', 'micron'];
const isDigit = (c: string | undefined): boolean =>
  c !== undefined && c >= '0' && c <= '9';
const isWordChar = (c: string | undefined): boolean =>
  c !== undefined &&
  ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'));
const ASCII_SPACES = new Set([' ', '\t', '\n', '\r', '\v', '\f']);
const isSpace = (c: string | undefined): boolean =>
  c !== undefined && (ASCII_SPACES.has(c) || (c > '\u007f' && /\s/.test(c)));

export function numbersIn(text: string, options: { seconds?: boolean } = {}): number[] {
  if (typeof text !== 'string') return [];
  const found: number[] = [];
  const push = (written: string, scale: string | null) => {
    const n = Number(written.replace(/,/g, ''));
    if (!Number.isFinite(n)) return;
    found.push(n);
    const times = scale ? TIMES[scale.toLowerCase()] : undefined;
    if (times) found.push(n * times);
  };
  const scaleAt = (at: number): string | null => {
    const first = text[at]?.toLowerCase();
    if (
      first !== 'k' &&
      first !== 't' &&
      first !== 'l' &&
      first !== 'm' &&
      first !== 'c' &&
      first !== 'h'
    )
      return null;
    return (
      (options.seconds ? [...SCALES, ...TIME_SCALES] : SCALES).find(
        (w) =>
          text.slice(at, at + w.length).toLowerCase() === w &&
          !isWordChar(text[at + w.length]),
      ) ?? null
    );
  };

  const unitAt = (at: number): boolean =>
    LENGTH_UNITS.some(
      (unit) =>
        text.slice(at, at + unit.length).toLowerCase() === unit &&
        !isWordChar(text[at + unit.length]),
    );

  let i = 0;
  while (i < text.length) {
    if (!isDigit(text[i])) {
      i++;
      continue;
    }
    let whole = i + 1;
    while (whole < text.length && (isDigit(text[whole]) || text[whole] === ',')) whole++;
    let end = whole;
    if (text[end] === '.' && isDigit(text[end + 1])) {
      end += 2;
      while (isDigit(text[end])) end++;
    }
    let after = end;
    while (isSpace(text[after])) after++;
    const scale = scaleAt(after);
    if (scale !== null) {
      push(text.slice(i, end), scale);
      i = after + scale.length;
      continue;
    }
    if (after > end || !isWordChar(text[end]) || unitAt(end)) {
      push(text.slice(i, end), null);
      i = end;
      continue;
    }
    if (end > whole) {
      push(text.slice(i, whole), null);
      i = whole;
      continue;
    }
    let comma = whole - 1;
    while (comma > i && text[comma] !== ',') comma--;
    if (comma > i) {
      push(text.slice(i, comma), null);
      i = comma;
      continue;
    }
    i = whole;
  }
  return found;
}

const same = (a: number, b: number): boolean =>
  Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

export function ungrounded(
  change: CostChange,
  given: readonly number[],
): { what: string; value: number }[] {
  const asked: { what: string; value: number }[] = [];
  const { annualVolume, productionLifeYears, batchSize } = change.scenario ?? {};
  if (annualVolume !== undefined)
    asked.push({ what: 'the quantity a year', value: annualVolume });
  if (productionLifeYears !== undefined)
    asked.push({ what: 'the production life', value: productionLifeYears });
  if (typeof batchSize === 'number')
    asked.push({ what: 'the batch size', value: batchSize });
  for (const setting of change.settings ?? [])
    if (typeof setting.value === 'number')
      asked.push({ what: setting.key, value: setting.value });
  for (const input of change.calculatorInputs ?? [])
    if (input.value !== null)
      asked.push({ what: `${input.calculator}: ${input.field}`, value: input.value });
  for (const value of new Set(
    (change.tolerances ?? []).flatMap((t) => (t.value === null ? [] : [t.value])),
  ))
    asked.push({ what: 'a tolerance', value });
  return asked.filter((a) => !given.some((g) => same(g, a.value)));
}

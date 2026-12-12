/**
 * One turn of the chat beside a part: what the page is told as the turn goes (the events), and the rule that keeps a number the
 * model sets tied to a number a person or a record gave.
 *
 * Pure: no model call, no database.
 */
import type { CostChangeResult } from './cost-change.service';
import type { CostChange } from './cost-change';
import type { StudioView } from './studio-view';

export interface StudioUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; iterations: number }
/** `cut_short`: the answer ran out of room and stops mid-way. */
export type StudioErrorCode = 'rate_limited' | 'budget_exhausted' | 'upstream_unavailable' | 'refused' | 'tool_limit' | 'cut_short' | 'internal';

/** What the page is told, in order. A change's figures are the cost engines' stored ones; the model's own words are only `text`. */
export type StudioEvent =
  | { type: 'text'; delta: string }
  | { type: 'step'; id: string; tool: string; title: string; state: 'running' | 'done' | 'failed'; detail?: string }
  | ({ type: 'change'; summary: string } & CostChangeResult)
  | { type: 'question'; text: string; options: string[] }
  | ({ type: 'show' } & ShownFeatures)
  /** The part's cost is shown in another currency now (its figures are the same): what shows the part reads it again. */
  | { type: 'display'; bomItemId: string; currency: string; symbol: string }
  /** A view the chat composed for the panel beside it (studio-view.ts): the page shows it there and keeps it with the conversation. */
  | ({ type: 'view'; bomItemId: string } & StudioView)
  | { type: 'usage'; usage: StudioUsage }
  | { type: 'done'; usage: StudioUsage }
  | { type: 'error'; code: StudioErrorCode };

/**
 * What the 3D model beside the chat is to light up and zoom to: the faces of each occurrence, as the model numbers them, under one
 * name. `occurrence` (counted from 0) is the one to zoom in on, or null for all of them. No faces: the highlight is cleared. What is
 * shown is also what is selected: the person's next message is about it.
 */
export interface ShownFeatures {
  label: string; faces: number[][]; occurrence: number | null;
  /** The ids of what is shown (GET /cost-studio-features): the page sends them back as what the next message is about. */
  ids: string[];
  /**
   * Set when `faces` are only some of the occurrences of `ids` (a card's entry about one hole of six, or about the places of one
   * design-for-manufacturing finding): an occurrence then counts among `faces`, not among the features' own, so it is not sent back.
   */
  partial?: true;
}

export const MAX_ROUNDS = 6;
/** How many changes one turn makes of one part. */
export const MAX_CHANGES_PER_TURN = 2;
/** How many changes one turn makes over all the parts of the BOM: each is an Apply of a part, and the turn's time is one request's. */
export const MAX_CHANGES_IN_TURN = 6;
export const MAX_MESSAGES = 12;
export const MAX_MESSAGE_CHARS = 4000;

const TIMES: Record<string, number> = {
  k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, million: 1e6, mn: 1e6, crore: 1e7, crores: 1e7,
  min: 60, mins: 60, minute: 60, minutes: 60, h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
};

/** The words that scale a number, in the order they are tried ("lakhs" before "lakh", as a greedy `s?` would). */
const SCALES = ['k', 'thousand', 'lakhs', 'lakh', 'lacs', 'lac', 'million', 'mn', 'crores', 'crore'];
/**
 * With `seconds`, a time in minutes or hours is also the same time in seconds, the unit a cycle time is set in: the chat writes times by
 * the rule (common/ai/time-units), so "34.3 min" read from a tool, or said by the person, gives 2058 seconds as well.
 */
const TIME_SCALES = ['minutes', 'minute', 'mins', 'min', 'hours', 'hour', 'hrs', 'hr', 'h'];
/** The units of length written against a number without a space ("0.01mm", "10um"): the number is whole, and its unit is not part of a name. */
const LENGTH_UNITS = ['mm', 'um', 'microns', 'micron'];
const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';
/** A-Z, a-z or 0-9: what `[a-z0-9]` matches with the `i` flag (no other letter). */
const isWordChar = (c: string | undefined): boolean => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'));
const ASCII_SPACES = new Set([' ', '\t', '\n', '\r', '\v', '\f']);
/** What `\s` matches: the ASCII spaces, and beyond ASCII whatever the engine counts as one. */
const isSpace = (c: string | undefined): boolean => c !== undefined && (ASCII_SPACES.has(c) || (c > '\u007f' && /\s/.test(c)));

/**
 * The numbers a text holds, as people and records write them: "50,000", "12.5", "50k", "1.5 lakh" (both the number written and the
 * quantity it means). Used to tell whether a value the model wants to set was given by someone.
 *
 * One pass over the text, each character looked at a bounded number of times: the text is the person's own (up to the message limit),
 * so it is never matched with a pattern that can backtrack (a run of digits followed by a letter made the regular expression this
 * replaced take time in the square of its length). A number is digits and commas, then a decimal part, then a scale word, and it ends
 * where no letter or digit follows; where a letter does follow, the number is cut back to before its decimal point, or to before its
 * last comma, and is none when it has neither ("12.5x" is 12, "50,000x" is 50, "50x" is nothing). A unit of length is no such letter:
 * "0.01mm" is 0.01, as a tolerance is written.
 */
export function numbersIn(text: string, options: { seconds?: boolean } = {}): number[] {
  // The text comes from a request body and a tool's answer: only a string's length is what it says, so anything else holds no number.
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
    if (first !== 'k' && first !== 't' && first !== 'l' && first !== 'm' && first !== 'c' && first !== 'h') return null;
    return (options.seconds ? [...SCALES, ...TIME_SCALES] : SCALES).find(w => text.slice(at, at + w.length).toLowerCase() === w && !isWordChar(text[at + w.length])) ?? null;
  };

  const unitAt = (at: number): boolean => LENGTH_UNITS.some(unit => text.slice(at, at + unit.length).toLowerCase() === unit && !isWordChar(text[at + unit.length]));

  let i = 0;
  while (i < text.length) {
    if (!isDigit(text[i])) { i++; continue; }
    let whole = i + 1;                                                   // digits and commas
    while (whole < text.length && (isDigit(text[whole]) || text[whole] === ',')) whole++;
    let end = whole;                                                     // and a decimal part
    if (text[end] === '.' && isDigit(text[end + 1])) { end += 2; while (isDigit(text[end])) end++; }
    let after = end;
    while (isSpace(text[after])) after++;
    const scale = scaleAt(after);
    if (scale !== null) { push(text.slice(i, end), scale); i = after + scale.length; continue; }
    if (after > end || !isWordChar(text[end]) || unitAt(end)) { push(text.slice(i, end), null); i = end; continue; }
    // A letter follows: the number stops before its decimal point, or before its last comma, or it is none.
    if (end > whole) { push(text.slice(i, whole), null); i = whole; continue; }
    let comma = whole - 1;                                               // within this number only
    while (comma > i && text[comma] !== ',') comma--;
    if (comma > i) { push(text.slice(i, comma), null); i = comma; continue; }
    i = whole;
  }
  return found;
}

const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * The numbers of a change that nobody gave: not in the person's message, not in a record read in this turn. The model may choose
 * among values it was given; it may not make one up or work one out. Such a change is refused and the person is asked.
 */
export function ungrounded(change: CostChange, given: readonly number[]): { what: string; value: number }[] {
  const asked: { what: string; value: number }[] = [];
  const { annualVolume, productionLifeYears, batchSize } = change.scenario ?? {};
  if (annualVolume !== undefined) asked.push({ what: 'the quantity a year', value: annualVolume });
  if (productionLifeYears !== undefined) asked.push({ what: 'the production life', value: productionLifeYears });
  if (typeof batchSize === 'number') asked.push({ what: 'the batch size', value: batchSize });
  for (const setting of change.settings ?? []) if (typeof setting.value === 'number') asked.push({ what: setting.key, value: setting.value });
  for (const input of change.calculatorInputs ?? []) if (input.value !== null) asked.push({ what: `${input.calculator}: ${input.field}`, value: input.value });
  for (const value of new Set((change.tolerances ?? []).flatMap(t => (t.value === null ? [] : [t.value])))) asked.push({ what: 'a tolerance', value });
  return asked.filter(a => !given.some(g => same(g, a.value)));
}

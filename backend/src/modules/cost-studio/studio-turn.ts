/**
 * One turn of the chat beside a part: what the page is told as the turn goes (the events), and the rule that keeps a number the
 * model sets tied to a number a person or a record gave.
 *
 * Pure: no model call, no database.
 */
import type { CostChangeResult } from './cost-change.service';
import type { CostChange } from './cost-change';

export interface StudioUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; iterations: number }
export type StudioErrorCode = 'rate_limited' | 'budget_exhausted' | 'upstream_unavailable' | 'refused' | 'tool_limit' | 'internal';

/** What the page is told, in order. A change's figures are the cost engines' stored ones; the model's own words are only `text`. */
export type StudioEvent =
  | { type: 'text'; delta: string }
  | { type: 'step'; id: string; tool: string; title: string; state: 'running' | 'done' | 'failed'; detail?: string }
  | ({ type: 'change'; summary: string } & CostChangeResult)
  | { type: 'question'; text: string; options: string[] }
  | ({ type: 'show' } & ShownFeatures)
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
}

export const MAX_ROUNDS = 6;
export const MAX_CHANGES_PER_TURN = 2;
export const MAX_MESSAGES = 12;
export const MAX_MESSAGE_CHARS = 4000;

const TIMES: Record<string, number> = { k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, million: 1e6, mn: 1e6, crore: 1e7, crores: 1e7 };

/**
 * The numbers a text holds, as people and records write them: "50,000", "12.5", "50k", "1.5 lakh" (both the number written and the
 * quantity it means). Used to tell whether a value the model wants to set was given by someone.
 */
export function numbersIn(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?|million|mn|crores?)?(?![a-z0-9])/gi)) {
    const written = Number((match[1] ?? '').replace(/,/g, ''));
    if (!Number.isFinite(written)) continue;
    found.push(written);
    const times = TIMES[(match[2] ?? '').toLowerCase()];
    if (times) found.push(written * times);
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
  return asked.filter(a => !given.some(g => same(g, a.value)));
}

/**
 * What one model call costs, in US dollars, from the usage the model's own response reported.
 *
 * A token count is not a price: input read from the prompt cache costs a twentieth of new input, input written to the cache a
 * quarter more, and output five times as much. So each call is priced by the four kinds of token it used, at its model's prices.
 *
 * The prices are Anthropic's published ones for the Claude API (https://platform.claude.com/docs/en/about-claude/pricing, read
 * 2026-11-30), per million tokens, for what this backend sends: standard speed, global routing, no batch discount. When Anthropic
 * changes a price or the backend calls a model that is not listed, this table is what to change: a call already recorded keeps
 * the price it was given.
 *
 * Pure: no network, no database.
 */
import type Anthropic from '@anthropic-ai/sdk';

/** US dollars per million tokens. `cacheWrite5m` and `cacheWrite1h` are the two lifetimes a cache entry is written with. */
export interface AiModelPrice { input: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number; output: number }

/** A model whose prices rise for a long prompt: a call whose input (all of it, cached or not) is over `over` tokens pays `price`. */
interface LongPromptPrice { over: number; price: AiModelPrice }

const PRICES: Record<string, AiModelPrice & { longPrompt?: LongPromptPrice }> = {
  'claude-fable-5-2': { input: 8, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.2, output: 40 },
  'claude-opus-5-5': { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
  'claude-opus-5': { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5, output: 25 },
  'claude-sonnet-5-5': { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 },
  'claude-sonnet-5': { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.2, output: 10 },
  'claude-haiku-5-5': {
    input: 0.1, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01, output: 0.5,
    longPrompt: { over: 100_000, price: { input: 0.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05, output: 2.5 } },
  },
  'claude-haiku-4-5': { input: 1, cacheWrite5m: 1.25, cacheWrite1h: 2, cacheRead: 0.1, output: 5 },
};

/** The models with a listed price. */
export const AI_PRICED_MODELS: readonly string[] = Object.keys(PRICES);

/** A web search the model ran on Anthropic's side: 10 dollars for a thousand, on top of the tokens its results add to the input. */
export const WEB_SEARCH_USD = 0.01;

/**
 * What a model that is not listed is priced as: the dearest price of each kind in the list. A call is never counted as free, and a
 * budget never under-counts; the dollars shown for that model are then an upper bound until it is listed.
 */
const DEAREST: AiModelPrice = Object.values(PRICES).reduce<AiModelPrice>((dearest, price) => ({
  input: Math.max(dearest.input, price.input),
  cacheWrite5m: Math.max(dearest.cacheWrite5m, price.cacheWrite5m),
  cacheWrite1h: Math.max(dearest.cacheWrite1h, price.cacheWrite1h),
  cacheRead: Math.max(dearest.cacheRead, price.cacheRead),
  output: Math.max(dearest.output, price.output),
}), { input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 });

/** One call's usage in the parts a price is made of. */
export interface AiCallUsage {
  /** Input that was neither read from the prompt cache nor written to it. */
  uncachedInputTokens: number;
  cacheReadTokens: number;
  /** Input written to the prompt cache, by the lifetime it was written with. */
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  /** What the model wrote, its thinking included. */
  outputTokens: number;
  webSearches: number;
}

const whole = (value: number | null | undefined): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** The usage of a response as the parts a price is made of. A cache write with no lifetime given is the five-minute one (the default). */
export function aiCallUsage(usage: Anthropic.Usage): AiCallUsage {
  const written = whole(usage.cache_creation_input_tokens);
  const hour = Math.min(whole(usage.cache_creation?.ephemeral_1h_input_tokens), written);
  return {
    uncachedInputTokens: whole(usage.input_tokens),
    cacheReadTokens: whole(usage.cache_read_input_tokens),
    cacheWrite5mTokens: written - hour,
    cacheWrite1hTokens: hour,
    outputTokens: whole(usage.output_tokens),
    webSearches: whole(usage.server_tool_use?.web_search_requests),
  };
}

/** Whether `model` has a listed price. A dated name of a listed model ("claude-haiku-4-5-20251001") is that model. */
export function aiModelPriced(model: string): boolean {
  return listed(model) !== undefined;
}

function listed(model: string): (AiModelPrice & { longPrompt?: LongPromptPrice }) | undefined {
  return PRICES[model] ?? PRICES[model.replace(/-\d{8}$/, '')];
}

/** The price of one call in US dollars, to a millionth of a cent. */
export function aiCallCostUsd(model: string, usage: AiCallUsage): number {
  const base: AiModelPrice & { longPrompt?: LongPromptPrice } = listed(model) ?? DEAREST;
  const prompt = usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWrite5mTokens + usage.cacheWrite1hTokens;
  const price = base.longPrompt && prompt > base.longPrompt.over ? base.longPrompt.price : base;
  const tokens =
    usage.uncachedInputTokens * price.input +
    usage.cacheReadTokens * price.cacheRead +
    usage.cacheWrite5mTokens * price.cacheWrite5m +
    usage.cacheWrite1hTokens * price.cacheWrite1h +
    usage.outputTokens * price.output;
  return Math.round((tokens / 1_000_000 + usage.webSearches * WEB_SEARCH_USD) * 1e8) / 1e8;
}

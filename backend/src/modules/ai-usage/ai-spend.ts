/**
 * What a project has cost in AI, as the app shows it: in all, and for each of its BOMs.
 *
 * Every figure is a sum of the calls the budget service recorded (migration 1175): each call's tokens as the model's own response
 * reported them, and its price at the model's published prices on the day it was made. Nothing is estimated, and nothing is spread:
 * a call belongs to the BOM it was made for, or to the project alone.
 *
 * What is counted: the New page's chat that made the BOM (reading the drawing, the questions, the plan), Copilot and the chat beside
 * a part. Working out a cost is not AI and costs nothing here. Calls made before migration 1175 were not kept one by one, so a
 * project older than that shows only what was spent on it since.
 *
 * Pure: no database access.
 */

/** One row of ai_usage_project(): what was spent on one BOM of the project, or (no BOM) on the project itself. */
export interface AiSpendRow {
  bom_id: string | null;
  calls: number | string;
  uncached_input_tokens: number | string;
  cache_read_tokens: number | string;
  cache_write_tokens: number | string;
  output_tokens: number | string;
  cost_usd: number | string;
}

/** `tokens` is every token of every kind; the three input kinds and the output are priced differently, so they are given apart. */
export interface AiSpend {
  calls: number;
  tokens: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface ProjectAiSpend {
  projectId: string;
  /**
   * The moment calls began to be kept one by one, on this deployment. AI spent on a project before it is not in these figures (it was
   * counted by the day only). Null: no call has been kept yet.
   */
  countedSince: string | null;
  /** Everything spent on the project: every BOM of it, and what was spent on the project alone. */
  project: AiSpend;
  /** The BOMs AI was spent on, the dearest first. A BOM that is not listed has cost nothing. */
  boms: (AiSpend & { bomId: string })[];
}

/** One row of ai_usage_calls (migration 1175), as the person who made the call may read it. */
export interface AiCallRow {
  id: string;
  called_at: string;
  feature: string | null;
  use_case: string | null;
  model: string | null;
  uncached_input_tokens: number | string;
  cache_read_tokens: number | string;
  cache_write_tokens: number | string;
  output_tokens: number | string;
  cost_usd: number | string;
}

/**
 * One model call as the app shows it: when it finished, what it was for, on which model, its tokens of each kind as the model's own
 * response reported them, and its price at the model's published prices. A prompt in a chat is often several calls: each is one of these.
 */
export interface AiCall {
  id: string;
  calledAt: string;
  feature: string;
  useCase: string | null;
  model: string | null;
  tokens: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
}

const count = (value: number | string | null | undefined): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
/** Dollars to a millionth of a cent, as they are stored: sums of them must not gather binary dust. */
const usd = (value: number): number => Math.round(value * 1e8) / 1e8;
const none = (): AiSpend => ({ calls: 0, tokens: 0, uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0 });
function add(to: AiSpend, row: AiSpendRow): void {
  const uncached = count(row.uncached_input_tokens), read = count(row.cache_read_tokens), written = count(row.cache_write_tokens), output = count(row.output_tokens);
  to.calls += count(row.calls);
  to.uncachedInputTokens += uncached;
  to.cacheReadTokens += read;
  to.cacheWriteTokens += written;
  to.outputTokens += output;
  to.tokens += uncached + read + written + output;
  to.costUsd = usd(to.costUsd + count(row.cost_usd));
}

export function projectAiSpend(projectId: string, rows: readonly AiSpendRow[], countedSince: string | null = null): ProjectAiSpend {
  const project = none();
  const boms = new Map<string, AiSpend>();
  for (const row of rows) {
    add(project, row);
    if (row.bom_id === null) continue;
    let bom = boms.get(row.bom_id);
    if (!bom) { bom = none(); boms.set(row.bom_id, bom); }
    add(bom, row);
  }
  return {
    projectId,
    countedSince: countedSince !== null && Number.isFinite(Date.parse(countedSince)) ? new Date(countedSince).toISOString() : null,
    project,
    boms: [...boms].map(([bomId, spend]) => ({ bomId, ...spend })).sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens || a.bomId.localeCompare(b.bomId)),
  };
}

/** Recorded calls as the app shows them, in the order given. */
export function aiCalls(rows: readonly AiCallRow[]): AiCall[] {
  return rows.map((row) => {
    const uncached = count(row.uncached_input_tokens), read = count(row.cache_read_tokens), written = count(row.cache_write_tokens), output = count(row.output_tokens);
    return {
      id: row.id, calledAt: new Date(row.called_at).toISOString(), feature: row.feature ?? 'other', useCase: row.use_case, model: row.model,
      tokens: uncached + read + written + output,
      uncachedInputTokens: uncached, cacheReadTokens: read, cacheWriteTokens: written, outputTokens: output, costUsd: usd(count(row.cost_usd)),
    };
  });
}

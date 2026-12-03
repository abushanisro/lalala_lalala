import { apiClient } from "@/lib/api/client";

/** What AI usage is shown by ("other" is usage recorded before features were named). */
export type AiFeature = "copilot" | "drawing_reading" | "vave" | "other";

/** `tokens` is input plus output; input includes what was written to and read from the prompt cache. */
export interface AiUsageTotals {
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
}

/** GET /ai-usage-totals: the AI tokens the organization has spent, from the usage each model response reported. Days are UTC days. */
export interface AiUsage {
  /** The UTC day the daily figures are for, and the moment it ends and the allowances start again. */
  day: string;
  resetsAt: string;
  /** Today, every member together, against the organization's daily allowance. */
  organization: AiUsageTotals & { dailyLimit: number };
  /** Today, the signed-in user here; `tokensEverywhere` (every organization they work in) is what their own allowance counts. */
  user: AiUsageTotals & { tokensEverywhere: number; dailyLimit: number };
  /** Today's organization usage by feature: every feature, in a fixed order. */
  features: (AiUsageTotals & { feature: AiFeature })[];
  /** The organization's usage on each of the last 30 UTC days, the oldest first and today last. */
  history: { date: string; tokens: number; calls: number }[];
}

export interface AiAccountModel { model: string; tokens: number; requests: number; spendUsd: number }
/**
 * GET /ai-account-totals (every signed-in person): the Anthropic account's own figures, as the Claude Console shows them, from
 * Anthropic's usage and cost reports. They cover everything the account's keys spent, every customer together, and run behind by
 * half an hour to a few hours: `asOf` is the moment the data is complete up to. `configured: false`: the server has no Admin API key.
 */
export type AiAccount = { configured: false } | {
  configured: true;
  asOf: string | null;
  /**
   * The calendar month so far (UTC); `limitUsd` is the account's monthly spend limit, null when none is known. `budgetUsd` is where
   * the app stops calling the model until the month ends, a little before that limit; null when there is no budget.
   */
  month: { startsAt: string; resetsAt: string; spendUsd: number; limitUsd: number | null; budgetUsd: number | null };
  /** The last seven days. Input tokens are in three parts: not cached, read from the cache, written to it. */
  week: {
    startsAt: string; tokens: number; uncachedInputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number;
    requests: number; spendUsd: number; models: AiAccountModel[];
  };
};

/**
 * What was spent on AI: the model calls, their tokens and their price in US dollars. `tokens` is every token of every kind; the kinds
 * are given apart because they are priced apart (input read from the prompt cache costs a twentieth of new input, output five times as much).
 */
export interface AiSpend {
  calls: number;
  tokens: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
}

/**
 * GET /ai-usage-projects/:id: what a project has cost in AI, in all and for each BOM AI was spent on (a BOM that is not listed has
 * cost nothing). Counted: the New page's chat that made the BOM, Copilot and the chat beside a part. Working out a cost is not AI.
 */
export interface ProjectAiSpend {
  projectId: string;
  /** The moment calls began to be kept one by one: AI spent on a project before it is not in these figures. Null: none kept yet. */
  countedSince: string | null;
  project: AiSpend;
  boms: (AiSpend & { bomId: string })[];
}

/**
 * GET /ai-usage-calls: one model call the signed-in person made, as it was recorded when it finished: what it was for, its model, its
 * tokens of each kind and its price. A prompt in a chat is often several calls (naming the chat, reading the drawing, the answer).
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

export const aiUsageApi = {
  get: () => apiClient.get<AiUsage>("/ai-usage-totals"),
  /** The signed-in person's own latest calls in this organization, the newest first. */
  calls: (limit: number) => apiClient.get<AiCall[]>(`/ai-usage-calls?limit=${limit}`, { retry: false }),
  account: () => apiClient.get<AiAccount>("/ai-account-totals", { retry: false }),
  project: (projectId: string) => apiClient.get<ProjectAiSpend>(`/ai-usage-projects/${projectId}`, { retry: false }),
  /** PUT /ai-usage-chats/:id: the New page's chat has made this BOM, so the chat's AI calls so far were spent on it. */
  linkChat: (chatId: string, bomId: string) => apiClient.put<{ linkedCalls: number }>(`/ai-usage-chats/${chatId}`, { bomId }, { retry: false }),
};

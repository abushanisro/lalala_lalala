// The AI usage figures as the app words them. Pure: only types come from the API module.
import type { AiCall, AiFeature, AiSpend, AiUsage } from "@/lib/api/ai-usage";

export const AI_FEATURE_LABEL: Record<AiFeature, string> = {
  copilot: "Manufacturing Copilot",
  drawing_reading: "Drawing reading and Ask",
  vave: "VAVE and benchmark analysis",
  other: "Other",
};

/** A token count in full: 1234567 -> "1,234,567". */
export function tokenCount(tokens: number): string {
  return Math.round(tokens).toLocaleString("en-US");
}

/** A token count for a tight space: 950 -> "950", 6104 -> "6.1K", 20000000 -> "20M". Never rounded up into the next unit's "1,000K". */
export function tokenShort(tokens: number): string {
  const n = Math.round(tokens);
  for (const [size, unit] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]] as const) {
    if (n >= size) {
      const scaled = n / size;
      const text = scaled >= 100 ? Math.floor(scaled).toString() : (Math.floor(scaled * 10) / 10).toString();
      return `${text}${unit}`;
    }
  }
  return n.toString();
}

/** How much of an allowance is used, 0 to 100. An allowance of nothing (or less) counts as used up once anything is spent. */
export function shareUsed(used: number, limit: number): number {
  if (!(limit > 0)) return used > 0 ? 100 : 0;
  return Math.min(100, Math.max(0, (used / limit) * 100));
}

/** A share in words: "0%" for nothing, "<0.1%" for a trace, one decimal under 10%, whole numbers above. */
export function shareLabel(share: number): string {
  if (share <= 0) return "0%";
  if (share < 0.1) return "<0.1%";
  return share < 10 ? `${share.toFixed(1)}%` : `${Math.round(share)}%`;
}

export type UsageLevel = "ok" | "high" | "critical";

/** When the bar turns amber and red: the same thresholds for every allowance. */
export function usageLevel(share: number): UsageLevel {
  return share > 85 ? "critical" : share > 65 ? "high" : "ok";
}

/** How long until the daily allowances start again: "in 14 h 30 min", "in 12 min", "now". */
export function resetsIn(resetsAt: string, now: Date): string {
  const minutes = Math.ceil((Date.parse(resetsAt) - now.getTime()) / 60_000);
  if (!(minutes > 0)) return "now";
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h === 0 ? `in ${m} min` : m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
}

/** The features to show: the three named ones always, "Other" only when it holds any usage. Each with its share of today's tokens. */
export function featureRows(usage: AiUsage): { feature: AiFeature; label: string; tokens: number; calls: number; share: number }[] {
  return usage.features
    .filter((f) => f.feature !== "other" || f.tokens > 0 || f.calls > 0)
    .map((f) => ({ feature: f.feature, label: AI_FEATURE_LABEL[f.feature], tokens: f.tokens, calls: f.calls, share: shareUsed(f.tokens, usage.organization.tokens) }));
}

/** The organization's tokens and AI calls over the days in `history` (the last 30). */
export function historyTotals(usage: AiUsage): { tokens: number; calls: number } {
  return usage.history.reduce((sum, d) => ({ tokens: sum.tokens + d.tokens, calls: sum.calls + d.calls }), { tokens: 0, calls: 0 });
}

// ── The Anthropic account's own figures (GET /ai-account-totals), worded as the Claude Console words them ─────────────────────────

/** Dollars as the Console writes them: 3.5125 -> "$3.51", 1056.39 -> "$1,056.39". An amount under a cent that is not nothing is "<$0.01". */
export function usd(amount: number): string {
  if (amount > 0 && amount < 0.005) return "<$0.01";
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A limit as the Console writes it: whole dollars without cents ("$20"), otherwise with them ("$12.50"). */
export function usdLimit(amount: number): string {
  return Number.isInteger(amount) ? `$${amount.toLocaleString("en-US")}` : usd(amount);
}

/** A share as the Console counts it: whole percent, never rounded up (17.55 -> "17%"); a trace is "<1%". */
export function wholePercent(share: number): string {
  if (share <= 0) return "0%";
  return share < 1 ? "<1%" : `${Math.floor(share)}%`;
}

/** The day a monthly limit starts again, as the Console says it: "Dec 1". The month is Anthropic's, in UTC. */
export function resetDay(resetsAt: string): string {
  return new Date(resetsAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** The share of input tokens that were read from the prompt cache, 0 to 100. Null when there was no input at all. */
export function cacheReadShare(week: { uncachedInputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): number | null {
  const input = week.uncachedInputTokens + week.cacheReadTokens + week.cacheWriteTokens;
  return input > 0 ? (week.cacheReadTokens / input) * 100 : null;
}

/** A model as people name it: "claude-opus-5-5" -> "Claude Opus 5.5", with or without a date at its end. Any other name is left as it is. */
export function modelName(model: string): string {
  const parts = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model);
  if (!parts) return model;
  const [, family = "", major = "", minor] = parts;
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}

/** How far Anthropic's data is complete, in UTC as its reports are: "08:00 UTC today", "22:00 UTC, Nov 27". Null: it did not say. */
export function completeTo(asOf: string | null, now: Date): string | null {
  if (!asOf) return null;
  const at = new Date(asOf);
  if (Number.isNaN(at.getTime())) return null;
  const time = `${at.toISOString().slice(11, 16)} UTC`;
  return at.toISOString().slice(0, 10) === now.toISOString().slice(0, 10) ? `${time} today` : `${time}, ${at.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
}

/** What was spent on AI, for a line of a page: its price first, then its tokens ("$0.75 · 317K tokens"). Nothing spent: "none". */
export function spendWords(spend: Pick<AiSpend, "calls" | "tokens" | "costUsd"> | null | undefined): string {
  if (!spend || spend.calls === 0) return "none";
  return `${usd(spend.costUsd)} · ${tokenShort(spend.tokens)} tokens`;
}

/**
 * The same in full, for the hover text: every kind of token apart, because they are priced apart (what was read from the prompt
 * cache is most of the tokens and almost none of the price).
 */
export function spendDetail(what: string, spend: AiSpend | null | undefined): string {
  if (!spend || spend.calls === 0) return `${what}: no AI call.`;
  const kinds = [
    `${tokenCount(spend.uncachedInputTokens)} new input`,
    `${tokenCount(spend.cacheReadTokens)} read from the cache`,
    `${tokenCount(spend.cacheWriteTokens)} written to the cache`,
    `${tokenCount(spend.outputTokens)} output`,
  ].join(", ");
  const price = spend.costUsd > 0 && spend.costUsd < 0.01 ? `$${spend.costUsd.toFixed(4)}` : usd(spend.costUsd);
  return `${what}: ${tokenCount(spend.calls)} AI ${spend.calls === 1 ? "call" : "calls"}, ${tokenCount(spend.tokens)} tokens (${kinds}), ${price}.`;
}

/**
 * Whether something made at `madeAt` is older than the count of AI calls, which began at `countedSince`: AI may have been spent
 * on it that the figures do not hold. Nothing counted yet (null) is older than nothing.
 */
export function madeBeforeCount(madeAt: string, countedSince: string | null): boolean {
  if (countedSince === null) return false;
  const made = Date.parse(madeAt), counted = Date.parse(countedSince);
  return Number.isFinite(made) && Number.isFinite(counted) && made < counted;
}

/** Where the app stops calling the model this month, said beside the month's spend: "AI pauses at $18". Null with no budget. */
export function budgetNote(budgetUsd: number | null): string | null {
  return budgetUsd !== null && budgetUsd > 0 ? `AI pauses at ${usdLimit(budgetUsd)}` : null;
}

// ── One model call (GET /ai-usage-calls) ─────────────────────────────────────────────────────────────────────────────────────────

/** What the app's uses of AI are for, in words. A use that is not listed is said by its own name. */
const USE_CASE_WORDS: Record<string, string> = {
  copilot_studio: "Chat beside a part", drawing_extraction: "Reading a drawing", drawing_plan: "Planning in the chat", drawing_title: "Naming the chat",
  drawing_pick: "Suggesting options", drawing_question: "Answering a question", drawing_brief: "Reading the prompt", drawing_processes: "Reasoning the processes",
};

/** What a call was for: "Reading a drawing"; a use with no wording of its own by its name ("vave_ideation" is "Vave ideation"). */
export function callWhat(call: Pick<AiCall, "useCase" | "feature">): string {
  const name = call.useCase ?? call.feature;
  const said = name.replace(/_/g, " ").trim();
  return USE_CASE_WORDS[name] ?? (said === "" ? "AI call" : `${said.charAt(0).toUpperCase()}${said.slice(1)}`);
}

/** A call's price: one call is often a fraction of a cent, so it is given to a hundredth of a cent ("$0.0045"); a dollar or more as usual. */
export function callUsd(amount: number): string {
  if (!(amount > 0)) return "$0";
  return amount < 1 ? `$${amount.toFixed(4)}` : usd(amount);
}

/** A call's tokens of every kind, for the hover text: they are priced apart, and what is read from the cache is most of them. */
export function callDetail(call: Pick<AiCall, "uncachedInputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "outputTokens">): string {
  return [
    `${tokenCount(call.uncachedInputTokens)} new input`, `${tokenCount(call.cacheReadTokens)} read from the cache`,
    `${tokenCount(call.cacheWriteTokens)} written to the cache`, `${tokenCount(call.outputTokens)} output`,
  ].join(" · ");
}

/** When a call finished, in the person's own time: "12:58:07" today, "Dec 2, 22:39" on another day. */
export function callTime(calledAt: string, now: Date): string {
  const at = new Date(calledAt);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString("en-GB", { hour12: false });
  return at.toDateString() === now.toDateString() ? time : `${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time.slice(0, 5)}`;
}

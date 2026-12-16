import { ForbiddenException, HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';

import { aiServiceRefusal } from './ai-service-errors';
import { AiAccountService } from './ai-account.service';
import { monthSpentUsd, reportedSince, type ReportedMonth } from './ai-month-budget';
import { aiCallCostUsd, aiCallUsage, aiModelPriced } from './ai-pricing';
import { DatabaseService } from '../database/database.service';

/**
 * Every feature that calls the model, and the most output one call of it may produce. max_tokens is fixed here per use, never taken
 * from a request: adaptive thinking spends from the same budget, so each value is the expected answer plus room to think.
 */
export const AI_MAX_TOKENS = {
  /** One step of the copilot's tool loop (low effort; a short answer or a few tool calls). */
  copilot: 4_096,
  /** One step of the copilot's tool loop in Deep dive or Plan mode: every cost line of a part, or a numbered plan, written out in full. */
  copilot_detailed: 8_192,
  /** One model call of the chat beside a part (modules/cost-studio): a few sentences, or a tool call with its inputs. Metered with the chat assistant. */
  copilot_studio: 6_000,
  /** One drawing's reading: a JSON object of a part's form, holes and notes, with room to think (the reader's thinking is always on). */
  drawing_extraction: 16_000,
  /**
   * A drawing read sheet by sheet and then joined (drawing-sheet-reading.ts): each call is one sheet's callouts, or the one reading of
   * the whole drawing reconciled from up to thirty sheet readings, which needs the room to think that through.
   */
  drawing_sheets: 32_000,
  /** One answer to a question on the intake page ("Ask"): a few paragraphs, a report, or the processes of every attached part, with room to think. */
  drawing_question: 10_000,
  /** One pick from a list on the intake page (a likely material, or the answer a person's words mean): up to three names and a sentence each. */
  drawing_pick: 2_048,
  /** The processes the parts of one upload could be made by, suggested on the intake page: up to four with a reason each for every part, with room to think. */
  drawing_processes: 12_000,
  /** The two-word name of a chat on the intake page. */
  drawing_title: 512,
  /** One model call of the intake planner (Plan mode): lookups, a question with its reasoned answers, or the written plan, with room to think. */
  drawing_plan: 12_000,
  /** What the person's own words state that a cost needs (a quantity, a place, a size): a handful of values. */
  drawing_brief: 1_024,
  /** Benchmark VAVE insights: one JSON object with a handful of short lists. */
  vave_bom_analysis: 6_000,
  /** Affinity groups, focus areas and a QFD matrix for the top 30 parts. */
  vave_cost_analysis: 6_000,
  /** Twelve VAVE ideas of a few sentences each. */
  vave_ideation: 8_000,
  /** One part's should-cost: six numbers and a note. */
  vave_should_cost: 2_000,
} as const;

export type AiUseCase = keyof typeof AI_MAX_TOKENS;

/** What the app shows AI usage by: each use above belongs to one feature ('other' is usage recorded before features were named). */
export const AI_FEATURES = ['copilot', 'drawing_reading', 'vave', 'other'] as const;
export type AiFeature = (typeof AI_FEATURES)[number];

/** The feature a use's tokens are counted under (migration 1166). By the use's name, so a new use of a feature needs no entry here. */
export function aiFeatureOf(useCase: string): AiFeature {
  if (useCase.startsWith('copilot')) return 'copilot';
  if (useCase.startsWith('vave')) return 'vave';
  if (useCase.startsWith('drawing')) return 'drawing_reading';
  return 'other';
}

/** Who pays for a call: the signed-in user, in the organization the request acts for (OrganizationContextGuard). */
export interface AiCaller {
  userId: string;
  organizationId: string;
  /** The user's database token: usage is read and written through the user's own client (migration 949 functions). */
  accessToken: string;
  /** What the request says it is spent on (the New page names its chat, and the BOM the chat has made): see AiSubject. */
  spentOn?: AiSubject;
}

/**
 * What a call is spent on, so a project and a BOM can be shown what they have cost in AI. Each id is optional: a part is enough (its
 * BOM and project are looked up), and a chat of the New page spends before its project exists (`chatId`; migration 1175 gives the
 * chat's calls the BOM it makes). An id that is not the organization's, or is no id at all, is left out: the call is recorded either way.
 */
export interface AiSubject { projectId?: string | null; bomId?: string | null; bomItemId?: string | null; chatId?: string | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOrNull = (value: string | null | undefined): string | null => (typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null);

export interface AiLimits {
  disabled: boolean;
  /** Whether a file (a drawing, a picture) may be sent to the AI service at all (AI_SEND_FILES). */
  sendFiles: boolean;
  userDailyTokens: number;
  orgDailyTokens: number;
  globalDailyTokens: number;
  maxConcurrentPerUser: number;
}

export function aiLimitsFrom(config: ConfigService): AiLimits {
  // Defaults and documentation live in config/env.validation.ts; ConfigService returns the validated values.
  return {
    disabled: config.get<string>('AI_DISABLED') === 'true',
    sendFiles: config.get<string>('AI_SEND_FILES') !== 'false',
    userDailyTokens: Number(config.get('AI_USER_DAILY_TOKENS')),
    orgDailyTokens: Number(config.get('AI_ORG_DAILY_TOKENS')),
    globalDailyTokens: Number(config.get('AI_GLOBAL_DAILY_TOKENS')),
    maxConcurrentPerUser: Number(config.get('AI_MAX_CONCURRENT_PER_USER')),
  };
}

export type AiBudgetScope = 'user' | 'organization' | 'global' | 'month' | 'concurrency';

const RESETS = 'It resets at 00:00 UTC.';
const BUDGET_MESSAGES: Record<AiBudgetScope, string> = {
  user: `You have used your daily AI allowance. ${RESETS}`,
  organization: `Your organization has used its daily AI allowance. ${RESETS}`,
  global: `The platform's daily AI allowance is used up. ${RESETS}`,
  month: "This month's AI budget is used up. It starts again on the 1st of next month at 00:00 UTC.",
  concurrency: 'You already have the maximum number of AI requests running. Wait for one to finish and try again.',
};

/** The daily allowances share a code; the month's budget has its own, because it comes back on another day and for another reason. */
const BUDGET_CODES: Record<AiBudgetScope, string> = {
  user: 'AI_BUDGET_EXHAUSTED', organization: 'AI_BUDGET_EXHAUSTED', global: 'AI_BUDGET_EXHAUSTED',
  month: 'AI_MONTH_BUDGET_EXHAUSTED', concurrency: 'AI_TOO_MANY_REQUESTS',
};

/** 429 with a message the UI shows as is, and a code it can branch on. */
export class AiBudgetExceededException extends HttpException {
  constructor(readonly scope: AiBudgetScope) {
    super(
      { message: BUDGET_MESSAGES[scope], code: BUDGET_CODES[scope], scope },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

type CreateParams = Omit<Anthropic.MessageCreateParamsNonStreaming, 'max_tokens' | 'stream'>;
type StreamParams = Omit<Anthropic.MessageStreamParams, 'max_tokens' | 'stream'>;

/** What a person is told when a file would have gone to the AI service on a server that does not send files. */
export const AI_FILES_NOT_SENT = 'This server does not send drawings or pictures to the AI service: its operator has not authorized it.';

/** A content block as far as this check reads it: its kind, and what a tool's result holds. */
interface AnyBlock { type: string; content?: unknown }

/**
 * A message's content as plain blocks. Each kind of message (user, assistant, system) types its content as its own list, so the
 * lists are read here as one list of the little every block has in common: a method called on the union of them is resolved by the
 * compiler from whichever list it meets first, which is not the same from one build to the next.
 */
function blocksOf(content: Anthropic.MessageParam['content']): readonly AnyBlock[] {
  return typeof content === 'string' ? [] : content;
}

/** Whether any message carries a file: a picture or a document, at the top of a turn or inside a tool's result. */
export function carriesFile(messages: readonly Anthropic.MessageParam[]): boolean {
  const isFile = (block: AnyBlock): boolean => block.type === 'image' || block.type === 'document';
  const inToolResult = (block: AnyBlock): boolean => block.type === 'tool_result' && Array.isArray(block.content) && (block.content as readonly AnyBlock[]).some(isFile);
  return messages.some((message) => blocksOf(message.content).some((block) => isFile(block) || inToolResult(block)));
}

/** One row of ai_budget_state(): today's tokens, and the deployment's dollars this month (all of them, and since a moment). */
interface BudgetState {
  user_tokens: number | string;
  organization_tokens: number | string;
  global_tokens: number | string;
  month_cost_usd: number | string;
  cost_since_usd: number | string | null;
}

/**
 * The single choke point for the Anthropic API. It holds the only API key the backend uses, so a feature cannot call the model
 * without going through it, and it enforces decision D6:
 *   - AI_DISABLED kill switch (503);
 *   - AI_SEND_FILES=false: no call that carries a file (a drawing as a PDF, a picture) is sent, whatever feature makes it (403).
 *     The files are a customer's drawings: they leave the server only where its operator has said they may;
 *   - daily token budgets per user, per organization and for the deployment, counted in Postgres from each response's usage, so
 *     every backend instance shares them (429);
 *   - a monthly budget in US dollars for the deployment, under the Anthropic account's own monthly limit (429; ai-month-budget.ts):
 *     each call is priced as it is recorded (ai-pricing.ts), and Anthropic's cost report adds what the account's other keys spent;
 *   - AI_MAX_CONCURRENT_PER_USER requests running at once per user (429). Held in this process: a crashed request frees its slot
 *     with the process, and the backend runs as one instance (docker-compose.prod.yml);
 *   - max_tokens per use (AI_MAX_TOKENS).
 * The budget is checked before every model call and the call's real usage recorded after it, with its price and what it was spent
 * on (a project, a BOM, a part, a chat). A call that starts under the limit can finish over it, by at most one call per running
 * request; the next call is refused.
 */
@Injectable()
export class AiBudgetService {
  private readonly logger = new Logger(AiBudgetService.name);
  private readonly limits: AiLimits;
  private readonly client: Anthropic | null;
  private readonly running = new Map<string, number>();
  private globalWarnedFor: string | null = null;
  private monthWarnedFor: string | null = null;
  private readonly unpricedWarned = new Set<string>();

  constructor(config: ConfigService, private readonly database: DatabaseService, private readonly account: AiAccountService) {
    this.limits = aiLimitsFrom(config);
    const apiKey = config.get<string>('ANTHROPIC_API_KEY');
    // The SDK retries 429/5xx/connection errors itself (honouring retry-after).
    this.client = apiKey ? new Anthropic({ apiKey, timeout: 60_000, maxRetries: 2 }) : null;
    if (this.limits.disabled) this.logger.warn('AI_DISABLED=true: every AI call is refused');
    if (!this.limits.sendFiles) this.logger.log('AI_SEND_FILES=false: no drawing or picture is sent to the AI service');
  }

  /**
   * Whether a file may be sent to the AI service on this server. A feature asks before it attaches one, so it can go on with what it
   * has in text and say what was not shown; a call that carries a file anyway is refused (assertFilesMaySend).
   */
  filesMaySend(): boolean {
    return this.limits.sendFiles;
  }

  /** @internal AiSession: refuses a call that carries a file when this server does not send files to the AI service. */
  assertFilesMaySend(messages: readonly Anthropic.MessageParam[]): void {
    if (this.limits.sendFiles || !carriesFile(messages)) return;
    throw new ForbiddenException({ message: AI_FILES_NOT_SENT, code: 'AI_FILES_NOT_AUTHORIZED' });
  }

  /**
   * Starts one AI request for `caller`: refuses when AI is off or unconfigured (503), when the user already has the maximum number
   * of requests running, or when a daily allowance or the month's budget is spent (429). `subject` is what the request's calls are
   * spent on. The session must be closed (finally) to free its slot.
   */
  async open(caller: AiCaller, useCase: AiUseCase, subject: AiSubject = {}): Promise<AiSession> {
    if (this.limits.disabled) {
      throw new ServiceUnavailableException({ message: 'AI features are switched off by the operator.', code: 'AI_DISABLED' });
    }
    if (!this.client) {
      throw new ServiceUnavailableException({ message: 'AI is not configured on this server.', code: 'AI_NOT_CONFIGURED' });
    }
    // Taken before the first await, so two requests arriving together cannot both pass the check.
    const running = this.running.get(caller.userId) ?? 0;
    if (running >= this.limits.maxConcurrentPerUser) throw new AiBudgetExceededException('concurrency');
    this.running.set(caller.userId, running + 1);
    try {
      await this.assertWithinBudget(caller);
    } catch (error) {
      this.release(caller.userId);
      throw error;
    }
    return new AiSession(this, this.client, caller, useCase, { ...caller.spentOn, ...subject });
  }

  /** The tokens one user and one organization may spend per UTC day, as this server is configured. */
  dailyLimits(): { userTokens: number; organizationTokens: number } {
    return { userTokens: this.limits.userDailyTokens, organizationTokens: this.limits.orgDailyTokens };
  }

  /** @internal AiSession */
  release(userId: string): void {
    const running = (this.running.get(userId) ?? 1) - 1;
    if (running > 0) this.running.set(userId, running);
    else this.running.delete(userId);
  }

  /** @internal AiSession: refuses with 429 when any of today's totals, or the month's spend, has reached its limit. */
  async assertWithinBudget(caller: AiCaller, now: Date = new Date()): Promise<void> {
    // Anthropic's own figure for the month, as last read (never waited for): it also counts what the account's other keys spent.
    const read = this.account.latest(now);
    const reported: ReportedMonth | null = read ? { startsAt: read.month.startsAt, spendUsd: read.month.spendUsd, asOf: read.asOf } : null;
    const { data, error } = await this.database
      .getUserClient(caller.accessToken)
      .rpc('ai_budget_state', { p_organization_id: caller.organizationId, p_since: reportedSince(reported, now) });
    if (error) {
      if (error.code === '42501') throw new ForbiddenException('You are not a member of this organization.');
      this.logger.error(`AI usage read failed user=${caller.userId}: ${error.message}`);
      throw new ServiceUnavailableException({ message: 'AI usage could not be checked. Try again shortly.', code: 'AI_USAGE_UNAVAILABLE' });
    }
    const row = (Array.isArray(data) ? data[0] : data) as BudgetState | undefined;
    const used = {
      user: Number(row?.user_tokens ?? 0),
      organization: Number(row?.organization_tokens ?? 0),
      global: Number(row?.global_tokens ?? 0),
    };
    this.warnNearGlobalCeiling(used.global);
    if (used.global >= this.limits.globalDailyTokens) throw new AiBudgetExceededException('global');
    const budget = this.account.monthBudgetUsd();
    if (budget !== null) {
      const spent = monthSpentUsd({
        now, reported, ownMonthUsd: Number(row?.month_cost_usd ?? 0),
        ownSinceReportUsd: row?.cost_since_usd === null || row?.cost_since_usd === undefined ? null : Number(row.cost_since_usd),
      });
      this.warnNearMonthBudget(spent, budget, now);
      if (spent >= budget) throw new AiBudgetExceededException('month');
    }
    if (used.organization >= this.limits.orgDailyTokens) throw new AiBudgetExceededException('organization');
    if (used.user >= this.limits.userDailyTokens) throw new AiBudgetExceededException('user');
  }

  /**
   * @internal AiSession: records one response: its tokens on today's counters, under the feature the use belongs to, and the call
   * itself with its price and what it was spent on (migration 1175). A failure fails the request: an unrecorded call would be spend
   * the budget never sees.
   */
  async record(caller: AiCaller, useCase: AiUseCase, model: string, usage: Anthropic.Usage, subject: AiSubject = {}): Promise<void> {
    const used = aiCallUsage(usage);
    const costUsd = aiCallCostUsd(model, used);
    if (!aiModelPriced(model) && !this.unpricedWarned.has(model)) {
      this.unpricedWarned.add(model);
      this.logger.warn(`AI model ${model} has no listed price (common/ai/ai-pricing.ts): its calls are priced at the dearest listed prices until it is added`);
    }
    const input = used.uncachedInputTokens + used.cacheReadTokens + used.cacheWrite5mTokens + used.cacheWrite1hTokens;
    const output = used.outputTokens;
    const { error } = await this.database.getUserClient(caller.accessToken).rpc('ai_usage_record', {
      p_organization_id: caller.organizationId,
      p_feature: aiFeatureOf(useCase),
      p_use_case: useCase,
      p_model: model,
      p_uncached_input_tokens: used.uncachedInputTokens,
      p_cache_read_tokens: used.cacheReadTokens,
      p_cache_write_tokens: used.cacheWrite5mTokens + used.cacheWrite1hTokens,
      p_output_tokens: output,
      p_web_searches: used.webSearches,
      p_cost_usd: costUsd,
      p_project_id: idOrNull(subject.projectId),
      p_bom_id: idOrNull(subject.bomId),
      p_bom_item_id: idOrNull(subject.bomItemId),
      p_chat_id: idOrNull(subject.chatId),
    });
    this.logger.log(`ai usage user=${caller.userId} org=${caller.organizationId} use=${useCase} model=${model} in=${input} out=${output} usd=${costUsd}`);
    if (error) {
      this.logger.error(`AI usage write failed user=${caller.userId} use=${useCase} in=${input} out=${output}: ${error.message}`);
      throw new ServiceUnavailableException({ message: 'AI usage could not be recorded. Try again shortly.', code: 'AI_USAGE_UNAVAILABLE' });
    }
  }

  private warnNearGlobalCeiling(globalTokens: number): void {
    const day = new Date().toISOString().slice(0, 10);
    if (globalTokens < this.limits.globalDailyTokens * 0.8 || this.globalWarnedFor === day) return;
    this.globalWarnedFor = day;
    this.logger.warn(`AI spend at ${globalTokens} of ${this.limits.globalDailyTokens} tokens today (AI_GLOBAL_DAILY_TOKENS): 80% reached`);
  }

  private warnNearMonthBudget(spentUsd: number, budgetUsd: number, now: Date): void {
    const month = now.toISOString().slice(0, 7);
    if (spentUsd < budgetUsd * 0.8 || this.monthWarnedFor === month) return;
    this.monthWarnedFor = month;
    this.logger.warn(`AI spend at $${spentUsd.toFixed(2)} of this month's $${budgetUsd.toFixed(2)} budget: 80% reached`);
  }
}

/** Characters of generated text per token, taken low so the estimate errs on the side of counting more. */
const CHARS_PER_TOKEN = 3;

/**
 * Usage of a stream that ended without its final message. The running snapshot carries the input tokens but only a token or so of
 * output (the real count arrives in the closing event), so a client that closes the connection early would leave the output it had
 * generated uncounted. The output is taken as the larger of the snapshot and an estimate from the text streamed, never above max_tokens.
 */
export function withEstimatedOutput(partial: Anthropic.Usage, streamedChars: number, maxTokens: number): Anthropic.Usage {
  const estimate = Math.min(maxTokens, Math.ceil(streamedChars / CHARS_PER_TOKEN));
  return { ...partial, output_tokens: Math.max(partial.output_tokens ?? 0, estimate) };
}

/** One AI request (one HTTP request of a feature), possibly several model calls. Each call is checked before and recorded after. */
export class AiSession {
  private closed = false;
  /** open() has just checked the budget, so the first call does not read it again. */
  private budgetChecked = true;

  constructor(
    private readonly budget: AiBudgetService,
    private readonly client: Anthropic,
    readonly caller: AiCaller,
    readonly useCase: AiUseCase,
    /** What every call of this request is spent on. */
    readonly subject: AiSubject = {},
  ) {}

  get maxTokens(): number {
    return AI_MAX_TOKENS[this.useCase];
  }

  async create(params: CreateParams, options?: Anthropic.RequestOptions): Promise<Anthropic.Message> {
    this.budget.assertFilesMaySend(params.messages);
    await this.beforeCall();
    const message = await this.client.messages.create({ ...params, max_tokens: this.maxTokens }, options).catch((error: unknown) => {
      throw aiServiceRefusal(error) ?? error;
    });
    await this.budget.record(this.caller, this.useCase, params.model, message.usage, this.subject);
    return message;
  }

  /**
   * Streams one call, handing each text delta to onText and, when the call asks for its thinking to be shown (`thinking.display`
   * 'summarized'), each delta of that summary to onThinking. Usage is recorded even when the stream fails or is aborted midway.
   */
  async stream(
    params: StreamParams, onText: (delta: string) => void, options?: Anthropic.RequestOptions, onThinking?: (delta: string) => void,
  ): Promise<Anthropic.Message> {
    this.budget.assertFilesMaySend(params.messages);
    await this.beforeCall();
    const stream = this.client.messages.stream({ ...params, max_tokens: this.maxTokens }, options);
    let streamedChars = 0;
    stream.on('text', (delta) => { streamedChars += delta.length; onText(delta); });
    stream.on('thinking', (delta) => { streamedChars += delta.length; onThinking?.(delta); });
    let message: Anthropic.Message;
    try {
      message = await stream.finalMessage();
    } catch (error) {
      const partial = stream.currentMessage?.usage;
      if (partial) {
        const usage = withEstimatedOutput(partial, streamedChars, this.maxTokens);
        await this.budget.record(this.caller, this.useCase, params.model, usage, this.subject).catch(() => undefined); // already logged; the call's own error wins
      }
      throw aiServiceRefusal(error) ?? error;
    }
    await this.budget.record(this.caller, this.useCase, params.model, message.usage, this.subject);
    return message;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.budget.release(this.caller.userId);
  }

  private async beforeCall(): Promise<void> {
    if (this.closed) throw new Error('AI session already closed');
    if (this.budgetChecked) {
      this.budgetChecked = false;
      return;
    }
    await this.budget.assertWithinBudget(this.caller);
  }
}

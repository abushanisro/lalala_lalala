import { Injectable, Logger, BadRequestException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { ProductAnalyticsService } from '../../common/analytics/product-analytics.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { BomItemCostingService } from '../bom-items/bom-item-costing.service';
import { BlankModelService } from '../bom-items/services/blank-model.service';
import { TimeActualsService } from '../bom-items/services/time-actuals.service';
import { InspectionPlanService } from '../inspection-plan/inspection-plan.service';
import { CopilotMemoryService, type MemoryProposal } from './copilot-memory.service';
import type { BOMItemResponseDto } from '../bom-items/dto/bom-item-response.dto';
import { COPILOT_MODE_INSTRUCTIONS, COPILOT_SYSTEM_PROMPT } from './copilot.prompt';
import { CostAggregationService } from '../costing/cost-aggregation.service';
import {
  CopilotToolRunner,
  ResultCache,
  copilotTools,
  type ToolContext,
} from './copilot.tools';
import { asksToChangeMemory, latestUserText } from './copilot-intent';
import { COPILOT_MAX_USER_CHARS, type CopilotChatDto } from './dto/chat.dto';
import { aiProviderError, refusedByAiService } from '../../common/ai/ai-service-errors';
import {
  AiBudgetExceededException,
  AiBudgetService,
  type AiCaller,
  type AiSession,
} from '../../common/ai/ai-budget.service';
import { copilotPartCard } from './copilot-context';
import { QuoteRatesService } from '../../common/quote-rates/quote-rates.service';

const DEFAULT_MODEL = 'claude-sonnet-5-5';
const MAX_TOOL_ITERATIONS = 5;
export const MAX_TOOL_CALLS_PER_TURN = 4;
const REQUEST_TIMEOUT_MS = 90_000;

export type CopilotEvent =
  | { type: 'text'; delta: string }
  | ({ type: 'memory_proposal' } & MemoryProposal)
  | { type: 'usage'; usage: CopilotUsage }
  | { type: 'done'; usage: CopilotUsage }
  | { type: 'error'; code: CopilotErrorCode };

export type CopilotErrorCode =
  | 'rate_limited'
  | 'budget_exhausted'
  | 'upstream_unavailable'
  | 'refused'
  | 'tool_limit'
  | 'cut_short'
  | 'internal';

export interface CopilotUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  iterations: number;
}

export interface PreparedChat {
  item: BOMItemResponseDto;
  preferences: string[];
  session: AiSession;
}

@Injectable()
export class CopilotService {
  private readonly logger = new Logger(CopilotService.name);
  private readonly results = new ResultCache();
  private readonly model: string;

  constructor(
    config: ConfigService,
    private readonly bomItems: BOMItemsService,
    private readonly costing: BomItemCostingService,
    private readonly memory: CopilotMemoryService,
    private readonly costAggregation: CostAggregationService,
    private readonly ai: AiBudgetService,
    private readonly quoteRates: QuoteRatesService,
    private readonly blankModels: BlankModelService,
    private readonly timeActuals: TimeActualsService,
    private readonly inspection: InspectionPlanService,
    @Optional() private readonly analytics?: ProductAnalyticsService,
  ) {
    this.model = config.get<string>('COPILOT_MODEL') || DEFAULT_MODEL;
  }

  async prepare(dto: CopilotChatDto, caller: AiCaller): Promise<PreparedChat> {
    this.conversation(dto);
    const [item, preferences] = await Promise.all([
      this.bomItems.findOne(dto.bomItemId, caller.userId, caller.accessToken),
      this.memory.load(caller.userId, caller.accessToken).catch((): string[] => []),
    ]);
    const session = await this.ai.open(
      caller,
      dto.mode === 'deep_dive' || dto.mode === 'plan' ? 'copilot_detailed' : 'copilot',
      { bomItemId: dto.bomItemId },
    );
    return { item, preferences, session };
  }

  async stream(
    dto: CopilotChatDto,
    prepared: PreparedChat,
    emit: (event: CopilotEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const { session } = prepared;
    const { userId, organizationId, accessToken } = session.caller;
    const startedAt = Date.now();
    const memoryWritesAllowed = asksToChangeMemory(latestUserText(dto.messages));
    const toolCtx: ToolContext = {
      memoryWritesAllowed,
      item: prepared.item,
      bomItemId: dto.bomItemId,
      userId,
      organizationId: organizationId || null,
      accessToken,
      location: dto.location,
      batchSize: dto.batchSize,
      productionLifeYears: dto.productionLifeYears,
      conversationId: dto.conversationId,
      turn: dto.turn,
    };
    const tools = new CopilotToolRunner(
      toolCtx,
      this.costing,
      this.memory,
      this.costAggregation,
      this.results,
      this.quoteRates,
      {
        blankModels: this.blankModels,
        timeActuals: this.timeActuals,
        inspection: this.inspection,
      },
    );
    const messages = this.conversation(dto);
    const modeInstruction =
      dto.mode === 'deep_dive' || dto.mode === 'plan'
        ? COPILOT_MODE_INSTRUCTIONS[dto.mode]
        : null;
    const usage: CopilotUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      iterations: 0,
    };
    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]);

    try {
      for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
        usage.iterations++;
        const message = await session.stream(
          {
            model: this.model,
            output_config: { effort: 'low' },
            system: [
              {
                type: 'text',
                text: COPILOT_SYSTEM_PROMPT,
                cache_control: { type: 'ephemeral' },
              },
              {
                type: 'text',
                text: copilotPartCard(prepared.item, dto, prepared.preferences),
              },
              ...(modeInstruction
                ? [{ type: 'text' as const, text: modeInstruction }]
                : []),
            ],
            tools: copilotTools(memoryWritesAllowed),
            messages,
          },
          (delta) => emit({ type: 'text', delta }),
          { signal: requestSignal },
        );

        usage.inputTokens += message.usage.input_tokens;
        usage.outputTokens += message.usage.output_tokens;
        usage.cacheReadTokens += message.usage.cache_read_input_tokens ?? 0;
        usage.cacheWriteTokens += message.usage.cache_creation_input_tokens ?? 0;
        emit({ type: 'usage', usage: { ...usage } });

        if (message.stop_reason === 'refusal')
          return this.finish(emit, usage, userId, dto, startedAt, 'refused');
        if (message.stop_reason === 'max_tokens') {
          this.finish(emit, usage, userId, dto, startedAt, 'cut_short');
          return;
        }
        if (message.stop_reason !== 'tool_use')
          return this.finish(emit, usage, userId, dto, startedAt);

        messages.push({ role: 'assistant', content: message.content });
        const calls = message.content.filter(
          (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
        );
        const results = await Promise.all(
          calls.map(async (call, index) => {
            if (index >= MAX_TOOL_CALLS_PER_TURN) {
              return {
                type: 'tool_result' as const,
                tool_use_id: call.id,
                content: `Not run: at most ${MAX_TOOL_CALLS_PER_TURN} tool calls are run in one step. Ask for it again in the next step.`,
                is_error: true as const,
              };
            }
            const toolStart = Date.now();
            const outcome = await tools.run(call.name, call.input);
            this.logger.log(
              `copilot tool user=${userId} item=${dto.bomItemId} name=${call.name} ms=${Date.now() - toolStart}${outcome.isError ? ' error=true' : ''}`,
            );
            if (outcome.memoryProposal) {
              this.logger.log(
                `copilot memory proposed user=${userId} add=${outcome.memoryProposal.add.length} remove=${outcome.memoryProposal.remove.length}`,
              );
              emit({ type: 'memory_proposal', ...outcome.memoryProposal });
            }
            return {
              type: 'tool_result' as const,
              tool_use_id: call.id,
              content: outcome.content,
              ...(outcome.isError ? { is_error: true } : {}),
            };
          }),
        );
        messages.push({ role: 'user', content: results });
      }
      return this.finish(emit, usage, userId, dto, startedAt, 'tool_limit');
    } catch (err) {
      if (signal.aborted) return;
      const code = this.errorCode(err);
      this.logger.error(
        `copilot failed user=${userId} item=${dto.bomItemId} code=${code} cause=${(err as Error)?.name}: ${(err as Error)?.message}`,
      );
      emit({ type: 'error', code });
    } finally {
      session.close();
    }
  }

  private finish(
    emit: (event: CopilotEvent) => void,
    usage: CopilotUsage,
    userId: string,
    dto: CopilotChatDto,
    startedAt: number,
    errorCode?: CopilotErrorCode,
  ): void {
    this.logger.log(
      `copilot usage user=${userId} item=${dto.bomItemId} model=${this.model} in=${usage.inputTokens} out=${usage.outputTokens} cacheRead=${usage.cacheReadTokens} cacheWrite=${usage.cacheWriteTokens} iters=${usage.iterations} ms=${Date.now() - startedAt}${errorCode ? ` error=${errorCode}` : ''}`,
    );
    if (errorCode) {
      emit({ type: 'error', code: errorCode });
      return;
    }
    emit({ type: 'done', usage });
    this.analytics?.capture(
      'ai_chat_used',
      { surface: 'copilot', mode: dto.mode ?? 'ask', bom_item_id: dto.bomItemId },
      { userId },
    );
  }

  private errorCode(err: unknown): CopilotErrorCode {
    if (err instanceof AiBudgetExceededException) return 'budget_exhausted';
    const raw = aiProviderError(err);
    if (raw instanceof Anthropic.RateLimitError) return 'rate_limited';
    if (refusedByAiService(raw)) return 'upstream_unavailable';
    return 'internal';
  }

  private conversation(dto: CopilotChatDto): Anthropic.MessageParam[] {
    const turns = dto.messages.map((m) => ({ role: m.role, content: m.content }));
    while (turns.length && turns[0].role !== 'user') turns.shift();
    if (!turns.length || turns[turns.length - 1].role !== 'user') {
      throw new BadRequestException('messages must end with a user message');
    }
    if (
      turns.some((t) => t.role === 'user' && t.content.length > COPILOT_MAX_USER_CHARS)
    ) {
      throw new BadRequestException(
        `a question can be at most ${COPILOT_MAX_USER_CHARS} characters`,
      );
    }
    return turns;
  }
}

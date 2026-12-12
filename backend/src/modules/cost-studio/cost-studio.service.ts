import Anthropic from '@anthropic-ai/sdk';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { aiProviderError, refusedByAiService } from '../../common/ai/ai-service-errors';
import { AiBudgetExceededException, AiBudgetService, type AiCaller, type AiSession } from '../../common/ai/ai-budget.service';
import { DatabaseService } from '../../common/database/database.service';
import { BomItemCostingService } from '../bom-items/bom-item-costing.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { BlankModelService } from '../bom-items/services/blank-model.service';
import { FeatureToleranceService } from '../bom-items/services/feature-tolerance.service';
import { CostTableService } from '../bom-items/services/cost-table.service';
import { MaterialResolutionService } from '../bom-items/services/material-resolution.service';
import { ScenarioApplicationService } from '../bom-items/services/scenario-application.service';
import { TimeActualsService } from '../bom-items/services/time-actuals.service';
import { CalculatorsServiceV2 } from '../calculators/calculators.service';
import { IntakeToolRunner } from '../drawing-readings/intake-tools';
import { InspectionPlanService } from '../inspection-plan/inspection-plan.service';
import { MHRService } from '../mhr/mhr.service';
import { ProcessesService } from '../processes/processes.service';
import { RawMaterialsService } from '../raw-materials/raw-materials.service';
import { VendorsService } from '../vendors/vendors.service';

import { CostChangeService } from './cost-change.service';
import { PartDfmService } from './part-dfm.service';
import { QuoteRatesService } from '../../common/quote-rates/quote-rates.service';
import { partFeatures, selectionWords, type PartFeature } from './part-features';
import { STUDIO_SYSTEM_PROMPT, studioPartCard, studioSelection } from './studio-prompt';
import { StudioBomTools } from './studio-bom-tools';
import { STUDIO_TOOLS, TOOL_TITLES, type StudioToolOutcome } from './studio-tools';
import { MAX_ROUNDS, type StudioErrorCode, type StudioEvent, type StudioUsage } from './studio-turn';

import type { StudioTurnDto } from './dto/studio-turn.dto';
import { MhrRegionRatesService } from '../mhr/mhr-region-rates.service';

const DEFAULT_MODEL = 'claude-sonnet-5-5';
/** One Apply may take minutes on a large part; a turn makes at most two. */
const TURN_TIMEOUT_MS = 280_000;

export interface PreparedTurn { item: { bomId?: string | null; name?: string | null; partNumber?: string | null; materialGrade?: string | null; scenarioOverrides?: Record<string, unknown> | null }; session: AiSession }

/**
 * The chat beside a part: one turn is a few model calls, each followed by the tools it asked for. The model reads the part and its
 * applied cost, and any other part of the part's BOM (studio-bom-tools.ts), looks things up in the Master Data, and changes the cost's
 * INPUTS through CostChangeService (a checkpoint, the owning services, one Apply), of the part the person is looking at or of another. What it says is streamed as it is written; what its tools do is told to the page as steps, and a change with
 * the stored cost before and after. It never computes a cost.
 */
@Injectable()
export class CostStudioService {
  private readonly logger = new Logger(CostStudioService.name);
  private readonly model: string;

  constructor(
    config: ConfigService,
    private readonly ai: AiBudgetService,
    private readonly bomItems: BOMItemsService,
    private readonly costTables: CostTableService,
    private readonly changes: CostChangeService,
    private readonly database: DatabaseService,
    private readonly materials: RawMaterialsService,
    private readonly rates: MHRService,
    private readonly vendors: VendorsService,
    private readonly processes: ProcessesService,
    private readonly calculators: CalculatorsServiceV2,
    private readonly costing: BomItemCostingService,
    private readonly scenarios: ScenarioApplicationService,
    private readonly quoteRates: QuoteRatesService,
    private readonly dfm: PartDfmService,
    private readonly tolerances: FeatureToleranceService,
    private readonly blankModels: BlankModelService,
    private readonly timeActuals: TimeActualsService,
    private readonly inspection: InspectionPlanService,
    private readonly densities: MaterialResolutionService,
    private readonly regionRates: MhrRegionRatesService,
  ) {
    this.model = config.get<string>('COPILOT_MODEL') || DEFAULT_MODEL;
  }

  /**
   * Everything that can fail with a normal HTTP error, before the stream opens: the messages end with the person's, the part is
   * one the caller can read (another organization's is not found), and AI is on and within budget. The session is opened last.
   */
  async prepare(dto: StudioTurnDto, caller: AiCaller): Promise<PreparedTurn> {
    conversationOf(dto);
    const item = await this.bomItems.findOne(dto.bomItemId, caller.userId, caller.accessToken);
    const session = await this.ai.open(caller, 'copilot_studio', { bomItemId: dto.bomItemId });
    return { item, session };
  }

  /** What of a part its 3D model can show (the panel beside the chat lists it): read as the caller, so another organization's part is not found. */
  async features(bomItemId: string, caller: { userId: string; accessToken: string }): Promise<PartFeature[]> {
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.accessToken);
    return partFeatures(item.featureGraph);
  }

  async stream(dto: StudioTurnDto, prepared: PreparedTurn, emit: (event: StudioEvent) => void, signal: AbortSignal): Promise<void> {
    const { session } = prepared;
    const { userId, organizationId, accessToken } = session.caller;
    const messages = conversationOf(dto);
    const said = dto.messages[dto.messages.length - 1]?.content ?? '';
    const tools = new StudioBomTools(dto.bomItemId, prepared.item.bomId ?? null, {
      bomItems: this.bomItems, costTables: this.costTables, changes: this.changes, database: this.database, materials: this.materials, costing: this.costing, routes: this.scenarios,
      quoteRates: this.quoteRates, regions: this.regionRates, machines: this.rates, processes: this.processes, dfm: this.dfm, tolerances: this.tolerances,
      blankModels: this.blankModels, timeActuals: this.timeActuals, inspection: this.inspection, densities: this.densities,
      lookups: new IntakeToolRunner({ materials: this.materials, rates: this.rates, vendors: this.vendors, processes: this.processes, calculators: this.calculators }, { userId, accessToken }),
    }, { userId, organizationId: organizationId ?? '', accessToken }, said);
    // What the person has selected in the 3D model, read from the part's own analysis: the ids are theirs, the words are the server's.
    const selected = dto.about ? selectionWords((prepared.item as { featureGraph?: unknown }).featureGraph, dto.about.ids, dto.about.occurrence ?? null, dto.about.label ?? null) : null;
    const usage: StudioUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, iterations: 0 };
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(TURN_TIMEOUT_MS)]);
    let steps = 0;
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        usage.iterations++;
        const last = round === MAX_ROUNDS - 1;
        const message = await session.stream({
          model: this.model,
          output_config: { effort: 'medium' },
          // The tools and this first block are the cached start of every request; the part's card below it differs per part.
          system: [{ type: 'text', text: STUDIO_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }, { type: 'text', text: studioPartCard(prepared.item) + (selected ? `\n\n${studioSelection(selected)}` : '') }],
          tools: STUDIO_TOOLS,
          // The last round must be words: whatever was done is told, and nothing more is started.
          ...(last ? { tool_choice: { type: 'none' as const } } : {}),
          messages,
        }, delta => { emit({ type: 'text', delta }); }, { signal: requestSignal });

        usage.inputTokens += message.usage.input_tokens;
        usage.outputTokens += message.usage.output_tokens;
        usage.cacheReadTokens += message.usage.cache_read_input_tokens ?? 0;
        usage.cacheWriteTokens += message.usage.cache_creation_input_tokens ?? 0;
        emit({ type: 'usage', usage: { ...usage } });

        if (message.stop_reason === 'refusal') { emit({ type: 'error', code: 'refused' }); return; }
        // Out of room: the answer stops mid-way. The person is told it is not whole, instead of being shown it as finished.
        if (message.stop_reason === 'max_tokens') { emit({ type: 'error', code: 'cut_short' }); return; }
        if (message.stop_reason !== 'tool_use') { emit({ type: 'done', usage }); return; }

        // Thinking blocks go back unchanged, so the whole content is appended. The tools run one after another: a change is a write.
        messages.push({ role: 'assistant', content: message.content });
        const results: Anthropic.ToolResultBlockParam[] = [];
        let asked = false;
        for (const call of message.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use')) {
          const id = `s${++steps}`, started = Date.now();
          const outcome = await this.runStep(tools, call, id, emit, asked || signal.aborted);
          this.logger.log(`cost studio tool user=${userId} item=${dto.bomItemId} name=${call.name} ms=${Date.now() - started}${outcome.isError ? ' error=true' : ''}`);
          results.push({ type: 'tool_result', tool_use_id: call.id, content: outcome.content, ...(outcome.isError ? { is_error: true } : {}) });
          if (outcome.question) asked = true;
        }
        if (asked) { emit({ type: 'done', usage }); return; }           // the person's answer is the next message
        if (signal.aborted) return;                                     // stopped: what was written is written; nothing more is started
        messages.push({ role: 'user', content: results });
      }
      emit({ type: 'error', code: 'tool_limit' });
    } catch (error) {
      if (signal.aborted) return;                                       // the person stopped or left: nothing to tell them
      const code = errorCode(error);
      this.logger.error(`cost studio failed user=${userId} item=${dto.bomItemId} code=${code} cause=${(error as Error | undefined)?.name ?? ''}: ${(error as Error | undefined)?.message ?? ''}`);
      emit({ type: 'error', code });
    } finally {
      session.close();
    }
  }

  /** One tool call, told to the page as a step: running, then done or failed, with a change or a question when it made one. */
  private async runStep(tools: StudioBomTools, call: Anthropic.ToolUseBlock, id: string, emit: (event: StudioEvent) => void, skip: boolean): Promise<StudioToolOutcome> {
    if (skip) return { content: JSON.stringify({ skipped: true, error: 'Not run: the turn ended before it.' }), isError: true, title: call.name };
    emit({ type: 'step', id, tool: call.name, title: titleOf(call.name), state: 'running' });
    const outcome = await tools.run(call.name, call.input);
    emit({ type: 'step', id, tool: call.name, title: outcome.title, state: outcome.isError ? 'failed' : 'done', ...(outcome.detail ? { detail: outcome.detail } : {}) });
    if (outcome.change) emit({ type: 'change', ...outcome.change });
    if (outcome.question) emit({ type: 'question', ...outcome.question });
    if (outcome.show) emit({ type: 'show', ...outcome.show });
    if (outcome.display) emit({ type: 'display', ...outcome.display });
    if (outcome.view) emit({ type: 'view', ...outcome.view });
    return outcome;
  }
}

const titleOf = (name: string): string => TOOL_TITLES[name] ?? name;

function errorCode(error: unknown): StudioErrorCode {
  if (error instanceof AiBudgetExceededException) return 'budget_exhausted';
  const raw = aiProviderError(error);
  if (raw instanceof Anthropic.RateLimitError) return 'rate_limited';
  if (refusedByAiService(raw)) return 'upstream_unavailable';
  return 'internal';
}

/** What was said as the model's API takes it: starting with the person, ending with the person. */
export function conversationOf(dto: StudioTurnDto): Anthropic.MessageParam[] {
  const turns: Anthropic.MessageParam[] = dto.messages.map(m => ({ role: m.role, content: m.content }));
  while (turns.length > 0 && turns[0]?.role !== 'user') turns.shift();
  if (turns.length === 0 || turns[turns.length - 1]?.role !== 'user') throw new BadRequestException({ code: 'no_message', message: 'The messages must end with the person\'s message.' });
  return turns;
}

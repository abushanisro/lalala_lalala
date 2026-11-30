import Anthropic from '@anthropic-ai/sdk';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { drawingBlock } from './drawing-readings.service';
import {
  ASSEMBLY_PLAN_TOOLS, INTAKE_PLAN_SYSTEM, IntakePlanError, MAX_PLAN_ROUNDS, costedGroupsOf, MAX_WEB_SEARCHES, PLAN_ROUNDS_TO_LOOK_UP, PLAN_TOOLS, PLAN_WRAP_UP, planCard, planQuestionFrom, planStateFrom, sourceFrom, writtenAssemblyPlanFrom, writtenPlanFrom,
  type PlanErrorCode, type PlanEvent, type PlanSource, type PlanState, type PlanUsage,
} from './intake-plan';
import { IntakeToolRunner } from './intake-tools';
import { AiBudgetExceededException, AiBudgetService, type AiCaller, type AiSession } from '../../common/ai/ai-budget.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { costedProcessGroups } from '../bom-items/costing/shared/core/part-family-process-group';
import { BOMsService } from '../boms/boms.service';
import { CalculatorsServiceV2 } from '../calculators/calculators.service';
import { MHRService } from '../mhr/mhr.service';
import { ProcessesService } from '../processes/processes.service';
import { QueryRawMaterialsDto } from '../raw-materials/dto/raw-materials.dto';
import { planRuledOut, resolveStatedMaterial, type CompatRules } from '../raw-materials/process-material-compat';
import { ProcessMaterialCompatService } from '../raw-materials/process-material-compat.service';
import { RawMaterialsService } from '../raw-materials/raw-materials.service';
import { VendorsService } from '../vendors/vendors.service';

/** A plan is the step where a wrong reading of the part costs most, so it is made by the strongest model, as the drawing is read. */
export const INTAKE_PLAN_MODEL = 'claude-opus-5-5';
const TURN_TIMEOUT_MS = 280_000;
const LOOKUP_TITLES: Record<string, string> = {
  search_raw_materials: 'Looking up Raw Materials', search_machine_rates: 'Looking up HR Rates', search_vendors: 'Looking up Vendors',
  list_processes: 'Looking up Process', search_calculators: 'Looking up Calculators',
};

export interface PreparedPlanTurn { state: PlanState; drawing: Anthropic.ImageBlockParam | Anthropic.DocumentBlockParam | null; session: AiSession }

/**
 * One turn of the planner (intake-plan.ts): a few model calls, each followed by the lookups it asked for, until it asks the person a
 * question or writes the plan. What it says is streamed as it is written, and what it looks up or searches is told to the page as
 * steps. It reads the organization's Master Data as the person who asked, and the public web when web research is on (the setting
 * INTAKE_WEB_RESEARCH, and the person's own switch), at most MAX_WEB_SEARCHES searches in a plan. It creates nothing.
 */
@Injectable()
export class IntakePlansService {
  private readonly logger = new Logger(IntakePlansService.name);
  private readonly model: string;
  private readonly web: boolean;

  constructor(
    config: ConfigService,
    private readonly ai: AiBudgetService,
    private readonly materials: RawMaterialsService,
    private readonly rates: MHRService,
    private readonly vendors: VendorsService,
    private readonly processes: ProcessesService,
    private readonly calculators: CalculatorsServiceV2,
    private readonly boms: BOMsService,
    private readonly items: BOMItemsService,
    private readonly compat: ProcessMaterialCompatService,
  ) {
    const model = config.get<string>('INTAKE_PLAN_MODEL');
    this.model = model !== undefined && model !== '' ? model : INTAKE_PLAN_MODEL;
    this.web = (config.get<string>('INTAKE_WEB_RESEARCH') ?? 'on').toLowerCase() !== 'off';
  }

  /** Everything that fails with a normal HTTP error, before the stream opens: the state, the file, and AI being on and within budget. */
  async prepare(rawState: unknown, file: { buffer: Buffer } | undefined, caller: AiCaller): Promise<PreparedPlanTurn> {
    let state: PlanState;
    try {
      state = planStateFrom(typeof rawState === 'string' ? JSON.parse(rawState) : rawState);
      // Only a group with a cost engine may be planned with, whatever the page listed.
      state.processGroups = costedGroupsOf(state.processGroups, costedProcessGroups());
    } catch (error) {
      if (error instanceof IntakePlanError || error instanceof SyntaxError) throw new BadRequestException({ code: 'bad_plan_state', message: error instanceof IntakePlanError ? error.message : 'The state of the plan is not JSON.' });
      throw error;
    }
    const drawing = file ? drawingBlock(file.buffer) : null;
    const session = await this.ai.open(caller, 'drawing_plan');
    state.processesOf = await this.processesOf(state.processGroups, caller.accessToken);
    return { state, drawing, session };
  }

  /**
   * The processes each listed group holds, from the process catalogue. A help to the planner's reasoning, never a condition of a
   * plan: when the catalogue cannot be read the planner is told the groups by name alone, as it was before.
   */
  private async processesOf(groups: readonly string[], accessToken: string): Promise<Record<string, string[]>> {
    try {
      const held = await this.processes.processesByGroup(accessToken);
      return Object.fromEntries(groups.flatMap(group => { const processes = held.get(group); return processes && processes.length > 0 ? [[group, processes]] : []; }));
    } catch (error) {
      this.logger.warn(`The processes of the groups were not read for a plan: ${error instanceof Error ? error.message : String(error)}`);
      return {};
    }
  }

  async stream(prepared: PreparedPlanTurn, emit: (event: PlanEvent) => void, signal: AbortSignal): Promise<void> {
    const { state, drawing, session } = prepared;
    const { userId, accessToken } = session.caller;
    // The picks are read as the person, and only these: read_your_work refuses any other id.
    const lookups = new IntakeToolRunner(
      { materials: this.materials, rates: this.rates, vendors: this.vendors, processes: this.processes, calculators: this.calculators, work: { boms: this.boms, items: this.items } },
      { userId, accessToken, picked: (state.picked ?? []).map(pick => pick.id) },
    );
    // The file goes with the person's first message, so the model plans from the picture itself and not only from what was read off it.
    const messages: Anthropic.MessageParam[] = state.messages.map((message, index) => (
      index === 0 && drawing ? { role: 'user', content: [drawing, { type: 'text', text: message.content }] } : { role: message.role, content: message.content }
    ));
    const usage: PlanUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, iterations: 0 };
    // Which materials each process group can make, read once in a turn and only when a plan is written.
    let readRules: Promise<CompatRules> | null = null;
    const materialRules = (): Promise<CompatRules> => (readRules ??= this.compat.rules(session.caller));
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(TURN_TIMEOUT_MS)]);
    const found: PlanSource[] = [...state.sources];
    let searches = state.searchesUsed, steps = 0;
    // The tools are the same in every call of a turn: the model's own reasoning is tied to the list it was written with, and a call
    // with another list is refused. So web search is in or out for the whole turn, with the searches the plan had left when it began.
    const left = this.web && state.webResearch ? Math.max(MAX_WEB_SEARCHES - searches, 0) : 0;
    // A CAD file's plan has its own end tool (write_assembly_plan); everything else is the same.
    const base = state.assembly ? ASSEMBLY_PLAN_TOOLS : PLAN_TOOLS;
    const withWeb = (on: boolean): Anthropic.ToolUnion[] => [...base, ...(on ? [{ type: 'web_search_20260209' as const, name: 'web_search' as const, max_uses: left }] : [])];
    let tools = withWeb(left > 0);
    try {
      for (let round = 0; round < MAX_PLAN_ROUNDS; round++) {
        usage.iterations++;
        const last = round === MAX_PLAN_ROUNDS - 1;
        let message: Anthropic.Message;
        try {
          message = await session.stream({
            model: this.model,
            output_config: { effort: 'high' },
            // The instructions and the tools are the cached start of every request; what is known of the part differs per plan.
            system: [{ type: 'text', text: INTAKE_PLAN_SYSTEM, cache_control: { type: 'ephemeral' } }, { type: 'text', text: planCard(state) }],
            tools,
            // The last round must be words: nothing more is looked up, and the person is told where the plan stands.
            ...(last ? { tool_choice: { type: 'none' as const } } : {}),
            messages,
          }, delta => { emit({ type: 'text', delta }); }, { signal: requestSignal });
        } catch (error) {
          // Web search is a setting of the AI account: where it is off, the first call says so. The plan is then made without it,
          // and the person is told.
          if (round === 0 && tools.length > base.length && error instanceof Anthropic.BadRequestError && /web[ _]?search/i.test(error.message)) {
            tools = withWeb(false);
            emit({ type: 'step', id: `s${++steps}`, tool: 'web_search', title: 'Web search is not switched on for this AI account', state: 'failed', detail: 'Planning from your Master Data and the file only.' });
            round--;
            continue;
          }
          throw error;
        }
        usage.inputTokens += message.usage.input_tokens;
        usage.outputTokens += message.usage.output_tokens;
        usage.cacheReadTokens += message.usage.cache_read_input_tokens ?? 0;
        usage.cacheWriteTokens += message.usage.cache_creation_input_tokens ?? 0;
        emit({ type: 'usage', usage: { ...usage } });

        // The searches the model's API ran in this call: each is told as a step, and the pages it returned may be cited by the plan.
        const before = searches;
        for (const block of message.content) {
          if (block.type === 'server_tool_use' && block.name === 'web_search') {
            searches++;
            const query = typeof (block.input as { query?: unknown } | null)?.query === 'string' ? (block.input as { query: string }).query.slice(0, 200) : '';
            emit({ type: 'step', id: `s${++steps}`, tool: 'web_search', title: 'Searched the web', state: 'done', ...(query ? { detail: query } : {}) });
          } else if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
            for (const result of block.content) { const source = sourceFrom(result); if (source && !found.some(known => known.url === source.url)) found.push(source); }
          }
        }
        if (searches !== before) emit({ type: 'searches', used: searches, sources: found.slice(-40) });

        if (message.stop_reason === 'refusal') { emit({ type: 'error', code: 'refused' }); return; }
        // A long run of searches is paused by the API: the same conversation is sent on, and it goes on where it stopped.
        if (message.stop_reason === 'pause_turn') { said(messages, message.content); continue; }
        // Out of room: what was written stops mid-way, with no question asked and no plan written. That is not a finished turn.
        if (message.stop_reason === 'max_tokens') { emit({ type: 'error', code: 'cut_short' }); return; }
        if (message.stop_reason !== 'tool_use') { emit({ type: 'done', usage }); return; }

        said(messages, message.content);
        const results: Anthropic.ToolResultBlockParam[] = [];
        let ended = false;
        for (const call of message.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use')) {
          const answer = (content: unknown, isError = false): void => { results.push({ type: 'tool_result', tool_use_id: call.id, content: typeof content === 'string' ? content : JSON.stringify(content), ...(isError ? { is_error: true } : {}) }); };
          if (ended || signal.aborted) { answer({ skipped: true, error: 'Not run: the turn ended before it.' }, true); continue; }
          if (call.name === 'ask_person') {
            const asked = planQuestionFrom(call.input);
            if ('refused' in asked) { answer({ error: asked.refused }, true); continue; }
            emit({ type: 'question', question: asked.question });
            ended = true;
          } else if (call.name === 'write_plan') {
            const written = writtenPlanFrom(call.input, state, found);
            if ('refused' in written) { answer({ error: written.refused }, true); continue; }
            const grade = await this.gradeOnRecord(written.plan.part.materialGrade, userId, accessToken);
            if (!grade) { answer({ error: `"${written.plan.part.materialGrade}" is not the name of a Raw Materials record. Search the Raw Materials and give a record's name exactly as it is written.` }, true); continue; }
            // The process must be one that can make the part's material: by the drawing's own words, and by the grade the plan names.
            const rules = await materialRules();
            const drawn = resolveStatedMaterial(state.part.materialRead, rules);
            const ruledOut = planRuledOut(rules, written.plan.part.processGroup, grade, drawn ? { written: state.part.materialRead, material: drawn } : null, state.processGroups);
            if (ruledOut) { answer({ error: ruledOut }, true); continue; }
            emit({ type: 'plan', plan: { ...written.plan, part: { ...written.plan.part, materialGrade: grade.name } } });
            ended = true;
          } else if (call.name === 'write_assembly_plan') {
            const written = writtenAssemblyPlanFrom(call.input, state, found);
            if ('refused' in written) { answer({ error: written.refused }, true); continue; }
            // Every grade the plan names is a Raw Materials record, written as the record writes it.
            const grades = new Map<string, { name: string; materialClass: string | null } | null>();
            for (const name of new Set([written.plan.fallback.materialGrade, ...written.plan.parts.map(part => part.materialGrade)])) grades.set(name, await this.gradeOnRecord(name, userId, accessToken));
            const unknown = [...grades].filter(([, record]) => record === null).map(([name]) => `"${name}"`);
            if (unknown.length > 0) { answer({ error: `${unknown.join(', ')} ${unknown.length === 1 ? 'is not the name of a Raw Materials record' : 'are not names of Raw Materials records'}. Search the Raw Materials and give each record's name exactly as it is written.` }, true); continue; }
            const record = (name: string) => grades.get(name)?.name ?? name;
            const { plan } = written;
            // Each part's process must be one that can make the grade the plan gives it.
            const rules = await materialRules();
            const wrong = [{ of: 'fallback', ...plan.fallback }, ...plan.parts.map(part => ({ of: part.key, processGroup: part.processGroup, materialGrade: part.materialGrade }))].flatMap(part => {
              const grade = grades.get(part.materialGrade);
              const ruledOut = grade ? planRuledOut(rules, part.processGroup, grade, null, state.processGroups) : null;
              return ruledOut ? [`${part.of}: ${ruledOut}`] : [];
            });
            if (wrong.length > 0) { answer({ error: wrong.slice(0, 6).join(' ') }, true); continue; }
            emit({ type: 'assembly_plan', plan: { ...plan, fallback: { ...plan.fallback, materialGrade: record(plan.fallback.materialGrade) }, parts: plan.parts.map(part => ({ ...part, materialGrade: record(part.materialGrade) })) } });
            ended = true;
          } else {
            const id = `s${++steps}`, started = Date.now();
            emit({ type: 'step', id, tool: call.name, title: LOOKUP_TITLES[call.name] ?? call.name, state: 'running' });
            const outcome = await lookups.run(call.name, call.input);
            this.logger.log(`intake plan tool user=${userId} name=${call.name} ms=${Date.now() - started}${outcome.isError ? ' error=true' : ''}`);
            emit({ type: 'step', id, tool: call.name, title: `Looked up ${outcome.looked}`, state: outcome.isError ? 'failed' : 'done' });
            answer(outcome.content, outcome.isError === true);
          }
        }
        if (ended) { emit({ type: 'done', usage }); return; }           // the person's answer, or their approval, is what comes next
        if (signal.aborted) return;
        // The plan's searches are counted over all its calls; the tool cannot leave the list mid-turn, so the model is told when they are used up.
        const spent = tools.length > base.length && searches >= MAX_WEB_SEARCHES;
        // A turn that only looks things up never reaches the person: after a few calls the model is told to ask, or to write the plan.
        const notes = [...(spent ? ['The web searches of this plan are used up. Do not search again: go on with what you have.'] : []), ...(round + 1 >= PLAN_ROUNDS_TO_LOOK_UP ? [PLAN_WRAP_UP] : [])];
        messages.push({ role: 'user', content: [...results, ...notes.map(text => ({ type: 'text' as const, text }))] });
      }
      emit({ type: 'error', code: 'tool_limit' });
    } catch (error) {
      if (signal.aborted) return;                                       // the person stopped or left: nothing to tell them
      const code = errorCode(error);
      this.logger.error(`intake plan failed user=${userId} code=${code} cause=${(error as Error | undefined)?.name ?? ''}: ${(error as Error | undefined)?.message ?? ''}`);
      emit({ type: 'error', code });
    } finally {
      session.close();
    }
  }

  /** The grade as the Raw Materials record writes it, with the record's class, when the name is a record's. Null when no record has that name. */
  private async gradeOnRecord(name: string, userId: string, accessToken: string): Promise<{ name: string; materialClass: string | null } | null> {
    try {
      const list = await this.materials.findAll(Object.assign(new QueryRawMaterialsDto(), { limit: 20, search: name }), userId, accessToken);
      const wanted = name.trim().toLowerCase();
      const match = (list.items as { material?: unknown; materialClass?: unknown }[]).find(item => typeof item.material === 'string' && item.material.trim().toLowerCase() === wanted);
      return typeof match?.material === 'string' ? { name: match.material, materialClass: typeof match.materialClass === 'string' ? match.materialClass : null } : null;
    } catch {
      return null;
    }
  }
}

/**
 * Adds what the model wrote to the conversation. What follows a paused call is the rest of the same turn of the model: it joins the
 * part already there, so the conversation never holds two turns of the model in a row.
 */
function said(messages: Anthropic.MessageParam[], content: Anthropic.ContentBlock[]): void {
  const last = messages.at(-1);
  if (last?.role === 'assistant' && Array.isArray(last.content)) last.content = [...last.content, ...content] as Anthropic.ContentBlockParam[];
  else messages.push({ role: 'assistant', content });
}

function errorCode(error: unknown): PlanErrorCode {
  if (error instanceof AiBudgetExceededException) return 'budget_exhausted';
  if (error instanceof Anthropic.RateLimitError) return 'rate_limited';
  if (error instanceof Anthropic.APIConnectionError || error instanceof Anthropic.InternalServerError) return 'upstream_unavailable';
  return 'internal';
}

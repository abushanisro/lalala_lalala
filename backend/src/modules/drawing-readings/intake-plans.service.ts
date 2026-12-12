import Anthropic from '@anthropic-ai/sdk';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { withCacheBreakpoint } from './cache-breakpoint';
import { drawingBlock } from './drawing-readings.service';
import {
  ASSEMBLY_PLAN_TOOLS, INTAKE_PLAN_SYSTEM, IntakePlanError, MAX_KEPT_FOUND_CHARS, MAX_KEPT_LOOKED_CHARS, MAX_PLAN_ROUNDS, costedGroupsOf, MAX_WEB_SEARCHES, PLAN_ROUNDS_TO_LOOK_UP, PLAN_TOOLS, PLAN_WRAP_UP,
  planCard, planQuestionFrom, planStateFrom, sentences, workWithin, writtenAssemblyPlanFrom, writtenPlanFrom,
  type PlanErrorCode, type PlanEvent, type PlanSource, type PlanState, type PlanUsage, type PlanWork,
} from './intake-plan';
import { INTAKE_SEARCH_MODEL, PlanSearches, SEARCH_SYSTEM, SEARCH_WEB, SEARCH_WEB_TOOL, privateNumbers, searchPrompt, searchResultFrom, type SearchCheck, type SearchResult } from './intake-search';
import { IntakeToolRunner } from './intake-tools';
import { costedHere, processChoices } from './process-choices';
import { SUGGEST_PROCESSES, SUGGEST_PROCESSES_TOOL, processReviewFrom, type ProcessChoices } from './process-options';
import { aiProviderError, refusedByAiService } from '../../common/ai/ai-service-errors';
import { AI_FILES_NOT_SENT, AiBudgetExceededException, AiBudgetService, type AiCaller, type AiSession } from '../../common/ai/ai-budget.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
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
/** One web search is one small call: it is given this long, and is not tried a second time. */
const SEARCH_TIMEOUT_MS = 90_000;
/** A search the API pauses is sent on as it is: this many times at most. */
const SEARCH_PARTS = 3;
/** What the page is told of a search that was not made, by why. */
const NOT_SEARCHED: Record<Exclude<Extract<SearchCheck, { run: false }>['why'], 'repeat'>, string> = {
  no_words: 'No words to search',
  private: 'Not searched: the words hold a number from your files',
  used_up: 'No web searches left in this plan',
  off: 'Web search is not switched on for this AI account',
};
const LOOKUP_TITLES: Record<string, string> = {
  search_raw_materials: 'Looking up Raw Materials', search_machine_rates: 'Looking up HR Rates', search_vendors: 'Looking up Vendors',
  list_processes: 'Looking up Process', search_calculators: 'Looking up Calculators',
};

/** `choices`: what a review of processes may name: the groups a plan may name (costed here), and those the platform costs elsewhere. */
export interface PreparedPlanTurn {
  state: PlanState; drawing: Anthropic.ImageBlockParam | Anthropic.DocumentBlockParam | null; session: AiSession; choices?: ProcessChoices;
  /** Set when a file came with the plan and stays on this server (AI_SEND_FILES=false): the planner is told it was not shown, so it says so and plans from the words. */
  notShown?: string;
}

/**
 * One turn of the planner (intake-plan.ts): a few model calls, each followed by the lookups it asked for, until it asks the person a
 * question or writes the plan. What it says is streamed as it is written, and what it looks up or searches is told to the page as
 * steps. It reads the organization's Master Data as the person who asked, and the public web when web research is on (the setting
 * INTAKE_WEB_RESEARCH, and the person's own switch): exactly MAX_WEB_SEARCHES searches in a plan at most, each made once
 * (intake-search.ts). What it looked up and searched is told to the page to keep, and comes back with the next turn. It creates nothing.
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
      // Only a group this installation costs may be planned with, whatever the page listed.
      state.processGroups = costedGroupsOf(state.processGroups, costedHere());
    } catch (error) {
      if (error instanceof IntakePlanError || error instanceof SyntaxError) throw new BadRequestException({ code: 'bad_plan_state', message: error instanceof IntakePlanError ? error.message : 'The state of the plan is not JSON.' });
      throw error;
    }
    // A drawing is shown to the planner only where this server sends files to the AI service; otherwise the plan is made from the words.
    const withheld = Boolean(file) && !this.ai.filesMaySend();
    const drawing = file && !withheld ? drawingBlock(file.buffer) : null;
    const session = await this.ai.open(caller, 'drawing_plan');
    // The catalogue is read once: the processes each listed group holds are a help to the planner's reasoning, never a condition of
    // a plan (when it cannot be read the groups are given by name alone). A review of processes may name every process the platform
    // costs: one this installation does not cost is shown as not available.
    const all = await processChoices(this.processes, caller.accessToken);
    state.processesOf = Object.fromEntries(state.processGroups.flatMap(group => { const held = all.processesOf?.[group]; return held ? [[group, held]] : []; }));
    const elsewhere = all.processGroups.filter(group => !state.processGroups.some(here => here.toLowerCase() === group.toLowerCase()));
    return {
      state, drawing, session, choices: { processGroups: [...state.processGroups, ...elsewhere], costedHere: [...state.processGroups], processesOf: { ...all.processesOf, ...state.processesOf } },
      ...(withheld ? { notShown: `A file was attached and not shown to you: ${AI_FILES_NOT_SENT} Plan from what is written, and say that the file was not read.` } : {}),
    };
  }

  async stream(prepared: PreparedPlanTurn, emit: (event: PlanEvent) => void, signal: AbortSignal): Promise<void> {
    const { state, drawing, session } = prepared;
    const choices: ProcessChoices = prepared.choices ?? { processGroups: [...state.processGroups], costedHere: [...state.processGroups] };
    const elsewhere = choices.processGroups.filter(group => !choices.costedHere.includes(group));
    // What the planner is told of the part, and with it the processes a review may also name though a plan may not.
    const card = [planCard(state), ...(elsewhere.length > 0 ? [`With suggest_processes you may also name these process groups, which this installation does not cost (the person is shown them as not available here, and cannot choose them): ${elsewhere.join(', ')}. Whenever a listed group could make a part, have the best such group among its four. A plan never names one of them.`] : [])].join('\n\n');
    const { userId, accessToken } = session.caller;
    // The picks are read as the person, and only these: read_your_work refuses any other id.
    const lookups = new IntakeToolRunner(
      { materials: this.materials, rates: this.rates, vendors: this.vendors, processes: this.processes, calculators: this.calculators, work: { boms: this.boms, items: this.items } },
      { userId, accessToken, picked: (state.picked ?? []).map(pick => pick.id) },
    );
    // The file goes with the person's first message, so the model plans from the picture itself and not only from what was read off it.
    const messages: Anthropic.MessageParam[] = state.messages.map((message, index) => (
      index === 0 && drawing ? { role: 'user', content: [drawing, { type: 'text', text: message.content }] }
        : index === 0 && prepared.notShown ? { role: 'user', content: `${message.content}\n\n${prepared.notShown}` }
          : { role: message.role, content: message.content }
    ));
    const usage: PlanUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, iterations: 0 };
    // Which materials each process group can make, read once in a turn and only when a plan is written.
    let readRules: Promise<CompatRules> | null = null;
    const materialRules = (): Promise<CompatRules> => (readRules ??= this.compat.rules(session.caller));
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(TURN_TIMEOUT_MS)]);
    // The pages a plan may cite: those the page kept, and those of the searches it kept.
    const found: PlanSource[] = [...state.sources];
    const cite = (pages: readonly PlanSource[]): void => { for (const page of pages) if (!found.some(known => known.url === page.url)) found.push(page); };
    for (const search of state.work.searches) cite(search.pages);
    let steps = 0;
    // The plan's searches: how many were made, with which words, and whether one more may be. Numbers in the names of the person's
    // files and parts never go into a search.
    const searches = new PlanSearches(state.work.searches, state.searchesUsed, MAX_WEB_SEARCHES,
      privateNumbers([state.part.file, state.part.name, state.part.model, state.assembly?.file ?? '', ...(state.assembly?.parts.map(part => part.name) ?? [])]));
    // What this plan has looked up and searched, earlier and now: told to the page as it grows, so a turn that is stopped keeps it.
    const work: PlanWork = { lookups: [...state.work.lookups], searches: searches.kept };
    // A CAD file's plan has its own end tool (write_assembly_plan); everything else is the same.
    const base = state.assembly ? ASSEMBLY_PLAN_TOOLS : PLAN_TOOLS;
    // The tools are the same in every call of a turn, and of a plan: the model's own reasoning is tied to the list it was written
    // with, and a call with another list is refused. So the search tool is in or out by the two switches alone, never by how many
    // searches are left: the tool itself says when they are used up.
    const tools: Anthropic.Tool[] = [...base, SUGGEST_PROCESSES_TOOL, ...(this.web && state.webResearch ? [SEARCH_WEB_TOOL] : [])];
    try {
      for (let round = 0; round < MAX_PLAN_ROUNDS; round++) {
        usage.iterations++;
        const last = round === MAX_PLAN_ROUNDS - 1;
        const message = await session.stream({
          model: this.model,
          output_config: { effort: 'high' },
          // The instructions and the tools are the cached start of every request; what is known of the part differs per plan.
          system: [{ type: 'text', text: INTAKE_PLAN_SYSTEM, cache_control: { type: 'ephemeral' } }, { type: 'text', text: card }],
          tools,
          // The last round must be words: nothing more is looked up, and the person is told where the plan stands.
          ...(last ? { tool_choice: { type: 'none' as const } } : {}),
          // The calls of a turn each send the whole conversation: the next reads what the last sent from the cache.
          messages: withCacheBreakpoint(messages),
        }, delta => { emit({ type: 'text', delta }); }, { signal: requestSignal });
        spend(usage, message.usage);
        emit({ type: 'usage', usage: { ...usage } });

        if (message.stop_reason === 'refusal') { emit({ type: 'error', code: 'refused' }); return; }
        // A call the API paused is sent on as it is, and goes on where it stopped.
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
          } else if (call.name === SUGGEST_PROCESSES) {
            // A CAD file's parts are named by their keys, and only those; one part with its drawing is named by its file.
            const checked = processReviewFrom(call.input, choices, found, state.assembly?.parts.map(part => part.key));
            if ('refused' in checked) { answer({ error: checked.refused }, true); continue; }
            emit({ type: 'processes', review: checked.review });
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
            // Each part's process must be one that can make the grade the plan gives it, and the material its own drawing states:
            // a part the plan names by what it gives it, and a part it does not name by the fallback it is then made as.
            const rules = await materialRules();
            const named = new Set(plan.parts.map(part => part.key));
            const made: { of: string; key: string | null; processGroup: string; materialGrade: string }[] = [
              { of: 'fallback', key: null, ...plan.fallback },
              ...plan.parts.map(part => ({ of: part.key, key: part.key, processGroup: part.processGroup, materialGrade: part.materialGrade })),
              ...(state.assembly?.parts ?? []).filter(part => part.drawing?.material && !named.has(part.key)).map(part => ({ of: `${part.key} (made as the fallback)`, key: part.key, ...plan.fallback })),
            ];
            const wrong = made.flatMap(part => {
              const grade = grades.get(part.materialGrade);
              const written = part.key === null ? '' : state.assembly?.parts.find(listed => listed.key === part.key)?.drawing?.material ?? '';
              const drawn = written ? resolveStatedMaterial(written, rules) : null;
              const ruledOut = grade ? planRuledOut(rules, part.processGroup, grade, drawn ? { written, material: drawn } : null, state.processGroups) : null;
              return ruledOut ? [`${part.of}: ${ruledOut}`] : [];
            });
            if (wrong.length > 0) { answer({ error: wrong.slice(0, 6).join(' ') }, true); continue; }
            emit({ type: 'assembly_plan', plan: { ...plan, fallback: { ...plan.fallback, materialGrade: record(plan.fallback.materialGrade) }, parts: plan.parts.map(part => ({ ...part, materialGrade: record(part.materialGrade) })) } });
            ended = true;
          } else if (call.name === SEARCH_WEB) {
            const id = `s${++steps}`, check = searches.check(call.input);
            if (!check.run && check.why === 'repeat') {
              // The same words as a search already made in this plan: answered with what that one found, and nothing is spent.
              emit({ type: 'step', id, tool: SEARCH_WEB, title: 'Searched before: not searched again', state: 'done', detail: check.kept.query });
              answer({ note: 'These words were searched earlier in this plan, so the search was not made again. This is what it found.', query: check.kept.query, report: check.kept.found, pages: check.kept.pages, searchesLeft: searches.left });
              continue;
            }
            if (!check.run) {
              emit({ type: 'step', id, tool: SEARCH_WEB, title: NOT_SEARCHED[check.why], state: 'failed', ...(check.query ? { detail: check.query } : {}) });
              answer({ error: check.refusal }, true);
              continue;
            }
            const started = Date.now();
            emit({ type: 'step', id, tool: SEARCH_WEB, title: 'Searching the web', state: 'running', detail: check.query });
            const result = await this.searchOnce(session, check.query, check.wanted, requestSignal, usage);
            this.logger.log(`intake plan search user=${userId} ms=${Date.now() - started} ${result.ok ? `made pages=${result.pages.length}` : `failed why=${result.why}`}`);
            emit({ type: 'usage', usage: { ...usage } });
            if (!result.ok) {
              // A search that was not made is said so, and is not one of the plan's searches.
              if (result.off) searches.switchedOff();
              emit({ type: 'step', id, tool: SEARCH_WEB, title: result.off ? NOT_SEARCHED.off : 'The web search did not work', state: 'failed', detail: result.off ? 'Planning from your Master Data and the file only.' : `${check.query}: ${result.why}. It is not counted.` });
              answer({ error: result.off
                ? 'Web search is not switched on for this AI account. Do not search again: plan from the Master Data and the file.'
                : `The search was not made: ${result.why}. It is not counted against the plan's searches (${searches.left} left). Try it once more, or go on without it.` }, true);
              continue;
            }
            searches.record(check.query, result);
            cite(result.pages);
            work.searches = searches.kept;
            emit({ type: 'step', id, tool: SEARCH_WEB, title: 'Searched the web', state: 'done', detail: check.query });
            emit({ type: 'searches', used: searches.used, sources: found.slice(-40) });
            emit({ type: 'work', work: workWithin(work) });
            answer({ query: check.query, report: result.found, pages: result.pages.slice(0, 8), searchesLeft: searches.left });
          } else {
            const id = `s${++steps}`, started = Date.now();
            emit({ type: 'step', id, tool: call.name, title: LOOKUP_TITLES[call.name] ?? call.name, state: 'running' });
            const outcome = await lookups.run(call.name, call.input);
            this.logger.log(`intake plan tool user=${userId} name=${call.name} ms=${Date.now() - started}${outcome.isError ? ' error=true' : ''}`);
            emit({ type: 'step', id, tool: call.name, title: `Looked up ${outcome.looked}`, state: outcome.isError ? 'failed' : 'done' });
            // What it found is kept for the plan's later turns, a lookup that found nothing too: that is a finding.
            work.lookups.push({ looked: outcome.looked.slice(0, MAX_KEPT_LOOKED_CHARS), found: sentences(outcome.found, MAX_KEPT_FOUND_CHARS) });
            emit({ type: 'work', work: workWithin(work) });
            answer(outcome.content, outcome.isError === true);
          }
        }
        if (ended) { emit({ type: 'done', usage }); return; }           // the person's answer, or their approval, is what comes next
        if (signal.aborted) return;
        // A turn that only looks things up never reaches the person: after a few calls the model is told to ask, or to write the plan.
        const notes = round + 1 >= PLAN_ROUNDS_TO_LOOK_UP ? [PLAN_WRAP_UP] : [];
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

  /**
   * One web search, as a call of its own: a smaller model is given the words and what is wanted, may search once, and reports what
   * the pages say. The planner is given the report and the pages, never the pages' whole text, so a search costs the planner's
   * own context a few sentences. A search that fails is an answer (the planner is told, and may go on without it), except when the
   * person stopped the turn or the AI budget is spent: those end the turn as they do anywhere else.
   */
  private async searchOnce(session: AiSession, query: string, wanted: string, signal: AbortSignal, usage: PlanUsage): Promise<SearchResult> {
    const asked: Anthropic.MessageParam = { role: 'user', content: searchPrompt(query, wanted) };
    const content: Anthropic.ContentBlock[] = [];
    try {
      for (let part = 0; part < SEARCH_PARTS; part++) {
        usage.iterations++;
        const message = await session.create({
          model: INTAKE_SEARCH_MODEL,
          output_config: { effort: 'low' },
          system: SEARCH_SYSTEM,
          tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 1 }],
          // A paused call is sent on with what it had written: the API goes on where it stopped.
          messages: content.length > 0 ? [asked, { role: 'assistant', content: [...content] as Anthropic.ContentBlockParam[] }] : [asked],
        }, { signal, timeout: SEARCH_TIMEOUT_MS, maxRetries: 0 });
        spend(usage, message.usage);
        content.push(...message.content);
        if (message.stop_reason !== 'pause_turn') break;
      }
    } catch (error) {
      if (signal.aborted || error instanceof AiBudgetExceededException) throw error;
      if (error instanceof Anthropic.BadRequestError && /web[ _]?search/i.test(error.message)) return { ok: false, off: true, why: 'web search is not switched on for this AI account' };
      this.logger.warn(`intake plan search failed user=${session.caller.userId} cause=${(error as Error | undefined)?.name ?? ''}: ${(error as Error | undefined)?.message ?? ''}`);
      return { ok: false, why: aiProviderError(error) instanceof Anthropic.RateLimitError ? 'the AI is busy just now' : 'the search could not be made just now' };
    }
    return searchResultFrom(content);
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

/** Adds a call's tokens to the turn's. */
function spend(usage: PlanUsage, used: Anthropic.Usage): void {
  usage.inputTokens += used.input_tokens;
  usage.outputTokens += used.output_tokens;
  usage.cacheReadTokens += used.cache_read_input_tokens ?? 0;
  usage.cacheWriteTokens += used.cache_creation_input_tokens ?? 0;
}

function errorCode(error: unknown): PlanErrorCode {
  if (error instanceof AiBudgetExceededException) return 'budget_exhausted';
  const raw = aiProviderError(error);
  if (raw instanceof Anthropic.RateLimitError) return 'rate_limited';
  if (refusedByAiService(raw)) return 'upstream_unavailable';
  return 'internal';
}

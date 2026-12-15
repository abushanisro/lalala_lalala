import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';

import { ASK_SEARCH_WEB_TOOL, AskWeb, SEARCH_WEB } from './ask-web';
import { privateNumbers } from './intake-search';
import { attachedFiles, shownToModel } from './pack-facts';
import { processChoices } from './process-choices';
import { DFM_RULE, dfmCard, optionDfmOf, partReadingsFrom, type PartReading } from './process-dfm';
import { PROCESS_OPTIONS_SYSTEM, SUGGEST_PROCESSES, SUGGEST_PROCESSES_TOOL, processChoicesCard, processReviewFrom, type ProcessReview } from './process-options';
import { AiBudgetService, type AiCaller } from '../../common/ai/ai-budget.service';
import { DfmService } from '../dfm/dfm.service';
import { ProcessesService } from '../processes/processes.service';

import type Anthropic from '@anthropic-ai/sdk';

/** The model the page's answers come from: the suggestion is made while the person waits for the review. */
export const INTAKE_PROCESS_OPTIONS_MODEL = 'claude-sonnet-5-5';
/** Model calls one review may make: a search or two, then the suggestion (and once more when it had to be corrected). */
export const MAX_OPTION_ROUNDS = 4;
/** The person waits at this step, so it researches less than a question does. */
export const MAX_OPTION_SEARCHES = 2;
export const OPTIONS_WRAP_UP = `Enough has been searched. Do not search again: give the suggestion now with ${SUGGEST_PROCESSES}.`;
export const MAX_NOTE_CHARS = 2000, MAX_KNOWN_CHARS = 6000;

const OPTION_TOOLS: Anthropic.Tool[] = [ASK_SEARCH_WEB_TOOL, SUGGEST_PROCESSES_TOOL];

/**
 * `review`: null when the model gave none (the build then asks about each part's process as it did before). `lookups`: the web
 * searches made, one line each. `notRead`: what could not be read or measured.
 */
export interface IntakeProcessOptions { review: ProcessReview | null; model: string; lookups: string[]; notRead: string[] }

const words = (raw: unknown, max: number): string => (typeof raw === 'string' ? raw.trim().slice(0, max) : '');

/**
 * Suggests how the parts that were sent could be made, for the review Build and Plan show before their questions
 * (process-options.ts): the drawings and the 3D models are read as Ask reads them (pack-facts.ts), the model may search the web, and it
 * ends in up to four processes for each part, the recommended one first. Through AiBudgetService like every other AI call. Nothing is
 * saved and nothing is created.
 */
@Injectable()
export class IntakeProcessOptionsService {
  constructor(private readonly ai: AiBudgetService, private readonly processes: ProcessesService, private readonly dfm: DfmService) {}

  /**
   * `rawNote`: what the person wrote. `rawKnown`: what the page already read of the parts (the drawing reader's words), as text.
   * `rawReadings`: the drawing readings the page holds, by the part's file (JSON: [{ ref, reading }]): each is judged against every process
   * by code (process-dfm.ts) before the model suggests, the model weighs the findings, and each option shown carries its own.
   */
  async suggest(rawNote: unknown, rawKnown: unknown, rawFiles: unknown, caller: AiCaller, rawReadings?: unknown): Promise<IntakeProcessOptions> {
    const files = attachedFiles(rawFiles);
    if (files.length === 0) throw new BadRequestException({ code: 'no_file', message: 'Attach the files of the parts as "file": drawings, pictures, STEP or Parasolid files, or a zip of them.' });
    const note = words(rawNote, MAX_NOTE_CHARS), known = words(rawKnown, MAX_KNOWN_CHARS);
    const shown = await shownToModel(files, undefined, this.ai.filesMaySend());                                                      // refused here, before any AI is spent
    const choices = await processChoices(this.processes, caller.accessToken);
    const readings = partReadingsFrom(rawReadings);
    const dfmCaller = { userId: caller.userId, token: caller.accessToken };
    // A quick screen of every process (no material match): what the model weighs. The options it then names are judged in full below.
    const screened = await Promise.all(readings.map(async (part) => ({ ref: part.ref, reports: await this.dfm.drawingReports(part.reading, choices.processGroups, dfmCaller, null, { material: false }).catch(() => []) })));
    const card = dfmCard(screened.filter((part) => part.reports.length > 0));

    const session = await this.ai.open(caller, 'drawing_processes');
    // A number from the person's file names never goes into a search.
    const web = new AskWeb(session, privateNumbers(files.map(file => file.originalname)), MAX_OPTION_SEARCHES);
    const given = [
      shown.card,
      `Files sent: ${files.map(file => file.originalname).join(', ')}. Name each part by the file it is from (refs).`,
      ...(known ? [`What was read from the drawings\n${known}`] : []),
      ...(card ? [card] : []),
      `The person wrote: ${note ? `"${note}"` : 'nothing'}`,
    ].filter(Boolean).join('\n\n');
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: [...shown.blocks, { type: 'text', text: given }] }];
    const lookups: string[] = [];
    const nothing = (): IntakeProcessOptions => ({ review: null, model: INTAKE_PROCESS_OPTIONS_MODEL, lookups, notRead: shown.notRead });
    try {
      for (let round = 0; round < MAX_OPTION_ROUNDS; round++) {
        const message = await session.create({
          model: INTAKE_PROCESS_OPTIONS_MODEL,
          // The instruction and the tools are the cached start of every request; what an installation costs differs.
          system: [{ type: 'text', text: PROCESS_OPTIONS_SYSTEM, cache_control: { type: 'ephemeral' } }, { type: 'text', text: processChoicesCard(choices) }, ...(card ? [{ type: 'text' as const, text: DFM_RULE }] : [])],
          output_config: { effort: 'medium' },
          tools: OPTION_TOOLS,
          messages,
        }, { timeout: 180_000, maxRetries: 1 });
        if (message.stop_reason === 'refusal') throw new BadGatewayException('The AI service declined to suggest processes.');
        if (message.stop_reason !== 'tool_use') return nothing();                                 // it gave none
        messages.push({ role: 'assistant', content: message.content });                           // thinking blocks go back unchanged
        const results: Anthropic.ToolResultBlockParam[] = [];
        let review: ProcessReview | null = null;
        for (const call of message.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use')) {
          const answer = (content: string, isError = false): void => { results.push({ type: 'tool_result', tool_use_id: call.id, content, ...(isError ? { is_error: true } : {}) }); };
          if (call.name === SUGGEST_PROCESSES) {
            const checked = processReviewFrom(call.input, choices, web.pages);
            if ('refused' in checked) answer(checked.refused, true);
            else { review = checked.review; answer('Taken.'); }
          } else if (call.name === SEARCH_WEB) {
            const outcome = await web.run(call.input);
            lookups.push(outcome.looked);
            answer(outcome.content, outcome.isError === true);
          } else answer(`There is no tool named ${call.name}.`, true);
        }
        if (review) return { review: await this.withDfm(review, readings, dfmCaller), model: INTAKE_PROCESS_OPTIONS_MODEL, lookups, notRead: shown.notRead };
        // A step that only searches never reaches the person: after the second call the model is told to give the suggestion.
        messages.push({ role: 'user', content: [...results, ...(round >= 1 ? [{ type: 'text' as const, text: OPTIONS_WRAP_UP }] : [])] });
      }
      return nothing();
    } finally {
      session.close();
    }
  }

  /**
   * Each option of the review with its DFM: the part's drawing judged in full (the material too) against that option's process. A part made
   * alike with others is judged by the first of its parts that has a reading; a part with none has no DFM on its options.
   */
  private async withDfm(review: ProcessReview, readings: readonly PartReading[], caller: { userId: string; token: string }): Promise<ProcessReview> {
    if (readings.length === 0) return review;
    const suggestions = await Promise.all(review.suggestions.map(async (suggestion) => {
      const part = readings.find((r) => suggestion.refs.includes(r.ref));
      if (!part) return suggestion;
      const reports = await this.dfm.drawingReports(part.reading, suggestion.options.map((o) => o.processGroup), caller).catch(() => null);
      return reports ? { ...suggestion, options: suggestion.options.map((option, i) => ({ ...option, dfm: optionDfmOf(reports[i]!) })) } : suggestion;
    }));
    return { ...review, suggestions };
  }
}

import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';

import { ASK_SEARCH_WEB_TOOL, AskWeb, SEARCH_WEB } from './ask-web';
import { privateNumbers } from './intake-search';
import { attachedFiles, shownToModel } from './pack-facts';
import { processChoices } from './process-choices';
import {
  DFM_RULE,
  dfmCard,
  optionDfmOf,
  partReadingsFrom,
  type PartReading,
} from './process-dfm';
import {
  PROCESS_OPTIONS_SYSTEM,
  SUGGEST_PROCESSES,
  SUGGEST_PROCESSES_TOOL,
  processChoicesCard,
  processReviewFrom,
  type ProcessReview,
} from './process-options';
import { AiBudgetService, type AiCaller } from '../../common/ai/ai-budget.service';
import { DfmService } from '../dfm/dfm.service';
import { ProcessesService } from '../processes/processes.service';

import type Anthropic from '@anthropic-ai/sdk';

export const INTAKE_PROCESS_OPTIONS_MODEL = 'claude-sonnet-5-5';
export const MAX_OPTION_ROUNDS = 4;
export const MAX_OPTION_SEARCHES = 2;
export const OPTIONS_WRAP_UP = `Enough has been searched. Do not search again: give the suggestion now with ${SUGGEST_PROCESSES}.`;
export const MAX_NOTE_CHARS = 2000,
  MAX_KNOWN_CHARS = 6000;

const OPTION_TOOLS: Anthropic.Tool[] = [ASK_SEARCH_WEB_TOOL, SUGGEST_PROCESSES_TOOL];

export interface IntakeProcessOptions {
  review: ProcessReview | null;
  model: string;
  lookups: string[];
  notRead: string[];
}

const words = (raw: unknown, max: number): string =>
  typeof raw === 'string' ? raw.trim().slice(0, max) : '';

@Injectable()
export class IntakeProcessOptionsService {
  constructor(
    private readonly ai: AiBudgetService,
    private readonly processes: ProcessesService,
    private readonly dfm: DfmService,
  ) {}

  async suggest(
    rawNote: unknown,
    rawKnown: unknown,
    rawFiles: unknown,
    caller: AiCaller,
    rawReadings?: unknown,
  ): Promise<IntakeProcessOptions> {
    const files = attachedFiles(rawFiles);
    if (files.length === 0)
      throw new BadRequestException({
        code: 'no_file',
        message:
          'Attach the files of the parts as "file": drawings, pictures, STEP or Parasolid files, or a zip of them.',
      });
    const note = words(rawNote, MAX_NOTE_CHARS),
      known = words(rawKnown, MAX_KNOWN_CHARS);
    const shown = await shownToModel(files, undefined, this.ai.filesMaySend());
    const choices = await processChoices(this.processes, caller.accessToken);
    const readings = partReadingsFrom(rawReadings);
    const dfmCaller = { userId: caller.userId, token: caller.accessToken };
    const screened = await Promise.all(
      readings.map(async (part) => ({
        ref: part.ref,
        reports: await this.dfm
          .drawingReports(part.reading, choices.processGroups, dfmCaller, null, {
            material: false,
          })
          .catch(() => []),
      })),
    );
    const card = dfmCard(screened.filter((part) => part.reports.length > 0));

    const session = await this.ai.open(caller, 'drawing_processes');
    const web = new AskWeb(
      session,
      privateNumbers(files.map((file) => file.originalname)),
      MAX_OPTION_SEARCHES,
    );
    const given = [
      shown.card,
      `Files sent: ${files.map((file) => file.originalname).join(', ')}. Name each part by the file it is from (refs).`,
      ...(known ? [`What was read from the drawings\n${known}`] : []),
      ...(card ? [card] : []),
      `The person wrote: ${note ? `"${note}"` : 'nothing'}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    const messages: Anthropic.MessageParam[] = [
      { role: 'user', content: [...shown.blocks, { type: 'text', text: given }] },
    ];
    const lookups: string[] = [];
    const nothing = (): IntakeProcessOptions => ({
      review: null,
      model: INTAKE_PROCESS_OPTIONS_MODEL,
      lookups,
      notRead: shown.notRead,
    });
    try {
      for (let round = 0; round < MAX_OPTION_ROUNDS; round++) {
        const message = await session.create(
          {
            model: INTAKE_PROCESS_OPTIONS_MODEL,
            system: [
              {
                type: 'text',
                text: PROCESS_OPTIONS_SYSTEM,
                cache_control: { type: 'ephemeral' },
              },
              { type: 'text', text: processChoicesCard(choices) },
              ...(card ? [{ type: 'text' as const, text: DFM_RULE }] : []),
            ],
            output_config: { effort: 'medium' },
            tools: OPTION_TOOLS,
            messages,
          },
          { timeout: 180_000, maxRetries: 1 },
        );
        if (message.stop_reason === 'refusal')
          throw new BadGatewayException('The AI service declined to suggest processes.');
        if (message.stop_reason !== 'tool_use') return nothing();
        messages.push({ role: 'assistant', content: message.content });
        const results: Anthropic.ToolResultBlockParam[] = [];
        let review: ProcessReview | null = null;
        for (const call of message.content.filter(
          (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
        )) {
          const answer = (content: string, isError = false): void => {
            results.push({
              type: 'tool_result',
              tool_use_id: call.id,
              content,
              ...(isError ? { is_error: true } : {}),
            });
          };
          if (call.name === SUGGEST_PROCESSES) {
            const checked = processReviewFrom(call.input, choices, web.pages);
            if ('refused' in checked) answer(checked.refused, true);
            else {
              review = checked.review;
              answer('Taken.');
            }
          } else if (call.name === SEARCH_WEB) {
            const outcome = await session.traceTool(call.name, call.input, () =>
              web.run(call.input),
            );
            lookups.push(outcome.looked);
            answer(outcome.content, outcome.isError === true);
          } else answer(`There is no tool named ${call.name}.`, true);
        }
        if (review)
          return {
            review: await this.withDfm(review, readings, dfmCaller),
            model: INTAKE_PROCESS_OPTIONS_MODEL,
            lookups,
            notRead: shown.notRead,
          };
        messages.push({
          role: 'user',
          content: [
            ...results,
            ...(round >= 1 ? [{ type: 'text' as const, text: OPTIONS_WRAP_UP }] : []),
          ],
        });
      }
      return nothing();
    } finally {
      session.close();
    }
  }

  private async withDfm(
    review: ProcessReview,
    readings: readonly PartReading[],
    caller: { userId: string; token: string },
  ): Promise<ProcessReview> {
    if (readings.length === 0) return review;
    const suggestions = await Promise.all(
      review.suggestions.map(async (suggestion) => {
        const part = readings.find((r) => suggestion.refs.includes(r.ref));
        if (!part) return suggestion;
        const reports = await this.dfm
          .drawingReports(
            part.reading,
            suggestion.options.map((o) => o.processGroup),
            caller,
          )
          .catch(() => null);
        return reports
          ? {
              ...suggestion,
              options: suggestion.options.map((option, i) => ({
                ...option,
                dfm: optionDfmOf(reports[i]!),
              })),
            }
          : suggestion;
      }),
    );
    return { ...review, suggestions };
  }
}

import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';

import { attachedFiles, shownToModel } from './pack-facts';
import {
  INTAKE_ANSWER_SYSTEM,
  IntakeQuestionError,
  answerFrom,
  questionFrom,
} from './intake-answer';
import {
  WRITE_REPORT,
  WRITE_REPORT_TOOL,
  reportFrom,
  type AskReport,
} from './ask-report';
import { ASK_SEARCH_WEB_TOOL, AskWeb, SEARCH_WEB } from './ask-web';
import { privateNumbers } from './intake-search';
import { INTAKE_TOOLS, IntakeToolRunner, pickedCard, pickedFrom } from './intake-tools';
import { processChoices } from './process-choices';
import {
  SUGGEST_PROCESSES,
  SUGGEST_PROCESSES_TOOL,
  processChoicesCard,
  processReviewFrom,
  type ProcessReview,
} from './process-options';
import { AiBudgetService, type AiCaller } from '../../common/ai/ai-budget.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { BOMsService } from '../boms/boms.service';
import { CalculatorsServiceV2 } from '../calculators/calculators.service';
import { MHRService } from '../mhr/mhr.service';
import { ProcessesService } from '../processes/processes.service';
import { RawMaterialsService } from '../raw-materials/raw-materials.service';
import { VendorsService } from '../vendors/vendors.service';

import type Anthropic from '@anthropic-ai/sdk';

export const INTAKE_ANSWER_MODEL = 'claude-sonnet-5-5';

export interface IntakeAnswer {
  answer: string;
  model: string;
  fileName: string | null;
  lookups: string[];
  notRead: string[];
  report?: AskReport;
  processes?: ProcessReview;
}

const ASK_TOOLS: Anthropic.Tool[] = [
  ...INTAKE_TOOLS,
  ASK_SEARCH_WEB_TOOL,
  WRITE_REPORT_TOOL,
  SUGGEST_PROCESSES_TOOL,
];

export const MAX_LOOKUP_ROUNDS = 6;

@Injectable()
export class IntakeAnswersService {
  constructor(
    private readonly ai: AiBudgetService,
    private readonly materials: RawMaterialsService,
    private readonly rates: MHRService,
    private readonly vendors: VendorsService,
    private readonly processes: ProcessesService,
    private readonly calculators: CalculatorsServiceV2,
    private readonly boms: BOMsService,
    private readonly items: BOMItemsService,
  ) {}

  async ask(
    rawQuestion: unknown,
    rawFiles: unknown,
    caller: AiCaller,
    rawPicked?: unknown,
  ): Promise<IntakeAnswer> {
    let question: string;
    try {
      question = questionFrom(rawQuestion);
    } catch (error) {
      if (error instanceof IntakeQuestionError)
        throw new BadRequestException({ code: 'bad_question', message: error.message });
      throw error;
    }
    const files = attachedFiles(rawFiles);
    const shown = await shownToModel(files, undefined, this.ai.filesMaySend());
    const choices =
      files.length > 0 ? await processChoices(this.processes, caller.accessToken) : null;

    const picked = pickedFrom(rawPicked);
    const tools = new IntakeToolRunner(
      {
        materials: this.materials,
        rates: this.rates,
        vendors: this.vendors,
        processes: this.processes,
        calculators: this.calculators,
        work: { boms: this.boms, items: this.items },
      },
      {
        userId: caller.userId,
        accessToken: caller.accessToken,
        picked: picked.map((pick) => pick.id),
      },
    );
    const asked =
      picked.length > 0 ? `${question}\n\n${pickedCard(picked).join('\n')}` : question;
    const messages: Anthropic.MessageParam[] = [
      {
        role: 'user',
        content:
          files.length > 0
            ? [
                ...shown.blocks,
                { type: 'text', text: shown.card ? `${shown.card}\n\n${asked}` : asked },
              ]
            : asked,
      },
    ];
    const lookups: string[] = [];
    let report: AskReport | undefined;
    let processes: ProcessReview | undefined;
    const session = await this.ai.open(caller, 'drawing_question');
    const web = new AskWeb(
      session,
      privateNumbers(files.map((file) => file.originalname)),
    );
    try {
      for (let round = 0; ; round++) {
        const message = await session.create(
          {
            model: INTAKE_ANSWER_MODEL,
            system: [
              {
                type: 'text',
                text: INTAKE_ANSWER_SYSTEM,
                cache_control: { type: 'ephemeral' },
              },
              ...(choices
                ? [{ type: 'text' as const, text: processChoicesCard(choices) }]
                : []),
            ],
            output_config: { effort: 'medium' },
            tools: ASK_TOOLS,
            ...(round === MAX_LOOKUP_ROUNDS
              ? { tool_choice: { type: 'none' as const } }
              : {}),
            messages,
          },
          { timeout: 120_000, maxRetries: 1 },
        );
        if (message.stop_reason === 'refusal')
          throw new BadGatewayException(
            'The AI service declined to answer this question.',
          );
        if (message.stop_reason !== 'tool_use') {
          const answer = answerFrom(message.content);
          if (answer === null)
            throw new BadGatewayException(
              'The AI service did not return an answer. Ask again, or ask a narrower question.',
            );
          return {
            answer,
            model: INTAKE_ANSWER_MODEL,
            fileName:
              files.length === 0
                ? null
                : files.length === 1
                  ? files[0]!.originalname
                  : `${files.length} files`,
            lookups,
            notRead: shown.notRead,
            ...(report ? { report } : {}),
            ...(processes ? { processes } : {}),
          };
        }
        messages.push({ role: 'assistant', content: message.content });
        const calls = message.content.filter(
          (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
        );
        const results = await Promise.all(
          calls.map(async (call) => {
            if (call.name === WRITE_REPORT) {
              const written = reportFrom(call.input);
              if (written) report = written;
              return {
                looked: '',
                result: {
                  type: 'tool_result' as const,
                  tool_use_id: call.id,
                  content: written
                    ? 'The report is written and shown to the person. Now say in two or three spoken sentences what is in it.'
                    : 'The report had nothing to show. Write it again with sections, or answer in words.',
                  ...(written ? {} : { is_error: true }),
                },
              };
            }
            if (call.name === SUGGEST_PROCESSES) {
              const said = (content: string, isError = false) => ({
                looked: '',
                result: {
                  type: 'tool_result' as const,
                  tool_use_id: call.id,
                  content,
                  ...(isError ? { is_error: true } : {}),
                },
              });
              if (!choices)
                return said(
                  'No part is attached, so there is nothing to review. Say in words how such a part could be made.',
                  true,
                );
              const checked = processReviewFrom(call.input, choices, web.pages);
              if ('refused' in checked) return said(checked.refused, true);
              processes = checked.review;
              return said(
                'The processes are shown to the person as one review: each part with its recommended process first and the alternatives to switch to. Their OK creates the parts and costs them with what they approved. Now say in two or three spoken sentences what you recommend and why.',
              );
            }
            const outcome = await session.traceTool(call.name, call.input, async () =>
              call.name === SEARCH_WEB
                ? await web.run(call.input)
                : await tools.run(call.name, call.input),
            );
            return {
              looked: outcome.looked,
              result: {
                type: 'tool_result' as const,
                tool_use_id: call.id,
                content: outcome.content,
                ...(outcome.isError ? { is_error: true } : {}),
              },
            };
          }),
        );
        lookups.push(...results.map((r) => r.looked).filter(Boolean));
        messages.push({ role: 'user', content: results.map((r) => r.result) });
      }
    } finally {
      session.close();
    }
  }
}

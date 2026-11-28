import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';

import { INTAKE_BRIEF_SCHEMA, INTAKE_BRIEF_SYSTEM, IntakeBriefError, briefFrom, briefPrompt, briefRequestFrom, type BriefRequest, type IntakeBrief } from './intake-brief';
import { AiBudgetService, type AiCaller } from '../../common/ai/ai-budget.service';

/** A few facts out of a few lines of text: the model the page's short answers come from, at its lowest effort. */
export const INTAKE_BRIEF_MODEL = 'claude-sonnet-5-5';

export interface IntakeBriefResult { brief: IntakeBrief; model: string }

/**
 * Reads what a cost needs out of the person's own words, through AiBudgetService like every other AI call: the caller's budget pays
 * for it. Nothing is saved and nothing is created; a brief with nothing in it is a valid answer.
 */
@Injectable()
export class IntakeBriefsService {
  constructor(private readonly ai: AiBudgetService) {}

  async read(raw: unknown, caller: AiCaller): Promise<IntakeBriefResult> {
    let request: BriefRequest;
    try {
      request = briefRequestFrom(raw);                 // refused here, before any AI is spent
    } catch (error) {
      if (error instanceof IntakeBriefError) throw new BadRequestException({ code: 'bad_brief_request', message: error.message });
      throw error;
    }
    const session = await this.ai.open(caller, 'drawing_brief');
    try {
      const message = await session.create({
        model: INTAKE_BRIEF_MODEL,
        system: INTAKE_BRIEF_SYSTEM,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: INTAKE_BRIEF_SCHEMA } },
        messages: [{ role: 'user', content: briefPrompt(request) }],
      }, { timeout: 30_000, maxRetries: 1 });
      if (message.stop_reason === 'refusal') throw new BadGatewayException('The AI service declined to read the request.');
      const answer = message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('');
      try {
        return { brief: briefFrom(JSON.parse(answer), request), model: INTAKE_BRIEF_MODEL };
      } catch (error) {
        if (error instanceof SyntaxError) throw new BadGatewayException('The AI service did not return a brief.');
        throw error;
      }
    } finally {
      session.close();
    }
  }
}

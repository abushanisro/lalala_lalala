import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';

import {
  INTAKE_TITLE_SCHEMA,
  INTAKE_TITLE_SYSTEM,
  IntakeTitleError,
  titleFrom,
  titlePrompt,
} from './intake-title';
import { AiBudgetService, type AiCaller } from '../../common/ai/ai-budget.service';

export const INTAKE_TITLE_MODEL = 'claude-sonnet-5-5';

export interface IntakeTitle {
  title: string;
  model: string;
}

@Injectable()
export class IntakeTitlesService {
  constructor(private readonly ai: AiBudgetService) {}

  async name(raw: unknown, caller: AiCaller): Promise<IntakeTitle> {
    let prompt: string;
    try {
      prompt = titlePrompt(raw);
    } catch (error) {
      if (error instanceof IntakeTitleError)
        throw new BadRequestException({
          code: 'bad_title_request',
          message: error.message,
        });
      throw error;
    }
    const session = await this.ai.open(caller, 'drawing_title');
    try {
      const message = await session.create(
        {
          model: INTAKE_TITLE_MODEL,
          system: INTAKE_TITLE_SYSTEM,
          output_config: {
            effort: 'low',
            format: { type: 'json_schema', schema: INTAKE_TITLE_SCHEMA },
          },
          messages: [{ role: 'user', content: prompt }],
        },
        { timeout: 30_000, maxRetries: 1 },
      );
      const answer = message.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('');
      let title: string | null = null;
      try {
        title = titleFrom(JSON.parse(answer));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      if (message.stop_reason === 'refusal' || title === null)
        throw new BadGatewayException('The AI service did not name the chat.');
      return { title, model: INTAKE_TITLE_MODEL };
    } finally {
      session.close();
    }
  }
}

import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

import type { AiSubject } from './ai-budget.service';

export const AI_CHAT_HEADER = 'x-ai-chat-id';
export const AI_BOM_HEADER = 'x-ai-bom-id';

const one = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

export function aiSubjectOf(headers: Record<string, unknown>): AiSubject {
  const chatId = one(headers[AI_CHAT_HEADER]),
    bomId = one(headers[AI_BOM_HEADER]);
  return { ...(chatId ? { chatId } : {}), ...(bomId ? { bomId } : {}) };
}

export const SpentOn = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AiSubject =>
    aiSubjectOf(
      context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>().headers,
    ),
);

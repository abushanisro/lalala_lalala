import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

import type { AiSubject } from './ai-budget.service';

/** The headers a page names what its AI calls are spent on with. The app's own proxy passes them on (lib/server/bff/forward.ts). */
export const AI_CHAT_HEADER = 'x-ai-chat-id';
export const AI_BOM_HEADER = 'x-ai-bom-id';

const one = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** What the request's headers say its AI calls are spent on. Pure: the budget service checks each id and leaves out what is none. */
export function aiSubjectOf(headers: Record<string, unknown>): AiSubject {
  const chatId = one(headers[AI_CHAT_HEADER]), bomId = one(headers[AI_BOM_HEADER]);
  return { ...(chatId ? { chatId } : {}), ...(bomId ? { bomId } : {}) };
}

/**
 * What a request of the New page is spent on: the chat it was sent in, and the BOM that chat has made once it has made one. A chat
 * reads a drawing and asks its questions before its project exists, so the calls are kept under the chat until then.
 */
export const SpentOn = createParamDecorator((_data: unknown, context: ExecutionContext): AiSubject =>
  aiSubjectOf(context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>().headers));

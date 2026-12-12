import Anthropic from '@anthropic-ai/sdk';
import { HttpException, HttpStatus } from '@nestjs/common';

import { TryAgainLaterException } from '../http/try-again-later.exception';

/**
 * Anthropic's own refusal of a model call, as the person is told it. Without this every refusal reached the person as a 500
 * ("Something went wrong on our side"): a workspace that had reached its usage limit, an account out of credit or an overloaded
 * service all looked like a bug of ours, and every AI step of the New page said only that it failed (2026-12-10).
 *
 * Each answer carries a `code` (GlobalExceptionFilter keeps the message of a 5xx that has one) and says who can act on it. A refusal
 * that is not one of these (a malformed request is our own bug, an abort is the caller's) is given back unchanged: null.
 */
export function aiServiceRefusal(error: unknown): HttpException | null {
  const refusal = refusalOf(error);
  // The SDK's error stays as the cause: the streams that answer with a code of their own (copilot, Cost Studio, planner) read it.
  if (refusal) refusal.cause = error;
  return refusal;
}

/** The SDK's own error behind a refusal aiServiceRefusal made, else the error itself. */
export function aiProviderError(error: unknown): unknown {
  return error instanceof HttpException && error.cause instanceof Anthropic.APIError ? error.cause : error;
}

/** True when the error is the AI service's refusal of a call (aiServiceRefusal), however it is now held. */
export const refusedByAiService = (error: unknown): boolean => refusalOf(aiProviderError(error)) !== null;

function refusalOf(error: unknown): HttpException | null {
  if (!(error instanceof Anthropic.APIError) || error instanceof Anthropic.APIUserAbortError) return null;
  if (error instanceof Anthropic.APIConnectionError) {
    return new HttpException({ code: 'AI_SERVICE_UNREACHABLE', message: 'The AI service could not be reached. Try again in a moment.' }, HttpStatus.SERVICE_UNAVAILABLE);
  }
  const said = providerMessage(error);
  if (/usage limit/i.test(said)) {
    const back = /regain access on ([^.]+?)\s*(?:\.|$)/i.exec(said)?.[1];
    return new HttpException({
      code: 'AI_ACCOUNT_LIMIT',
      message: `The AI service has stopped this server's calls: the usage limit set for its Anthropic workspace is reached${back ? ` (it allows calls again on ${back})` : ''}. An administrator can raise the limit in the Anthropic Console.`,
    }, HttpStatus.SERVICE_UNAVAILABLE);
  }
  if (/credit balance/i.test(said) || error.status === 402) {
    return new HttpException({
      code: 'AI_ACCOUNT_LIMIT',
      message: "The AI service has stopped this server's calls: its Anthropic account has no credit left. An administrator can add credit in the Anthropic Console.",
    }, HttpStatus.SERVICE_UNAVAILABLE);
  }
  if (error.status === 401 || error.status === 403) {
    return new HttpException({ code: 'AI_NOT_AUTHORIZED', message: "The AI service refused this server's API key. An administrator must check the key." }, HttpStatus.SERVICE_UNAVAILABLE);
  }
  if (error.status === 429) return new TryAgainLaterException(HttpStatus.SERVICE_UNAVAILABLE, 'The AI service is at its rate limit just now. Try again in a minute.', 60);
  if (typeof error.status === 'number' && error.status >= 500) {
    return new TryAgainLaterException(HttpStatus.SERVICE_UNAVAILABLE, 'The AI service is overloaded or down just now. Try again in a minute.', 60);
  }
  return null;
}

/** What Anthropic wrote: the message inside its error body, else the SDK's own line ("400 {...}"). */
function providerMessage(error: Error & { error?: unknown }): string {
  const body: unknown = error.error;
  const inner: unknown = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  const said: unknown = typeof inner === 'object' && inner !== null ? (inner as { message?: unknown }).message : undefined;
  return typeof said === 'string' ? said : error.message;
}

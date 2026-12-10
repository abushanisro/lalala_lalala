import { ApiError } from './client';

/**
 * The server's rule for one form field, from a 400 validation refusal. The API sends the messages keyed by the field's own name
 * (problem `errors`, e.g. { name: ['Project name can only contain letters, ...'] }), which the client keeps as the error's details.
 * Undefined for any other error, or when that field broke no rule.
 */
export function serverFieldError(error: unknown, field: string): string | undefined {
  if (!(error instanceof ApiError) || error.statusCode !== 400) {
    return undefined;
  }
  const details: unknown = error.details;
  if (typeof details !== 'object' || details === null || Array.isArray(details)) {
    return undefined;
  }
  const messages = (details as Record<string, unknown>)[field];
  if (Array.isArray(messages) && typeof messages[0] === 'string') {
    return messages[0];
  }
  return typeof messages === 'string' ? messages : undefined;
}

import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type Anthropic from '@anthropic-ai/sdk';
import { PostHog } from 'posthog-node';

// PostHog AI Observability for the Anthropic calls made through AiSession (ai-budget.service.ts).
// The Anthropic client is the app's own (stream helpers, budget accounting), so generations
// are sent with explicit $ai_generation events instead of a wrapper client. Capture is queued
// in memory and sent in the background: it never makes an AI call wait or fail.
//
// Privacy mode: content (prompts, answers, tool inputs and results) is captured by default.
// Set POSTHOG_AI_PRIVACY_MODE=true to leave $ai_input, $ai_output_choices and the span
// input/output state out of every event.

const logger = new Logger('AiObservability');
let warnedMissingToken = false;

export interface GenerationRecord {
  distinctId: string;
  traceId: string;
  sessionId: string | null;
  useCase: string;
  feature: string;
  organizationId?: string;
  params: {
    model: string;
    system?: unknown;
    messages: readonly unknown[];
    tools?: readonly unknown[];
    temperature?: number;
  };
  maxTokens: number;
  message?: Anthropic.Message;
  usage?: Anthropic.Usage;
  latencySeconds: number;
  timeToFirstTokenSeconds?: number;
  streamed: boolean;
  error?: unknown;
}

export interface SpanRecord {
  distinctId: string;
  traceId: string;
  sessionId: string | null;
  name: string;
  input: unknown;
  output?: unknown;
  latencySeconds: number;
  error?: unknown;
}

// Drawings and PDFs travel as base64: keep the block, drop the bytes.
function withoutFileBytes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutFileBytes);
  if (value && typeof value === 'object') {
    const block = value as Record<string, unknown>;
    if (
      (block.type === 'image' || block.type === 'document') &&
      block.source &&
      typeof block.source === 'object' &&
      (block.source as Record<string, unknown>).type === 'base64'
    ) {
      return {
        ...block,
        source: { ...(block.source as object), data: '[file omitted]' },
      };
    }
    return Object.fromEntries(
      Object.entries(block).map(([key, entry]) => [key, withoutFileBytes(entry)]),
    );
  }
  return value;
}

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function httpStatusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

export class AiObserver {
  private readonly client: PostHog | null;
  private readonly privacyMode: boolean;

  constructor(config: ConfigService) {
    const token = config.get<string>('POSTHOG_PROJECT_TOKEN')?.trim();
    this.privacyMode = config.get<string>('POSTHOG_AI_PRIVACY_MODE') === 'true';
    if (!token) {
      if (!warnedMissingToken && process.env.NODE_ENV !== 'production') {
        warnedMissingToken = true;
        logger.warn(
          'POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_PROJECT_TOKEN is configured',
        );
      }
      this.client = null;
      return;
    }
    this.client = new PostHog(token, {
      host: config.get<string>('POSTHOG_HOST')?.trim() || undefined,
    });
  }

  generation(record: GenerationRecord): void {
    if (!this.client) return;
    try {
      const { params, message, usage } = record;
      const failed = record.error !== undefined;
      this.client.captureAi({
        distinctId: record.distinctId,
        event: '$ai_generation',
        properties: {
          $ai_trace_id: record.traceId,
          $ai_session_id: record.sessionId,
          $ai_span_name: record.useCase,
          $ai_model: params.model,
          $ai_provider: 'anthropic',
          ...(this.privacyMode
            ? {}
            : {
                $ai_input: withoutFileBytes([
                  ...(params.system ? [{ role: 'system', content: params.system }] : []),
                  ...params.messages,
                ]),
                $ai_output_choices: message
                  ? [{ role: 'assistant', content: withoutFileBytes(message.content) }]
                  : [],
              }),
          $ai_input_tokens: usage?.input_tokens ?? 0,
          $ai_output_tokens: usage?.output_tokens ?? 0,
          $ai_cache_read_input_tokens: usage?.cache_read_input_tokens ?? 0,
          $ai_cache_creation_input_tokens: usage?.cache_creation_input_tokens ?? 0,
          $ai_latency: record.latencySeconds,
          $ai_stream: record.streamed,
          ...(record.timeToFirstTokenSeconds === undefined
            ? {}
            : { $ai_time_to_first_token: record.timeToFirstTokenSeconds }),
          $ai_max_tokens: record.maxTokens,
          ...(params.temperature === undefined
            ? {}
            : { $ai_temperature: params.temperature }),
          ...(params.tools?.length ? { $ai_tools: params.tools } : {}),
          ...(message?.stop_reason ? { $ai_stop_reason: message.stop_reason } : {}),
          $ai_is_error: failed,
          ...(failed
            ? {
                $ai_error: errorText(record.error),
                ...(httpStatusOf(record.error) === undefined
                  ? {}
                  : { $ai_http_status: httpStatusOf(record.error) }),
              }
            : {}),
          ai_use_case: record.useCase,
          ai_feature: record.feature,
          ...(record.organizationId ? { organization_id: record.organizationId } : {}),
        },
      });
    } catch (error) {
      logger.warn(`AI generation was not sent to PostHog: ${errorText(error)}`);
    }
  }

  span(record: SpanRecord): void {
    if (!this.client) return;
    try {
      const failed = record.error !== undefined;
      this.client.captureAi({
        distinctId: record.distinctId,
        event: '$ai_span',
        properties: {
          $ai_trace_id: record.traceId,
          $ai_session_id: record.sessionId,
          $ai_span_name: record.name,
          ...(this.privacyMode
            ? {}
            : {
                $ai_input_state: withoutFileBytes(record.input),
                $ai_output_state: withoutFileBytes(record.output),
              }),
          $ai_latency: record.latencySeconds,
          $ai_is_error: failed,
          ...(failed ? { $ai_error: errorText(record.error) } : {}),
        },
      });
    } catch (error) {
      logger.warn(`AI span was not sent to PostHog: ${errorText(error)}`);
    }
  }

  async shutdown(): Promise<void> {
    await this.client?.shutdown(3000).catch(() => undefined);
  }
}

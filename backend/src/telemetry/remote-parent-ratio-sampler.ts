import { isSpanContextValid, SamplingDecision, trace, type Attributes, type Context, type Link, type SpanKind } from '@opentelemetry/api';
import type { Sampler, SamplingResult } from '@opentelemetry/sdk-trace';

/**
 * Keeps a ratio of the traces whose parent came from another process. A ratio decided on the trace id is chosen by whoever picks the
 * id, and a caller can pick ids that are always kept; for a remote parent the decision is drawn at random here instead. Every other
 * span follows `inner` (a root is decided on its own, generated id; a local child follows its parent).
 */
export class RemoteParentRatioSampler implements Sampler {
  constructor(
    private readonly ratio: number,
    private readonly inner: Sampler,
    private readonly random: () => number = Math.random,
  ) {}

  shouldSample(context: Context, traceId: string, spanName: string, spanKind: SpanKind, attributes: Attributes, links: Link[]): SamplingResult {
    const parent = trace.getSpanContext(context);
    if (parent && isSpanContextValid(parent) && parent.isRemote) {
      return { decision: this.random() < this.ratio ? SamplingDecision.RECORD_AND_SAMPLED : SamplingDecision.NOT_RECORD };
    }
    return this.inner.shouldSample(context, traceId, spanName, spanKind, attributes, links);
  }

  toString(): string {
    return `RemoteParentRatioSampler{${this.ratio}}`;
  }
}

import { notifyAiUsage } from '@/lib/ai/usage-events';
import type { CostDisplay } from '@/lib/costing/cost-table';
import { sseFrames } from '@/lib/workspace/sse';
import type { StudioView } from '@/lib/workspace/view';

import { BFF_PATH } from './bff';
import { apiClient } from './client';

export interface TurnCostTotals {
  total: number | null;
  material: number | null;
  process: number | null;
  setup: number | null;
  tooling: number | null;
  quote?: number | null;
}
export interface TurnCostRowChange {
  id: string;
  name: string;
  kind: string;
  before: number | null;
  after: number | null;
}

export interface TurnCostChange {
  checkpointId: string;
  bomItemId: string;
  revision: number;
  before: TurnCostTotals;
  after: TurnCostTotals;
  display?: { before: CostDisplay; after: CostDisplay };
  rows: TurnCostRowChange[];
  warnings: string[];
}

export interface PartFeature {
  id: string;
  kind: 'feature' | 'surface';
  label: string;
  occurrences: number[][];
}
export interface ShownFeatures {
  label: string;
  faces: number[][];
  occurrence: number | null;
  ids: string[];
  partial?: true;
}
export interface StudioAbout {
  ids: string[];
  occurrence: number | null;
  label?: string;
}

export type StudioErrorCode =
  | 'rate_limited'
  | 'budget_exhausted'
  | 'upstream_unavailable'
  | 'refused'
  | 'tool_limit'
  | 'cut_short'
  | 'internal';
export type StudioEvent =
  | { type: 'text'; delta: string }
  | {
      type: 'step';
      id: string;
      tool: string;
      title: string;
      state: 'running' | 'done' | 'failed';
      detail?: string;
    }
  | ({ type: 'change'; summary: string } & TurnCostChange)
  | { type: 'question'; text: string; options: string[] }
  | ({ type: 'show' } & ShownFeatures)
  | { type: 'display'; bomItemId: string; currency: string; symbol: string }
  | ({ type: 'view'; bomItemId: string } & StudioView)
  | { type: 'usage' }
  | { type: 'done' }
  | { type: 'error'; code: StudioErrorCode };

export interface StudioMessage {
  role: 'user' | 'assistant';
  content: string;
}

export class StudioTurnError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const REFUSALS: Record<number, string> = {
  401: 'You are signed out. Sign in again.',
  403: 'You may not change this part.',
  404: 'This part is no longer there.',
  429: 'Too many requests just now. Try again in a moment.',
  503: 'The AI is not available just now.',
};

export const costStudioTurnsApi = {
  turn: async (
    body: { bomItemId: string; messages: StudioMessage[]; about?: StudioAbout },
    onEvent: (event: StudioEvent) => void,
    signal: AbortSignal,
  ): Promise<void> => {
    try {
      const response = await fetch(`${BFF_PATH}/cost-studio-turns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal,
        credentials: 'same-origin',
      });
      if (!response.ok || !response.body) {
        const refused = (await response.json().catch(() => null)) as {
          error?: { code?: string; message?: string };
          message?: string;
        } | null;
        throw new StudioTurnError(
          refused?.error?.message ??
            refused?.message ??
            REFUSALS[response.status] ??
            'The chat could not be reached.',
          refused?.error?.code,
        );
      }
      const reader = response.body.getReader(),
        decoder = new TextDecoder('utf-8');
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const read = sseFrames(buffer + decoder.decode(value, { stream: true }));
        buffer = read.rest;
        for (const event of read.events) {
          if ((event as StudioEvent).type === 'usage') notifyAiUsage();
          onEvent(event as StudioEvent);
        }
      }
    } finally {
      notifyAiUsage();
    }
  },
  features: (bomItemId: string) =>
    apiClient.get<{ features: PartFeature[] }>(
      `/cost-studio-features?bomItemId=${encodeURIComponent(bomItemId)}`,
    ),
  restore: (checkpointId: string, force = false) =>
    apiClient.post<TurnCostChange>(
      `/cost-studio-checkpoints/${checkpointId}/restorations`,
      force ? { force: true } : {},
      { timeout: 240_000, retry: false },
    ),
};

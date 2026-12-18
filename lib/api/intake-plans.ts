import { aiSubjectHeaders } from '@/lib/ai/subject';
import { notifyAiUsage } from '@/lib/ai/usage-events';
import { sseFrames } from '@/lib/workspace/sse';

import { BFF_PATH } from './bff';

import type { ProcessReview } from './drawing-readings';

export interface PlanQuestion {
  text: string;
  why: string;
  options: { label: string; why: string }[];
}
export interface PlanSource {
  title: string;
  url: string;
}
export interface PlannedPart {
  name: string;
  processGroup: string;
  materialGrade: string;
  location: string;
  annualVolume: number;
  productionLifeYears: number;
  process?: string;
}
export type PlanDecisionFrom =
  'you' | 'picture' | 'master_data' | 'web' | 'assumed' | 'your_work';
export interface PickedWork {
  id: string;
  name: string;
}
export interface PlanDecision {
  what: string;
  value: string;
  from: PlanDecisionFrom;
  why: string;
}
export interface WrittenPlan {
  part: PlannedPart;
  understood: string;
  decisions: PlanDecision[];
  costing: string;
  open: string[];
  sources: PlanSource[];
}

export interface AssemblyPartContext {
  key: string;
  name: string;
  quantity: number;
  sizeMm: [number, number, number] | null;
  volumeMm3: number | null;
  within: string;
  drawing?: PartDrawing;
}
export interface PartDrawing {
  file: string;
  material: string;
  finish: string;
  weightG: number | null;
  process: string;
  notes: string[];
}
export interface AssemblyContext {
  file: string;
  parts: AssemblyPartContext[];
  partsTotal: number;
}
export interface PlannedAssemblyPart {
  key: string;
  processGroup: string;
  process?: string;
  materialGrade: string;
  why: string;
}
export interface WrittenAssemblyPlan {
  name: string;
  location: string;
  annualVolume: number;
  productionLifeYears: number;
  fallback: { processGroup: string; process?: string; materialGrade: string };
  parts: PlannedAssemblyPart[];
  understood: string;
  decisions: PlanDecision[];
  costing: string;
  open: string[];
  sources: PlanSource[];
}

export interface KeptLookup {
  looked: string;
  found: string;
}
export interface KeptSearch {
  query: string;
  found: string;
  pages: PlanSource[];
}
export interface PlanWork {
  lookups: KeptLookup[];
  searches: KeptSearch[];
}

export type PlanErrorCode =
  | 'rate_limited'
  | 'budget_exhausted'
  | 'upstream_unavailable'
  | 'refused'
  | 'tool_limit'
  | 'cut_short'
  | 'internal';
export type PlanEvent =
  | { type: 'text'; delta: string }
  | {
      type: 'step';
      id: string;
      tool: string;
      title: string;
      state: 'running' | 'done' | 'failed';
      detail?: string;
    }
  | { type: 'question'; question: PlanQuestion }
  | { type: 'processes'; review: ProcessReview }
  | { type: 'plan'; plan: WrittenPlan }
  | { type: 'assembly_plan'; plan: WrittenAssemblyPlan }
  | { type: 'searches'; used: number; sources: PlanSource[] }
  | { type: 'work'; work: PlanWork }
  | { type: 'usage' }
  | { type: 'done' }
  | { type: 'error'; code: PlanErrorCode };

export interface PlanPartContext {
  file: string;
  name: string;
  seen: string;
  unsure: string[];
  materialRead: string;
  sizeRead: string;
  model: string;
  stated: string[];
}
export interface PlanState {
  messages: { role: 'user' | 'assistant'; content: string }[];
  part: PlanPartContext;
  processGroups: string[];
  locations: string[];
  searchesUsed: number;
  sources: PlanSource[];
  webResearch: boolean;
  work?: PlanWork;
  assembly?: AssemblyContext;
  picked?: PickedWork[];
}

export class PlanTurnError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const REFUSALS: Record<number, string> = {
  401: 'You are signed out. Sign in again.',
  413: 'This file is too large to plan from.',
  415: 'This file is not a drawing or a picture.',
  429: 'Too many requests just now. Try again in a moment.',
  503: 'The AI is not available just now.',
};

export const intakePlansApi = {
  turn: async (
    state: PlanState,
    file: File | undefined,
    onEvent: (event: PlanEvent) => void,
    signal: AbortSignal,
  ): Promise<void> => {
    const form = new FormData();
    form.append('state', JSON.stringify(state));
    if (file) form.append('file', file);
    try {
      const response = await fetch(`${BFF_PATH}/intake-plans`, {
        method: 'POST',
        headers: { Accept: 'text/event-stream', ...aiSubjectHeaders() },
        body: form,
        signal,
        credentials: 'same-origin',
      });
      if (!response.ok || !response.body) {
        const refused = (await response.json().catch(() => null)) as {
          error?: { code?: string; message?: string };
          message?: string;
        } | null;
        throw new PlanTurnError(
          refused?.error?.message ??
            refused?.message ??
            REFUSALS[response.status] ??
            'The planner could not be reached.',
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
          if ((event as PlanEvent).type === 'usage') notifyAiUsage();
          onEvent(event as PlanEvent);
        }
      }
    } finally {
      notifyAiUsage();
    }
  },
};

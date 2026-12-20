import { aiSubjectHeaders } from '@/lib/ai/subject';
import { spendingAi } from '@/lib/ai/usage-events';
import { BFF_PATH } from '@/lib/api/bff';
import { apiClient } from '@/lib/api/client';
import { sseFrames } from '@/lib/workspace/sse';

import type { PackBlankSource } from './drawing-packs';

export type ProcessFamily =
  'machining' | 'sheet_metal' | 'casting' | 'forging' | 'plastic_molding' | 'other';

export type DrawingShape =
  | { kind: 'block'; lengthMm: number; widthMm: number; heightMm: number }
  | {
      kind: 'turned';
      segments: { diameterMm: number; lengthMm: number }[];
      boreDiameterMm: number | null;
      boreDepthMm?: number | null;
    }
  | { kind: 'sheet'; lengthMm: number; widthMm: number; thicknessMm: number };

export type DrawingFace = 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'axis';

export interface DrawingHole {
  diameterMm: number;
  depthMm: number | null;
  count: number;
  thread: string | null;
  face?: DrawingFace | null;
}

export interface DrawingFeature {
  kind: 'pocket' | 'bore' | 'slot' | 'step' | 'keyway' | 'flat' | 'groove' | 'other';
  face: DrawingFace | null;
  lengthMm: number | null;
  widthMm: number | null;
  depthMm: number | null;
  through: boolean;
  cornerRadiusMm: number | null;
  count: number;
  stated: string;
  unsure: boolean;
}

export interface DrawingQuestion {
  question: string;
  options: { label: string; reason: string }[];
  recommended: number;
}

export interface DrawingTolerance {
  kind: 'size' | 'geometric';
  stated: string;
  characteristic: string | null;
  nominalMm: number | null;
  diameter: boolean;
  bandMm: number | null;
  fit: string | null;
  count: number;
  unsure: boolean;
}

export interface DrawingReading {
  isDrawing: boolean;
  partName: string | null;
  partNumber: string | null;
  revision: string | null;
  material: string | null;
  units: 'mm' | 'inch' | null;
  quantity: number | null;
  process: { family: ProcessFamily; reason: string } | null;
  shape: DrawingShape | null;
  holes: DrawingHole[];
  features?: DrawingFeature[];
  questions?: DrawingQuestion[];
  tightestToleranceMm: number | null;
  tolerances?: DrawingTolerance[];
  generalTolerance?: string | null;
  dimensionCount?: number | null;
  surfaceFinishRaUm: number | null;
  weightG?: number | null;
  finish?: string | null;
  notes: string[];
  unsure: string[];
}

export interface SheetMetalRead {
  flat: PackBlankSource | null;
  flatWhy: string;
  weightAgrees: boolean | null;
  bends: number;
  inserts: number;
  otherWork: number;
  dxf: boolean;
}

export interface DrawingReadingResult {
  fileName: string;
  model: string;
  reading: DrawingReading;
}

export interface IntakeAnswer {
  answer: string;
  model: string;
  fileName: string | null;
  lookups: string[];
  notRead?: string[];
  report?: AskReport;
  processes?: ProcessReview;
}

export interface ProcessOption {
  processGroup: string;
  why: string;
  available: boolean;
  dfm?: OptionDfm;
}
export interface OptionDfm {
  critical: number;
  major: number;
  minor: number;
  issues: {
    severity: 'critical' | 'major' | 'minor';
    title: string;
    recommendation: string;
  }[];
  unavailable: number;
  missing: number;
}
export interface PartReadingForReview {
  ref: string;
  reading: {
    material: string | null;
    shape: DrawingShape | null;
    holes: DrawingHole[];
    tolerances: DrawingTolerance[];
    generalTolerance: string | null;
    unsure: string[];
  };
}
export interface ProcessSuggestion {
  part: string;
  refs: string[];
  understood: string;
  options: ProcessOption[];
}
export interface ProcessReview {
  suggestions: ProcessSuggestion[];
  sources: { title: string; url: string }[];
}
export interface IntakePartFacts {
  name: string;
  processGroup: string;
  materialRead: string;
  seen: string;
  note: string;
  size?: string;
}
export interface IntakeProcessOptions {
  review: ProcessReview | null;
  model: string;
  lookups: string[];
  notRead: string[];
}

export interface AskReport {
  title: string;
  sections: {
    heading: string;
    paragraphs: string[];
    table?: { columns: string[]; rows: string[][] };
  }[];
  sources: { title: string; url: string }[];
}

export interface IntakePick {
  choice: string;
  why: string;
}
export interface DrawingSizeEstimate {
  size: string;
  why: string;
}
export interface IntakeBrief {
  annualVolume: number | null;
  productionLifeYears: number | null;
  location: string | null;
  process?: Exclude<ProcessFamily, 'other'> | null;
}
export const NO_BRIEF: IntakeBrief = {
  annualVolume: null,
  productionLifeYears: null,
  location: null,
  process: null,
};

export type IntakePickRequest =
  | {
      purpose: 'process' | 'material' | 'volume' | 'life';
      choices: string[];
      part: IntakePartFacts;
    }
  | {
      purpose: 'answer';
      choices: string[];
      question: string;
      said: string;
      recommended?: string;
    }
  | {
      purpose: 'meant';
      choices: string[];
      question: string;
      said: string;
      recommended?: string;
      form: string;
    };

const READ_REFUSALS: Record<number, string> = {
  401: 'You are signed out. Sign in again.',
  413: 'This drawing is too large to read.',
  415: 'This file is not a drawing or a picture.',
  429: 'Too many requests just now. Try again in a moment.',
  503: 'The AI is not available just now.',
};

export const drawingReadingsApi = {
  read: (file: File, note?: string) => {
    const form = new FormData();
    form.append('file', file);
    if (note?.trim()) form.append('note', note.trim());
    return spendingAi(
      apiClient.uploadFiles<DrawingReadingResult>('/drawing-readings', form, {
        timeout: 600_000,
        headers: aiSubjectHeaders(),
      }),
    );
  },
  sizes: (file: File, note?: string) => {
    const form = new FormData();
    form.append('file', file);
    if (note?.trim()) form.append('note', note.trim());
    return spendingAi(
      apiClient.uploadFiles<{ sizes: DrawingSizeEstimate[]; model: string }>(
        '/drawing-readings/sizes',
        form,
        { timeout: 240_000, headers: aiSubjectHeaders() },
      ),
    );
  },
  readSheetMetal: (itemId: string) =>
    spendingAi(
      apiClient.post<SheetMetalRead>(
        `/drawing-readings/parts/${itemId}/sheet-metal`,
        undefined,
        { timeout: 300_000, retry: false, headers: aiSubjectHeaders() },
      ),
    ),
  partSizes: (itemId: string) =>
    spendingAi(
      apiClient.post<{ sizes: DrawingSizeEstimate[]; model: string }>(
        `/drawing-readings/parts/${itemId}/sizes`,
        undefined,
        { timeout: 240_000, retry: false, headers: aiSubjectHeaders() },
      ),
    ),
  readFollowing: (
    file: File,
    note: string | undefined,
    onThought: (text: string) => void,
    left?: AbortSignal,
  ) =>
    spendingAi(
      (async () => {
        const form = new FormData();
        form.append('file', file);
        if (note?.trim()) form.append('note', note.trim());
        const response = await fetch(`${BFF_PATH}/drawing-readings/streams`, {
          method: 'POST',
          headers: { Accept: 'text/event-stream', ...aiSubjectHeaders() },
          body: form,
          credentials: 'same-origin',
          ...(left ? { signal: left } : {}),
        });
        if (!response.ok || !response.body) {
          const refused = (await response.json().catch(() => null)) as {
            error?: { message?: string };
            message?: string;
          } | null;
          throw new Error(
            refused?.error?.message ??
              refused?.message ??
              READ_REFUSALS[response.status] ??
              'The drawing could not be read.',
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
          for (const raw of read.events) {
            const event = raw as {
              type?: string;
              text?: string;
              result?: DrawingReadingResult;
              message?: string;
            };
            if (event.type === 'thinking' && typeof event.text === 'string')
              onThought(event.text);
            else if (event.type === 'reading' && event.result) return event.result;
            else if (event.type === 'error')
              throw new Error(event.message ?? 'The drawing could not be read.');
          }
        }
        throw new Error(
          'The reading stopped before it was finished. Send the drawing again.',
        );
      })(),
    ),
  ask: (
    question: string,
    files: readonly File[] = [],
    picked: readonly { id: string; name: string }[] = [],
  ) => {
    const form = new FormData();
    form.append('question', question);
    for (const file of files) form.append('file', file);
    if (picked.length > 0) form.append('picked', JSON.stringify(picked));
    return spendingAi(
      apiClient.uploadFiles<IntakeAnswer>('/intake-answers', form, {
        timeout: 400_000,
        headers: aiSubjectHeaders(),
      }),
    );
  },
  processOptions: (
    note: string,
    known: string,
    files: readonly File[],
    readings: readonly PartReadingForReview[] = [],
  ) => {
    const form = new FormData();
    if (note.trim()) form.append('note', note.trim());
    if (known.trim()) form.append('known', known.trim());
    if (readings.length > 0) form.append('readings', JSON.stringify(readings));
    for (const file of files) form.append('file', file);
    return spendingAi(
      apiClient.uploadFiles<IntakeProcessOptions>('/intake-process-options', form, {
        timeout: 400_000,
        headers: aiSubjectHeaders(),
      }),
    );
  },
  pick: (body: IntakePickRequest) =>
    spendingAi(
      apiClient.post<{ picks: IntakePick[]; model: string; ruledOut?: string }>(
        '/intake-picks',
        body,
        { timeout: 75_000, retry: false, headers: aiSubjectHeaders() },
      ),
    ),
  brief: (body: { said: string; places: string[] }) =>
    spendingAi(
      apiClient.post<{ brief: IntakeBrief; model: string }>('/intake-briefs', body, {
        timeout: 40_000,
        retry: false,
        headers: aiSubjectHeaders(),
      }),
    ),
  title: (body: { said: string; about: string }) =>
    spendingAi(
      apiClient.post<{ title: string; model: string }>('/intake-titles', body, {
        timeout: 40_000,
        retry: false,
        headers: aiSubjectHeaders(),
      }),
    ),
};

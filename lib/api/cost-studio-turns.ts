import { notifyAiUsage } from "@/lib/ai/usage-events";
import type { CostDisplay } from "@/lib/costing/cost-table";
import { sseFrames } from "@/lib/workspace/sse";
import type { StudioView } from "@/lib/workspace/view";

import { BFF_PATH } from "./bff";
import { apiClient } from "./client";

/** A part's cost per part and what it is made of, in USD as the cost engines stored it (backend cost-studio/cost-change.ts). Null: no cost applied. */
export interface TurnCostTotals { total: number | null; material: number | null; process: number | null; setup: number | null; tooling: number | null; /** The ex-works quote on that total; null when the part's factory has no quote rates on file. */ quote?: number | null }
/** A cost row that is not the same before and after a change. */
export interface TurnCostRowChange { id: string; name: string; kind: string; before: number | null; after: number | null }

/** What a change made from the chat, or the undoing of one, did. Nothing in it is computed by the page or by the model. */
export interface TurnCostChange {
  checkpointId: string;
  bomItemId: string;
  revision: number;
  before: TurnCostTotals;
  after: TurnCostTotals;
  /** How the part's scenario showed that cost before and shows it after: the currency, and what a dollar is in it. Absent in a change kept by an earlier version: dollars. */
  display?: { before: CostDisplay; after: CostDisplay };
  rows: TurnCostRowChange[];
  warnings: string[];
}

/** What of a part its 3D model can show (backend cost-studio/part-features.ts): a recognised feature or a kind of surface, with the faces of each occurrence. */
export interface PartFeature { id: string; kind: "feature" | "surface"; label: string; occurrences: number[][] }
/**
 * What the 3D model beside the chat lights up and zooms to (backend cost-studio/studio-turn.ts): the faces of each occurrence under
 * one name. `occurrence` (counted from 0) is the one to zoom in on, or null for all of them. No faces: nothing is shown.
 */
export interface ShownFeatures {
  label: string; faces: number[][]; occurrence: number | null;
  /** The ids of what is shown (PartFeature.id). What is shown is what is selected: they go back with the next message. */
  ids: string[];
  /**
   * Set when `faces` are only some of the occurrences of `ids` (an entry of a card about one hole of six, or about the places of one
   * design-for-manufacturing finding): an occurrence then counts among `faces`, not among the features' own, so it is not sent back.
   */
  partial?: true;
}
/**
 * What a message is about: the ids of what is selected in the 3D model, the occurrence zoomed in on (counted from 0), and what the
 * selection is named where it was chosen (a feature's own name, or the title of the entry of a card in the chat).
 */
export interface StudioAbout { ids: string[]; occurrence: number | null; label?: string }

export type StudioErrorCode = "rate_limited" | "budget_exhausted" | "upstream_unavailable" | "refused" | "tool_limit" | "cut_short" | "internal";
/** What one turn of the chat beside a part tells the page, in order (backend cost-studio/studio-turn.ts). */
export type StudioEvent =
  | { type: "text"; delta: string }
  | { type: "step"; id: string; tool: string; title: string; state: "running" | "done" | "failed"; detail?: string }
  | ({ type: "change"; summary: string } & TurnCostChange)
  | { type: "question"; text: string; options: string[] }
  | ({ type: "show" } & ShownFeatures)
  /** The part's cost is shown in another currency now (the cost itself is the same): what shows the part reads it again. */
  | { type: "display"; bomItemId: string; currency: string; symbol: string }
  /** A view the chat composed for the panel beside it (backend cost-studio/studio-view.ts). */
  | ({ type: "view"; bomItemId: string } & StudioView)
  | { type: "usage" }
  | { type: "done" }
  | { type: "error"; code: StudioErrorCode };

export interface StudioMessage { role: "user" | "assistant"; content: string }

/** A turn that could not start: the reason in words, with the server's code when it gave one (AI_BUDGET_EXHAUSTED, ...). */
export class StudioTurnError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

const REFUSALS: Record<number, string> = {
  401: "You are signed out. Sign in again.", 403: "You may not change this part.", 404: "This part is no longer there.",
  429: "Too many requests just now. Try again in a moment.", 503: "The AI is not available just now.",
};

export const costStudioTurnsApi = {
  /**
   * POST /cost-studio-turns: one turn of the chat beside a part, read as it streams. Each event is handed to `onEvent` as it arrives;
   * the promise ends with the stream. It goes through the app's own API route like every other call (the session's token is added
   * there), read with fetch because the answer is a stream. Spends the caller's AI budget.
   */
  turn: async (body: { bomItemId: string; messages: StudioMessage[]; about?: StudioAbout }, onEvent: (event: StudioEvent) => void, signal: AbortSignal): Promise<void> => {
    try {
      const response = await fetch(`${BFF_PATH}/cost-studio-turns`, {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify(body), signal, credentials: "same-origin",
      });
      if (!response.ok || !response.body) {
        const refused = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string }; message?: string } | null;
        throw new StudioTurnError(refused?.error?.message ?? refused?.message ?? REFUSALS[response.status] ?? "The chat could not be reached.", refused?.error?.code);
      }
      const reader = response.body.getReader(), decoder = new TextDecoder("utf-8");
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const read = sseFrames(buffer + decoder.decode(value, { stream: true }));
        buffer = read.rest;
        for (const event of read.events) {
          // Each model call of the answer has been recorded when its usage event arrives: the usage on show is read again at once.
          if ((event as StudioEvent).type === "usage") notifyAiUsage();
          onEvent(event as StudioEvent);
        }
      }
    } finally {
      notifyAiUsage();
    }
  },
  /** GET /cost-studio-features: what of the part its 3D model can show. */
  features: (bomItemId: string) => apiClient.get<{ features: PartFeature[] }>(`/cost-studio-features?bomItemId=${encodeURIComponent(bomItemId)}`),
  /** POST /cost-studio-checkpoints/:id/restorations: undo a change. `force` also discards a change made elsewhere since. */
  restore: (checkpointId: string, force = false) =>
    apiClient.post<TurnCostChange>(`/cost-studio-checkpoints/${checkpointId}/restorations`, force ? { force: true } : {}, { timeout: 240_000, retry: false }),
};

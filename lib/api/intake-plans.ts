import { aiSubjectHeaders } from "@/lib/ai/subject";
import { notifyAiUsage } from "@/lib/ai/usage-events";
import { sseFrames } from "@/lib/workspace/sse";

import { BFF_PATH } from "./bff";

import type { ProcessReview } from "./drawing-readings";

/** A question the planner asks: why it matters, and the answers offered, the recommended one first, each with what it rests on (backend intake-plan.ts). */
export interface PlanQuestion { text: string; why: string; options: { label: string; why: string }[] }
export interface PlanSource { title: string; url: string }
/** What the platform creates and costs the part with. Its size, its walls and its features are its CAD file's: none is planned. */
export interface PlannedPart {
  name: string; processGroup: string; materialGrade: string; location: string; annualVolume: number; productionLifeYears: number;
  /** The process of the group the request named ("Vacuum Casting"), as the catalogue lists it; absent: the group's cost engine chooses. */
  process?: string;
}
/** Where a value of the plan comes from: the person, the picture, a Master Data record, a web page, or an assumption. */
export type PlanDecisionFrom = "you" | "picture" | "master_data" | "web" | "assumed" | "your_work";
/** A BOM or a part of the organization's own work the person picked to compare with: its id ("bom:<id>", "part:<id>") and name. */
export interface PickedWork { id: string; name: string }
export interface PlanDecision { what: string; value: string; from: PlanDecisionFrom; why: string }
/** The plan as the person reads it, with the part it creates. It holds no cost: the cost engines compute that once the part is created. */
export interface WrittenPlan { part: PlannedPart; understood: string; decisions: PlanDecision[]; costing: string; open: string[]; sources: PlanSource[] }

/** A CAD file's distinct part as its reading found it (true size from the CAD), by which the planner names it (`key`, its definition id). */
export interface AssemblyPartContext {
  key: string; name: string; quantity: number; sizeMm: [number, number, number] | null; volumeMm3: number | null; within: string;
  /** What the part's own drawing in the pack states, when the pack held one and it was read. */
  drawing?: PartDrawing;
}
/** What a part's drawing states, as the drawing reader read it (backend intake-plan.ts PartDrawing): facts of the part. */
export interface PartDrawing { file: string; material: string; finish: string; weightG: number | null; process: string; notes: string[] }
export interface AssemblyContext { file: string; parts: AssemblyPartContext[]; partsTotal: number }
/** How one part of a CAD file is made, and why. */
export interface PlannedAssemblyPart { key: string; processGroup: string; process?: string; materialGrade: string; why: string }
/** The plan of a CAD file (backend intake-plan.ts): where, how many, for how long, each part's process and material, and the rest's. No size, no cost. */
export interface WrittenAssemblyPlan {
  name: string; location: string; annualVolume: number; productionLifeYears: number;
  fallback: { processGroup: string; process?: string; materialGrade: string };
  parts: PlannedAssemblyPart[];
  understood: string; decisions: PlanDecision[]; costing: string; open: string[]; sources: PlanSource[];
}

/**
 * What the planner did in earlier turns of a plan (backend intake-plan.ts PlanWork): what each lookup found, and each web search
 * with what its pages said. The server tells it as it grows, already within its limits; the page keeps it and sends it back, so a
 * later turn does not look up or search the same things again.
 */
export interface KeptLookup { looked: string; found: string }
export interface KeptSearch { query: string; found: string; pages: PlanSource[] }
export interface PlanWork { lookups: KeptLookup[]; searches: KeptSearch[] }

export type PlanErrorCode = "rate_limited" | "budget_exhausted" | "upstream_unavailable" | "refused" | "tool_limit" | "cut_short" | "internal";
/** What one turn of the planner tells the page, in order. */
export type PlanEvent =
  | { type: "text"; delta: string }
  | { type: "step"; id: string; tool: string; title: string; state: "running" | "done" | "failed"; detail?: string }
  | { type: "question"; question: PlanQuestion }
  /** The processes each part could be made by, for the person to review and approve: the turn ends, as with a question. */
  | { type: "processes"; review: ProcessReview }
  | { type: "plan"; plan: WrittenPlan }
  | { type: "assembly_plan"; plan: WrittenAssemblyPlan }
  | { type: "searches"; used: number; sources: PlanSource[] }
  | { type: "work"; work: PlanWork }
  | { type: "usage" }
  | { type: "done" }
  | { type: "error"; code: PlanErrorCode };

/**
 * What is known of the part when a turn starts (backend intake-plan.ts PlanPartContext). `model` is the name of the part's own CAD
 * file: a part with none is not planned (the server refuses it), as no 3D model is made from a picture or a drawing.
 */
export interface PlanPartContext {
  file: string; name: string; seen: string; unsure: string[]; materialRead: string; sizeRead: string; model: string; stated: string[];
}
export interface PlanState {
  messages: { role: "user" | "assistant"; content: string }[];
  part: PlanPartContext;
  processGroups: string[];
  locations: string[];
  searchesUsed: number;
  sources: PlanSource[];
  webResearch: boolean;
  /** What the planner looked up and searched in earlier turns of this plan. */
  work?: PlanWork;
  /** A CAD file's parts, when the plan is of one: the planner then writes an assembly plan. */
  assembly?: AssemblyContext;
  /** BOMs and parts the person picked to compare with: the planner reads them (read_your_work) and compares, or reuses their process and material. */
  picked?: PickedWork[];
}

/** A turn that could not start: the reason in words, with the server's code when it gave one. */
export class PlanTurnError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

const REFUSALS: Record<number, string> = {
  401: "You are signed out. Sign in again.", 413: "This file is too large to plan from.", 415: "This file is not a drawing or a picture.",
  429: "Too many requests just now. Try again in a moment.", 503: "The AI is not available just now.",
};

export const intakePlansApi = {
  /**
   * POST /intake-plans: one turn of the planner, read as it streams. The state goes as JSON beside the drawing or picture, when
   * there is one. Each event is handed to `onEvent` as it arrives; the promise ends with the stream. It goes through the app's own
   * API route like every other call (the session's token is added there). Spends the caller's AI budget.
   */
  turn: async (state: PlanState, file: File | undefined, onEvent: (event: PlanEvent) => void, signal: AbortSignal): Promise<void> => {
    const form = new FormData();
    form.append("state", JSON.stringify(state));
    if (file) form.append("file", file);
    try {
      const response = await fetch(`${BFF_PATH}/intake-plans`, { method: "POST", headers: { Accept: "text/event-stream", ...aiSubjectHeaders() }, body: form, signal, credentials: "same-origin" });
      if (!response.ok || !response.body) {
        const refused = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string }; message?: string } | null;
        throw new PlanTurnError(refused?.error?.message ?? refused?.message ?? REFUSALS[response.status] ?? "The planner could not be reached.", refused?.error?.code);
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
          if ((event as PlanEvent).type === "usage") notifyAiUsage();
          onEvent(event as PlanEvent);
        }
      }
    } finally {
      notifyAiUsage();
    }
  },
};

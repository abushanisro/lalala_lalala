// The review of processes on the New page (backend process-options.ts): for every part of one upload, the processes that could make
// it, the recommended one first. The person switches where they disagree and approves once; only then are the parts costed, each with
// the process they approved. Pure rules: build.ts and planner.ts carry them out.
import type { ProcessReview, ProcessSuggestion } from "@/lib/api/drawing-readings";

import { modelled, type IntakePlan, type PlanPart } from "./plan";

import type { Entry } from "./conversation";

/** The process a part is costed with, as the review stands before the person changes it: its first one that is costed here. Null: none is. */
export const preselected = (suggestion: ProcessSuggestion): string | null => suggestion.options.find(option => option.available)?.processGroup ?? null;

/** What the person approves when they change nothing: every part's preselected process. */
export const preselection = (review: ProcessReview): (string | null)[] => review.suggestions.map(preselected);

/** What was approved, checked against the review: a process that is not one of a part's available ones is its preselected one. */
export function approvedFrom(review: ProcessReview, chosen: readonly (string | null | undefined)[]): (string | null)[] {
  return review.suggestions.map((suggestion, index) => {
    const asked = chosen[index];
    return suggestion.options.some(option => option.available && option.processGroup === asked) ? asked ?? null : preselected(suggestion);
  });
}

/** A file's name as two readings of one upload write it: without its folders, without the "(as STEP)" of a converted file, in lower case. */
const fileKey = (name: string): string => (name.split("/").pop() ?? name).replace(/ \(as STEP\)$/i, "").trim().toLowerCase();

/** The suggestion that is about a part of the plan: the one that names its drawing or its CAD file; with one part and one suggestion, that one. */
export function suggestionFor(review: ProcessReview, part: Pick<PlanPart, "file" | "model">, parts: number): number {
  const own = new Set([part.file, ...(part.model ? [part.model] : [])].map(fileKey));
  const at = review.suggestions.findIndex(suggestion => suggestion.refs.some(ref => own.has(fileKey(ref))));
  return at >= 0 ? at : parts === 1 && review.suggestions.length === 1 ? 0 : -1;
}

/**
 * The plan with what was approved: each part that has its own CAD file gets the process approved for it, with the reason it was
 * suggested for. `left` are the parts no process could be approved for (none of theirs is costed here): they are created without a
 * cost. A part the review does not speak of is as it was.
 */
export function withApproved(plan: IntakePlan, review: ProcessReview, approved: readonly (string | null)[]): { plan: IntakePlan; left: PlanPart[] } {
  const costed = plan.parts.filter(modelled).length;
  const left: PlanPart[] = [];
  const parts = plan.parts.map(part => {
    if (!modelled(part)) return part;
    const at = suggestionFor(review, part, costed);
    const suggestion = review.suggestions[at];
    if (!suggestion) return part;
    const processGroup = approved[at] ?? null;
    if (processGroup === null) { left.push(part); return { ...part, processGroup: null, grade: null }; }
    const why = suggestion.options.find(option => option.processGroup === processGroup)?.why ?? null;
    // A grade belongs to its process: one chosen for another process is asked for again.
    return { ...part, processGroup, processReason: why ?? part.processReason, ...(part.processGroup === processGroup ? {} : { grade: null }) };
  });
  return { plan: { ...plan, parts }, left };
}

const named = (suggestion: ProcessSuggestion): string => `${suggestion.part}${suggestion.refs.length > 0 ? ` [${suggestion.refs.join(", ")}]` : ""}`;

/** The review as the planner is reminded of it: each part with the processes it was offered, the first the recommended one. */
export function reviewInWords(review: ProcessReview): string {
  return `I gave these processes to review, each part's first my recommendation:\n${review.suggestions.map(suggestion =>
    `- ${named(suggestion)}: ${suggestion.options.map(option => `${option.processGroup}${option.available ? "" : " (not available here)"}`).join(", ")}`).join("\n")}`;
}

/** What the person approved, as they would say it: to the planner, and as the message a build of approved processes begins with. */
export function approvedInWords(review: ProcessReview, approved: readonly (string | null)[]): string {
  return `I approve these processes:\n${review.suggestions.map((suggestion, index) => `- ${named(suggestion)}: ${approved[index] ?? "none of them is costed here, so leave it without a cost"}`).join("\n")}`;
}

/**
 * Whether the planner's review was passed by: the person wrote to the planner instead of approving it, or the plan was written. The
 * planner went on from that, so the review is no longer a thing to approve.
 */
export function passedBy(thread: readonly Entry[], entryId: number): boolean {
  const at = thread.findIndex(entry => entry.id === entryId);
  const entry = thread[at];
  if (entry?.kind !== "processes" || entry.from !== "planner" || entry.approved) return false;
  return thread.slice(at + 1).some(later => later.kind === "user" || later.kind === "plan" || later.kind === "assembly_plan" || later.kind === "question");
}

// The review of processes on the New page (backend process-options.ts): for every part of one upload, the processes that could make
// it, the recommended one first. The person switches where they disagree and approves once; only then are the parts costed, each with
// the process they approved. Pure rules: build.ts and planner.ts carry them out.
import type { ProcessReview, ProcessSuggestion } from "@/lib/api/drawing-readings";

import { shapeSummary, sized, type IntakePlan, type PlanPart } from "./plan";

import type { Entry } from "./conversation";

/**
 * A process as the review names it. A forging and a casting are costed with the machining they leave, so they are offered as what
 * the part goes through: "Forging + Machining", "Sand Casting + Machining". What is approved and costed is the group itself.
 */
export const processName = (group: string): string => (/forging|casting/i.test(group) ? `${group} + Machining` : group);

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

/** Why a process the person typed is among a part's processes: said where the others say why they fit. */
export const TYPED_WHY = "The process you typed for this part.";

/** The review with a process added to one part's options (the one the person typed for it); as it was when the part offers it already. */
export function withProcess(review: ProcessReview, at: number, processGroup: string): ProcessReview {
  const suggestion = review.suggestions[at];
  if (!suggestion || suggestion.options.some(option => option.processGroup === processGroup)) return review;
  const options = [...suggestion.options, { processGroup, why: TYPED_WHY, available: true }];
  return { ...review, suggestions: review.suggestions.map((was, index) => (index === at ? { ...was, options } : was)) };
}

/** A process as it is compared with what a person typed: its letters and digits, in lower case. */
const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The process costed here that a person's words name outright ("stock machining", "Sheet metal"); null when they name none of them so. */
export const processNamed = (typed: string, groups: readonly string[]): string | null =>
  groups.find(group => plain(group) === plain(typed)) ?? groups.find(group => plain(processName(group)) === plain(typed)) ?? null;

/** As many entries as the AI's review may hold (backend process-options.ts MAX_REVIEW_ENTRIES). */
const MAX_READ_ENTRIES = 30;

/**
 * The processes every part is offered when the AI cannot suggest, in this order unless the part says otherwise, each with what it
 * suits. They are the common ways a part is made; the person chooses the one it is made by.
 */
export const COMMON_PROCESSES: readonly { processGroup: string; why: string }[] = [
  { processGroup: "Stock Machining", why: "Cut from bar or plate stock and machined all over: suits most metal parts at any quantity." },
  { processGroup: "Forging", why: "Closed-die forged, then machined: suits strong metal parts made in larger quantities." },
  { processGroup: "Sheet Metal", why: "Cut and bent from sheet: suits a part of one even thickness." },
  { processGroup: "Plastic Molding", why: "Injection molded: suits a plastic part made in larger quantities." },
];

/**
 * The review made without the AI, when it could not suggest processes (it is unavailable, at its limit, or gave none): every part to
 * cost is offered the common processes, the one its drawing was read as first (with the reader's own reason), and Sheet Metal first
 * for a part the drawing sizes as a sheet. The person checks and approves once, so the review never fails and no part is left
 * without a process to cost it by. Null only when there is no part to cost.
 */
export function reviewFromReadings(parts: readonly PlanPart[], groups: readonly string[]): ProcessReview | null {
  const suggestions: ProcessSuggestion[] = parts.filter(sized).slice(0, MAX_READ_ENTRIES).map(part => {
    const read = part.processGroup ? [{ processGroup: part.processGroup, why: part.processReason?.trim() ? part.processReason.trim() : `Its drawing was read as made by ${part.processGroup}.` }] : [];
    const sheet = part.shape?.kind === "sheet" ? COMMON_PROCESSES.filter(option => option.processGroup === "Sheet Metal") : [];
    const options = [...read, ...sheet, ...COMMON_PROCESSES]
      .filter((option, i, all) => all.findIndex(other => other.processGroup === option.processGroup) === i)
      .map(option => ({ ...option, available: groups.includes(option.processGroup) }));
    const material = part.materialRead ? `${part.materialRead}. ` : "";
    return {
      part: part.name,
      refs: [part.file, ...(part.model && part.model !== part.file ? [part.model] : [])],
      understood: `${material}${shapeSummary(part.shape, part.holes)}. The AI could not check these processes against the part: choose the one it is made by.`,
      options,
    };
  });
  return suggestions.length > 0 ? { suggestions, sources: [] } : null;
}

/** A part the review speaks of. A 3D model of a part drawn before keeps that part's process: the review does not speak of it. */
const reviewed = (part: PlanPart): boolean => sized(part) && part.earlier === undefined;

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
  const costed = plan.parts.filter(reviewed).length;
  const left: PlanPart[] = [];
  const parts = plan.parts.map(part => {
    if (!reviewed(part)) return part;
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

/** The review without the parts the person removed from it (`removed`, by the part's place in the review), and their names. */
export function withoutRemoved(review: ProcessReview, removed: readonly boolean[]): { review: ProcessReview; names: string[] } {
  if (!removed.some(Boolean)) return { review, names: [] };
  return {
    review: { ...review, suggestions: review.suggestions.filter((_, at) => removed[at] !== true) },
    names: review.suggestions.filter((_, at) => removed[at] === true).map(suggestion => suggestion.part),
  };
}

/**
 * The plan without the parts the person removed from its review: they are left out of what is made and costed now. A part that is
 * not in the BOM yet is not created; one that is stays there as it is.
 */
export function planWithout(plan: IntakePlan, review: ProcessReview, removed: readonly boolean[]): IntakePlan {
  const costed = plan.parts.filter(reviewed).length;
  return { ...plan, parts: plan.parts.filter(part => !reviewed(part) || removed[suggestionFor(review, part, costed)] !== true) };
}

/** True when the part of this entry of a review came from this file (its drawing or its CAD file). */
export const fromFile = (suggestion: ProcessSuggestion, file: string): boolean => suggestion.refs.some(ref => fileKey(ref) === fileKey(file));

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

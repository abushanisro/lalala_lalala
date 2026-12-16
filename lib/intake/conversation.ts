// The New page's conversation in Build mode: what is said and done, as a list of entries, and the questions the build asks the person
// when a cost needs something only they can say. A question is a small form with one answer (an option, or their own words) that
// the person submits or skips. Everything here is pure: lib/intake/build.ts carries the conversation out.
import type { TurnCostChange, TurnCostRowChange, TurnCostTotals } from "@/lib/api/cost-studio-turns";
import type { AskReport, DrawingReading, DrawingShape, IntakeBrief, IntakePick, ProcessFamily, ProcessReview } from "@/lib/api/drawing-readings";
import type { AssemblyPartContext, PickedWork, WrittenAssemblyPlan, WrittenPlan } from "@/lib/api/intake-plans";
import type { Place, ViewBlock } from "@/lib/workspace/view";

import { hasOwnCad, modelOnly, processGroupFor, shapeSummary, sized, toleranceAsWritten, tolerancesSummary, type IntakePlan, type PlanPart } from "./plan";

import type { IntakeResult, StepState } from "./run";

/**
 * "ask" is a question of Plan mode's planner (planner.ts): its answers are the planner's own, and any typed answer is taken. "overall"
 * is the overall size of a part that has only its drawing, asked when the drawing did not settle it: a part with its own CAD file has its
 * size in the file, and one whose drawing states it is measured from that. It is not "size": a chat kept from an earlier version asked
 * a "size" for a 3D model made from a picture, and such a question is closed when the chat comes back (draft.ts).
 */
export type NeedKind = "overall" | "process" | "grade" | "location" | "volume" | "life" | "ask";
export const NEED_KINDS: readonly NeedKind[] = ["overall", "process", "grade", "location", "volume", "life", "ask"];
/** Something a cost needs that only the person can say: about one part (its drawing's file name), or about the whole job (null). */
export interface Need { kind: NeedKind; part: string | null }
export const needKey = (need: Need): string => `${need.kind}:${need.part ?? ""}`;

export interface Option { value: string; why?: string }
export interface Question {
  need: Need;
  text: string;
  hint: string;
  /** What is offered at once: a few likely answers. */
  options: Option[];
  /** The offered answer the drawing itself supports, if any; else the first the model suggests. */
  pick: string | null;
  /** Every answer there is, for the person's own words to be matched against; empty when the answer is free (a planner's question). */
  choices: string[];
  /** What `choices` is a list of, as its picker is headed: "Stock Machining materials". Absent on a question kept before it was named. */
  list?: string;
  /** What skipping the question means, in words. */
  skip: string;
}
export type Answer = { action: "accept"; value: string } | { action: "skip" };

export type Entry =
  /** `agent`: said to the chat beside a part that was made (lib/workspace/agent.ts), not to the build. */
  | {
    kind: "user"; id: number; text: string; files: File[]; agent?: true;
    /** BOMs and parts of their own work the person picked to compare with (the \"+\" menu). */
    picked?: PickedWork[];
    /** What was selected in the 3D model when it was sent: "Undrafted Faces, 2 of 4". */
    about?: string;
    /** How it was sent, so it can be edited and sent again the same way (lib/intake/edit.ts): to build, to plan, or as a question. */
    via?: "build" | "plan" | "ask";
    /** Said to Plan mode's planner while a plan was being made: a correction, or what to do next (planner.ts). */
    to?: "planner";
  }
  /** What the chat beside a part says, as it is written. `streaming` while more is coming. */
  | { kind: "agent"; id: number; text: string; streaming?: boolean }
  /**
   * A change the chat made to the inputs of a part's cost: the cost before and after as the cost engines stored it, and the
   * checkpoint it is undone by. `undone` once it was.
   */
  | { kind: "change"; id: number; itemId: string; checkpointId: string; summary: string; before: TurnCostTotals; after: TurnCostTotals; display?: TurnCostChange["display"]; rows: TurnCostRowChange[]; warnings: string[]; undone?: boolean }
  /**
   * A view the chat beside a part composed: its title, its blocks as the page draws them, and the revision of the part's applied cost
   * it was made at. `place` says where it is drawn: "chat" as a card right here in the conversation, "panel" (and a view kept by an
   * earlier version, which has none) in the panel beside the chat, opened again from its card. Kept with the conversation.
   */
  | { kind: "view"; id: number; itemId: string; title: string; place?: Place; blocks: ViewBlock[]; revision: number }
  /** A question the chat beside a part asks, with answers to choose from; `answered` once the person replied. */
  | { kind: "ask"; id: number; text: string; options: string[]; answered?: boolean }
  /** `thought`: what the model reasoned while it did the step (its summarized thinking), when it was followed. */
  | { kind: "step"; id: number; key: string; title: string; state: StepState; detail: string; thought?: string }
  /**
   * Kept from an earlier version only: a part that was created before the questions, so a 3D model could be generated from its
   * picture. Nothing writes one now (no model is made from a picture or a drawing), and none is shown; a chat kept in the browser
   * may still hold it, and the part it names stays beside that chat (lib/workspace/workspace.ts).
   */
  | { kind: "model"; id: number; itemId: string; projectId: string; bomId: string; file: string; name: string; state: string; failure?: string }
  /**
   * `points`: what the chat shows in place of `text`, when the text is everything read off a drawing (narrative): the part and its two
   * or three points (narrativePoints). `text` stays the whole reading: the planner and the chat beside a part are told from it.
   */
  | { kind: "say"; id: number; text: string; points?: string }
  /** A report Ask wrote beside its answer: a card in the chat that opens in a panel, to read, copy and download. */
  | { kind: "report"; id: number; report: AskReport }
  /**
   * The processes each part of an upload could be made by, for the person to review and approve once (process-review.ts). `from`
   * says what its OK does: a build goes on to its questions, the planner is told, and after an Ask the parts are created and costed
   * as a build does. `approved`: the process approved for each suggestion, in their order (null where none is costed here).
   */
  | { kind: "processes"; id: number; review: ProcessReview; from: "build" | "planner" | "ask"; approved?: (string | null)[]; removed?: string[] }
  | { kind: "question"; id: number; question: Question; answer: Answer | null }
  /** A plan the planner wrote, for the person to approve or correct. The last one in the conversation is the one that is created. */
  | { kind: "plan"; id: number; written: WrittenPlan }
  /** The plan of a CAD file the planner wrote (its parts as read from the CAD, each part's process and material), for the person to approve or correct. */
  /** `carried`: written in Build, where the file's parts are in the BOM already and the plan is carried out at once (no Create waits). */
  | { kind: "assembly_plan"; id: number; written: WrittenAssemblyPlan; parts: AssemblyPartContext[]; partsTotal: number; carried?: true }
  /** `restored`: it came back with the conversation after a reload, so it is shown and not opened again. */
  | { kind: "result"; id: number; result: IntakeResult; restored?: boolean };

/** Skipping one of these leaves the part with no cost at all, so nothing more is asked about it. */
const NEEDED_FOR_A_COST: readonly NeedKind[] = ["process", "grade"];

/**
 * The next thing to ask, in the order a cost needs them: for each part, its overall size when it has only a drawing that did not settle
 * it, then its process and its material grade (a CAD file has the size and the walls in it; a drawing that states the size is measured
 * from it); then where the parts are made. `closed` are the questions skipped with no recommended answer to take in their place
 * (questionFor): a part whose size is closed has nothing to be measured from and so no cost, and it is created with its drawing; a part
 * with a closed process or grade is created without a cost, so nothing more is asked about it. Once a part can be costed, the job's own
 * questions follow: how many are made a year and for how many years, as the cost of one part follows from both. Null: nothing left
 * to ask.
 */
export function nextNeed(plan: IntakePlan, closed: readonly string[]): Need | null {
  // Every size a drawing leaves open is asked first; a skipped size does not stop the questions, the part just stays uncosted.
  for (const part of plan.parts) {
    const size: Need = { kind: "overall", part: part.file };
    if (!sized(part) && !hasOwnCad(part) && !closed.includes(needKey(size))) return size;
  }
  for (const part of plan.parts) {
    if (NEEDED_FOR_A_COST.some(kind => closed.includes(needKey({ kind, part: part.file })))) continue;
    if (!part.processGroup) return { kind: "process", part: part.file };
    if (!part.grade) return { kind: "grade", part: part.file };
  }
  if (!plan.parts.some(p => p.processGroup && p.grade)) return null;
  const job = (kind: NeedKind): Need => ({ kind, part: null });
  const left = (kind: NeedKind): boolean => !closed.includes(needKey(job(kind)));
  // With no place there is no cost at all, so a skipped place ends the questions.
  if (!plan.location) return left("location") ? job("location") : null;
  if (plan.annualVolume == null && left("volume")) return job("volume");
  if (plan.productionLifeYears == null && left("life")) return job("life");
  return null;
}

const FAMILY_GROUPS: Partial<Record<ProcessFamily, RegExp>> = {
  machining: /machining/i, sheet_metal: /^sheet metal/i, casting: /casting/i, forging: /forging/i, plastic_molding: /mold/i,
};
const COMMON_GROUPS = ["Stock Machining", "Sheet Metal", "Plastic Molding", "Die Casting", "Sand Casting", "Forging"];
/** How many answers a question offers at once: the likeliest first, the rest found by typing. */
const OFFERED = 5;
/** The yearly quantities and the production lives a suggestion is made from; any other is typed. */
export const VOLUMES = ["1", "10", "100", "500", "1,000", "5,000", "10,000", "50,000", "100,000", "500,000", "1,000,000"];
export const LIVES = ["1 year", "2 years", "3 years", "5 years", "7 years", "10 years"];
const USUAL = { volume: ["1,000", "10,000", "50,000", "100,000", "500,000"], life: ["1 year", "3 years", "5 years", "7 years", "10 years"] } as const;
const NO_COST = "Skip, and the part is created without a cost.";
const SKIP_TAKES_PICK = "Skip, and the recommended answer is used.";

/** `stated`: what the database says of the material the part is stated to be made of, when it was looked up there and is not one grade of it. */
export interface Lists { groups: readonly string[]; grades: readonly string[]; locations: readonly string[]; stated?: string }

/**
 * The question for a need, with the answers to offer. `family` and `reason` are what the drawing itself indicated for the part;
 * `suggested` are what is likely: from the model, the overall sizes a drawing that does not state one points to, the processes that
 * make the part or the material grades of a part whose drawing does not name one; for where the parts are made, the place of the
 * person's last parts.
 *
 * A question with a recommended answer is never a dead end: skipping it takes that answer (build.ts answerQuestion), and its card
 * says so. Only a question nothing is known to answer keeps its own skip (the part without a cost, the engine's own figure).
 */
export function questionFor(need: Need, plan: IntakePlan, lists: Lists, read?: { family: ProcessFamily; reason: string } | null, suggested: readonly IntakePick[] = []): Question {
  const question = asked(need, plan, lists, read, suggested);
  return question.pick === null ? question : { ...question, skip: SKIP_TAKES_PICK };
}

function asked(need: Need, plan: IntakePlan, lists: Lists, read: { family: ProcessFamily; reason: string } | null | undefined, suggested: readonly IntakePick[]): Question {
  const part = plan.parts.find(p => p.file === need.part);
  const named = part?.name.trim() ?? "";
  const name = named !== "" ? named : need.part ?? "the part";
  if (need.kind === "overall") {
    // The sizes worked out from the drawing's own dimensions come first, the likeliest recommended; then the ones its stated figures give.
    const estimated = suggested.filter(s => sizeFrom(s.choice) !== null).map(s => ({ value: s.choice, ...(s.why ? { why: s.why } : {}) }));
    const options = [...estimated, ...overallOptions(part).filter(o => !estimated.some(e => e.value === o.value))].slice(0, OFFERED);
    return {
      need, text: `What is the overall size of ${name}?`,
      hint: options.length > 0 ? "The drawing does not state it, so these are estimated from the dimensions it does state. Choose one, or say the size in your own words."
        : "The drawing does not state it. Say it in your own words, like 120 x 80 x 40 mm or Ø80 x 120 mm.",
      options, pick: options[0]?.value ?? null, choices: [], skip: NO_COST,
    };
  }
  if (need.kind === "process") {
    const pattern = read?.family ? FAMILY_GROUPS[read.family] : undefined;
    const likely = pattern ? lists.groups.filter(g => pattern.test(g)) : [];
    // The process the drawing itself supports first, then the ones suggested for this part, then the rest of the drawing's family.
    const ranked = suggested.filter(s => lists.groups.includes(s.choice));
    const drawn = processGroupFor(read?.family, lists.groups);
    const known = [...new Set([...(drawn ? [drawn] : []), ...ranked.map(s => s.choice), ...likely])];
    const offered = (known.length > 0 ? known : COMMON_GROUPS.filter(g => lists.groups.includes(g))).slice(0, OFFERED);
    const pick = drawn ?? ranked[0]?.choice ?? null;
    const whyOf = (value: string): string | undefined => (value === drawn && read?.reason ? read.reason : ranked.find(s => s.choice === value)?.why);
    return {
      need, text: `Which process makes ${name}?`,
      hint: ranked.length > 0 ? "These fit what the part is, the likeliest first. Choose the one that is used, or type another process."
        : likely.length > 1 ? "The drawing points to this family of processes. Choose the one that is used." : "Choose one, or type another process.",
      options: offered.map(value => { const why = whyOf(value); return { value, ...(why ? { why } : {}) }; }),
      pick: pick && offered.includes(pick) ? pick : null, choices: [...lists.groups], skip: NO_COST,
    };
  }
  if (need.kind === "grade") {
    // A grade the database itself names for the stated material is taken before this is asked (build.ts): what is offered here is what
    // the database could not decide, the closest first. Each is a grade of the database, with why it is offered.
    const likely = suggested.filter(s => lists.grades.includes(s.choice));
    const pick = likely[0]?.choice ?? null;
    const words = (part?.materialRead ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
    const near = words.length > 0 ? lists.grades.filter(g => words.some(w => g.toLowerCase().includes(w))) : [];
    const offered = [...new Set([...likely.map(s => s.choice), ...near])].slice(0, OFFERED);
    const whyOf = (value: string): string | undefined => {
      const why = likely.find(s => s.choice === value)?.why;
      return why === undefined ? undefined : lists.stated ? why : `Suggested. ${why}`.trim();
    };
    const search = `type one to search the ${part?.processGroup ?? "process"} materials`;
    // A part that is only its 3D model has no drawing to name its material.
    const source = part && modelOnly(part) ? "Its 3D model names no material." : "The drawing names no material.";
    return {
      need, text: `Which material is ${name} made of?`,
      hint: part?.materialRead ? `The drawing says "${part.materialRead}". ${lists.stated ?? "Choose the grade it means, or type one to search."}`
        : likely.length > 0 ? `${source} These are suggested: choose one, or ${search}.`
          : `${source} Type a grade to search the ${part?.processGroup ?? "process"} materials.`,
      options: offered.map(value => { const why = whyOf(value); return { value, ...(why ? { why } : {}) }; }),
      pick, choices: [...lists.grades], ...(part?.processGroup ? { list: `${part.processGroup} materials` } : {}), skip: NO_COST,
    };
  }
  if (need.kind === "volume" || need.kind === "life") {
    // The numbers suggested for this part, the likeliest picked; with no suggestion, the usual ones and nothing picked. They are
    // offered smallest first and by themselves: a number needs no sentence under it, and out of order it reads as a mistake.
    const ladder = need.kind === "volume" ? VOLUMES : LIVES;
    const likely = suggested.map(s => s.choice).filter(choice => ladder.includes(choice)).slice(0, OFFERED);
    const offered = likely.length > 0 ? ladder.filter(value => likely.includes(value)) : USUAL[need.kind];
    const asked = need.kind === "volume"
      ? { text: "How many are made in a year?", hint: "Choose a quantity, or type the number.", skip: "Skip, and it is costed with no yearly quantity: as a batch of one." }
      : { text: "For how many years are they made?", hint: "Choose it, or type the number of years.", skip: "Skip, and the engine's own production life is used." };
    return { need, ...asked, options: offered.map(value => ({ value })), pick: likely[0] ?? null, choices: [...ladder] };
  }
  // The place of the person's last parts is offered first and picked: one press of Submit when it is the same again.
  const last = suggested.find(s => lists.locations.includes(s.choice));
  const places = [...new Set([...(last ? [last.choice] : []), ...lists.locations])].slice(0, OFFERED);
  return {
    need, text: "Where are the parts made?", hint: "The cost uses this place's machine and labour rates.",
    options: places.map(value => ({ value, ...(value === last?.choice && last.why ? { why: last.why } : {}) })), pick: last?.choice ?? null, choices: [...lists.locations],
    skip: "Skip, and the parts are created without a cost.",
  };
}

/**
 * The one of `choices` the person's words name: the same text whatever its case, else the only choice that holds every word typed.
 * When none or several do, why not (the first few are named, so the next try can be exact).
 */
export function matchChoice(typed: string, choices: readonly string[]): { value: string } | { error: string } {
  const text = typed.trim().toLowerCase();
  if (text === "") return { error: "Choose an answer, or type one." };
  const exact = choices.find(c => c.toLowerCase() === text);
  if (exact) return { value: exact };
  const words = text.split(/\s+/);
  const holding = choices.filter(c => words.every(w => c.toLowerCase().includes(w)));
  if (holding.length === 1 && holding[0]) return { value: holding[0] };
  if (holding.length === 0) return { error: `Nothing here is called "${typed.trim()}".` };
  return { error: `Several match "${typed.trim()}": ${holding.slice(0, 4).join("; ")}${holding.length > 4 ? "; and more" : ""}. Type more of the name.` };
}

/** A question whose answers are a list, where words that match none by spelling may still mean one of them (asked of the model). */
/**
 * How the page reads the answer to a question that is answered with a value and not a name on a list: told to the model, which writes
 * what a person's own words mean in it ("sixty by forty by twenty", "you decide", "the second one"). Null: the answer is one of a list.
 */
export function answerForm(question: Question): string | null {
  const { kind } = question.need;
  if (kind === "overall") return 'A size in millimetres, in digits: "L x W x H mm" for a block, largest first (like "120 x 80 x 40 mm"), or "ØD x L mm" for a part that is round about one axis (like "Ø80 x 120 mm").';
  if (kind === "volume") return 'How many are made in a year: a whole number in digits, like "10000".';
  if (kind === "life") return 'For how many years it is made: a number of years in digits, like "3" or "1.5".';
  return null;
}

export const answeredFromList = (question: Question): boolean => ["process", "grade", "location"].includes(question.need.kind) && question.choices.length > 0;
/** Typed words that are no listed answer and part of none: the case another spelling or an abbreviation makes ("aluminium", "PP"). */
export const matchesNone = (typed: string, choices: readonly string[]): boolean => {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return words.length > 0 && !choices.some(c => words.every(w => c.toLowerCase().includes(w)));
};

const TIMES: Record<string, number> = { k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, million: 1e6, mn: 1e6, m: 1e6, crore: 1e7, crores: 1e7 };
/** A quantity as people write it: "10000", "10,000", "10k", "1.5 lakh", "2 million". Null when the words hold no number of parts. */
export function quantityFrom(typed: string): number | null {
  const found = /(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?|million|mn|m|crores?)?(?![a-z])/i.exec(typed);
  if (!found) return null;
  const quantity = Number((found[1] ?? "").replace(/,/g, "")) * (TIMES[(found[2] ?? "").toLowerCase()] ?? 1);
  return Number.isFinite(quantity) && quantity >= 1 && quantity <= 1e9 ? Math.round(quantity) : null;
}

const yearsSaid = (years: number): string => `${years} ${years === 1 ? "year" : "years"}`;

/**
 * The plan with what the person's own words state about the whole job (where it is made, how many a year, for how many years), and
 * each thing taken, in words. What is stated is not asked for again. A place is taken only when it is one the parts can be made in.
 */
export function withBrief(plan: IntakePlan, brief: IntakeBrief, locations: readonly string[], groups: readonly string[] = []): { plan: IntakePlan; taken: string[] } {
  const location = brief.location !== null && locations.includes(brief.location) ? brief.location : null;
  const { annualVolume, productionLifeYears } = brief;
  // How the person says the part is made rules over what the picture suggests: they know how their part is made. It is not asked.
  const processGroup = brief.process ? processGroupFor(brief.process, groups) : null;
  const parts = processGroup ? plan.parts.map(part => ({ ...part, processGroup, processReason: `You wrote how it is made: ${processGroup}.` })) : plan.parts;
  return {
    plan: { ...plan, parts, ...(location ? { location } : {}), ...(annualVolume !== null ? { annualVolume } : {}), ...(productionLifeYears !== null ? { productionLifeYears } : {}) },
    taken: [
      ...(processGroup && plan.parts.length > 0 ? [`made by ${processGroup}`] : []),
      ...(location ? [`made in ${location}`] : []),
      ...(annualVolume !== null ? [`${annualVolume.toLocaleString("en-US")} a year`] : []),
      ...(productionLifeYears !== null ? [`made for ${yearsSaid(productionLifeYears)}`] : []),
    ],
  };
}

/**
 * The overall sizes a ring or shaft drawing's own dimensions suggest, to pick from instead of typing: its largest stated diameter with
 * each distinct stated length, the longest first. None when the drawing states no diameter (a block is typed).
 */
function overallOptions(part: PlanPart | undefined): Option[] {
  const sizes = (part?.tolerances ?? []).filter(t => t.kind === "size" && t.nominalMm !== null && t.nominalMm > 0);
  const across = Math.max(0, ...sizes.filter(t => t.diameter).map(t => t.nominalMm ?? 0));
  if (across <= 0) return [];
  const lengths = [...new Set(sizes.filter(t => !t.diameter).map(t => t.nominalMm ?? 0))].sort((a, b) => b - a).slice(0, 3);
  return lengths.map(length => ({ value: `Ø${across} x ${length} mm`, why: `The largest diameter (Ø${across}) and a length (${length}) the drawing states.` }));
}

/** The longest side a part is taken to have, mm: a typed size past it is a mistake, not a part. */
const SIZE_MAX_MM = 20_000;

/**
 * A part's overall size as a person types it: three sizes (a block, largest first: "584 x 584 x 417 mm", "23 x 23 x 16.4 in") or a
 * diameter and a length ("Ø80 x 120", "dia 80 x 120 mm"). Millimetres unless inches or centimetres are written. Null when the words
 * hold neither.
 */
export function sizeFrom(typed: string): DrawingShape | null {
  const text = typed.trim();
  const numbers = [...text.matchAll(/\d+(?:\.\d+)?|\.\d+/g)].map(m => Number(m[0]));
  const scale = /\d\s*("|in\b|inch|inches)|\b(in|inch|inches)\b/i.test(text) ? 25.4 : /\bcm\b/i.test(text) ? 10 : 1;
  const mm = numbers.map(n => Math.round(n * scale * 1000) / 1000);
  if (mm.some(n => !(n > 0 && n <= SIZE_MAX_MM))) return null;
  if (/[Øø⌀]|\bdia(meter)?\b|\bd\s*\d/i.test(text) && mm.length === 2) {
    const [diameterMm = 0, lengthMm = 0] = mm;
    return { kind: "turned", segments: [{ diameterMm, lengthMm }], boreDiameterMm: null, boreDepthMm: 0 };
  }
  if (mm.length !== 3) return null;
  const [lengthMm = 0, widthMm = 0, heightMm = 0] = [...mm].sort((a, b) => b - a);
  return { kind: "block", lengthMm, widthMm, heightMm };
}

/** The plan with the person's answer in it, or why the answer cannot be used. */
export function applyAnswer(plan: IntakePlan, question: Question, value: string): { plan: IntakePlan; said: string } | { error: string } {
  const { need } = question;
  const setPart = (change: Partial<PlanPart>): IntakePlan => ({ ...plan, parts: plan.parts.map(p => (p.file === need.part ? { ...p, ...change } : p)) });
  if (need.kind === "overall") {
    const shape = sizeFrom(value);
    if (!shape) return { error: "That holds no size I can use. Say it like 120 x 80 x 40 mm or Ø80 x 120 mm, or choose one above." };
    const part = plan.parts.find(p => p.file === need.part);
    const said = shapeSummary(shape, part?.holes ?? []);
    // An offered size is an estimate, not what the drawing states or the person measured: that goes with the part, to be checked.
    const offered = question.options.find(option => option.value === value.trim());
    if (!offered) return { plan: setPart({ shape }), said };
    const note = `Overall size taken as ${said}: an estimate, as the drawing does not state it. ${offered.why ?? ""}`.trim();
    return { plan: setPart({ shape, sizeEstimated: true, unsure: [...(part?.unsure ?? []), note] }), said: `${said} (estimated)` };
  }
  if (need.kind === "volume") {
    const annualVolume = quantityFrom(value);
    if (annualVolume === null) return { error: "Type how many are made in a year as a number, like 10000, 10k or 1 lakh." };
    return { plan: { ...plan, annualVolume }, said: `${annualVolume.toLocaleString("en-US")} a year` };
  }
  if (need.kind === "life") {
    const number = Number(/\d+(?:\.\d+)?/.exec(value)?.[0] ?? NaN);
    const years = /month/i.test(value) ? Math.round((number / 12) * 100) / 100 : number;   // "18 months" is a year and a half
    if (!(years >= 0.1 && years <= 100)) return { error: "Type the number of years it is made for, between 0.1 and 100." };
    return { plan: { ...plan, productionLifeYears: years }, said: yearsSaid(years) };
  }
  const matched = matchChoice(value, question.choices);
  if ("error" in matched) return matched;
  if (need.kind === "process") return { plan: setPart({ processGroup: matched.value, grade: null }), said: matched.value };
  if (need.kind === "grade") return { plan: setPart({ grade: matched.value }), said: matched.value };
  return { plan: { ...plan, location: matched.value }, said: matched.value };
}

/**
 * Everything that was seen on one drawing, in words, from the reading's own findings: every tolerance it states and every point that
 * was not clear. It is what the planner, the chat beside a part and the chat's naming are told. The chat itself shows the reading's
 * points instead (narrativePoints): a paragraph of this length is hard to read there.
 */
export function narrative(reading: DrawingReading, file: string): string {
  if (!reading.isDrawing) return `${file} is not a drawing or a picture of a manufactured part, so it is left out.`;
  const what = reading.partName ? `This is ${reading.partName}${reading.partNumber ? ` (${reading.partNumber})` : ""}.` : "This is a picture of a part.";
  const made = reading.process ? ` ${reading.process.reason}` : "";
  const material = reading.material ? ` Material on the drawing: ${reading.material}.` : " It names no material.";
  const size = reading.shape ? ` Overall: ${shapeSummary(reading.shape, reading.holes)}.` : " It gives no overall size.";
  const stated = tolerancesSummary(reading);
  const tolerances = stated ? ` Tolerances: ${stated}.` : "";
  const unsure = reading.unsure.length > 0 ? ` Not clear to me: ${reading.unsure.join(" ")}` : "";
  return `${what}${made}${material}${size}${tolerances}${unsure}`;
}

/** The longest a value written on a drawing may be inside a point before it is cut at a word: a point stays one short line. */
const POINT_VALUE_MAX = 48;

/** A value as the drawing writes it, on one line and without its closing mark, cut at a word when it is longer than `max`. */
function inFewWords(text: string, max = POINT_VALUE_MAX): string {
  const line = text.replace(/\s+/g, " ").trim().replace(/[.;:,]+$/, "");
  if (line.length <= max) return line;
  const cut = line.lastIndexOf(" ", max);
  return `${line.slice(0, cut > max / 2 ? cut : max).replace(/[.;:,\s]+$/, "")}…`;
}
/** One sentence of a point: closed with a full stop, unless it was cut short. */
const closed = (words: string): string => (words.endsWith("…") ? words : `${words}.`);
/** A general tolerance note without the words every such note opens with, so that its few words are the tolerance itself. */
const generalClass = (note: string): string => note.replace(/\s+/g, " ").trim().replace(/^unless otherwise (?:specified|stated|noted)[:,]? ?/i, "");
/** A band or a roughness as it was read: a few thousandths of a millimetre must not be rounded away. */
const exact = (value: number): string => String(Number(value.toFixed(4)));

/**
 * What the chat shows of one drawing: the part on a first line, then at most three points of one short line each, in the order a
 * person needs them. The material and the overall size; the tightest tolerance the drawing calls for (with none, its surface finish)
 * and its general tolerance in a few words; and how many points are to check, with the first of them named: a tolerance that could not
 * be read clearly before what the reader was unsure of, as the whole reading has them. Every tolerance and every unclear point in
 * full is in `narrative`.
 */
export function narrativePoints(reading: DrawingReading, file: string): string {
  if (!reading.isDrawing) return narrative(reading, file);
  const what = reading.partName ? inFewWords(`${reading.partName}${reading.partNumber ? ` (${reading.partNumber})` : ""}`, 90) : "A picture of a part";

  const material = reading.material ? `Material: ${closed(inFewWords(reading.material))}` : "";
  // A form that cannot be told as a size (one kept from an earlier version) is no size, as shapeSummary has it.
  const sized = shapeSummary(reading.shape, reading.holes);
  const size = sized === shapeSummary(null, []) ? "" : `Size: ${sized}.`;
  const given = material && size ? `${material} ${size}` : material ? `${material} No overall size given.` : size ? `No material named. ${size}` : "No material and no overall size given.";

  // One tolerance, not the list: the narrowest band among those read clearly, or the first of them when none has a band to compare.
  const clear = (reading.tolerances ?? []).filter(t => !t.unsure);
  const tightest = clear.filter(t => t.bandMm !== null).sort((a, b) => (a.bandMm ?? 0) - (b.bandMm ?? 0))[0];
  const stated = tightest ?? clear[0];
  const demand = stated ? `${tightest ? "Tightest tolerance" : "Tolerance"}: ${closed(inFewWords(toleranceAsWritten(stated)))}`
    : reading.tightestToleranceMm != null ? `Tightest tolerance band: ${exact(reading.tightestToleranceMm)} mm.`
      : reading.surfaceFinishRaUm != null ? `Surface finish: Ra ${exact(reading.surfaceFinishRaUm)} µm.`
        : reading.finish ? `Finish: ${closed(inFewWords(reading.finish))}` : "";
  const general = reading.generalTolerance ? inFewWords(generalClass(reading.generalTolerance), 40) : "";
  const called = [demand, general ? `${demand ? "General" : "General tolerance"}: ${closed(general)}` : ""].filter(Boolean).join(" ");

  const open = [...(reading.tolerances ?? []).filter(t => t.unsure).map(toleranceAsWritten), ...reading.unsure];
  const check = open.length === 0 ? "" : `${open.length === 1 ? "1 point to check:" : `${open.length} points to check, first:`} ${closed(inFewWords(open[0] ?? "", 60))}`;

  return [what, ...[given, called, check].filter(Boolean).map(point => `- ${point}`)].join("\n");
}

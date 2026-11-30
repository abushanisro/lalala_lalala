// The New page's conversation in Build mode: what is said and done, as a list of entries, and the questions the build asks the person
// when a cost needs something only they can say. A question is a small form with one answer (an option, or their own words) that
// the person submits or skips. Everything here is pure: lib/intake/build.ts carries the conversation out.
import type { TurnCostChange, TurnCostRowChange, TurnCostTotals } from "@/lib/api/cost-studio-turns";
import type { DrawingReading, DrawingShape, IntakeBrief, IntakePick, ProcessFamily } from "@/lib/api/drawing-readings";
import type { AssemblyPartContext, PickedWork, WrittenAssemblyPlan, WrittenPlan } from "@/lib/api/intake-plans";

import { gradeFor, modelled, processGroupFor, shapeSummary, sketchWords, type IntakePlan, type PlanPart } from "./plan";

import type { IntakeResult, StepState } from "./run";

/** "ask" is a question of Plan mode's planner (planner.ts): its answers are the planner's own, and any typed answer is taken. */
export type NeedKind = "process" | "size" | "wall" | "grade" | "location" | "volume" | "life" | "ask";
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
  /** Every answer there is, for the person's own words to be matched against; empty when the answer is free (a size). */
  choices: string[];
  /** What skipping the question means, in words. */
  skip: string;
}
export type Answer = { action: "accept"; value: string } | { action: "skip" };

export type ModelState = "making" | "ready" | "failed" | "used" | "unused";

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
  | { kind: "change"; id: number; itemId: string; checkpointId: string; summary: string; before: TurnCostTotals; after: TurnCostTotals; rows: TurnCostRowChange[]; warnings: string[]; undone?: boolean; model?: TurnCostChange["model"] }
  /** A question the chat beside a part asks, with answers to choose from; `answered` once the person replied. */
  | { kind: "ask"; id: number; text: string; options: string[]; answered?: boolean }
  | { kind: "step"; id: number; key: string; title: string; state: StepState; detail: string }
  /**
   * A part's 3D model, made from its picture before anything is asked (build.ts): being made, ready for the person to use or have
   * made again, or failed. `used` once they chose to cost the part from it where that is sound; `unused` once they went on without it.
   */
  | { kind: "model"; id: number; itemId: string; projectId: string; bomId: string; file: string; name: string; state: ModelState; failure?: string }
  | { kind: "say"; id: number; text: string }
  | { kind: "question"; id: number; question: Question; answer: Answer | null }
  /** A plan the planner wrote, for the person to approve or correct. The last one in the conversation is the one that is created. */
  | { kind: "plan"; id: number; written: WrittenPlan }
  /** The plan of a CAD file the planner wrote (its parts as read from the CAD, each part's process and material), for the person to approve or correct. */
  /** `carried`: written in Build, where the file's parts are in the BOM already and the plan is carried out at once (no Create waits). */
  | { kind: "assembly_plan"; id: number; written: WrittenAssemblyPlan; parts: AssemblyPartContext[]; partsTotal: number; carried?: true }
  /** `restored`: it came back with the conversation after a reload, so it is shown and not opened again. */
  | { kind: "result"; id: number; result: IntakeResult; restored?: boolean };

/** A moulded or cast part is usually a shell, not a solid: costed as the block that encloses it, it would weigh many times too much. */
export const hollowProne = (processGroup: string | null): boolean => /mold|casting/i.test(processGroup ?? "");

/** Skipping one of these leaves the part with no cost at all, so nothing more is asked about it. */
const NEEDED_FOR_A_COST: readonly NeedKind[] = ["process", "size", "grade"];

/**
 * The next thing to ask, in the order a cost needs them: for each part its process, its size when the drawing gives none, whether it
 * is hollow when it is moulded or cast and known only as a block, and its material grade; then where the parts are made. `closed` are
 * the questions already skipped or settled without changing the plan: a part with a skipped process, size or grade is created without
 * a cost, so nothing more is asked about it. Once a part can be costed, the job's own questions follow: how many are made a year and
 * for how many years, as the cost of one part follows from both. Null: nothing left to ask.
 */
export function nextNeed(plan: IntakePlan, closed: readonly string[]): Need | null {
  for (const part of plan.parts) {
    if (NEEDED_FOR_A_COST.some(kind => closed.includes(needKey({ kind, part: part.file })))) continue;
    if (!part.processGroup) return { kind: "process", part: part.file };
    // A part with its own 3D model (a STEP given with its drawing) has its size and its walls in the model: neither is asked.
    if (!modelled(part)) return { kind: "size", part: part.file };
    const wall: Need = { kind: "wall", part: part.file };
    if (part.model === undefined && part.shape?.kind === "block" && hollowProne(part.processGroup) && !closed.includes(needKey(wall))) return wall;
    if (!part.grade) return { kind: "grade", part: part.file };
  }
  if (!plan.parts.some(p => modelled(p) && p.processGroup && p.grade)) return null;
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
const COMMON_GROUPS = ["Machining", "Sheet Metal", "Plastic Molding", "Die Casting", "Sand Casting", "Forging"];
/** How many answers a question offers at once: the likeliest first, the rest found by typing. */
const OFFERED = 5;
/** The yearly quantities and the production lives a suggestion is made from; any other is typed. */
export const VOLUMES = ["1", "10", "100", "500", "1,000", "5,000", "10,000", "50,000", "100,000", "500,000", "1,000,000"];
export const LIVES = ["1 year", "2 years", "3 years", "5 years", "7 years", "10 years"];
const USUAL = { volume: ["1,000", "10,000", "50,000", "100,000", "500,000"], life: ["1 year", "3 years", "5 years", "7 years", "10 years"] } as const;
const NO_COST = "Skip, and the part is created without a cost.";
/** The answer that says a part is not hollow. */
export const SOLID = "Solid";
/** The wall thicknesses offered for a hollow part; any other is typed. With Solid they are what a wall is suggested from. */
export const WALLS = ["1.5 mm", "2 mm", "2.5 mm", "3 mm", "4 mm"];
/** A block's overall size in words, as the person gave it. */
export const sizeOf = (shape: DrawingShape | null | undefined): string => (shape?.kind === "block" ? `${shape.lengthMm} × ${shape.widthMm} × ${shape.heightMm} mm` : "");

export interface Lists { groups: readonly string[]; grades: readonly string[]; locations: readonly string[] }

/**
 * The question for a need, with the answers to offer. `family` and `reason` are what the drawing itself indicated for the part;
 * `suggested` are what is likely: from the model, the material grades of a part whose drawing does not name one, or the wall
 * thickness of a moulded or cast part; for where the parts are made, the place of the person's last parts.
 */
export function questionFor(need: Need, plan: IntakePlan, lists: Lists, read?: { family: ProcessFamily; reason: string } | null, suggested: readonly IntakePick[] = []): Question {
  const part = plan.parts.find(p => p.file === need.part);
  const named = part?.name.trim() ?? "";
  const name = named !== "" ? named : need.part ?? "the part";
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
    const named = gradeFor(part?.materialRead ?? null, lists.grades);
    const likely = suggested.filter(s => lists.grades.includes(s.choice));
    const pick = named ?? likely[0]?.choice ?? null;
    const words = (part?.materialRead ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
    const near = words.length > 0 ? lists.grades.filter(g => words.some(w => g.toLowerCase().includes(w))) : [];
    const offered = [...new Set([...(named ? [named] : []), ...likely.map(s => s.choice), ...near])].slice(0, OFFERED);
    const whyOf = (value: string): string | undefined => {
      if (value === named) return `The drawing says "${part?.materialRead ?? ""}".`;
      const why = likely.find(s => s.choice === value)?.why;
      return why === undefined ? undefined : `Suggested. ${why}`.trim();
    };
    const search = `type one to search the ${part?.processGroup ?? "process"} materials`;
    return {
      need, text: `Which material is ${name} made of?`,
      hint: part?.materialRead ? `The drawing says "${part.materialRead}". Choose the grade it means, or type one to search.`
        : likely.length > 0 ? `The drawing names no material. These are suggested from what the part is: choose one, or ${search}.`
          : `The drawing names no material. Type a grade to search the ${part?.processGroup ?? "process"} materials.`,
      options: offered.map(value => { const why = whyOf(value); return { value, ...(why ? { why } : {}) }; }),
      pick, choices: [...lists.grades], skip: NO_COST,
    };
  }
  if (need.kind === "size") {
    // The sizes a part of this kind usually has, the likeliest first and picked. Only ones that read as a size are offered; with none
    // (the model cannot say what the part is, or is not available) the size is typed, as before.
    const likely = suggested.filter(s => sizeFrom(s.choice, part?.processGroup ?? null) !== null).slice(0, OFFERED);
    const typing = "length × width × height in mm, for example 250 × 120 × 90; for a round part, ⌀40 × 120";
    return {
      need, text: `What is the overall size of ${name}?`,
      hint: likely.length > 0
        ? `The drawing gives no overall size. These are typical sizes for a part of this kind, reasoned from what it is, not measured: choose the closest, or type the real ${typing}.`
        : `The drawing gives no overall size. Type ${typing}.`,
      options: likely.map(s => ({ value: `${s.choice} mm`, why: `Suggested. ${s.why}`.trim() })),
      pick: likely[0] ? `${likely[0].choice} mm` : null, choices: [], skip: NO_COST,
    };
  }
  if (need.kind === "wall") {
    // The suggested walls first (the first one picked), then the usual ones, and Solid last: a cover costed as the solid block
    // around it weighs and costs many times too much, so that must be a choice the person makes knowingly.
    // Solid is the pick only when the model itself names it first (a knob, a handle).
    const likely = suggested.filter(s => WALLS.includes(s.choice) || s.choice === SOLID);
    const walls = [...new Set([...likely.map(s => s.choice).filter(choice => choice !== SOLID), ...WALLS])].slice(0, OFFERED - 1);
    const whole = sizeOf(part?.shape);
    const whyOf = (value: string): string | undefined => { const why = likely.find(s => s.choice === value)?.why; return why === undefined ? undefined : `Suggested. ${why}`.trim(); };
    const solid = whyOf(SOLID);
    return {
      need, text: `How thick is the wall of ${name}?`,
      hint: `A ${part?.processGroup ?? "moulded"} cover, cap or housing is a shell, and weighs a fraction of the block around it. Choose its wall thickness, or type one in mm, and it is costed as a shell open on one side.`,
      options: [
        ...walls.map(value => { const why = whyOf(value); return { value, ...(why ? { why } : {}) }; }),
        { value: SOLID, why: `${solid ? `${solid} ` : ""}Not hollow: all of the ${whole || "block"} is material.` },
      ],
      pick: likely[0]?.choice ?? null, choices: [...WALLS, SOLID],
      skip: "Skip, and it is costed as a solid block.",
    };
  }
  if (need.kind === "volume" || need.kind === "life") {
    // What is suggested for this part, the likeliest first and picked; with no suggestion, the usual ones and nothing picked.
    const ladder = need.kind === "volume" ? VOLUMES : LIVES;
    const likely = suggested.filter(s => ladder.includes(s.choice)).slice(0, OFFERED);
    const offered: Option[] = likely.length > 0 ? likely.map(s => ({ value: s.choice, ...(s.why ? { why: s.why } : {}) })) : USUAL[need.kind].map(value => ({ value }));
    return need.kind === "volume" ? {
      need, text: "How many are made in a year?",
      hint: "The cost of one part follows from it: the batch size, the tooling and how the tooling is spread. Choose a quantity, or type the number.",
      options: offered, pick: likely[0]?.choice ?? null, choices: [...ladder],
      skip: "Skip, and it is costed with no yearly quantity: as a batch of one.",
    } : {
      need, text: "For how many years are they made?",
      hint: "The tooling is spread over the whole production life. Choose it, or type the number of years.",
      options: offered, pick: likely[0]?.choice ?? null, choices: [...ladder],
      skip: "Skip, and the engine's own production life is used.",
    };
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

// A unit counts only when it is written straight after a number ("25 cm"), so the word "in" in a sentence is not read as inches.
const UNIT_MM: [RegExp, number][] = [[/\d\s*(?:inch(?:es)?|in)\b|\d\s*"/i, 25.4], [/\d\s*cm\b/i, 10], [/\d\s*m\b/i, 1000]];
const MAX_MM = 20_000;

/**
 * An overall size from the person's own words, in millimetres: three numbers are a block (a sheet when the process is sheet metal,
 * its thinnest side the thickness); two numbers with a diameter mark are a round part. Null when the words hold no such size.
 */
export function sizeFrom(typed: string, processGroup: string | null): DrawingShape | null {
  const scale = UNIT_MM.find(([unit]) => unit.test(typed))?.[1] ?? 1;
  const numbers = (typed.match(/\d+(?:\.\d+)?/g) ?? []).map(n => Number(n) * scale);
  if (numbers.some(n => !(n > 0) || n > MAX_MM)) return null;
  if (numbers.length === 2 && /[⌀Øø]|\bdia(meter)?\b|\bround\b/i.test(typed)) {
    const [diameterMm, lengthMm] = numbers as [number, number];
    return { kind: "turned", segments: [{ diameterMm, lengthMm }], boreDiameterMm: null };
  }
  if (numbers.length !== 3) return null;
  const [a, b, c] = [...numbers].sort((x, y) => y - x) as [number, number, number];
  return /^sheet metal/i.test(processGroup ?? "") ? { kind: "sheet", lengthMm: a, widthMm: b, thicknessMm: c } : { kind: "block", lengthMm: a, widthMm: b, heightMm: c };
}

/** A question whose answers are a list, where words that match none by spelling may still mean one of them (asked of the model). */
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

/** The size or the wall the person's own words state, as an answer to that question. Null: they state none. */
export function statedAnswer(kind: NeedKind, brief: IntakeBrief | undefined): string | null {
  if (kind === "size" && brief?.sizeMm) return `${brief.sizeMm.join(" × ")} mm`;
  if (kind === "wall" && brief?.wallMm != null) return `${brief.wallMm} mm`;
  return null;
}

/** The plan with the person's answer in it, or why the answer cannot be used. */
export function applyAnswer(plan: IntakePlan, question: Question, value: string): { plan: IntakePlan; said: string } | { error: string } {
  const { need } = question;
  const setPart = (change: Partial<PlanPart>): IntakePlan => ({ ...plan, parts: plan.parts.map(p => (p.file === need.part ? { ...p, ...change } : p)) });
  if (need.kind === "size") {
    const shape = sizeFrom(value, plan.parts.find(p => p.file === need.part)?.processGroup ?? null);
    if (!shape) return { error: "That does not read as a size. Type three numbers in mm, like 250 × 120 × 90, or ⌀40 × 120 for a round part." };
    // A size chosen from the suggested ones is a typical size, and is said to be when the part is made; a typed one is the person's own.
    return { plan: setPart({ shape, holes: [], sizeAssumed: question.options.some(option => option.value === value) }), said: shapeSummary(shape, []) };
  }
  if (need.kind === "wall") {
    const shape = plan.parts.find(p => p.file === need.part)?.shape;
    if (value.trim().toLowerCase() === SOLID.toLowerCase() || shape?.kind !== "block") return { plan, said: SOLID };
    const wallMm = Number(/\d+(?:\.\d+)?/.exec(value)?.[0] ?? NaN);
    if (!(wallMm > 0)) return { error: `Type the wall thickness in mm, like 2.5, or choose ${SOLID}.` };
    // The same limit as the model's builder: the walls must leave a hollow between them.
    if (2 * wallMm >= shape.widthMm || wallMm >= shape.heightMm) return { error: `A wall of ${wallMm} mm leaves nothing hollow in a part ${shape.widthMm} mm wide and ${shape.heightMm} mm high.` };
    const shell: DrawingShape = { kind: "shell", lengthMm: shape.lengthMm, widthMm: shape.widthMm, heightMm: shape.heightMm, wallMm };
    // The part's holes stay with it: the shell's builder places none, and says so in the cost's note.
    return { plan: setPart({ shape: shell }), said: shapeSummary(shell, []) };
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

/** What was seen on one drawing, in a sentence or two, from the reading's own findings. */
export function narrative(reading: DrawingReading, file: string): string {
  if (!reading.isDrawing) return `${file} is not a drawing or a picture of a manufactured part, so it is left out.`;
  const what = reading.partName ? `This is ${reading.partName}${reading.partNumber ? ` (${reading.partNumber})` : ""}.` : "This is a picture of a part.";
  const made = reading.process ? ` ${reading.process.reason}` : "";
  const material = reading.material ? ` Material on the drawing: ${reading.material}.` : " It names no material.";
  const size = reading.shape ? ` Overall: ${shapeSummary(reading.shape, reading.holes)}.` : " It gives no overall size.";
  // What the 3D model will be put together from, so the person sees it was seen before a cost stands on it.
  const seen = reading.sketch ? ` Seen in it: ${sketchWords(reading.sketch)}. The 3D model is put together from these, in proportion to the overall size.` : "";
  const unsure = reading.unsure.length > 0 ? ` Not clear to me: ${reading.unsure.join(" ")}` : "";
  return `${what}${made}${material}${size}${seen}${unsure}`;
}

// Plan mode as a planner (backend intake-plan.ts): the model studies what the person wrote and their files, looks things up, asks what
// it must, each question with reasoned answers, and writes a plan in the conversation. A part is planned from its own CAD file: one
// with only a picture or a drawing has no 3D model and no cost, so it is not planned. The person approves it (Create project), or
// types a correction and the plan is written again. A fixed order of work outside React, like the build (build.ts) and the chat beside
// a part (workspace/agent.ts), so it goes on while the page is not on screen. What it calls is given as `deps`.
import type { IntakeBrief } from "@/lib/api/drawing-readings";
import type { PlanErrorCode, PlanEvent, PlanState, PlannedPart, WrittenAssemblyPlan, WrittenPlan } from "@/lib/api/intake-plans";

import { intakeDraft, newEntryId as newId, type BuildState } from "./draft";
import { hasOwnCad, intakeFileKind, modelOnly, shapeSummary, type IntakePlan, type PlanPart } from "./plan";
import { approvedFrom, approvedInWords, passedBy, reviewInWords } from "./process-review";

import type { Entry, Question } from "./conversation";

export interface PlannerDeps {
  turn(state: PlanState, file: File | undefined, onEvent: (event: PlanEvent) => void, signal: AbortSignal): Promise<void>;
  groups: readonly string[];
  locations: readonly string[];
  /** False when the person has switched web research off. */
  webResearch: boolean;
}

const WHY: Record<PlanErrorCode, string> = {
  rate_limited: "The AI is busy just now. Try again in a moment.",
  budget_exhausted: "The AI allowance for today is used up.",
  upstream_unavailable: "The AI could not be reached. Try again in a moment.",
  refused: "The AI declined to plan this.",
  tool_limit: "That took more steps than one turn may. Say what to do next.",
  cut_short: "The planner ran out of room before it asked its question or wrote the plan, so what it wrote above is not whole. Nothing was created. Say \"go on\", or say what to do next.",
  internal: "Something went wrong while planning. Nothing was created.",
};
/** What a skipped question tells the planner. */
export const PLANNER_SKIP = "Skip this: decide it yourself, and say in the plan what you assumed.";

/**
 * The planner plans one part that has its own CAD file (given beside its drawing or picture). A job of several files keeps the fixed
 * questions, and a part with no CAD file is not planned: it has no 3D model, so no cost to plan.
 */
export const plannerFits = (plan: IntakePlan): boolean => plan.parts.length === 1 && plan.cadFiles.length === 0 && plan.parts.every(hasOwnCad);

/** A question of the planner as the conversation's question card takes it: its answers offered with their reasons, the first recommended, and any typed answer taken. */
export function plannerQuestion(asked: { text: string; why: string; options: { label: string; why: string }[] }): Question {
  return {
    need: { kind: "ask", part: null }, text: asked.text, hint: asked.why,
    options: asked.options.map(option => ({ value: option.label, why: option.why })), pick: asked.options[0]?.label ?? null, choices: [],
    skip: "Skip, and the planner decides it and says what it assumed.",
  };
}

/** What the person's own words state, as short phrases the planner is told. */
function statedWords(brief: IntakeBrief | undefined, part: PlanPart | undefined): string[] {
  if (!brief) return [];
  return [
    ...(brief.process && part?.processGroup ? [`made by ${part.processGroup}`] : []),
    ...(brief.annualVolume !== null ? [`${brief.annualVolume.toLocaleString("en-US")} a year`] : []),
    ...(brief.productionLifeYears !== null ? [`made for ${brief.productionLifeYears} years`] : []),
    ...(brief.location ? [`made in ${brief.location}`] : []),
  ];
}

/**
 * Where the plan under way began: the place of the last message that was sent to plan or to build (a build of a CAD file is planned
 * too), not one said to the planner since. -1: none.
 */
function planStart(thread: readonly Entry[]): number {
  return thread.reduce((found, entry, index) => (entry.kind === "user" && (entry.via === "plan" || entry.via === "build") && entry.to !== "planner" ? index : found), -1);
}

/** The values of a written plan, as the planner is reminded of them when the person corrects it. */
const planInWords = (part: PlannedPart): string => JSON.stringify({
  name: part.name, processGroup: part.processGroup, ...(part.process ? { process: part.process } : {}), materialGrade: part.materialGrade,
  location: part.location, annualVolume: part.annualVolume, productionLifeYears: part.productionLifeYears,
});

/** The values of a written plan of a CAD file, as the planner is reminded of them when the person corrects it. */
const assemblyPlanInWords = (plan: WrittenAssemblyPlan): string => JSON.stringify({
  name: plan.name, location: plan.location, annualVolume: plan.annualVolume, productionLifeYears: plan.productionLifeYears, fallback: plan.fallback,
  parts: plan.parts.map(part => ({ key: part.key, processGroup: part.processGroup, ...(part.process ? { process: part.process } : {}), materialGrade: part.materialGrade })),
});

/** The most one turn of the conversation may be, a little under what the server keeps of one (4,000 characters). */
const MAX_TURN_CHARS = 3900;
const MAX_OFFERED_REASON_CHARS = 140;

/** The start of a reason: its first sentence, or as many whole words as fit. */
function reasonInShort(why: string): string {
  const text = why.replace(/\s+/g, " ").trim();
  const first = /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
  return first.length <= MAX_OFFERED_REASON_CHARS ? first : `${first.slice(0, MAX_OFFERED_REASON_CHARS - 1).replace(/\s+\S*$/, "")}…`;
}

/**
 * A question as the planner is reminded of it: its words, and the answers it offered, the first its recommendation, each with the
 * start of its reason. With the question alone it did not know, a turn later, what it had offered, or why the person's answer was
 * one of them or not.
 */
export function askedInWords(question: Pick<Question, "text" | "options">): string {
  const offered = question.options.map((option, index) => `${index + 1}. ${option.value}${option.why ? `: ${reasonInShort(option.why)}` : ""}`);
  return offered.length === 0 ? `I asked: ${question.text}` : `I asked: ${question.text}\nThe answers I offered, the first my recommendation:\n${offered.join("\n")}`;
}

/**
 * The conversation as the planner is given it, from the message that began the plan: the person's words, what the planner said and
 * asked with the answers it offered and the one given, and a plan it wrote. Turns of one side that follow each other are one turn.
 * Words only.
 */
export function plannerMessages(thread: readonly Entry[]): PlanState["messages"] {
  const start = planStart(thread);
  const said: PlanState["messages"] = [];
  const add = (role: "user" | "assistant", content: string): void => {
    const text = content.trim().slice(0, MAX_TURN_CHARS);
    if (!text) return;
    const last = said.at(-1);
    if (last?.role !== role) { said.push({ role, content: text }); return; }
    // What is said last is what the next turn answers: when the two do not fit, the earlier part gives way.
    const room = MAX_TURN_CHARS - text.length - 3;
    last.content = last.content.length <= room ? `${last.content}\n\n${text}` : room > 0 ? `${last.content.slice(0, room).trimEnd()}…\n\n${text}` : text;
  };
  for (const entry of start < 0 ? [] : thread.slice(start)) {
    if (entry.kind === "user") add("user", entry.text.trim() || "Plan the cost of this part.");
    else if (entry.kind === "agent") add("assistant", entry.text);
    else if (entry.kind === "plan") add("assistant", `I wrote this plan: ${planInWords(entry.written.part)}`);
    else if (entry.kind === "assembly_plan") add("assistant", `I wrote this plan: ${assemblyPlanInWords(entry.written)}`);
    else if (entry.kind === "processes" && entry.from === "planner") {
      // The review the planner gave, and what the person approved of it: fact for the rest of the plan.
      add("assistant", reviewInWords(entry.review));
      if (entry.approved) add("user", approvedInWords(entry.review, entry.approved));
    } else if (entry.kind === "question" && entry.question.need.kind === "ask") {
      add("assistant", askedInWords(entry.question));
      if (entry.answer) add("user", entry.answer.action === "accept" ? entry.answer.value : PLANNER_SKIP);
    }
  }
  return said;
}

/** What a turn of the planner is sent: the conversation, what is known of the part, and what the platform can cost with. */
export function plannerState(thread: readonly Entry[], build: BuildState, deps: Pick<PlannerDeps, "groups" | "locations" | "webResearch">): PlanState {
  const part = build.plan.parts[0];
  const start = planStart(thread);
  // What the drawing reader said of the file is the first thing said after the message that began the plan.
  const seen = thread.slice(Math.max(start, 0)).find(entry => entry.kind === "say");
  const began = thread[start];
  const picked = began?.kind === "user" ? began.picked ?? [] : [];
  return {
    messages: plannerMessages(thread),
    part: {
      file: part?.file ?? "", name: part?.name ?? "", seen: seen?.kind === "say" ? seen.text : "", unsure: part?.unsure ?? [],
      materialRead: part?.materialRead ?? "", stated: statedWords(build.stated, part),
      // What the drawing states of the size is a fact the planner is told. The part's own CAD file is what it is costed from: its
      // true size, its walls and its features are in it, so the planner asks for and plans none of them.
      sizeRead: part?.shape ? shapeSummary(part.shape, part.holes) : "",
      model: part?.model?.slice(0, 200) ?? "",
    },
    processGroups: [...deps.groups], locations: [...deps.locations],
    searchesUsed: build.planner?.searchesUsed ?? 0, sources: build.planner?.sources ?? [], webResearch: deps.webResearch,
    // What the planner looked up and searched in the plan's earlier turns: it is told it again, and does not do it twice.
    ...(build.planner?.work ? { work: build.planner.work } : {}),
    // A CAD file's parts, read before anything was created: the planner plans each of them (write_assembly_plan).
    ...(build.cad ? { assembly: build.cad.context } : {}),
    // What the person picked from their own work with the message that began the plan: compared with, and reused where alike.
    ...(picked.length > 0 ? { picked } : {}),
  };
}

/** The job of a CAD file as the platform creates it, from the plan the planner wrote: named after the product, where, how many, how long. */
export function assemblyPlanned(plan: IntakePlan, written: WrittenAssemblyPlan): IntakePlan {
  return {
    ...plan, projectName: written.name.trim() || plan.projectName,
    location: written.location, annualVolume: written.annualVolume, productionLifeYears: written.productionLifeYears,
    ...(plan.assembly ? { assembly: { ...plan.assembly, plan: written } } : {}),
  };
}

/**
 * The job as the platform creates it, from a plan the planner wrote: the part's process and material, and where, how many and for
 * how long. What was read from the drawing stays with the part as it was read (its stated size, its holes), and the part's own CAD
 * file stays its model: a plan holds no size.
 */
export function planFromWritten(plan: IntakePlan, written: WrittenPlan): IntakePlan {
  const { part: planned } = written;
  const reason = written.decisions.find(decision => /process/i.test(decision.what))?.why ?? null;
  const nameless = (part: PlanPart): boolean => part.name === part.file.replace(/\.[^.]+$/, "") && !modelOnly(part);
  return {
    ...plan,
    location: planned.location, annualVolume: planned.annualVolume, productionLifeYears: planned.productionLifeYears,
    parts: plan.parts.map((part, index) => {
      if (index !== 0) return part;
      // The process is the written plan's: one it named goes with the part, and a plan written again without one takes it away.
      const { process: _earlier, ...rest } = part;
      return {
        ...rest, name: nameless(part) ? planned.name : part.name, processGroup: planned.processGroup, ...(planned.process ? { process: planned.process } : {}),
        processReason: reason ?? part.processReason, grade: planned.materialGrade,
      };
    }),
  };
}

const push = (entry: Entry): void => { intakeDraft.setThread(thread => [...thread, entry]); };
const messageOf = (error: unknown): string => (error instanceof Error && error.message ? error.message : "The planner could not be reached.");

/** The turn under way, if any: Stop ends it. */
let running: AbortController | null = null;
export const plannerBusy = (): boolean => running !== null;
/** Stop, pressed while the planner works: the turn is ended. Nothing was created. False when no turn was under way. */
export function stopPlanner(): boolean {
  if (!running) return false;
  running.abort();
  return true;
}

/**
 * One turn of the planner: what it says and looks up joins the conversation as it happens, and it ends in a question for the person
 * or in a written plan. A plan makes the build ready to create: the job is the plan's, and the person approves it or corrects it.
 */
export async function planTurn(deps: PlannerDeps): Promise<void> {
  const { build, thread } = intakeDraft.get();
  if (!build?.planner || running) return;
  const run = newId();
  intakeDraft.setWorking(true);
  const stop = new AbortController();
  running = stop;
  let words: number | null = null;       // the entry the planner's words are being written into
  const onEvent = (event: PlanEvent): void => {
    if (event.type === "text") {
      if (words === null) { const id = newId(); words = id; push({ kind: "agent", id, text: event.delta, streaming: true }); return; }
      const at = words;
      intakeDraft.setThread(entries => entries.map(e => (e.kind === "agent" && e.id === at ? { ...e, text: e.text + event.delta } : e)));
    } else if (event.type === "step") {
      const key = `plan:${run}:${event.id}`, detail = event.detail ?? "", { title, state } = event;
      intakeDraft.setThread(entries => (entries.some(e => e.kind === "step" && e.key === key)
        ? entries.map(e => (e.kind === "step" && e.key === key ? { ...e, title, state, detail } : e))
        : [...entries, { kind: "step", id: newId(), key, title, state, detail }]));
      words = null;                       // what is said after a step is a new paragraph of its own
    } else if (event.type === "question") {
      push({ kind: "question", id: newId(), question: plannerQuestion(event.question), answer: null });
    } else if (event.type === "processes") {
      push({ kind: "processes", id: newId(), review: event.review, from: "planner" });
    } else if (event.type === "searches") {
      const now = intakeDraft.get().build;
      if (now?.planner) intakeDraft.setBuild({ ...now, planner: { ...now.planner, searchesUsed: event.used, sources: event.sources } });
    } else if (event.type === "work") {
      // Kept as the server gives it (it is already within its limits), also when the turn is stopped right after.
      const now = intakeDraft.get().build;
      if (now?.planner) intakeDraft.setBuild({ ...now, planner: { ...now.planner, work: event.work } });
    } else if (event.type === "plan") {
      const now = intakeDraft.get().build;
      if (!now) return;
      push({ kind: "plan", id: newId(), written: event.plan });
      intakeDraft.setBuild({ ...now, plan: planFromWritten(now.plan, event.plan), review: "ready" });
    } else if (event.type === "assembly_plan") {
      const now = intakeDraft.get().build;
      if (!now?.plan.assembly) return;
      // In Plan the plan waits for the person (review). In Build its parts are in the BOM already, and it is carried out at once (build.ts).
      const waits = now.review !== undefined;
      push({ kind: "assembly_plan", id: newId(), written: event.plan, parts: now.cad?.context.parts ?? [], partsTotal: now.cad?.context.partsTotal ?? 0, ...(waits ? {} : { carried: true as const }) });
      intakeDraft.setBuild({ ...now, plan: assemblyPlanned(now.plan, event.plan), ...(waits ? { review: "ready" as const } : {}) });
    } else if (event.type === "error") {
      push({ kind: "say", id: newId(), text: WHY[event.code] });
    }
  };
  try {
    await deps.turn(plannerState(thread, build, deps), build.files.find(file => intakeFileKind(file.name) === "drawing"), onEvent, stop.signal);
  } catch (error) {
    if (!stop.signal.aborted) push({ kind: "say", id: newId(), text: messageOf(error) });
  } finally {
    const stopped = stop.signal.aborted;
    running = null;
    // Whatever was being written or looked up ended with the stream: nothing stays "running" on the page.
    intakeDraft.setThread(entries => entries.map(e => (e.kind === "agent" && e.streaming ? { ...e, streaming: false }
      : e.kind === "step" && e.key.startsWith(`plan:${run}:`) && e.state === "running" ? { ...e, state: "failed", detail: "Stopped" } : e)));
    // In a build the file's parts are in the BOM already: they stay, with no cost yet.
    if (stopped) push({ kind: "say", id: newId(), text: intakeDraft.get().build?.made ? "Stopped. The parts stay in the BOM, with no cost yet. Say what to do next, or start over." : "Stopped. Nothing was created. Say what to do next, or start over." });
    intakeDraft.setWorking(false);
  }
}

/** The person's answer to a question of the planner, chosen or typed, or a skip: it is the next thing the planner is told. */
export async function answerPlanner(entryId: number, answer: { action: "accept"; value: string } | { action: "skip" }, deps: PlannerDeps): Promise<string | null> {
  const { build, thread, working } = intakeDraft.get();
  const entry = thread.find(e => e.kind === "question" && e.id === entryId && e.answer === null);
  if (!build?.planner || entry?.kind !== "question" || working) return null;
  if (answer.action === "accept" && answer.value.trim() === "") return "Choose an answer, or type your own.";
  const given = answer.action === "accept" ? { action: "accept" as const, value: answer.value.trim() } : answer;
  intakeDraft.setThread(entries => entries.map(e => (e.kind === "question" && e.id === entryId ? { ...e, answer: given } : e)));
  await planTurn(deps);
  return null;
}

/** The person's OK on the planner's review of processes: what they approved is the next thing the planner is told. */
export async function approvePlanner(entryId: number, chosen: readonly (string | null)[], deps: PlannerDeps): Promise<void> {
  const { build, thread, working } = intakeDraft.get();
  const entry = thread.find(e => e.kind === "processes" && e.id === entryId && !e.approved);
  if (!build?.planner || entry?.kind !== "processes" || working || passedBy(thread, entryId)) return;
  const approved = approvedFrom(entry.review, chosen);
  intakeDraft.setThread(entries => entries.map(e => (e.kind === "processes" && e.id === entryId ? { ...e, approved } : e)));
  await planTurn(deps);
}

/**
 * What the person types while a plan waits, or after the planner spoke without asking: a correction, or what to do next. The plan
 * that waited is no longer the one to create until the planner has written it again.
 */
export async function tellPlanner(text: string, deps: PlannerDeps): Promise<void> {
  const said = text.trim();
  const { build, working } = intakeDraft.get();
  if (said === "" || !build?.planner || working || running) return;
  // A question left open is answered by what the person typed.
  intakeDraft.setThread(entries => entries.map(e => (e.kind === "question" && e.answer === null && e.question.need.kind === "ask" ? { ...e, answer: { action: "accept" as const, value: said } } : e)));
  const answered = intakeDraft.get().thread.some(e => e.kind === "question" && e.question.need.kind === "ask" && e.answer?.action === "accept" && e.answer.value === said);
  if (!answered) push({ kind: "user", id: newId(), text: said, files: [], via: "plan", to: "planner" });
  intakeDraft.setNote("");
  // A plan that waited (Plan mode) waits no longer until it is written again. A build has no plan that waits.
  if (build.review !== undefined) intakeDraft.setBuild({ ...build, review: "asking" });
  await planTurn(deps);
}

// Carries the New page's conversation out: reads what was sent, asks the person for what a cost still needs, then creates the project
// and costs its parts. A fixed sequence of steps, with the model only where a step needs it (reading a drawing, answering a question):
// what is created is decided by the rules in conversation.ts and plan.ts, never by generated text. Everything it learns goes into the
// draft (lib/intake/draft.ts), so it carries on while the page is not on screen. What it calls is given as `deps`, so the order can
// be tested without a server.
import { NO_BRIEF, type DrawingReading, type IntakeBrief, type IntakePick, type IntakePickRequest } from "@/lib/api/drawing-readings";

import {
  answeredFromList, applyAnswer, LIVES, matchesNone, narrative, needKey, nextNeed, questionFor, sizeOf, SOLID, statedAnswer, VOLUMES, WALLS, withBrief,
  type Answer, type Entry,
} from "./conversation";
import { intakeChats, intakeDraft, newEntryId as newId } from "./draft";
import { gradeFor, intakeFileKind, namedAfter, planBlockers, planPart, shapeSummary, sketchProportions, type IntakePlan, type PlanPart } from "./plan";
import { answerPlanner, planTurn, plannerFits, tellPlanner, type PlannerDeps } from "./planner";

import type { IntakeEvent, IntakeResult, StepState } from "./run";

export interface BuildDeps {
  read(file: File, note: string): Promise<DrawingReading>;
  /** The process groups of the catalog, and the places parts can be made, as the page has them. */
  groups: readonly string[];
  locations: readonly string[];
  /** The material grades of a process group. */
  grades(processGroup: string): Promise<string[]>;
  /** Where the person's last parts were made ("" when none yet): offered first when the build asks where these are made. */
  madeIn: string;
  /** Two words that name the chat, from what was sent and what the drawing shows. */
  title: (said: string, about: string) => Promise<string>;
  /** One turn of Plan mode's planner (planner.ts). Absent: Plan mode asks the fixed questions, as Build does. */
  planner?: PlannerDeps["turn"];
  /** False when the person has switched the planner's web research off. */
  webResearch?: boolean;
  /** What the person's own words state that a cost needs (how many, for how long, where, a wall, a size): each only when stated. */
  brief(said: string, places: string[]): Promise<IntakeBrief>;
  /** The model's picks from a list: what is likely for a part (its process, material, wall, quantity, life), or the listed answer the person's own words mean. */
  pick(request: IntakePickRequest): Promise<IntakePick[]>;
  /** `stopped` says whether the person has asked to stop: what is being made then ends after the step in hand. */
  create(plan: IntakePlan, files: ReadonlyMap<string, File>, onEvent: (event: IntakeEvent) => void, stopped: () => boolean): Promise<IntakeResult>;
}

const messageOf = (error: unknown): string => (error instanceof Error && error.message ? error.message : "The server did not answer.");

const push = (entry: Entry): void => { intakeDraft.setThread(thread => [...thread, entry]); };
const say = (text: string): void => { push({ kind: "say", id: newId(), text }); };
/** One line of progress, written again in place as its state changes. */
function step(key: string, title: string, state: StepState, detail: string): void {
  intakeDraft.setThread(thread => (thread.some(e => e.kind === "step" && e.key === key)
    ? thread.map(e => (e.kind === "step" && e.key === key ? { ...e, title, state, detail } : e))
    : [...thread, { kind: "step", id: newId(), key, title, state, detail }]));
}
const dropStep = (key: string): void => { intakeDraft.setThread(thread => thread.filter(e => !(e.kind === "step" && e.key === key))); };

/** Rises each time the person stops. Work that was in flight then finds its own number old when it comes back, and leaves the conversation alone. */
let stops = 0;
/** Parts are being created on the server: a stop then waits for the step in hand, so nothing is left half made. */
let creating = false;

/**
 * Stop, pressed while the conversation is busy. While only the model is at work (reading, suggesting, answering) it ends at once and
 * nothing was created: whatever the model still returns is left out. While parts are being created it ends after the step in hand,
 * and what was made is kept.
 */
export function stopBuild(): void {
  const { working, stopping } = intakeDraft.get();
  if (!working || stopping) return;
  if (creating) { intakeDraft.setStopping(true); return; }
  stops++;
  intakeDraft.setThread(thread => thread.map(e => (e.kind === "step" && e.state === "running" ? { ...e, state: "failed", detail: "Stopped" } : e)));
  say("Stopped. Nothing was created.");
  intakeDraft.setBuild(null);
  intakeDraft.setWorking(false);
}

/**
 * Names the open chat in two words, once, from what was first sent in it and what was read: the list then shows that instead of
 * the first line typed. A help, asked for beside the build and never waited for: with no name the chat keeps its first line.
 */
function nameChat(title: BuildDeps["title"], said: string, about: string): Promise<string | null> {
  const chat = intakeChats.openId();
  const listed = chat ? intakeChats.get().find(c => c.id === chat) : undefined;
  if (listed?.named) return Promise.resolve(listed.title);
  return title(said, about).then(name => {
    if (chat) void intakeChats.rename(chat, name);
    return name.trim() || null;
  }).catch(() => null);
}
/** The longest the build waits for the chat's name before it asks about a part that a picture left nameless. */
const NAME_WAIT_MS = 8000;

/**
 * Build: the person's message goes into the conversation, each drawing is read, what their words already state is taken, and the
 * build goes as far as it can by itself. In Plan mode ("plan") the same is asked, and then the plan waits for the person to check
 * it: nothing is created until they say so (createPlanned).
 */
export async function startBuild(note: string, files: File[], deps: BuildDeps, mode: "build" | "plan" = "build"): Promise<void> {
  const run = newId(), mine = stops;
  push({ kind: "user", id: run, text: note.trim(), files, via: mode });
  intakeDraft.clearInputs();
  intakeDraft.setWorking(true);
  const parts: PlanPart[] = [];
  const told: string[] = [];
  const reads: Record<string, DrawingReading["process"]> = {};
  for (const file of files.filter(f => intakeFileKind(f.name) === "drawing")) {   // one at a time: a person may run only a few AI requests at once
    const key = `read:${run}:${file.name}`;
    step(key, `Reading ${file.name}`, "running", "About a quarter of a minute");
    try {
      const reading = await deps.read(file, note);
      if (stops !== mine) return;
      step(key, `Reviewed ${file.name}`, "done", "");
      told.push(narrative(reading, file.name));
      say(told.at(-1) ?? "");
      const part = planPart(file.name, reading, deps.groups);
      if (part) { parts.push(part); reads[file.name] = reading.process; }
    } catch (error) {
      if (stops !== mine) return;
      step(key, `Could not read ${file.name}`, "failed", messageOf(error));
    }
  }
  const cadFiles = files.filter(f => intakeFileKind(f.name) === "cad").map(f => f.name);
  const naming = nameChat(deps.title, note.trim(), told.length > 0 ? told.join(" ") : files.map(f => f.name).join(", "));
  if (parts.length === 0 && cadFiles.length === 0) {
    say("Nothing here can be made into a part, so nothing was created.");
    intakeDraft.setWorking(false);
    return;
  }
  // What the person's own words state (how many a year, for how long, where, a wall, a size) is taken, so it is not asked again.
  let stated: IntakeBrief = NO_BRIEF;
  if (parts.length > 0 && note.trim() !== "") {
    const key = `brief:${run}`;
    step(key, "Reading what you wrote", "running", "");
    stated = await deps.brief(note.trim(), [...deps.locations]).catch((): IntakeBrief => NO_BRIEF);
    if (stops !== mine) return;
    dropStep(key);
  }
  // A part its picture left nameless ("Pasted image 1") is called what the chat is called, before anything is asked about it.
  const called = await Promise.race([naming, new Promise<null>(resolve => { setTimeout(() => { resolve(null); }, NAME_WAIT_MS); })]);
  if (stops !== mine) return;
  const firstLine = note.trim().split("\n")[0] ?? "";
  const { plan, taken } = withBrief(namedAfter({
    // A short first line names the project, as the person wrote it. A question is not a name: the part's name stands in.
    projectName: firstLine.length > 0 && firstLine.length <= 60 && !firstLine.includes("?") ? firstLine : parts[0]?.name ?? files[0]?.name.replace(/\.[^.]+$/, "") ?? "",
    bomName: parts.length > 0 ? "Parts from drawings" : "Imported parts",
    location: "", annualVolume: null, productionLifeYears: null, batchSize: null, parts, cadFiles,
  }, called), stated, deps.locations, deps.groups);
  if (taken.length > 0) say(`From what you wrote: ${taken.join(", ")}.`);
  // Plan mode plans one part with the planner: it reasons from this part, asks what it must, and writes the plan. A job of several
  // files, and a page with no planner, is asked the fixed questions.
  const planned = mode === "plan" && deps.planner !== undefined && plannerFits(plan);
  intakeDraft.setBuild({ plan, files, reads, closed: [], stated, ...(mode === "plan" ? { review: "asking" as const } : {}), ...(planned ? { planner: { searchesUsed: 0, sources: [] } } : {}) });
  if (planned) { await planTurn(plannerDeps(deps)); return; }
  await advance(deps);
}

/** What the planner calls, from what the build calls. */
function plannerDeps(deps: BuildDeps): PlannerDeps {
  if (!deps.planner) throw new Error("This page has no planner.");
  return { turn: deps.planner, groups: deps.groups, locations: deps.locations, webResearch: deps.webResearch !== false };
}

/** What the person types to the planner while a plan is being made or waits: a correction, an answer in their own words, what to do next. */
export async function tellPlan(text: string, deps: BuildDeps): Promise<void> {
  if (deps.planner) await tellPlanner(text, plannerDeps(deps));
}

/** Plan mode's Create: the person has checked the plan, and it is made as it now stands. */
export async function createPlanned(deps: BuildDeps): Promise<void> {
  const { build, working } = intakeDraft.get();
  if (build?.review !== "ready" || working) return;
  intakeDraft.setBuild({ ...build, review: "asking" });
  await create(deps);
}

/** Asks the next thing only the person can say and stops for their answer; when nothing is left to ask, creates the project. */
async function advance(deps: BuildDeps): Promise<void> {
  const mine = stops;
  for (;;) {
    const build = intakeDraft.get().build;
    if (!build) return;
    const need = nextNeed(build.plan, build.closed);
    if (!need) break;
    const part = build.plan.parts.find(p => p.file === need.part);
    const read = need.part ? build.reads[need.part] : null;
    let grades: string[] = [];
    let suggested: IntakePick[] = [];
    // A size or a wall the person's own words give is taken as said. Only with one part: with several, the words do not say which.
    const given = build.plan.parts.length === 1 ? statedAnswer(need.kind, build.stated) : null;
    if (given !== null) {
      const taken = applyAnswer(build.plan, questionFor(need, build.plan, { groups: deps.groups, grades, locations: deps.locations }, read), given);
      if (!("error" in taken) && taken.plan !== build.plan) {
        intakeDraft.setBuild({ ...build, plan: taken.plan });
        say(`${need.kind === "size" ? "Size" : "Wall"} of ${part?.name ?? "the part"}: ${taken.said}, as you wrote.`);
        continue;
      }
    }
    if (need.kind === "process" && part) {
      suggested = await suggest(deps, "process", `Looking for the process that makes ${part.name}`, [...deps.groups], part, read?.reason ?? "");
      if (stops !== mine) return;
    }
    if (need.kind === "size" && part) {
      // The proportions that were seen go with what was seen: a suggested size then has the shape the model will be built in.
      const proportions = part.sketch ? sketchProportions(part.sketch) : "";
      suggested = await suggestSize(deps, part, `${read?.reason ?? ""}${proportions ? ` Its overall proportions as seen (length : width : height) are about ${proportions}.` : ""}`.trim());
      if (stops !== mine) return;
    }
    if (need.kind === "volume" || need.kind === "life") {
      // Asked of the first part that can be costed: what it is says how many are likely made, and for how long.
      const subject = build.plan.parts.find(p => p.shape && p.processGroup && p.grade);
      if (subject) {
        const seen = `${build.reads[subject.file]?.reason ?? ""} Material: ${subject.grade ?? ""}.${build.plan.location ? ` Made in ${build.plan.location}.` : ""}`.trim();
        suggested = need.kind === "volume"
          ? await suggest(deps, "volume", "Looking at how many are likely made a year", VOLUMES, subject, seen)
          : await suggest(deps, "life", "Looking at how long it is likely made", LIVES, subject, `${seen}${build.plan.annualVolume != null ? ` ${build.plan.annualVolume.toLocaleString("en-US")} are made a year.` : ""}`);
        if (stops !== mine) return;
      }
    }
    if (need.kind === "grade" && part?.processGroup) {
      grades = await deps.grades(part.processGroup).catch((): string[] => []);
      if (stops !== mine) return;
      const named = gradeFor(part.materialRead, grades);
      if (named) {                                    // the drawing names the grade itself: taken as read, and said
        intakeDraft.setBuild({ ...build, plan: { ...build.plan, parts: build.plan.parts.map(p => (p.file === part.file ? { ...p, grade: named } : p)) } });
        say(`Material for ${part.name}: ${named}, as the drawing says (${part.materialRead ?? ""}).`);
        continue;
      }
      suggested = await suggestGrades(deps, part, grades, read?.reason ?? "");
      if (stops !== mine) return;
    }
    // Where the parts are made is asked each time (a cost depends on it): the place of the last parts is offered first.
    if (need.kind === "location" && deps.madeIn) suggested = [{ choice: deps.madeIn, why: "Where your last parts were made." }];
    if (need.kind === "wall" && part) {
      suggested = await suggestWall(deps, part, read?.reason ?? "");
      if (stops !== mine) return;
    }
    const question = questionFor(need, build.plan, { groups: deps.groups, grades, locations: deps.locations }, read, suggested);
    push({ kind: "question", id: newId(), question, answer: null });
    intakeDraft.setWorking(false);                    // the person's turn
    return;
  }
  const build = intakeDraft.get().build;
  if (build?.review) {                                // Plan mode: the plan is the person's to check before anything is created
    intakeDraft.setBuild({ ...build, review: "ready" });
    say("The plan is below. Check it and correct what is wrong: nothing is created until you click Create project.");
    intakeDraft.setWorking(false);
    return;
  }
  await create(deps);
}

/**
 * What the model thinks likely for a part, to offer on a question first: the processes that make it, how many are made a year, or
 * for how many years. A suggestion is a help: when there is none to be had (AI off, the budget used up) the question is asked
 * with the usual answers.
 */
async function suggest(deps: BuildDeps, purpose: "process" | "volume" | "life", title: string, choices: readonly string[], part: PlanPart, seen: string): Promise<IntakePick[]> {
  if (choices.length === 0) return [];
  const key = `suggest:${newId()}`, mine = stops;
  step(key, title, "running", "");
  const note = intakeDraft.get().thread.filter(e => e.kind === "user").at(-1)?.text ?? "";
  const size = part.shape ? shapeSummary(part.shape, []) : "";
  const picks = await deps.pick({ purpose, choices: [...choices], part: { name: part.name, processGroup: part.processGroup ?? "", materialRead: part.materialRead ?? "", seen, note, size } })
    .catch((): IntakePick[] => []);
  if (stops === mine) dropStep(key);
  return picks;
}

/**
 * The grades the model thinks likely for a part whose drawing names none of them, to offer on the question. A suggestion is a help:
 * when there is none to be had (no grades, AI off, the budget used up) the question is asked without one.
 */
async function suggestGrades(deps: BuildDeps, part: PlanPart, grades: string[], seen: string): Promise<IntakePick[]> {
  if (grades.length === 0) return [];
  const key = `suggest:${newId()}`, mine = stops;
  step(key, `Looking for the likely material of ${part.name}`, "running", "");
  const note = intakeDraft.get().thread.filter(e => e.kind === "user").at(-1)?.text ?? "";
  const picks = await deps.pick({ purpose: "material", choices: grades, part: { name: part.name, processGroup: part.processGroup ?? "", materialRead: part.materialRead ?? "", seen, note } })
    .catch((): IntakePick[] => []);
  if (stops === mine) dropStep(key);
  return picks;
}

/**
 * The overall sizes a part of this kind usually has, to offer when its drawing or picture gives none. They are reasoned from what the
 * part is and what the person wrote, and are offers: the part is built at the size the person chooses or types. None when the model
 * cannot say what the part is, or is not available: the size is then typed.
 */
async function suggestSize(deps: BuildDeps, part: PlanPart, seen: string): Promise<IntakePick[]> {
  const key = `suggest:${newId()}`, mine = stops;
  step(key, `Looking at how large ${part.name} usually is`, "running", "");
  const note = intakeDraft.get().thread.filter(e => e.kind === "user").at(-1)?.text ?? "";
  const picks = await deps.pick({ purpose: "size", choices: [], part: { name: part.name, processGroup: part.processGroup ?? "", materialRead: part.materialRead ?? "", seen, note } })
    .catch((): IntakePick[] => []);
  if (stops === mine) dropStep(key);
  return picks;
}

/** The wall thickness the model thinks likely for a moulded or cast part known only as a block. None when it cannot say or is not available. */
async function suggestWall(deps: BuildDeps, part: PlanPart, seen: string): Promise<IntakePick[]> {
  const key = `suggest:${newId()}`, mine = stops;
  step(key, `Looking at how ${part.name} is likely built`, "running", "");
  const note = intakeDraft.get().thread.filter(e => e.kind === "user").at(-1)?.text ?? "";
  const picks = await deps.pick({ purpose: "wall", choices: [...WALLS, SOLID], part: { name: part.name, processGroup: part.processGroup ?? "", materialRead: part.materialRead ?? "", seen, note, size: sizeOf(part.shape) } })
    .catch((): IntakePick[] => []);
  if (stops === mine) dropStep(key);
  return picks;
}

async function create(deps: BuildDeps): Promise<void> {
  const build = intakeDraft.get().build;
  if (!build) return;
  intakeDraft.setWorking(true);
  const blocker = planBlockers(build.plan)[0];
  if (blocker) {
    say(`Nothing was created. ${blocker}`);
  } else {
    const run = newId();
    creating = true;
    try {
      // What a picture left nameless is called after the chat, once the chat was given a name.
      const chat = intakeChats.get().find(c => c.id === intakeChats.openId());
      const result = await deps.create(namedAfter(build.plan, chat?.named ? chat.title : null), new Map(build.files.map(file => [file.name, file])),
        event => { step(`make:${run}:${event.key}`, event.title, event.state, event.detail); }, () => intakeDraft.get().stopping);
      push({ kind: "result", id: newId(), result });
      if (result.stopped) say("Stopped. What was made so far is kept.");
    } catch (error) {
      say(`Stopped: ${messageOf(error)}`);
    } finally {
      creating = false;
    }
  }
  intakeDraft.setBuild(null);
  intakeDraft.setStopping(false);
  intakeDraft.setWorking(false);
}

/**
 * The person's answer to an open question: submitted (an option, or their own words) or skipped. Returns why a submitted answer
 * cannot be used, and the question stays open; null when it was taken and the build went on.
 */
export async function answerQuestion(entryId: number, answer: Answer, deps: BuildDeps): Promise<string | null> {
  const { build, thread } = intakeDraft.get();
  const entry = thread.find(e => e.kind === "question" && e.id === entryId && e.answer === null);
  if (!build || entry?.kind !== "question") return null;
  // A question of the planner is answered to the planner: it reasons on from the answer.
  if (entry.question.need.kind === "ask") return deps.planner ? answerPlanner(entryId, answer, plannerDeps(deps)) : null;
  const mine = stops;
  let given = answer;
  let after = "";
  const { need } = entry.question;
  if (answer.action === "skip") {
    intakeDraft.setBuild({ ...build, closed: [...build.closed, needKey(need)] });
  } else {
    let applied = applyAnswer(build.plan, entry.question, answer.value);
    let from = "";
    if ("error" in applied && answeredFromList(entry.question) && matchesNone(answer.value, entry.question.choices)) {
      // Words that are no listed answer by spelling ("injection moulding", "aluminium", "PP"): the model says which answer they mean.
      const said = answer.value.trim();
      intakeDraft.setWorking(true);
      const meant = await deps.pick({ purpose: "answer", question: entry.question.text, said, choices: entry.question.choices }).catch((): IntakePick[] => []);
      if (stops !== mine) return null;
      intakeDraft.setWorking(false);
      const now = intakeDraft.get();
      if (now.build !== build || !now.thread.some(e => e === entry)) return null;   // skipped, answered or cleared meanwhile
      if (meant.length > 1) {                         // they could mean several: those are offered on the question, to choose from
        const options = meant.map(p => ({ value: p.choice, ...(p.why ? { why: p.why } : {}) }));
        const hint = `These are the answers "${said}" could mean. Choose one, or type more of the name.`;
        intakeDraft.setThread(current => current.map(e => (e === entry ? { ...entry, question: { ...entry.question, options, pick: null, hint } } : e)));
        return `"${said}" could be one of these. Choose one, or type more of the name.`;
      }
      if (meant[0]) { applied = applyAnswer(build.plan, entry.question, meant[0].choice); from = ` (from "${said}")`; }
    }
    if ("error" in applied) return applied.error;
    // "Solid" leaves the plan as it is, so the question is closed by name or it would be asked again.
    intakeDraft.setBuild({ ...build, plan: applied.plan, closed: need.kind === "wall" ? [...build.closed, needKey(need)] : build.closed });
    given = { action: "accept", value: `${applied.said}${from}` };
    // Solid is costed as the whole block: said plainly, as that is rarely what a moulded or cast part is.
    if (need.kind === "wall" && applied.said === SOLID) {
      const part = build.plan.parts.find(p => p.file === need.part);
      after = `${part?.name ?? "The part"} is costed as a solid ${sizeOf(part?.shape) || "block"}: all of it is material. If it is a cover or a housing, start a new chat and give its wall thickness.`;
    }
  }
  intakeDraft.setThread(current => current.map(e => (e.kind === "question" && e.id === entryId ? { ...e, answer: given } : e)));
  if (after) say(after);
  intakeDraft.setWorking(true);
  await advance(deps);
  return null;
}

/**
 * Ask: the question goes to the model with the drawing or picture added, if there is one, and its answer joins the conversation,
 * under a line for each thing it looked up in the Master Data to give it. Nothing is created.
 */
export async function askQuestion(question: string, drawing: File | undefined, ask: (question: string, drawing?: File) => Promise<{ answer: string; lookups: string[] }>, title?: BuildDeps["title"]): Promise<void> {
  const run = newId(), mine = stops;
  push({ kind: "user", id: run, text: question, files: drawing ? [drawing] : [], via: "ask" });
  if (title) void nameChat(title, question, drawing ? drawing.name : "");
  intakeDraft.setNote("");
  intakeDraft.setWorking(true);
  const key = `ask:${run}`;
  step(key, "Answering", "running", "");
  try {
    const { answer, lookups } = await ask(question, drawing);
    if (stops !== mine) return;
    dropStep(key);
    lookups.forEach((looked, i) => { step(`looked:${run}:${i}`, `Looked up ${looked}`, "done", ""); });
    say(answer);
  } catch (error) {
    if (stops !== mine) return;
    step(key, "Could not answer", "failed", messageOf(error));
  }
  intakeDraft.setWorking(false);
}

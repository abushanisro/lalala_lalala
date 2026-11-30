// Carries the New page's conversation out: reads what was sent, asks the person for what a cost still needs, then creates the project
// and costs its parts. A fixed sequence of steps, with the model only where a step needs it (reading a drawing, answering a question):
// what is created is decided by the rules in conversation.ts and plan.ts, never by generated text. Everything it learns goes into the
// draft (lib/intake/draft.ts), so it carries on while the page is not on screen. What it calls is given as `deps`, so the order can
// be tested without a server.
import type { AssemblyReport } from "@/lib/api/cad-uploads";
import { NO_BRIEF, type DrawingReading, type IntakeBrief, type IntakePick, type IntakePickRequest } from "@/lib/api/drawing-readings";
import type { PickedWork } from "@/lib/api/intake-plans";
import type { LookState } from "@/lib/api/look-models";

import { assemblyContext, assemblyWords } from "./assembly";
import {
  answeredFromList, applyAnswer, LIVES, matchesNone, narrative, needKey, nextNeed, questionFor, sizeOf, SOLID, statedAnswer, VOLUMES, WALLS, withBrief,
  type Answer, type Entry,
} from "./conversation";
import { intakeChats, intakeDraft, newEntryId as newId } from "./draft";
import { gradeFor, intakeFileKind, modelled, namedAfter, modelOnlyParts, pairWithModels, planBlockers, planPart, shapeSummary, sketchProportions, type IntakePlan, type PlanPart } from "./plan";
import { answerPlanner, planTurn, plannerFits, tellPlanner, type PlannerDeps } from "./planner";
import { fromPicture, type IntakeEvent, type IntakeResult, type Made, type StepState } from "./run";

import type { BuildState } from "./draft";

/** A CAD upload as the build reads it: where it stands, the report once it is read, and the parts it has created so far when it is being imported. */
export interface HeldCad { id: string; status: string; errorDetail: string | null; result: { report: AssemblyReport } | null; createdItemIds?: string[] }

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
  /**
   * `stopped` says whether the person has asked to stop: what is being made then ends after the step in hand. `made` is what the
   * build made first (`begin`): it is carried on with, and nothing of it is created twice.
   */
  create(plan: IntakePlan, files: ReadonlyMap<string, File>, onEvent: (event: IntakeEvent) => void, stopped: () => boolean, made?: Made): Promise<IntakeResult>;
  /**
   * Makes the project, its BOM and a part for each picture before anything is asked, so each part's 3D model is made and shown
   * first (run.ts beginIntake). With `look` and `models`, it is what makes a build of pictures show its models first. Absent: the questions
   * come first and everything is created after them, as for a drawing.
   */
  begin?(plan: IntakePlan, files: ReadonlyMap<string, File>, onEvent: (event: IntakeEvent) => void): Promise<Made>;
  /**
   * Whether this server can make a 3D model from a picture at all. Asked before anything is created: with no generator (or no
   * answer) nothing is made first, so a conversation left unfinished leaves no part behind for a model that would never come.
   */
  models?(): Promise<boolean>;
  /**
   * Whether a STEP file holds one part and not an assembly of several. A drawing is given the STEP that is its own 3D model only
   * when the file is one part; absent, no file is given to a drawing and each is imported as it is.
   */
  onePartStep?(file: File): Promise<boolean>;
  /** Where a part's 3D model stands. Null when it cannot be read. */
  look?(itemId: string): Promise<LookState | null>;
  /** Asks for a part's 3D model to be made again. */
  makeLook?(itemId: string): Promise<unknown>;
  /** The pause between two askings after a 3D model. Tests give one that does not wait. */
  pause?(ms: number): Promise<void>;
  /**
   * Reads a CAD file before anything is created (cad-uploads, held) and tells where the reading stands. With both, Plan mode plans a
   * zip or STEP file from its own parts; without them it is imported on Create, as before.
   */
  holdCad?(file: File): Promise<HeldCad>;
  cadUpload?(uploadId: string): Promise<HeldCad>;
  /**
   * Imports a CAD file into a BOM that exists (cad-uploads). With `begin`, `cadUpload` and the planner, Build mode shows a zip or
   * STEP file's parts first (the project and its BOM are made, the file imported, each part's 3D model beside the chat), then the
   * planner asks what a cost needs, and every part is costed as it answers. Without it the file is imported and left uncosted.
   */
  importCad?(bomId: string, file: File): Promise<HeldCad>;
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
  leaveMade("Stopped. Nothing was created.");
  intakeDraft.setBuild(null);
  intakeDraft.setWorking(false);
}

/**
 * The build ends here. What it made first (the project, its BOM, the parts of its pictures) stays, with no cost: it is told as
 * what was made, so the parts stay beside the chat. With nothing made first, `nothing` is said.
 */
function leaveMade(nothing: string, imported?: string): void {
  const made = intakeDraft.get().build?.made;
  if (made?.cad) {
    // A CAD file imported first: its project, its BOM and its parts stay beside the chat, with no cost. `imported` says why the
    // build ends there when it was not the person who stopped it.
    push({ kind: "result", id: newId(), result: { projectId: made.projectId, bomId: made.bomId, cadImported: 1, stopped: true, parts: [] } });
    say(imported ?? `Stopped. The project and the parts of ${made.cad.file} stay in its BOM, with no cost.`);
    return;
  }
  if (!made || Object.keys(made.items).length === 0) { say(nothing); return; }
  intakeDraft.setThread(thread => thread.map(e => (e.kind === "model" && (e.state === "making" || e.state === "ready") ? { ...e, state: "unused" as const } : e)));
  push({ kind: "result", id: newId(), result: { projectId: made.projectId, bomId: made.bomId, cadImported: 0, stopped: true,
    parts: Object.entries(made.items).map(([file, itemId]) => ({ file, itemId, costed: false, detail: "Stopped before it was costed." })) } });
  say("Stopped. The project and its parts stay as they are, with no cost.");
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
export async function startBuild(note: string, files: File[], deps: BuildDeps, mode: "build" | "plan" = "build", picked: readonly PickedWork[] = []): Promise<void> {
  const run = newId(), mine = stops;
  push({ kind: "user", id: run, text: note.trim(), files, via: mode, ...(picked.length > 0 ? { picked: [...picked] } : {}) });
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
  let cadFiles = files.filter(f => intakeFileKind(f.name) === "cad").map(f => f.name);
  // A drawing and the STEP of the same part are one part: the STEP is its 3D model and the drawing its reference. Without this the
  // drawing had a block built from its reading and costed, and the real model beside it was imported as a second part with no cost.
  if (parts.length > 0 && cadFiles.length > 0 && deps.onePartStep) {
    const single = new Set<string>();
    for (const file of files.filter(f => /\.(step|stp)$/i.test(f.name))) {
      if (await deps.onePartStep(file).catch(() => false)) single.add(file.name);
      if (stops !== mine) return;
    }
    const paired = pairWithModels(parts, cadFiles, name => single.has(name));
    for (const part of paired.parts.filter(p => p.model !== undefined)) {
      say(`${part.model ?? ""} is the 3D model of ${part.name}: the part is analysed and costed from it, and ${part.file} is kept with it as its drawing. Nothing is built from the drawing.`);
    }
    parts.splice(0, parts.length, ...paired.parts);
    // A STEP of one part that no drawing is of is a part of its own, costed from its model like the others, not only imported.
    const alone = modelOnlyParts(paired.cadFiles, name => single.has(name));
    for (const part of alone.parts) say(`${part.file} has no drawing of its own: it is a part of its own, ${part.name}, analysed and costed from its 3D model.`);
    parts.push(...alone.parts);
    cadFiles = alone.cadFiles;
  }
  const naming = nameChat(deps.title, note.trim(), told.length > 0 ? told.join(" ") : files.map(f => f.name).join(", "));
  if (parts.length === 0 && cadFiles.length === 0) {
    say("Nothing here can be made into a part, so nothing was created.");
    intakeDraft.setWorking(false);
    return;
  }
  // Plan mode plans a CAD file from its own parts: it is read first (held: nothing is created), and the planner is told what it holds.
  let cad: BuildState["cad"];
  const cadFile = parts.length === 0 && cadFiles.length === 1 ? files.find(f => f.name === cadFiles[0]) : undefined;
  if (mode === "plan" && deps.planner !== undefined && cadFile) {
    cad = await readCad(cadFile, deps, run);
    if (stops !== mine) return;
  }
  // Build mode shows a CAD file's parts first: the project and its BOM are made and the file imported, so every part and its 3D
  // model stand beside the chat; then the planner asks what a cost needs, and every part is costed as it answers.
  // The project is named as the chat is (its title, given by the AI from the prompt); until that name comes, or when none does, by
  // its part or its file. The prompt is never the name: it is kept as the project's description.
  const projectName = parts[0]?.name ?? files[0]?.name.replace(/\.[^.]+$/, "") ?? "";
  const projectDescription = note.trim();
  let made: Made | undefined;
  if (mode === "build" && deps.planner !== undefined && cadFile && deps.begin && deps.importCad && deps.cadUpload) {
    const first = await importFirst(cadFile, deps, run, mine, { projectName, ...(projectDescription ? { projectDescription } : {}), bomName: "Imported parts", location: "", annualVolume: null, productionLifeYears: null, batchSize: null, parts: [], cadFiles }, naming);
    if (stops !== mine || first === "ended") return;
    if (first) ({ cad, made } = first);
  }
  // What the person's own words state (how many a year, for how long, where, a wall, a size) is taken, so it is not asked again.
  let stated: IntakeBrief = NO_BRIEF;
  if ((parts.length > 0 || cad) && note.trim() !== "") {
    const key = `brief:${run}`;
    step(key, "Reading what you wrote", "running", "");
    stated = await deps.brief(note.trim(), [...deps.locations]).catch((): IntakeBrief => NO_BRIEF);
    if (stops !== mine) return;
    dropStep(key);
  }
  // A part its picture left nameless ("Pasted image 1") is called what the chat is called, before anything is asked about it.
  const called = await Promise.race([naming, new Promise<null>(resolve => { setTimeout(() => { resolve(null); }, NAME_WAIT_MS); })]);
  if (stops !== mine) return;
  const { plan, taken } = withBrief(namedAfter({
    projectName, ...(projectDescription ? { projectDescription } : {}),
    bomName: parts.length > 0 ? "Parts from drawings" : "Imported parts",
    location: "", annualVolume: null, productionLifeYears: null, batchSize: null, parts, cadFiles,
    ...(cad && cadFile ? { assembly: { file: cadFile.name, uploadId: cad.uploadId, plan: null } } : {}),
  }, called), stated, deps.locations, deps.groups);
  if (taken.length > 0) say(`From what you wrote: ${taken.join(", ")}.`);
  // Plan mode plans one part with the planner: it reasons from this part, asks what it must, and writes the plan. A job of several
  // files, and a page with no planner, is asked the fixed questions.
  const planned = deps.planner !== undefined && (mode === "plan" ? plannerFits(plan) || cad !== undefined : made !== undefined && cad !== undefined);
  intakeDraft.setBuild({
    plan, files, reads, closed: [], stated, ...(mode === "plan" ? { review: "asking" as const } : {}), ...(planned ? { planner: { searchesUsed: 0, sources: [] } } : {}), ...(cad ? { cad } : {}),
    ...(made ? { made, madeRun: run } : {}),
  });
  if (planned) {
    if (made) say("Now the questions a cost needs. Each has a recommended answer; every part is costed as soon as they are answered.");
    await planTurn(plannerDeps(deps));
    await carryOut(deps);
    return;
  }
  // A build of pictures shows each part's 3D model first: the questions follow once the person has chosen to use it or not.
  if (mode === "build" && deps.begin && deps.look && deps.models && plan.parts.some(fromPicture)) {
    const can = await deps.models().catch(() => false);
    if (stops !== mine) return;
    if (can) {
      const theirTurn = await modelsFirst(deps, run, mine);
      if (theirTurn || stops !== mine) return;
    }
  }
  await advance(deps);
}

/** How long a CAD file's reading is waited for, and how often it is asked after: a large assembly takes a few minutes. */
const CAD_READ_WAIT_MS = 6 * 60_000;
const CAD_READ_POLL_MS = 3_000;

/**
 * Reads a CAD file and waits for it. With no `bomId` it is read before anything is created (sent held, until its parts are read).
 * With one it is imported into that BOM (until its parts are created there), and each look tells how many parts are in so far. The
 * reading is said in a sentence. Undefined when it could not be read or did not finish in time, or the person stopped.
 */
async function readCad(file: File, deps: BuildDeps, run: number, bomId?: string, onStarted?: (uploadId: string) => void): Promise<BuildState["cad"]> {
  const send = bomId === undefined ? deps.holdCad?.bind(deps) : (cad: File) => deps.importCad?.(bomId, cad) ?? Promise.reject(new Error("This page cannot import a CAD file."));
  if (!send || !deps.cadUpload) return undefined;
  const ask: (uploadId: string) => Promise<HeldCad> = deps.cadUpload.bind(deps);
  const importing = bomId !== undefined, ended = importing ? "done" : "analysed";
  const mine = stops;
  const key = `cad:${run}:${file.name}`;
  const pause = (ms: number): Promise<void> => (deps.pause ? deps.pause(ms) : new Promise<void>(resolve => { setTimeout(resolve, ms); }));
  const doing = importing ? `Importing ${file.name}` : `Reading ${file.name}`;
  step(key, doing, "running", importing ? "Reading its parts from the CAD" : "Its parts, their quantities and true sizes, from the CAD");
  try {
    let held: HeldCad = await send(file);
    onStarted?.(held.id);
    for (const until = Date.now() + CAD_READ_WAIT_MS; held.status !== ended && held.status !== "failed"; ) {
      if (Date.now() > until) {
        step(key, importing ? `Still importing ${file.name}` : `Still reading ${file.name}`, "failed", importing ? "Its parts appear in the BOM as it finishes." : "It is imported as it is when you create the project.");
        return undefined;
      }
      await pause(CAD_READ_POLL_MS);
      if (stops !== mine) return undefined;
      const was: HeldCad = held;
      held = await ask(was.id).catch(() => was);                      // not answered just now: asked again
      const inBom = held.createdItemIds?.length ?? 0;
      // Its parts are created one after the other, each with its 3D model: the line counts them as they arrive in the BOM.
      if (importing && inBom > 0 && held.status !== ended) step(key, doing, "running", `${inBom} ${inBom === 1 ? "item" : "items"} in the BOM so far`);
    }
    if (stops !== mine) return undefined;
    if (held.status === "failed" || !held.result) { step(key, importing ? `Could not import ${file.name}` : `Could not read ${file.name}`, "failed", held.errorDetail ?? "The file could not be read."); return undefined; }
    const context = assemblyContext(file.name, held.result.report);
    step(key, importing ? `Imported ${file.name}` : `Read ${file.name}`, "done", `${context.partsTotal} distinct ${context.partsTotal === 1 ? "part" : "parts"}${importing ? ", each with its 3D model, in the BOM beside this chat" : ""}`);
    say(assemblyWords(context));
    return { uploadId: held.id, context };
  } catch (error) {
    if (stops !== mine) return undefined;
    step(key, importing ? `Could not import ${file.name}` : `Could not read ${file.name}`, "failed", messageOf(error));
    return undefined;
  }
}

/**
 * Build mode's first step for a CAD file: the project and its BOM are made and the file is imported into it, so its parts stand
 * beside the chat, each with its 3D model, before anything is asked. Returns what was made and what the file holds; null when the
 * project or its BOM could not be made (the file is then imported after the questions, as before); "ended" when the build is over
 * (the person stopped, or the import failed or is still running: what was made stays, and is said).
 */
async function importFirst(file: File, deps: BuildDeps, run: number, mine: number, plan: IntakePlan, naming: Promise<string | null>): Promise<{ made: Made; cad: NonNullable<BuildState["cad"]> } | null | "ended"> {
  if (!deps.begin) return null;
  // The project is named as the chat is, when the person's words gave it no name of its own.
  const called = await Promise.race([naming, new Promise<null>(resolve => { setTimeout(() => { resolve(null); }, NAME_WAIT_MS); })]);
  if (stops !== mine) return "ended";
  let made: Made;
  creating = true;
  try {
    made = await deps.begin(namedAfter(plan, called), new Map([[file.name, file]]), event => { step(`make:${run}:${event.key}`, event.title, event.state, event.detail); });
  } catch {
    return null;                                           // its line says why
  } finally {
    creating = false;
  }
  const ends = (why?: string): "ended" => {
    // With the file in the BOM (or on its way there) the BOM stays beside the chat; with nothing sent yet it is empty, and said so.
    if (made.cad) leaveMade("", why);
    else say(why ?? "Stopped. The project and its BOM were created and are empty.");
    intakeDraft.setBuild(null);
    intakeDraft.setStopping(false);
    intakeDraft.setWorking(false);
    return "ended";
  };
  // The BOM is beside the chat from now on: its parts appear in it as the import creates them.
  const hold = (now: Made): void => { intakeDraft.setBuild({ plan, files: [file], reads: {}, closed: [], made: now, madeRun: run }); };
  hold(made);
  if (intakeDraft.get().stopping) return ends();
  const cad = await readCad(file, deps, run, made.bomId, uploadId => { made = { ...made, cad: { file: file.name, uploadId } }; hold(made); });
  if (stops !== mine) return "ended";                      // stopped while it was imported: stopBuild has said what stays
  // Not imported (its line says why), or still on its way: the questions need the file's parts, so nothing is asked or costed now.
  if (!cad) return ends(`Nothing was costed: the questions for a cost need the parts of ${file.name}, and they are not all in the BOM. The project and its BOM stay as they are.`);
  return { made, cad };
}

/**
 * Build mode with the planner: the plan it wrote is carried out at once. Nothing waits for a Create: the parts are in the BOM
 * already, and each is costed as the plan says.
 */
async function carryOut(deps: BuildDeps): Promise<void> {
  const { build, working } = intakeDraft.get();
  if (!build?.made?.cad || build.review !== undefined || working || !build.plan.assembly?.plan) return;
  say("The plan is written. Each part is now costed with it: its cost appears in the BOM beside this chat as it is done.");
  await create(deps);
}

/** How long a 3D model is waited for before the build goes on without it, and how often it is asked after. */
const LOOK_WAIT_MS = 6 * 60_000;
const LOOK_POLL_MS = 3_000;
/** How often in a row a model's state may fail to be read before the conversation stops waiting for it. */
const LOOK_READ_TRIES = 3;

const setModel = (itemId: string, state: Extract<Entry, { kind: "model" }>["state"], failure?: string): void => {
  intakeDraft.setThread(thread => thread.map(e => (e.kind === "model" && e.itemId === itemId && (e.state === "making" || state === "making")
    ? { kind: "model", id: e.id, itemId: e.itemId, projectId: e.projectId, bomId: e.bomId, file: e.file, name: e.name, state, ...(failure ? { failure } : {}) } : e)));
};

/**
 * Asks after the 3D models of the given parts until each is ready or will not come, and marks each in the conversation. A part
 * whose server has no generator is not told of at all: its card is taken away, and the build goes on as it did before there were
 * models. Returns false when the person stopped meanwhile.
 */
async function awaitModels(deps: BuildDeps, itemIds: string[], mine: number): Promise<boolean> {
  const waiting = new Set(itemIds);
  const unread = new Map<string, number>();
  const until = Date.now() + LOOK_WAIT_MS;
  const pause = (ms: number): Promise<void> => (deps.pause ? deps.pause(ms) : new Promise<void>(resolve => { setTimeout(resolve, ms); }));
  for (;;) {
    for (const itemId of [...waiting]) {
      const state = await deps.look?.(itemId).catch((): LookState | null => null) ?? null;
      if (stops !== mine) return false;
      if (!state) {                                             // not read just now: asked again, a few times
        unread.set(itemId, (unread.get(itemId) ?? 0) + 1);
        if ((unread.get(itemId) ?? 0) >= LOOK_READ_TRIES) {
          setModel(itemId, "failed", "The 3D model could not be read just now. It shows in the preview when it is ready.");
          waiting.delete(itemId);
        }
        continue;
      }
      unread.delete(itemId);
      if (state.look && state.attempt?.status !== "generating") { setModel(itemId, "ready"); waiting.delete(itemId); }
      else if (state.attempt?.status === "failed") { setModel(itemId, "failed", state.attempt.failure ?? "The 3D model could not be made."); waiting.delete(itemId); }
      else if (!state.enabled && !state.attempt) {              // no generator on this server: nothing is said of a model
        intakeDraft.setThread(thread => thread.filter(e => !(e.kind === "model" && e.itemId === itemId)));
        waiting.delete(itemId);
      } else if (state.enabled && !state.attempt && !state.look) {   // it was not taken (the day's models are used up)
        setModel(itemId, "failed", "The 3D model could not be asked for just now.");
        waiting.delete(itemId);
      }
    }
    if (waiting.size === 0) return true;
    if (Date.now() > until) {
      for (const itemId of waiting) setModel(itemId, "failed", "The 3D model is taking long. It shows in the preview when it is ready.");
      return true;
    }
    await pause(LOOK_POLL_MS);
    if (stops !== mine) return false;
  }
}

/**
 * Makes the project, its BOM and the parts of the pictures at once, and shows each part's 3D model as it is made. Returns true when
 * it is now the person's turn (a model is ready for them to use or not), false when the build goes on to its questions (no model
 * came, or nothing could be made first).
 */
async function modelsFirst(deps: BuildDeps, run: number, mine: number): Promise<boolean> {
  const build = intakeDraft.get().build;
  if (!build || !deps.begin) return false;
  let made: Made;
  creating = true;
  try {
    const chat = intakeChats.get().find(c => c.id === intakeChats.openId());
    made = await deps.begin(namedAfter(build.plan, chat?.named ? chat.title : null), new Map(build.files.map(file => [file.name, file])),
      event => { step(`make:${run}:${event.key}`, event.title, event.state === "running" && event.detail.startsWith("Created.") ? "done" : event.state, event.detail); });
  } catch {
    // The project or its BOM could not be created now (its line says why): everything is created after the questions, as before.
    return false;
  } finally {
    creating = false;
  }
  intakeDraft.setBuild({ ...build, made, madeRun: run });
  if (intakeDraft.get().stopping) {                       // stopped while the parts were being created: they stay, with no cost
    leaveMade("Stopped. Nothing was created.");
    intakeDraft.setBuild(null);
    intakeDraft.setStopping(false);
    intakeDraft.setWorking(false);
    return true;
  }
  const pictures = build.plan.parts.filter(part => made.items[part.file]);
  if (pictures.length === 0) return false;
  for (const part of pictures) {
    push({ kind: "model", id: newId(), itemId: made.items[part.file] ?? "", projectId: made.projectId, bomId: made.bomId, file: part.file, name: part.name, state: "making" });
  }
  if (!await awaitModels(deps, pictures.map(part => made.items[part.file] ?? ""), mine)) return true;
  const ready = intakeDraft.get().thread.filter(e => e.kind === "model" && e.state === "ready");
  if (ready.length === 0) return false;
  say(ready.length === 1
    ? "Your 3D model is ready. It is made by AI from your picture: its hidden side is a guess and nothing of it is measured. Use it, or have it made again. The questions for the cost follow."
    : `${ready.length} 3D models are ready. They are made by AI from your pictures: their hidden sides are a guess and nothing of them is measured. Use each, or have it made again. The questions for the cost follow.`);
  intakeDraft.setWorking(false);                          // the person's turn
  return true;
}

/**
 * The person's word on a ready 3D model: use it (the part is costed from it where that is sound) or go on without it (it stays
 * shown, and the cost is from the shape read from the picture). When no model still waits for their word, the questions follow.
 */
export async function decideModel(entryId: number, use: boolean, deps: BuildDeps): Promise<void> {
  const { build, thread, working } = intakeDraft.get();
  const entry = thread.find(e => e.kind === "model" && e.id === entryId);
  if (!build?.made || entry?.kind !== "model" || working || (entry.state !== "ready" && !(entry.state === "failed" && !use))) return;
  const waited = modelWaits(thread);
  intakeDraft.setThread(current => current.map(e => (e.kind === "model" && e.id === entryId ? { ...e, state: use ? "used" as const : "unused" as const } : e)));
  if (use) intakeDraft.setBuild({ ...build, made: { ...build.made, approved: [...build.made.approved.filter(file => file !== entry.file), entry.file] } });
  // The questions follow the last word that was waited for. A model that failed is not waited for: the build has gone on already.
  if (!waited || modelWaits(intakeDraft.get().thread)) return;
  intakeDraft.setWorking(true);
  await advance(deps);
}

/** Has a part's 3D model made again: the one shown stays until the new one is ready. */
export async function remakeModel(entryId: number, deps: BuildDeps): Promise<void> {
  const { build, thread, working } = intakeDraft.get();
  const entry = thread.find(e => e.kind === "model" && e.id === entryId);
  if (!build?.made || entry?.kind !== "model" || working || !deps.makeLook || (entry.state !== "ready" && entry.state !== "failed")) return;
  const mine = stops;
  intakeDraft.setWorking(true);
  setModel(entry.itemId, "making");
  try {
    await deps.makeLook(entry.itemId);
  } catch (error) {
    if (stops !== mine) return;
    setModel(entry.itemId, "failed", messageOf(error));
    intakeDraft.setWorking(false);
    return;
  }
  if (stops !== mine) return;
  // The new look is asked for: until the server says it is being made, the earlier one must not be read as the answer.
  if (await awaitModels(deps, [entry.itemId], mine)) intakeDraft.setWorking(false);
}

/** Whether the build waits for the person's word on a 3D model: one is ready, and no question was asked yet after it. */
export function modelWaits(thread: readonly Entry[]): boolean {
  const at = thread.reduce((found, entry, index) => (entry.kind === "model" && entry.state === "ready" ? index : found), -1);
  return at >= 0 && !thread.slice(at + 1).some(entry => entry.kind === "question" || entry.kind === "result");
}

/** What the planner calls, from what the build calls. */
function plannerDeps(deps: BuildDeps): PlannerDeps {
  if (!deps.planner) throw new Error("This page has no planner.");
  return { turn: deps.planner, groups: deps.groups, locations: deps.locations, webResearch: deps.webResearch !== false };
}

/** What the person types to the planner while a plan is being made or waits: a correction, an answer in their own words, what to do next. */
export async function tellPlan(text: string, deps: BuildDeps): Promise<void> {
  if (!deps.planner) return;
  await tellPlanner(text, plannerDeps(deps));
  await carryOut(deps);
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
      const subject = build.plan.parts.find(p => modelled(p) && p.processGroup && p.grade);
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
    leaveMade(`Nothing was created. ${blocker}`);
  } else {
    const run = newId();
    creating = true;
    try {
      // What a picture left nameless is called after the chat, once the chat was given a name.
      const chat = intakeChats.get().find(c => c.id === intakeChats.openId());
      // What was made first is carried on with. Its costing is told in lines of its own at the end of the conversation, where the
      // person is reading; the lines that told of its creation, further up, now say only that.
      if (build.madeRun !== undefined) {
        const early = `make:${build.madeRun}:part:`;
        intakeDraft.setThread(thread => thread.map(e => (e.kind === "step" && e.key.startsWith(early) && e.detail.startsWith("Created.") ? { ...e, detail: "Created" } : e)));
      }
      const result = await deps.create(namedAfter(build.plan, chat?.named ? chat.title : null), new Map(build.files.map(file => [file.name, file])),
        event => { step(`make:${run}:${event.key}`, event.title, event.state, event.detail); }, () => intakeDraft.get().stopping, build.made);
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
  if (entry.question.need.kind === "ask") {
    if (!deps.planner) return null;
    const why = await answerPlanner(entryId, answer, plannerDeps(deps));
    await carryOut(deps);
    return why;
  }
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
export async function askQuestion(question: string, drawing: File | undefined, ask: (question: string, drawing?: File, picked?: readonly PickedWork[]) => Promise<{ answer: string; lookups: string[] }>,
  title?: BuildDeps["title"], picked: readonly PickedWork[] = []): Promise<void> {
  const run = newId(), mine = stops;
  push({ kind: "user", id: run, text: question, files: drawing ? [drawing] : [], via: "ask", ...(picked.length > 0 ? { picked: [...picked] } : {}) });
  if (title) void nameChat(title, question, drawing ? drawing.name : "");
  intakeDraft.setNote("");
  intakeDraft.setWorking(true);
  const key = `ask:${run}`;
  step(key, "Answering", "running", "");
  try {
    // The picks go only when there are some: a question with none is asked as it always was.
    const { answer, lookups } = picked.length > 0 ? await ask(question, drawing, picked) : await ask(question, drawing);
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

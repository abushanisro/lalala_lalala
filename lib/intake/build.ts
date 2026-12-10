// Carries the New page's conversation out: reads what was sent, asks the person for what a cost still needs, then creates the project
// and costs its parts. A part is shown and costed from its own CAD file (STEP, Parasolid) only: a drawing or a picture is read for
// what it states and kept with the part, and no 3D model is made from it. A fixed sequence of steps, with the model only where a step needs it (reading a drawing, answering a question):
// what is created is decided by the rules in conversation.ts and plan.ts, never by generated text. Everything it learns goes into the
// draft (lib/intake/draft.ts), so it carries on while the page is not on screen. What it calls is given as `deps`, so the order can
// be tested without a server.
import type { AssemblyReport, CadUploadDrawing } from "@/lib/api/cad-uploads";
import { NO_BRIEF, type AskReport, type DrawingReading, type IntakeBrief, type IntakePick, type IntakePickRequest, type ProcessReview } from "@/lib/api/drawing-readings";
import type { StatedMaterialMatch } from "@/lib/api/hooks/useRawMaterials";
import type { PickedWork } from "@/lib/api/intake-plans";

import { assemblyContext, assemblyWords, drawingWords } from "./assembly";
import { answeredFromList, applyAnswer, LIVES, matchesNone, narrative, narrativePoints, needKey, nextNeed, questionFor, VOLUMES, withBrief, type Answer, type Entry } from "./conversation";
import { intakeChats, intakeDraft, newEntryId as newId } from "./draft";
import { onePack, zipsToJoin } from "./one-pack";
import { fromDrawing, intakeFileKind, namedAfter, modelOnlyParts, pairWithModels, planBlockers, planPart, shapeSummary, sized, type IntakePlan, type PlanPart } from "./plan";
import { answerPlanner, approvePlanner, planTurn, plannerFits, tellPlanner, type PlannerDeps } from "./planner";
import { approvedFrom, approvedInWords, withApproved } from "./process-review";
import { NOWHERE, placeSaid, type StartIn } from "./start-in";

import type { BuildState } from "./draft";
import type { IntakeEvent, IntakeResult, Made, StepState } from "./run";

/** Drawings the New page reads at once: the AI requests a person may run at once (the server's AI_MAX_CONCURRENT_PER_USER, 2). */
export const DRAWINGS_READ_AT_ONCE = 2;

/** A CAD upload as the build reads it: where it stands, the report once it is read, and the parts it has created so far when it is being imported. */
export interface HeldCad {
  id: string; status: string; errorDetail: string | null; result: { report: AssemblyReport } | null; createdItemIds?: string[];
  /** The drawings the pack held beside its models, each with the part it is kept with. */
  drawings?: CadUploadDrawing[];
}

export interface BuildDeps {
  read(file: File, note: string): Promise<DrawingReading>;
  /** The process groups of the catalog, and the places parts can be made, as the page has them. */
  groups: readonly string[];
  locations: readonly string[];
  /** The material grades of a process group. */
  grades(processGroup: string): Promise<string[]>;
  /** The database grade a material is stated to be, among a process group's grades: the one it is, or what to offer in its place. */
  matchMaterial(stated: string, processGroup: string): Promise<StatedMaterialMatch>;
  /** Where the person's last parts were made ("" when none yet): offered first when the build asks where these are made. */
  madeIn: string;
  /** Where a job is costed before the person says otherwise (start-in.ts): taken as read, so the place is not asked. Absent: asked. */
  startIn?: () => Promise<StartIn>;
  /** Two words that name the chat, from what was sent and what the drawing shows. */
  title: (said: string, about: string) => Promise<string>;
  /** One turn of Plan mode's planner (planner.ts). Absent: Plan mode asks the fixed questions, as Build does. */
  planner?: PlannerDeps["turn"];
  /** False when the person has switched the planner's web research off. */
  webResearch?: boolean;
  /** What the person's own words state that a cost needs (how many, for how long, where, how it is made): each only when stated. */
  brief(said: string, places: string[]): Promise<IntakeBrief>;
  /** The model's picks from a list: what is likely for a part (its process, material, quantity, life), or the listed answer the person's own words mean. */
  pick(request: IntakePickRequest): Promise<IntakePick[]>;
  /**
   * The processes that could make each part that was sent, the recommended one first, reasoned from the drawings and the 3D models
   * (`files`), with web research where a part's kind is not plain: what the build puts to the person to review before its questions.
   * Absent: the build asks about each part's process, as it did before.
   */
  processOptions?(note: string, known: string, files: File[]): Promise<{ review: ProcessReview | null; lookups: string[]; notRead?: string[] }>;
  /**
   * `stopped` says whether the person has asked to stop: what is being made then ends after the step in hand. `made` is what the
   * build made first (`begin`): it is carried on with, and nothing of it is created twice.
   */
  create(plan: IntakePlan, files: ReadonlyMap<string, File>, onEvent: (event: IntakeEvent) => void, stopped: () => boolean, made?: Made): Promise<IntakeResult>;
  /**
   * Makes the project and its BOM before anything is asked (run.ts beginIntake), so a CAD file can be imported into it at once and
   * its parts stand beside the chat while the questions are asked. Absent: everything is created after the questions.
   */
  begin?(plan: IntakePlan, onEvent: (event: IntakeEvent) => void): Promise<Made>;
  /**
   * Whether a STEP file holds one part and not an assembly of several. A drawing is given the STEP that is its own 3D model only
   * when the file is one part; absent, no file is given to a drawing and each is imported as it is.
   */
  onePartStep?(file: File): Promise<boolean>;
  /** The material a STEP file of one part states for it, as written in the file; null when it states none. */
  stepMaterial?(file: File): Promise<string | null>;
  /** The pause between two askings after a CAD file's reading. Tests give one that does not wait. */
  pause?(ms: number): Promise<void>;
  /**
   * Reads a CAD file before anything is created (cad-uploads, held) and tells where the reading stands. With both, Plan mode plans a
   * zip or STEP file from its own parts; without them it is imported on Create, as before.
   */
  holdCad?(file: File): Promise<HeldCad>;
  cadUpload?(uploadId: string): Promise<HeldCad>;
  /**
   * Has the drawings a pack holds beside its models read, once each (cad-uploads), and answers what each states. Spends AI for a
   * drawing not read before. Absent: the pack is planned from its parts alone, as before.
   */
  readDrawings?(uploadId: string): Promise<{ drawings: CadUploadDrawing[]; note: string | null }>;
  /**
   * Imports a CAD file into a BOM that exists (cad-uploads). With `begin`, `cadUpload` and the planner, Build mode shows a zip or
   * STEP file's parts first (the project and its BOM are made, the file imported, each part's 3D model beside the chat), then the
   * planner asks what a cost needs, and every part is costed as it answers. Without it the file is imported and left uncosted.
   */
  importCad?(bomId: string, file: File): Promise<HeldCad>;
}

const messageOf = (error: unknown): string => (error instanceof Error && error.message ? error.message : "The server did not answer.");

const push = (entry: Entry): void => { intakeDraft.setThread(thread => [...thread, entry]); };
/** `points`: what the chat shows in place of the text, when the text is everything read off a drawing. */
const say = (text: string, points?: string): void => { push({ kind: "say", id: newId(), text, ...(points !== undefined && points !== text ? { points } : {}) }); };
/**
 * Says a line once: not again while it was already said since the person last wrote. For what several steps of one build each find
 * out by themselves: that the material a drawing states rules a process out is found by the pick of the process, and again by the
 * pick of the material.
 */
export function sayOnce(text: string): void {
  const thread = intakeDraft.get().thread;
  const since = thread.slice(thread.map(entry => entry.kind).lastIndexOf("user") + 1);
  if (!since.some(entry => entry.kind === "say" && entry.text === text)) say(text);
}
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
 * The build ends here. What it made first (a CAD file imported into a project and its BOM) stays, with no cost: it is told as what
 * was made, so the parts stay beside the chat. With nothing imported first, `nothing` is said.
 */
function leaveMade(nothing: string, imported?: string): void {
  const made = intakeDraft.get().build?.made;
  if (!made?.cad) { say(nothing); return; }
  // Its project, its BOM and its parts stay beside the chat, with no cost. `imported` says why the build ends there when it was not
  // the person who stopped it.
  push({ kind: "result", id: newId(), result: { projectId: made.projectId, bomId: made.bomId, cadImported: 1, stopped: true, parts: [] } });
  say(imported ?? `Stopped. The project and the parts of ${made.cad.file} stay in its BOM, with no cost.`);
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
 * it: nothing is created until they say so (createPlanned). `approved`: the processes the person approved on a review before this
 * build (after an Ask): they are the parts', and are not reviewed again.
 */
export async function startBuild(note: string, sent: File[], deps: BuildDeps, mode: "build" | "plan" = "build", picked: readonly PickedWork[] = [],
  approved?: { review: ProcessReview; approved: (string | null)[] }): Promise<void> {
  const run = newId(), mine = stops;
  push({ kind: "user", id: run, text: note.trim(), files: sent, via: mode, ...(picked.length > 0 ? { picked: [...picked] } : {}) });
  intakeDraft.clearInputs();
  intakeDraft.setWorking(true);
  // A zip of 3D models and a zip of their drawings, sent together, are one pack (one-pack.ts): it is planned and read as one CAD file,
  // so the drawings are paired with the models and what they state reaches the questions. A zip that cannot be opened here is sent as it is.
  const packed = zipsToJoin(sent) ? await onePack(sent).catch(() => null) : null;
  if (stops !== mine) return;
  const files = packed ? [...sent.filter(file => !packed.from.includes(file.name)), packed.file] : sent;
  if (packed) say(`${packed.from.join(" and ")} are read as one pack: each drawing is paired with the 3D model of its name, and what the drawings state goes into the questions.`);
  const parts: PlanPart[] = [];
  const told: string[] = [];
  const reads: Record<string, DrawingReading["process"]> = {};
  // The drawings are read DRAWINGS_READ_AT_ONCE at a time (the AI requests a person may run at once, AI_MAX_CONCURRENT_PER_USER: one more
  // is refused), each reading a slow AI call of its own; what they say is told in the order of the files.
  const drawingFiles = files.filter(f => intakeFileKind(f.name) === "drawing");
  const readings: (Promise<DrawingReading> | undefined)[] = [];
  let nextRead = 0;
  const startRead = (): void => {
    if (stops !== mine) return;                                                       // stopped: no more AI is asked for
    const at = nextRead++;
    const file = drawingFiles[at];
    if (!file) return;
    step(`read:${run}:${file.name}`, `Reading ${file.name}`, "running", "About a quarter of a minute");
    const reading = deps.read(file, note);
    readings[at] = reading;
    void reading.then(startRead, startRead);                                         // its slot goes to the next drawing
  };
  for (let i = 0; i < DRAWINGS_READ_AT_ONCE; i++) startRead();
  for (const [at, file] of drawingFiles.entries()) {
    const key = `read:${run}:${file.name}`;
    try {
      const reading = await (readings[at] ?? Promise.reject(new Error("not read")));
      if (stops !== mine) return;
      step(key, `Reviewed ${file.name}`, "done", "");
      // The chat shows the reading's two or three points. The whole reading stays the entry's text: the chat's naming below, the
      // planner and the chat beside the part are told from it.
      told.push(narrative(reading, file.name));
      say(told.at(-1) ?? "", narrativePoints(reading, file.name));
      const part = planPart(file.name, reading, deps.groups);
      if (part) { parts.push(part); reads[file.name] = reading.process; }
    } catch (error) {
      if (stops !== mine) return;
      step(key, `Could not read ${file.name}`, "failed", messageOf(error));
    }
  }
  let cadFiles = files.filter(f => intakeFileKind(f.name) === "cad").map(f => f.name);
  // A drawing and the STEP of the same part are one part: the STEP is its 3D model and the drawing its reference. Without this the
  // drawing would be a part with no model and no cost, and the real model beside it a second part.
  if (parts.length > 0 && cadFiles.length > 0 && deps.onePartStep) {
    const single = new Set<string>();
    for (const file of files.filter(f => /\.(step|stp)$/i.test(f.name))) {
      if (await deps.onePartStep(file).catch(() => false)) single.add(file.name);
      if (stops !== mine) return;
    }
    const paired = pairWithModels(parts, cadFiles, name => single.has(name));
    for (const part of paired.parts.filter(p => p.model !== undefined)) {
      say(`${part.model ?? ""} is the 3D model of ${part.name}: the part is analysed and costed from it, and ${part.file} is kept with it as its drawing.`);
    }
    parts.splice(0, parts.length, ...paired.parts);
    // A STEP of one part that no drawing is of is a part of its own, costed from its model like the others, not only imported.
    const alone = modelOnlyParts(paired.cadFiles, name => single.has(name));
    for (const part of alone.parts) say(`${part.file} has no drawing of its own: it is a part of its own, ${part.name}, analysed and costed from its 3D model.`);
    parts.push(...alone.parts);
    cadFiles = alone.cadFiles;
    // The material a part's 3D model states is read too. Where the drawing states none it is the part's stated material; where both
    // state one and they differ, both are said and the drawing's stands. Either is looked up in the database before anything is costed.
    for (const [at, part] of parts.entries()) {
      const model = deps.stepMaterial ? files.find(f => f.name === (part.model ?? part.file) && single.has(f.name)) : undefined;
      const stated = model ? await deps.stepMaterial?.(model).catch(() => null) : null;
      if (stops !== mine) return;
      if (!stated) continue;
      if (!part.materialRead) {
        parts[at] = { ...part, materialRead: stated };
        say(`The 3D model of ${part.name} states its material: ${stated}.`);
      } else if (!sameMaterialText(part.materialRead, stated)) {
        say(`The drawing of ${part.name} says "${part.materialRead}" and its 3D model says "${stated}". The drawing's is used: say so if the model's is the right one.`);
      }
    }
  }
  const naming = nameChat(deps.title, note.trim(), told.length > 0 ? told.join(" ") : files.map(f => f.name).join(", "));
  if (parts.length === 0 && cadFiles.length === 0) {
    say("Nothing here can be made into a part, so nothing was created.");
    intakeDraft.setWorking(false);
    return;
  }
  // A part with only a drawing is costed from the drawing itself: its volume and surface area are worked out from the sizes it states, and
  // no 3D model is made. One whose drawing does not settle its overall size is asked it: skipped, it has no cost.
  const measured = parts.filter(part => fromDrawing(part));
  if (measured.length > 0) {
    say(`${measured.length === 1 ? `${measured[0]?.name ?? "The part"} has` : `${measured.length} parts have`} no CAD file, so ${measured.length === 1 ? "it is" : "they are"} costed from the drawing: the volume and surface area are worked out from the sizes and holes it states, and the mass from the material's density. No 3D model is made. The pockets, slots and steps the drawing sizes are taken out; fillets, chamfers and anything it does not size are not: add the STEP file for a firmer cost.`);
  }
  const drawn = parts.filter(part => !sized(part));
  if (drawn.length === 1) {
    say(`${drawn[0]?.name ?? "The part"} has no CAD file and its drawing does not settle its overall size, so you are asked it below: it is then costed from the drawing like a part whose drawing states it. Skip it, and the part is created with its drawing and no cost.`);
  } else if (drawn.length > 1) {
    say(`${drawn.length} parts have no CAD file and drawings that do not settle their overall size (${drawn.map(part => part.name).join(", ")}), so you are asked each size below: each is then costed from its drawing. A part whose size is skipped is created with its drawing and no cost.`);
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
  // Where the job is costed before the person says otherwise: the country, and the region of it whose rates the cost uses.
  const start = deps.startIn ? await deps.startIn().catch((): StartIn => NOWHERE) : NOWHERE;
  if (stops !== mine) return;
  const startPlace = { location: start.location, ...(start.region ? { region: start.region, regionName: start.regionName } : {}) };
  const projectDescription = note.trim();
  let made: Made | undefined;
  if (mode === "build" && deps.planner !== undefined && cadFile && deps.begin && deps.importCad && deps.cadUpload) {
    const first = await importFirst(cadFile, deps, run, mine, { projectName, ...(projectDescription ? { projectDescription } : {}), bomName: "Imported parts", ...startPlace, annualVolume: null, productionLifeYears: null, batchSize: null, parts: [], cadFiles }, naming);
    if (stops !== mine || first === "ended") return;
    if (first) ({ cad, made } = first);
  }
  // What the person's own words state (how many a year, for how long, where, how it is made) is taken, so it is not asked again.
  // Only when something can be costed: a part with only its drawing can be, once its size is known (asked when the drawing does not settle it).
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
  const { plan: stated_, taken } = withBrief(namedAfter({
    projectName, ...(projectDescription ? { projectDescription } : {}),
    bomName: parts.length > 0 ? "Parts from drawings" : "Imported parts",
    ...startPlace, annualVolume: null, productionLifeYears: null, batchSize: null, parts, cadFiles,
    ...(cad && cadFile ? { assembly: { file: cadFile.name, uploadId: cad.uploadId, plan: null } } : {}),
  }, called), stated, deps.locations, deps.groups);
  // A place the person wrote rules over the starting one, and the starting region is a region of the starting country only.
  const briefed = stated_.location === start.location ? stated_ : (({ region: _region, regionName: _regionName, ...rest }) => rest)(stated_);
  if (taken.length > 0 && !approved) say(`From what you wrote: ${taken.join(", ")}.`);
  if (start.location !== "" && briefed.location === start.location && (parts.length > 0 || cad) && !approved) {
    say(`Costing in ${placeSaid(start.location, start.regionName)}${start.currency ? `, in ${start.currency}` : ""}. Tell me if the parts are made somewhere else.`);
  }
  // The processes approved on a review before this build are the parts': what the words alone would set gives way to them.
  const plan = approved ? withApproved(briefed, approved.review, approved.approved).plan : briefed;
  // Plan mode plans one part that has its own CAD file with the planner: it reasons from this part, asks what it must, and writes
  // the plan. A job of several files, a part with no CAD file (it has no cost to plan), and a page with no planner, is asked the
  // fixed questions.
  const planned = deps.planner !== undefined && (mode === "plan" ? plannerFits(plan) || cad !== undefined : made !== undefined && cad !== undefined);
  intakeDraft.setBuild({
    plan, files, reads, closed: [], stated, ...(mode === "plan" ? { review: "asking" as const } : {}), ...(planned ? { planner: { searchesUsed: 0, sources: [] } } : {}), ...(cad ? { cad } : {}),
    ...(made ? { made } : {}), ...(approved ? { reviewed: true as const } : {}),
  });
  if (planned) {
    if (made) say("Now the questions a cost needs. Each has a recommended answer; every part is costed as soon as they are answered.");
    await planTurn(plannerDeps(deps));
    await carryOut(deps);
    return;
  }
  await advance(deps);
}

/**
 * The pack's drawings with what each states: those kept with a part are read (once each: one read before is not read again), and
 * the reading is told as a step. A pack with no drawing kept with a part, and a page that cannot ask, plan from the parts alone.
 * A reading that fails never stops the plan: the step says why, and the drawings are taken as they were.
 */
async function readPackDrawings(held: HeldCad, deps: BuildDeps, run: number, stopped: () => boolean): Promise<CadUploadDrawing[]> {
  const drawings = held.drawings ?? [];
  const kept = drawings.filter(drawing => drawing.attached).length;
  if (kept === 0 || !deps.readDrawings) return drawings;
  const key = `drawings:${run}:${held.id}`, what = `${kept} ${kept === 1 ? "drawing" : "drawings"} of the pack`;
  step(key, `Reading ${what}`, "running", "What each states of its part: material, finish, weight");
  try {
    const read = await deps.readDrawings(held.id);
    if (stopped()) return drawings;
    const stating = read.drawings.filter(drawing => drawing.states).length;
    const failed = read.drawings.filter(drawing => drawing.readError).length;
    const detail = [
      `${stating} of ${kept} ${stating === 1 ? "states" : "state"} something of ${stating === 1 ? "its part" : "their parts"}`,
      ...(failed > 0 ? [`${failed} could not be read`] : []),
      ...(read.note ? [read.note] : []),
    ].join(". ");
    step(key, `Read ${what}`, stating === 0 && (failed > 0 || read.note) ? "failed" : "done", detail);
    return read.drawings;
  } catch (error) {
    if (!stopped()) step(key, `Could not read ${what}`, "failed", `${messageOf(error)} The pack is planned from its parts.`);
    return drawings;
  }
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
    const drawings = await readPackDrawings(held, deps, run, () => stops !== mine);
    if (stops !== mine) return undefined;
    const context = assemblyContext(file.name, held.result.report, drawings);
    step(key, importing ? `Imported ${file.name}` : `Read ${file.name}`, "done", `${context.partsTotal} distinct ${context.partsTotal === 1 ? "part" : "parts"}${importing ? ", each with its 3D model, in the BOM beside this chat" : ""}`);
    say(assemblyWords(context));
    // What each drawing states of its part is said before anything is asked: it is what the questions and the plan rest on.
    for (const part of context.parts) { const stated = drawingWords(part); if (stated) say(stated); }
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
    made = await deps.begin(namedAfter(plan, called), event => { step(`make:${run}:${event.key}`, event.title, event.state, event.detail); });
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
  const hold = (now: Made): void => { intakeDraft.setBuild({ plan, files: [file], reads: {}, closed: [], made: now }); };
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

/**
 * The build's review of processes, before its questions: every part that has its own CAD file is understood from its drawing and its
 * 3D model, and the processes that could make it are put to the person, the recommended one first, to approve once. True when the
 * review is shown and the build waits for the OK; false when there is none to show (no page for it, no part to cost, or it could not
 * be made): the build then asks about each part's process as it did before.
 */
async function reviewProcesses(deps: BuildDeps, build: BuildState): Promise<boolean> {
  const parts = build.plan.parts.filter(sized);
  if (!deps.processOptions || parts.length === 0) return false;
  const run = newId(), key = `review:${run}`, mine = stops;
  const names = new Set(parts.flatMap(part => [part.file, ...(part.model ? [part.model] : [])]));
  step(key, parts.length === 1 ? `Understanding ${parts[0]?.name ?? "the part"} and how it could be made` : `Understanding ${parts.length} parts and how they could be made`, "running",
    "The drawings and the 3D models are read; the web is searched where a part's kind is not plain");
  const note = intakeDraft.get().thread.filter(e => e.kind === "user").at(-1)?.text ?? "";
  // What the drawing reader read of each part, by its files: the review names a part by them.
  const known = parts.map(part => [
    `${[part.file, ...(part.model && part.model !== part.file ? [part.model] : [])].join(" + ")}: ${part.name}.`,
    `Material on the drawing: ${part.materialRead ?? "none stated"}.`,
    ...(part.shape ? [`Size the drawing states: ${shapeSummary(part.shape, part.holes)}.`] : []),
    ...(build.reads[part.file]?.reason ? [`The reader saw: ${build.reads[part.file]?.reason ?? ""}`] : []),
  ].join(" ")).join("\n");
  try {
    const got = await deps.processOptions(note, known, build.files.filter(file => names.has(file.name)));
    if (stops !== mine) return true;                                    // stopped: nothing more is done
    got.lookups.forEach((looked, i) => { step(`looked:${run}:${i}`, `Looked up ${looked}`, "done", ""); });
    (got.notRead ?? []).forEach((line, i) => { step(`notread:${run}:${i}`, `Could not read ${line}`, "failed", ""); });
    if (!got.review) { step(key, "No processes could be suggested", "failed", "Each part's process is asked instead."); return false; }
    dropStep(key);
    push({ kind: "processes", id: newId(), review: got.review, from: "build" });
    intakeDraft.setWorking(false);                                      // the person's turn
    return true;
  } catch (error) {
    if (stops !== mine) return true;
    step(key, "Could not suggest the processes", "failed", `${messageOf(error)} Each part's process is asked instead.`);
    return false;
  }
}

/**
 * The person's OK on a review of processes. In a build its parts get what was approved and the questions a cost still needs follow;
 * the planner is told and plans on; after an Ask the files the question was asked with are built with them, so the parts are
 * created and costed as a build does. Returns why it cannot be done, in words; null when it was taken.
 */
export async function approveProcesses(entryId: number, chosen: readonly (string | null)[], deps: BuildDeps): Promise<string | null> {
  const { thread, working, build } = intakeDraft.get();
  const at = thread.findIndex(e => e.kind === "processes" && e.id === entryId && !e.approved);
  const entry = thread[at];
  if (entry?.kind !== "processes") return null;
  if (working) return "Something is under way in this chat. Wait for it, or stop it first.";
  if (entry.from === "planner") {
    if (!deps.planner || !build?.planner) return "This plan is no longer open. Send the files again to plan them.";
    await approvePlanner(entryId, chosen, plannerDeps(deps));
    await carryOut(deps);
    return null;
  }
  const approved = approvedFrom(entry.review, chosen);
  const mark = (): void => { intakeDraft.setThread(entries => entries.map(e => (e.kind === "processes" && e.id === entryId ? { ...e, approved } : e))); };
  if (entry.from === "ask") {
    if (build) return "Something is under way in this chat. Finish it or stop it first.";
    const asked = thread.slice(0, at).reverse().find(e => e.kind === "user" && e.via === "ask");
    // A chat opened from the account's copy holds its files by name only (server-chats.ts): there is nothing to build from.
    const files = asked?.kind === "user" ? asked.files.filter(file => file.size > 0) : [];
    if (files.length === 0) return "The files of these parts are not in this chat any more. Add them again and send them in Build.";
    mark();
    await startBuild(approvedInWords(entry.review, approved), files, deps, "build", [], { review: entry.review, approved });
    return null;
  }
  if (!build) return "This build is no longer open. Send the files again to build them.";
  const { plan, left } = withApproved(build.plan, entry.review, approved);
  mark();
  // A part none of whose processes is costed here is created without a cost: nothing more is asked about it.
  intakeDraft.setBuild({ ...build, plan, closed: [...build.closed, ...left.map(part => needKey({ kind: "process", part: part.file }))] });
  for (const part of left) say(`${part.name} is created without a cost: none of the processes that could make it is costed in this installation.`);
  intakeDraft.setWorking(true);
  await advance(deps);
  return null;
}

/** Asks the next thing only the person can say and stops for their answer; when nothing is left to ask, creates the project. */
async function advance(deps: BuildDeps): Promise<void> {
  const mine = stops;
  // First, once: how each part is made is put to the person to review, also where their words or a drawing already said it.
  const first = intakeDraft.get().build;
  if (first && !first.reviewed) {
    intakeDraft.setBuild({ ...first, reviewed: true });
    if (await reviewProcesses(deps, first)) return;
    if (stops !== mine) return;
  }
  for (;;) {
    const build = intakeDraft.get().build;
    if (!build) return;
    const need = nextNeed(build.plan, build.closed);
    if (!need) break;
    const part = build.plan.parts.find(p => p.file === need.part);
    const read = need.part ? build.reads[need.part] : null;
    let grades: string[] = [];
    let suggested: IntakePick[] = [];
    // What the database says of the material the part is stated to be made of, when it is not one grade of it: said on the question.
    let stated: string | undefined;
    if (need.kind === "process" && part) {
      suggested = await suggest(deps, "process", `Looking for the process that makes ${part.name}`, [...deps.groups], part, read?.reason ?? "");
      if (stops !== mine) return;
    }
    if (need.kind === "volume" || need.kind === "life") {
      // Asked of the first part that can be costed: what it is says how many are likely made, and for how long.
      const subject = build.plan.parts.find(p => sized(p) && p.processGroup && p.grade);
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
      // The stated material is looked up in the database first. A lookup that fails decides nothing: the grade is asked.
      const match = part.materialRead ? await deps.matchMaterial(part.materialRead, part.processGroup).catch(() => null) : null;
      if (stops !== mine) return;
      const named = match?.material && grades.includes(match.material) ? match.material : null;
      if (named) {                                    // the database names one grade for it: taken as read, and said
        intakeDraft.setBuild({ ...build, plan: { ...build.plan, parts: build.plan.parts.map(p => (p.file === part.file ? { ...p, grade: named } : p)) } });
        say(`Material for ${part.name}: ${named}, as the drawing says (${part.materialRead ?? ""}). ${match?.reason ?? ""}`.trim());
        continue;
      }
      // What the database offers in its place (the grades it could be, or the process's grades closest to it) comes before any guess.
      const offered = (match?.options ?? []).filter(o => grades.includes(o.material));
      if (offered.length > 0) {
        suggested = offered.map(o => ({ choice: o.material, why: o.why }));
        stated = match?.reason;
      } else {
        suggested = await suggestGrades(deps, part, grades, read?.reason ?? "");
        if (stops !== mine) return;
        stated = match ? `${match.reason} ${suggested.length > 0 ? "These are suggested from what the part is: choose one, or type a grade to search." : "Type a grade to search."}` : undefined;
      }
    }
    // Where the parts are made is asked each time (a cost depends on it): the place of the last parts is offered first.
    if (need.kind === "location" && deps.madeIn) suggested = [{ choice: deps.madeIn, why: "Where your last parts were made." }];
    const question = questionFor(need, build.plan, { groups: deps.groups, grades, locations: deps.locations, ...(stated ? { stated } : {}) }, read, suggested);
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
/** Whether two texts state one material: the same words, or the same designation number ("AL 6061-T6" and "Aluminum 6061 T6"). */
function sameMaterialText(a: string, b: string): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const numbers = (text: string): string[] => text.match(/\d{3,}/g) ?? [];
  return plain(a) === plain(b) || numbers(a).some(n => numbers(b).includes(n));
}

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
    intakeDraft.setBuild({ ...build, plan: applied.plan });
    given = { action: "accept", value: `${applied.said}${from}` };
  }
  intakeDraft.setThread(current => current.map(e => (e.kind === "question" && e.id === entryId ? { ...e, answer: given } : e)));
  intakeDraft.setWorking(true);
  await advance(deps);
  return null;
}

/**
 * Ask: the question goes to the model with what is attached (drawings, pictures, STEP files, a zip) read and added, and its answer joins the conversation,
 * under a line for each thing it looked up in the Master Data to give it. Nothing is created.
 */
export async function askQuestion(question: string, files: readonly File[], ask: (question: string, files?: readonly File[], picked?: readonly PickedWork[]) => Promise<{ answer: string; lookups: string[]; notRead?: string[]; report?: AskReport; processes?: ProcessReview }>,
  title?: BuildDeps["title"], picked: readonly PickedWork[] = []): Promise<void> {
  const run = newId(), mine = stops;
  push({ kind: "user", id: run, text: question, files: [...files], via: "ask", ...(picked.length > 0 ? { picked: [...picked] } : {}) });
  if (title) void nameChat(title, question, files.map(file => file.name).join(", "));
  intakeDraft.setNote("");
  intakeDraft.setWorking(true);
  const key = `ask:${run}`;
  step(key, "Answering", "running", "");
  try {
    // The picks go only when there are some: a question with none is asked as it always was.
    const { answer, lookups, notRead = [], report, processes } = picked.length > 0 ? await ask(question, files, picked) : await ask(question, files);
    if (stops !== mine) return;
    dropStep(key);
    lookups.forEach((looked, i) => { step(`looked:${run}:${i}`, `Looked up ${looked}`, "done", ""); });
    notRead.forEach((line, i) => { step(`notread:${run}:${i}`, `Could not read ${line}`, "failed", ""); });
    say(answer);
    if (report) push({ kind: "report", id: newId(), report });
    // The processes it suggested for the attached parts, to review: their OK creates the parts and costs them (approveProcesses).
    if (processes) push({ kind: "processes", id: newId(), review: processes, from: "ask" });
  } catch (error) {
    if (stops !== mine) return;
    step(key, "Could not answer", "failed", messageOf(error));
  }
  intakeDraft.setWorking(false);
}

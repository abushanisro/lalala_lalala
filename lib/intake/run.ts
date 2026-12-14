// Carries an intake plan out: the project, its BOM, then each part (the record, its drawing and its own CAD file, the analysis, the
// cost), then the CAD files. A part is costed from its own CAD file, or, with none, from the sizes its drawing states: the analysis
// works its volume and surface area out from them. No 3D model is made from a picture; a PDF drawing has its solid built from its printed
// sizes beside the cost (buildModel), which costs the part only once it checks out against the drawing or is approved. A part with neither is
// created with its drawing and has no cost. Every step goes through an existing endpoint, given here
// as `api` so the order can be tested without a server. One part failing does not stop the others; the project or the BOM failing
// stops everything.
import type { DrawingHole, DrawingShape, DrawingTolerance } from "@/lib/api/drawing-readings";
import type { WrittenAssemblyPlan } from "@/lib/api/intake-plans";
import { moldingRoutePatch } from "@/lib/routing/molding-route-of-process";

import { planForPart } from "./assembly";
import { costable, fromDrawing, jobOf, modelOnly, NO_CAD_FILE, type IntakePlan, type Job, type PlanPart } from "./plan";
import { placeSaid } from "./start-in";

export interface IntakeApi {
  createProject(name: string, description?: string): Promise<{ id: string }>;
  createBom(projectId: string, name: string): Promise<{ id: string }>;
  createItem(item: { bomId: string; name: string; partNumber: string; quantity: number; annualVolume?: number; material?: string; materialGrade?: string }): Promise<{ id: string }>;
  uploadFiles(itemId: string, files: { file2d?: File; file3d?: File }): Promise<unknown>;
  /** Keeps what the drawing's reading states of the part's tolerances with the part. Absent: nothing is kept (an older server). */
  keepDrawingReading?(itemId: string, reading: {
    tolerances: DrawingTolerance[]; generalTolerance: string | null; holes: DrawingHole[]; unsure: string[]; material: string | null; shape: DrawingShape | null;
  }): Promise<unknown>;
  /**
   * Reads the machined features (pockets, slots, steps...) of a part that has no 3D model off its stored drawing, and what the drawing
   * leaves open as questions; keeps them with the part and measures it again. Spends AI. Absent: an older server, measured from the form.
   */
  readMachining?(itemId: string): Promise<{ features: number; questions: number }>;
  /**
   * Starts building the solid of a part that has only its PDF drawing from the drawing's printed sizes (it is checked against the drawing;
   * a verified one becomes the part's model, any other waits for an engineer in the preview). Spends AI. Absent: an older server.
   */
  buildModel?(itemId: string): Promise<unknown>;
  setProcessGroup(itemId: string, processGroup: string): Promise<unknown>;
  /**
   * Keeps what was decided for a part with the part before it is analysed: where it is made, its material, how many and for how long
   * (PUT /bom-items/:id/scenario). Absent: the part holds them only once it is costed (an older server).
   */
  keepScenario?(itemId: string, scenario: Omit<ScenarioRequest, "route">): Promise<unknown>;
  /** Makes the part's analysis current; ready is false while something is still missing. */
  analyse(itemId: string): Promise<{ status: { ready: boolean; missing: string[]; failure?: string | null } }>;
  applyScenario(itemId: string, request: ScenarioRequest): Promise<unknown>;
  /** What a part in a BOM holds that it is costed with (costAgain). Absent: a part cannot be costed again from the chat. */
  readItem?(itemId: string): Promise<HeldPart>;
  importCad(bomId: string, file: File): Promise<unknown>;
  /**
   * Where an import stands (GET /cad-uploads/:id): the parts it created once it is done, or why it failed (`errorCode` names the
   * kind of failure: "no_step_files" for a zip that holds no 3D model; absent from an older server). A zip of drawings alone
   * creates no part: its result is `drawingsOnly`, with each drawing that is now with a part the BOM already had, and each that
   * is with none and why.
   */
  cadUpload?(uploadId: string): Promise<{
    status: string; createdItemIds: string[]; errorDetail: string | null; errorCode?: string | null;
    result?: {
      items?: { id: string; definition: string | null }[]; withoutModel?: { definition: string; reason: string }[];
      drawingsOnly?: boolean; attachedDrawings?: { path: string; part: string }[]; unattachedDrawings?: { path: string; reason: string }[];
    } | null;
  }>;
  /** Puts a CAD file read before anything was created (held) in the BOM: its items are made from that reading. */
  approveCad?(uploadId: string, bomId: string): Promise<unknown>;
  /**
   * Writes how many are made a year to the project (its "Annual Volume" in the list of projects). The person states it once, in
   * the conversation; without this it was kept on the parts only and the project's own figure stayed blank.
   */
  setProjectVolume?(projectId: string, annualVolume: number): Promise<unknown>;
  /**
   * Has the BOM's costs computed again (POST /boms/:id/cost-recalculations). A BOM shows each part's cost, an assembly's rolled-up
   * cost and its total from a stored figure that costing a part only marks as out of date: until this is asked, a part costed a
   * moment ago shows 0.00 there.
   */
  recalculateBom?(bomId: string): Promise<unknown>;
}

/** Asks for the BOM's shown costs to be computed again. A help to what is on screen: its failure is nothing (the costs stand in the parts' own records). */
async function showCosts(api: IntakeApi, bomId: string): Promise<void> {
  try {
    await api.recalculateBom?.(bomId);
  } catch { /* shown when the BOM is next recalculated */ }
}

/**
 * What a conversation made before it asked anything, when it was given a CAD file: the project and its BOM. `cad` is the CAD file
 * imported into that BOM first, so its parts and their own 3D models stand beside the chat while the questions are asked: it is not
 * imported again.
 */
/** What a costing is sent for the plan's region: its key under the scenario's `costRegion`; nothing for the country's default region. */
export const regionPatch = (plan: { region?: string }): Record<string, unknown> => (plan.region ? { costRegion: plan.region } : {});

/** What a part is costed with (POST /bom-items/:id/scenario-applications). */
export interface ScenarioRequest {
  location: string; route: { mode: "auto" }; materialGrade: string; annualVolume?: number; productionLifeYears?: number; batchSize?: number; scenarioPatch: Record<string, unknown>;
}

/** A part as its BOM holds it: its name and what its cost is worked out with, each null where the part has none. */
export interface HeldPart {
  name: string; grade: string | null; processGroup: string | null; location: string | null; costRegion: string | null;
  annualVolume: number | null; productionLifeYears: number | null; batchSize: number | null; hasFile: boolean;
  /**
   * A part with only a 2D drawing (no 3D model): what its kept reading states, which it is measured from. `shape` null: the drawing did not
   * settle its overall size, so costing it again asks for the size first. Absent: the part has a 3D model.
   */
  drawingOnly?: { shape: DrawingShape | null; holes: DrawingHole[]; tolerances: DrawingTolerance[]; generalTolerance: string | null; unsure: string[]; material: string | null };
}

export interface Made { projectId: string; bomId: string; cad?: { file: string; uploadId: string } }

export type StepState = "running" | "done" | "failed";
/** One line of progress: the project, the BOM, a part or a CAD file, with what is happening to it now. */
export interface IntakeEvent { key: string; title: string; state: StepState; detail: string }

export interface PartOutcome { file: string; itemId: string | null; costed: boolean; detail: string }
export interface IntakeResult {
  projectId: string; bomId: string; parts: PartOutcome[]; cadImported: number;
  /** The person stopped it before everything was made: `parts` holds only what was begun. */
  stopped?: boolean;
  /**
   * What the parts were costed with, or were to be: a part of these that has no cost holds none of it in its own record, so costing it
   * again takes it from here and does not ask it a second time. Absent on a result kept from before this was.
   */
  job?: Job;
}

/** The page of the BOM that was made. */
export const bomPath = ({ projectId, bomId }: Pick<IntakeResult, "projectId" | "bomId">): string => `/projects/${projectId}/bom/${bomId}`;
/**
 * The Manufacturing Intelligence page of the part to look at first: the first costed one, else the first one created. Null when no
 * part was made here (CAD files only: their parts appear in the BOM as the import finishes).
 */
export function partPath(result: IntakeResult): string | null {
  const part = result.parts.find(p => p.costed && p.itemId) ?? result.parts.find(p => p.itemId);
  return part?.itemId ? `${bomPath(result)}/items/${part.itemId}/manufacturing-intelligence` : null;
}

const messageOf = (error: unknown): string => (error instanceof Error && error.message ? error.message : "The server did not answer.");

/** Thrown between the steps of a part when the person has stopped: the part stays as far as it was made. */
class Stopped extends Error {}

const ANALYSIS_TRIES = 3;
/** How many parts are made at once: the CAD engine analyses two models at a time (MAX_CONCURRENT_ANALYSES) and queues the others. */
const PARTS_AT_ONCE = 2;

/**
 * Nothing an Apply needs is missing: at most the CAM programs, which the run could not generate (the cutting is then not costed), and a
 * saved cost of an earlier analysis, which the Apply that follows works out again.
 */
const analysedEnough = (status: { missing: string[] }): boolean => status.missing.every((m) => m === "cam_programs" || m === "applied_cost");
const BUSY_TRIES = 4;

/**
 * The server limits how fast files are uploaded and analyses started (HTTP 429). A batch of drawings meets that limit as a matter of
 * course, so a busy answer is waited out and asked again; anything else is a failure at once.
 */
/** True when the server says the part is not there (404): it was removed from the BOM after the chat put it there. */
const removed = (error: unknown): boolean => (error as { status?: unknown } | null)?.status === 404;
const REMOVED = "It was removed from the BOM, so it is not costed.";

async function patiently<T>(work: () => Promise<T>, wait: (ms: number) => Promise<void>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if ((error as { status?: unknown }).status !== 429 || attempt === BUSY_TRIES) throw error;
      await wait(20_000);
    }
  }
}

/**
 * A part in the BOM, with its files and its process, and what is left to do with it: `costing` analyses and costs it (run after every
 * part of the plan is in the BOM, so a page reloaded meanwhile leaves no file out of it), or `outcome` when nothing is left to do (no
 * cost can be made, or it stopped or failed on its way in).
 */
type Placed = { outcome: PartOutcome } | { itemId: string; costing: () => Promise<PartOutcome>; stop: () => PartOutcome };

/**
 * What was decided for a part is kept with it before its analysis, which takes minutes and can fail: the part then says its material,
 * its quantity and where it is made whatever happens next (they used to reach it only with its cost, so a part whose analysis did not
 * end showed no material and the default factory), and its CAM programs are planned once, with its own material's cutting data. The
 * costing writes the same again; a keep that does not get through is therefore no failure of the part.
 */
async function keepDecided(item: string, request: ScenarioRequest, api: IntakeApi): Promise<void> {
  if (!api.keepScenario) return;
  await api.keepScenario(item, {
    location: request.location, materialGrade: request.materialGrade, scenarioPatch: request.scenarioPatch,
    ...(request.annualVolume !== undefined ? { annualVolume: request.annualVolume } : {}),
    ...(request.productionLifeYears !== undefined ? { productionLifeYears: request.productionLifeYears } : {}),
    ...(request.batchSize !== undefined ? { batchSize: request.batchSize } : {}),
  }).catch(() => undefined);
}

/** Analyses a part until nothing a cost needs is missing, and costs it as `request` says. */
async function analyseAndApply(item: string, request: ScenarioRequest, api: IntakeApi, wait: (ms: number) => Promise<void>, goOn: () => void, applying?: () => void): Promise<void> {
  await keepDecided(item, request, api);
  for (let attempt = 1; ; attempt++) {
    const { status } = await patiently(() => api.analyse(item), wait);
    // Applied once nothing but the CAM programs is missing: a part whose CAM could not be generated is costed without its cutting.
    if (status.ready || analysedEnough(status)) break;
    if (attempt === ANALYSIS_TRIES) throw new Error(status.failure ?? `The analysis is not complete (${status.missing.join(", ") || "still running"}).`);
    await wait(6000);
    goOn();
  }
  goOn();
  applying?.();
  await patiently(() => api.applyScenario(item, request), wait);
}

/**
 * Works `work` on each of `items`, PARTS_AT_ONCE at a time, and answers in the items' order; an item not begun because of a stop is
 * left undefined.
 */
async function inTurn<T, R>(items: readonly T[], stopped: () => boolean, work: (item: T) => Promise<R>): Promise<(R | undefined)[]> {
  const done: (R | undefined)[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < items.length && !stopped(); at = next++) {
      const item = items[at];
      if (item !== undefined) done[at] = await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARTS_AT_ONCE, items.length) }, worker));
  return done;
}

/** What a cost is asked with for a part of the plan: where, with which material, how many and for how long. */
const requestFor = (plan: IntakePlan, part: PlanPart, grade: string, processGroup: string): ScenarioRequest => ({
  // A process the plan named ("Vacuum Casting") is the part's route whatever costs least: the costing is told so.
  location: plan.location, route: { mode: "auto" }, materialGrade: grade, scenarioPatch: { ...moldingRoutePatch(processGroup, part.process), ...regionPatch(plan) },
  ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}),
  ...(plan.productionLifeYears != null ? { productionLifeYears: plan.productionLifeYears } : {}),
  ...(plan.batchSize != null ? { batchSize: plan.batchSize } : {}),
});

/** Said with the cost of a part whose overall size is an estimate, so its cost is read as one that rests on it. */
const ESTIMATED_SIZE = " Its overall size is an estimate, as the drawing does not state it: check it in the part's drawing reading, and cost it again with the right size if it differs.";

/**
 * A part in the BOM already: its process is set, and its costing is what is left, with the files it has (Cost again). `drawing` is
 * the drawing sent for a part the chat made from its 3D model before: it is kept with the part first, with what it states.
 */
async function costedWhereItIs(part: PlanPart, item: string, plan: IntakePlan, api: IntakeApi, say: (state: StepState, detail: string) => void,
  wait: (ms: number) => Promise<void>, goOn: () => void, ended: (error: unknown) => PartOutcome, costing: () => void, drawing?: File): Promise<Placed> {
  const { grade, processGroup } = part;
  if (drawing) {
    say("running", "Adding the drawing to the part");
    // What the drawing states goes with the part, as with a part made with its drawing: the part is not held up for it.
    await api.keepDrawingReading?.(item, { tolerances: part.tolerances ?? [], generalTolerance: part.generalTolerance ?? null, holes: part.holes, unsure: part.unsure, material: part.materialRead, shape: part.shape })
      .catch(() => { say("running", "The drawing's tolerances could not be kept with the part: enter them in its Tolerance Editor"); });
    await patiently(() => api.uploadFiles(item, { file2d: drawing }), wait);
    goOn();
  }
  if (!grade || !processGroup) {
    const why = !processGroup ? "Choose the process to cost this part." : "Choose the material grade to cost this part.";
    say("done", `Not costed. ${why}`);
    return { outcome: { file: part.file, itemId: item, costed: false, detail: why } };
  }
  // A part with only its drawing is measured from the overall form kept with it: the size the drawing gave, or the person did, goes with it.
  if (part.inBom?.drawingOnly && part.shape) {
    say("running", "Keeping its overall size");
    await api.keepDrawingReading?.(item, { tolerances: part.tolerances ?? [], generalTolerance: part.generalTolerance ?? null, holes: part.holes, unsure: part.unsure, material: part.materialRead, shape: part.shape });
  }
  say("running", "Setting its process");
  await api.setProcessGroup(item, processGroup);
  say("running", "In the BOM: to be costed again");
  return {
    itemId: item, stop: () => ended(new Stopped()),
    costing: async () => {
      try {
        goOn();
        say("running", `Analysing it for ${processGroup}`);
        await analyseAndApply(item, requestFor(plan, part, grade, processGroup), api, wait, goOn, () => {
          costing(); say("running", `Costing in ${placeSaid(plan.location, plan.region ? plan.regionName ?? plan.region : null)}`);
        });
        const detail = drawing
          ? `Costed again from its 3D model, with ${drawing.name} added as its drawing. It is one part, with ${grade} by ${processGroup}.`
          : `Costed again, with ${grade} by ${processGroup}.${part.sizeEstimated ? ESTIMATED_SIZE : ""}`;
        say("done", detail);
        return { file: part.file, itemId: item, costed: true, detail };
      } catch (error) {
        return ended(error);
      }
    },
  };
}

/**
 * Puts a part in the BOM. `own` is the part's own 3D model, a CAD file the person gave (beside its drawing, or by itself): it is
 * attached as the part's model as it is, and the part is analysed and costed from it. Without one, a part whose drawing dimensions its
 * overall form is analysed from the drawing itself (its volume and surface area worked out from the stated sizes) and costed from that;
 * it has no 3D model. Any other part is created with its drawing and what was read from it, and has no cost. Nothing is generated from
 * a picture. The part's process is set as it goes in, so a part whose costing does not happen now can be costed again from the BOM.
 */
async function placePart(part: PlanPart, plan: IntakePlan, bomId: string, drawing: File | undefined, api: IntakeApi,
  say: (state: StepState, detail: string) => void, wait: (ms: number) => Promise<void>, stopped: () => boolean, own?: File): Promise<Placed> {
  let itemId: string | null = null;
  let doing = "creating the part";
  /** Before each step that follows the part's creation: a stop is honoured between steps, never in the middle of one. */
  const goOn = () => { if (stopped()) throw new Stopped(); };
  const ended = (error: unknown): PartOutcome => {
    if (error instanceof Stopped) {
      say("done", "Created without a cost: stopped before it was costed.");
      return { file: part.file, itemId, costed: false, detail: "Stopped before it was costed." };
    }
    // A part of the BOM the person removed while it waited for its cost: nothing failed.
    if (part.inBom && removed(error)) {
      say("done", REMOVED);
      return { file: part.file, itemId, costed: false, detail: REMOVED };
    }
    const detail = `Stopped while ${doing}: ${messageOf(error)}`;
    say("failed", detail);
    return { file: part.file, itemId, costed: false, detail };
  };
  try {
    // A part in the BOM already, costed again: it is costed where it is, with the files it has.
    if (part.inBom) {
      itemId = part.inBom.itemId;
      // It is in the BOM: what can fail from here is its drawing being added, its analysis, or its costing.
      doing = part.inBom.addDrawing && drawing ? "adding its drawing" : "analysing it";
      return await costedWhereItIs(part, part.inBom.itemId, plan, api, say, wait, goOn, ended, () => { doing = "costing"; }, part.inBom.addDrawing ? drawing : undefined);
    }
    // A 3D model added to the part drawn earlier in this chat is that part's: it is not created again, and its drawing stays with it.
    const addedTo = part.earlier?.attach ? part.earlier : undefined;
    say("running", addedTo ? `Adding your 3D model to ${addedTo.name}` : "Creating the part");
    itemId = addedTo ? addedTo.itemId : (await api.createItem({
      bomId, name: part.name.trim(), partNumber: part.partNumber.trim(), quantity: part.quantity,
      ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}),
      ...(part.materialRead ? { material: part.materialRead } : {}),
      ...(part.grade ? { materialGrade: part.grade } : {}),
    })).id;
    // What the drawing states goes with the part: its tolerances are judged there, against what makes each feature, and the part's Drawing
    // tab shows the whole reading. A part is not held up for it: a reading that could not be kept is said, and the part goes on.
    // A part costed from its drawing is measured from the form and holes kept here, so a part with none of its own CAD must keep them.
    const measured = !own && drawing !== undefined && fromDrawing(part) && api.keepDrawingReading !== undefined;
    if ((part.tolerances?.length ?? 0) > 0 || part.generalTolerance || part.holes.length > 0 || part.unsure.length > 0 || measured) {
      const made = itemId;
      const kept = api.keepDrawingReading?.(made, {
        tolerances: part.tolerances ?? [], generalTolerance: part.generalTolerance ?? null, holes: part.holes, unsure: part.unsure, material: part.materialRead,
        shape: part.shape,
      });
      // The measurement needs it: a reading that could not be kept stops this part. Otherwise it is said, and the part goes on.
      if (measured) await kept;
      else await kept?.catch(() => { say("running", "The drawing's tolerances could not be kept with the part: enter them in its Tolerance Editor"); });
    }
    if (drawing || own) {
      goOn();
      doing = "attaching the files";
      say("running", drawing && own ? "Attaching the drawing and your 3D model" : own ? "Attaching your 3D model" : "Attaching the drawing");
      const made = itemId;
      await patiently(() => api.uploadFiles(made, { ...(drawing ? { file2d: drawing } : {}), ...(own ? { file3d: own } : {}) }), wait);
    }
    // Its process goes with it whether or not it is costed now: costing it again then asks only what is still missing.
    if (part.processGroup && !own && !measured) await api.setProcessGroup(itemId, part.processGroup).catch(() => undefined);
    if (!own && !measured) {
      // No CAD file, so no 3D model and no cost. A model that was named but whose file is not here any more (a chat kept from before,
      // without the file's bytes) is said as that.
      const why = part.model !== undefined ? `Its 3D model (${part.model}) is not with this chat any more, so it has no cost. Add the file on the part's own page to cost it.` : NO_CAD_FILE;
      say("done", `Created without a cost. ${why}`);
      return { outcome: { file: part.file, itemId, costed: false, detail: why } };
    }
    const cost = costable(part);
    if (!cost.ok || !part.processGroup || !part.grade) {
      const why = cost.ok ? "" : cost.why;
      say("done", `Created without a cost. ${why}`);
      return { outcome: { file: part.file, itemId, costed: false, detail: why } };
    }
    goOn();
    doing = "setting its process";
    const item = itemId, { grade, processGroup } = part;
    await api.setProcessGroup(item, processGroup);          // before the analysis: it extracts the features of the chosen process
    say("running", "In the BOM: to be costed");
    const costing = async (): Promise<PartOutcome> => {
      try {
        goOn();
        doing = measured ? "measuring the drawing" : "analysing the model";
        say("running", measured ? `Measuring the part from its drawing's sizes for ${processGroup}` : `Analysing your 3D model for ${processGroup}`);
        // A part measured from its drawing: its pockets, slots and steps are read off the drawing and taken out of its measurement. A
        // part goes on without them when they cannot be read, measured from its form and holes, and that is said.
        let machined: { features: number; questions: number } | null = null;
        const readMachining = measured ? api.readMachining?.bind(api) : undefined;
        if (readMachining) {
          say("running", "Reading the drawing's pockets, slots and steps");
          machined = await patiently(() => readMachining(item), wait).catch(() => {
            say("running", "The drawing's pockets, slots and steps could not be read: the part is measured from its form and holes");
            return null;
          });
          goOn();
        }
        await analyseAndApply(item, requestFor(plan, part, grade, processGroup), api, wait, goOn, () => { doing = "costing"; say("running", `Costing in ${placeSaid(plan.location, plan.region ? plan.regionName ?? plan.region : null)}`); });
        // A part with only its PDF drawing: its solid is built from the drawing's printed sizes beside its cost (the preview shows it).
        const buildModel = !own && /\.pdf$/i.test(drawing?.name ?? "") ? api.buildModel?.bind(api) : undefined;
        const building = buildModel ? await buildModel(item).then(() => true, () => false) : false;
        // The drawing says what the model cannot (its material, its notes), and is kept with the part as its reference.
        const source = part.earlier && own
          ? part.earlier.attach
            ? `Costed from your 3D model (${own.name}), added to ${part.earlier.name}: its cost from the drawing is replaced by the model's.`
            : `Costed from your 3D model (${own.name}) with the material and process of ${part.earlier.name}, drawn earlier in this chat.`
          : !own
          ? `Costed from ${drawing?.name ?? "the drawing"}: its volume and surface area are worked out from the sizes it states${part.holes.length > 0 ? ", holes taken out" : ""}${machined && machined.features > 0 ? `, ${machined.features === 1 ? "its machined feature" : `${machined.features} machined features`} taken out` : ""}${building ? ". A 3D model is tried from its drawn lines and printed sizes (see the preview, which also says when none can be built): the part is costed from the model once it checks out against the drawing, or an engineer approves it" : ", and no 3D model is made"}. Fillets, chamfers and any feature the drawing does not size are not in them: add the part's STEP file for a firmer cost.${machined && machined.questions > 0 ? ` ${machined.questions === 1 ? "One question on the drawing is" : `${machined.questions} questions on the drawing are`} open: see the part's drawing reading.` : ""}`
          : `Costed from your 3D model (${own.name})${drawing ? `, with ${drawing.name} kept as its drawing` : ""}.`;
        const detail = part.sizeEstimated ? `${source}${ESTIMATED_SIZE}` : source;
        say("done", detail);
        return { file: part.file, itemId: item, costed: true, detail };
      } catch (error) {
        return ended(error);
      }
    };
    return { itemId: item, costing, stop: () => ended(new Stopped()) };
  } catch (error) {
    return { outcome: ended(error) };
  }
}

/** The part's own 3D model among the files, when it was given one and the file's bytes are here (a chat kept from before has only its name). */
const ownModel = (part: PlanPart, files: ReadonlyMap<string, File>): File | undefined => {
  const file = part.model !== undefined ? files.get(part.model) : undefined;
  return file && file.size > 0 ? file : undefined;
};

/** How often an import is asked after, and for how long, before the chat goes on and leaves its parts to appear in the BOM. */
const IMPORT_POLL_MS = 3000;
const IMPORT_WAIT_MS = 5 * 60_000;
/** The parts of one imported file that are analysed and shown beside the chat; an assembly's others are in its BOM. */
const MOST_IMPORTED_SHOWN = 10;

/** The most drawings named in one line when they are with no part; the others are counted. */
const MOST_DRAWINGS_NAMED = 6;

/**
 * What a zip of drawings alone came to, in plain words: how many drawings are now with their parts, and each that is with no
 * part, by its file name and with why. Such a zip creates no part, so "no part was found in the file" would say nothing of what
 * was done with it.
 */
function drawingsTold(result: { attachedDrawings?: { path: string }[]; unattachedDrawings?: { path: string; reason: string }[] }): { attached: number; detail: string } {
  const attached = result.attachedDrawings?.length ?? 0, left = result.unattachedDrawings ?? [];
  const kept = attached === 1 ? "Attached 1 drawing to its part." : `Attached ${attached} drawings to their parts.`;
  if (left.length === 0) return { attached, detail: attached === 0 ? "No drawing was attached to a part." : kept };
  const named = left.slice(0, MOST_DRAWINGS_NAMED).map(drawing => `${drawing.path.slice(drawing.path.lastIndexOf("/") + 1)} (${drawing.reason})`).join("; ");
  const why = `${named}${left.length > MOST_DRAWINGS_NAMED ? ` and ${left.length - MOST_DRAWINGS_NAMED} more` : ""}.`;
  if (attached === 0) return { attached, detail: left.length === 1 ? `The drawing was not attached to a part: ${why}` : `None of the ${left.length} drawings was attached to a part: ${why}` };
  return { attached, detail: `${kept} ${left.length === 1 ? "1 was not attached" : `${left.length} were not attached`}: ${why}` };
}

/**
 * What the import of one CAD file came to: the parts it made. `waits` is the server's refusal of a zip that holds no 3D model,
 * when the zip is worth sending again (runIntake): it may hold the drawings of parts another file brings.
 */
interface Imported { parts: PartOutcome[]; waits?: string }

/** The import's id in the answer to its start, when the answer has one. */
const uploadIdOf = (upload: unknown): string | null => {
  const id = (upload as { id?: unknown } | null)?.id;
  return typeof id === "string" && id !== "" ? id : null;
};

/**
 * A CAD file's parts once its import is done: the import is waited for, each part it created is analysed (its features, from its own
 * 3D model), and each becomes a part of the result, so the 3D model opens beside the chat as a drawn part's does. A STEP file says
 * nothing of the part's material, and a cost is never made on a guessed one: the part is left uncosted, and the person is told to name
 * the material in the chat beside it, which costs it. An import that does not finish in time is left to finish: its parts appear in
 * the BOM, as before.
 *
 * A zip of drawings alone makes no part: the server attaches each drawing to the part of its name that the BOM already has, and
 * the line says how many were attached and which were not. Sent while the BOM has no part, such a zip is refused. With
 * `mayWait` that refusal is not said as a failure: it is handed back (`waits`), for the zip to be sent again after the other files.
 */
async function partsImported(file: string, uploadId: string | null, api: IntakeApi, say: (state: StepState, detail: string) => void,
  wait: (ms: number) => Promise<void>, stopped: () => boolean, mayWait = false): Promise<Imported> {
  const later = "Import started: its parts appear in the BOM as it finishes.";
  if (!uploadId || !api.cadUpload) {
    say("done", later);
    return { parts: [] };
  }
  say("running", "Importing: reading its parts");
  let created: string[] | null = null;
  for (let waited = 0; waited <= IMPORT_WAIT_MS && !stopped(); waited += IMPORT_POLL_MS) {
    const upload = await api.cadUpload(uploadId).catch(() => null);      // not answered just now: asked again at the next turn
    if (upload?.status === "failed") {
      const why = upload.errorDetail ?? "the file could not be read";
      if (mayWait && upload.errorCode === "no_step_files") {
        say("running", "It holds no 3D model. It is sent again after the other files, in case it holds the drawings of their parts");
        return { parts: [], waits: why };
      }
      say("failed", `The import failed: ${why}`);
      return { parts: [] };
    }
    if (upload?.status === "done" && upload.result?.drawingsOnly) {
      const told = drawingsTold(upload.result);
      say(told.attached > 0 ? "done" : "failed", told.detail);
      return { parts: [] };
    }
    if (upload?.status === "done") {
      created = upload.createdItemIds;
      break;
    }
    await wait(IMPORT_POLL_MS);
  }
  if (created === null) {
    say("done", later);
    return { parts: [] };
  }
  if (created.length === 0) {
    say("done", "Imported: no part was found in the file.");
    return { parts: [] };
  }
  const shown = created.slice(0, MOST_IMPORTED_SHOWN);
  const outcomes: PartOutcome[] = [];
  for (const [n, itemId] of shown.entries()) {
    if (stopped()) break;
    say("running", shown.length === 1 ? "Analysing its 3D model" : `Analysing part ${n + 1} of ${shown.length}`);
    let analysed = false;
    for (let attempt = 1; attempt <= ANALYSIS_TRIES && !analysed && !stopped(); attempt++) {
      const status = await patiently(() => api.analyse(itemId), wait).then(answer => answer.status, () => null);
      analysed = status?.ready === true || (status != null && analysedEnough(status));
      if (!analysed && attempt < ANALYSIS_TRIES) await wait(6000);
    }
    outcomes.push({
      file, itemId, costed: false,
      detail: analysed ? "Analysed from its own 3D model. Name its material in the chat (for example \"Aluminium 6061\") to cost it."
        : "Imported. Its analysis is still running: name its material in the chat to cost it once it is done.",
    });
  }
  const more = created.length - shown.length;
  say("done", `Imported: ${created.length === 1 ? "1 part" : `${created.length} parts`}${more > 0 ? ` (the first ${shown.length} shown here, all ${created.length} in the BOM)` : ""}. ${created.length === 1 ? "Name its material in the chat to cost it." : "Name their material in the chat to cost them."}`);
  return { parts: outcomes };
}

/**
 * A planned CAD file's parts, once it is put in the BOM: its items are waited for, and every part (not an assembly, whose cost is its
 * parts') is costed as the plan says: its process and material grade, where, how many and for how long, analysed from its own 3D
 * model and applied by the cost engines. One part that cannot be costed is said and the others go on.
 */
async function partsPlanned(file: string, uploadId: string, written: WrittenAssemblyPlan, plan: IntakePlan, bomId: string, api: IntakeApi, say: (state: StepState, detail: string) => void,
  wait: (ms: number) => Promise<void>, stopped: () => boolean): Promise<PartOutcome[]> {
  let placed: { id: string; definition: string | null }[] | null = null;
  /** Parts put in the BOM without a 3D model of their own (too large to keep): there is nothing to cost them from, and it is said why. */
  let withoutModel = new Map<string, string>();
  for (let waited = 0; waited <= IMPORT_WAIT_MS && !stopped(); waited += IMPORT_POLL_MS) {
    const upload = await api.cadUpload?.(uploadId).catch(() => null);
    if (upload?.status === "failed") { say("failed", `The parts could not be put in the BOM: ${upload.errorDetail ?? "the file could not be read"}`); return []; }
    if (upload?.status === "done") {
      placed = upload.result?.items ?? upload.createdItemIds.map(id => ({ id, definition: null }));
      withoutModel = new Map((upload.result?.withoutModel ?? []).map(part => [part.definition, part.reason]));
      break;
    }
    await wait(IMPORT_POLL_MS);
  }
  if (placed === null) { say("done", "Its parts are being put in the BOM and appear there as it finishes."); return []; }
  const own = placed.filter((item): item is { id: string; definition: string } => item.definition !== null);
  const outcomes: PartOutcome[] = [];
  // `gone`: parts the person removed from the BOM before their turn came (a bought part, one that is not wanted). They are not costed
  // and are no failure: the file's parts are the ones still in the BOM.
  let costed = 0, gone = 0;
  // The BOM beside the chat shows the costs as they come: every few parts for a small file, a handful of times for a large one
  // (each asking computes the whole BOM again). The last one is asked for when everything is made (runIntake).
  const showEvery = Math.max(SHOW_COSTS_EVERY, Math.ceil(own.length / SHOW_COSTS_TIMES));
  for (const [n, item] of own.entries()) {
    if (stopped()) break;
    const missing = withoutModel.get(item.definition);
    if (missing !== undefined) { outcomes.push({ file, itemId: item.id, costed: false, detail: `Not costed: ${missing}` }); continue; }
    const chosen = planForPart(written, item.definition);
    say("running", `Costing part ${n + 1} of ${own.length} as ${chosen.processGroup}`);
    try {
      await api.setProcessGroup(item.id, chosen.processGroup);          // before the analysis: it reads the features of this process
      const request: ScenarioRequest = {
        location: plan.location, route: { mode: "auto" }, materialGrade: chosen.materialGrade, scenarioPatch: { ...moldingRoutePatch(chosen.processGroup, chosen.process), ...regionPatch(plan) },
        ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}),
        ...(plan.productionLifeYears != null ? { productionLifeYears: plan.productionLifeYears } : {}),
        ...(plan.batchSize != null ? { batchSize: plan.batchSize } : {}),
      };
      await keepDecided(item.id, request, api);
      let ready = false;
      for (let attempt = 1; attempt <= ANALYSIS_TRIES && !ready && !stopped(); attempt++) {
        const answer = (await patiently(() => api.analyse(item.id), wait)).status;
        ready = answer.ready || analysedEnough(answer);
        if (!ready && attempt < ANALYSIS_TRIES) await wait(6000);
      }
      if (!ready) throw new Error("its analysis is not complete");
      await patiently(() => api.applyScenario(item.id, request), wait);
      costed++;
      outcomes.push({ file, itemId: item.id, costed: true, detail: `Costed from its own 3D model as ${chosen.processGroup}, ${chosen.materialGrade}.` });
      if (costed % showEvery === 0 && n + 1 < own.length) await showCosts(api, bomId);
    } catch (error) {
      if (removed(error)) gone++;
      else outcomes.push({ file, itemId: item.id, costed: false, detail: `Not costed: ${messageOf(error)}` });
    }
  }
  const left = own.length - gone;
  say(costed === left ? "done" : "failed", `${placed.length - gone} ${placed.length - gone === 1 ? "item" : "items"} in the BOM; ${costed} of ${left} ${left === 1 ? "part" : "parts"} costed${gone > 0 ? ` (${gone} removed from the BOM ${gone === 1 ? "was" : "were"} left out)` : ""}${stopped() && costed < own.length ? " (stopped)" : ""}.`);
  return outcomes;
}

/** How often the BOM's shown costs are computed again while a file's parts are costed: after this many parts, and at most this many times a file. */
const SHOW_COSTS_EVERY = 3;
const SHOW_COSTS_TIMES = 8;

/** How many names are tried for a project whose name is taken: "Name", "Name (2)" ... */
const NAME_TRIES = 20;

/**
 * Creates the project. A project's name must be its own (the server answers 409 for one that is taken): the same part costed a
 * second time is then created as "Name (2)", "Name (3)" and so on, and the step says so.
 */
/** What the person wrote when the job was started, as the project's description; none when they wrote nothing. */
function descriptionOf(plan: IntakePlan): string | undefined {
  const text = plan.projectDescription?.trim() ?? "";
  return text === "" ? undefined : text;
}

async function createProject(name: string, description: string | undefined, api: IntakeApi, onEvent: (event: IntakeEvent) => void): Promise<{ id: string }> {
  const key = "project";
  onEvent({ key, title: `Project "${name}"`, state: "running", detail: "Creating the project" });
  for (let n = 1; ; n++) {
    const named = n === 1 ? name : `${name} (${n})`;
    try {
      const made = await api.createProject(named, description);
      onEvent({ key, title: `Project "${named}"`, state: "done", detail: n === 1 ? "Created" : `Created under this name: "${name}" is taken.` });
      return made;
    } catch (error) {
      if ((error as { status?: unknown }).status === 409 && n < NAME_TRIES) continue;
      onEvent({ key, title: `Project "${named}"`, state: "failed", detail: messageOf(error) });
      throw error;
    }
  }
}

/**
 * What a conversation makes before it asks anything, when it was given a CAD file: the project and its BOM, so the file can be
 * imported at once and its parts, each with its own 3D model, stand beside the chat while the questions are asked. Nothing is
 * analysed or costed here. The project or the BOM failing stops everything.
 */
export async function beginIntake(plan: IntakePlan, api: IntakeApi, onEvent: (event: IntakeEvent) => void): Promise<Made> {
  const project = await createProject(plan.projectName.trim(), descriptionOf(plan), api, onEvent);
  onEvent({ key: "bom", title: `BOM "${plan.bomName.trim()}"`, state: "running", detail: "Creating the BOM" });
  try {
    const bomId = (await api.createBom(project.id, plan.bomName.trim())).id;
    onEvent({ key: "bom", title: `BOM "${plan.bomName.trim()}"`, state: "done", detail: "Created" });
    return { projectId: project.id, bomId };
  } catch (error) {
    onEvent({ key: "bom", title: `BOM "${plan.bomName.trim()}"`, state: "failed", detail: messageOf(error) });
    throw error;
  }
}

/**
 * `stopped` says whether the person has asked to stop: no further part or file is begun then, and the part in hand ends after its
 * step. `made` is what the conversation created before it asked anything (beginIntake): that project and BOM are carried on with,
 * and neither is created twice.
 */
export async function runIntake(plan: IntakePlan, files: ReadonlyMap<string, File>, api: IntakeApi, onEvent: (event: IntakeEvent) => void,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => { setTimeout(resolve, ms); }), stopped: () => boolean = () => false, made?: Made,
  placed?: (sofar: IntakeResult) => void): Promise<IntakeResult> {
  const step = async <T>(key: string, title: string, doing: string, work: () => Promise<T>): Promise<T> => {
    onEvent({ key, title, state: "running", detail: doing });
    try {
      const made = await work();
      onEvent({ key, title, state: "done", detail: "Created" });
      return made;
    } catch (error) {
      onEvent({ key, title, state: "failed", detail: messageOf(error) });
      throw error;
    }
  };
  const project = made ? { id: made.projectId } : await createProject(plan.projectName.trim(), descriptionOf(plan), api, onEvent);
  // One chat is one project and one BOM: what is sent later (3D models after drawings, or the reverse) goes in the BOM the chat already made.
  const bom = made ? { id: made.bomId } : await step("bom", `BOM "${plan.bomName.trim()}"`, "Creating the BOM", () => api.createBom(project.id, plan.bomName.trim()));
  // The yearly quantity is the project's too, whether the project was made just now or before the questions. A help to the list
  // of projects: the parts are costed with it whatever comes of this.
  if (plan.annualVolume != null && api.setProjectVolume) await api.setProjectVolume(project.id, plan.annualVolume).catch(() => undefined);

  // What is made so far is told at once (`placed`), so the chat keeps it whatever comes next: a page reloaded while the parts are costed
  // finds every one of them in its BOM.
  const job = jobOf(plan);
  const sofar = (parts: PartOutcome[]): IntakeResult => ({ projectId: project.id, bomId: bom.id, parts, cadImported: 0, stopped: true, job });
  placed?.(sofar([]));
  // First every part goes in the BOM with its files and its process, then each is analysed and costed. PARTS_AT_ONCE parts are worked
  // on side by side (the CAD engine analyses that many models at once). A part's outcome keeps its place in the plan whichever finishes
  // first. A stop begins no further part, and a part in the BOM whose costing had not begun stays there to be costed again.
  const inBom = await inTurn(plan.parts, stopped, part => placePart(part, plan, bom.id, modelOnly(part) ? undefined : files.get(part.file), api,
    // A part that is only its own 3D model has no drawing: its file is the model, attached as the model and not as a 2D drawing.
    (state, detail) => { onEvent({ key: `part:${part.file}`, title: part.name.trim(), state, detail }); }, wait, stopped, ownModel(part, files)));
  const waiting = (p: Placed | undefined, at: number): PartOutcome | null => {
    const part = plan.parts[at];
    if (!p || !part) return null;
    return "outcome" in p ? p.outcome : { file: part.file, itemId: p.itemId, costed: false, detail: "In the BOM, to be costed." };
  };
  placed?.(sofar(inBom.flatMap((p, at) => waiting(p, at) ?? [])));
  const costed = await inTurn(inBom, () => false, p => (!p ? Promise.resolve(undefined) : "outcome" in p ? Promise.resolve(p.outcome) : stopped() ? Promise.resolve(p.stop()) : p.costing()));
  const parts: PartOutcome[] = costed.filter((outcome): outcome is PartOutcome => outcome !== undefined);
  let cadImported = 0;
  const heldFiles: { name: string; file: File; say: (state: StepState, detail: string) => void; why: string }[] = [];
  // An assembly's models and its drawings are often two zips, in whatever order the file picker gave them. The zip of drawings is
  // attached to parts that are already in the BOM, so sent first it is refused: nothing in the browser says which zip holds the
  // models (that would mean opening them), but the server's refusal does. Such a zip waits here and is sent once more below.
  const partsInBom = () => parts.some(part => part.itemId !== null);
  for (const [at, name] of plan.cadFiles.entries()) {
    const file = files.get(name);
    if (!file) continue;
    if (stopped()) break;
    const say = (state: StepState, detail: string) => { onEvent({ key: `cad:${name}`, title: name, state, detail }); };
    // Imported before the questions (a build shows a file's parts first): it is in the BOM already, and is not sent again.
    const imported = made?.cad?.file === name ? made.cad.uploadId : null;
    // Planned from its own parts: each part is costed as the plan says. A file read before anything was created (held) is put in
    // the BOM from that reading first.
    const planned = plan.assembly?.file === name && plan.assembly.plan ? plan.assembly : null;
    if (planned?.plan && api.cadUpload && (imported !== null || api.approveCad)) {
      try {
        if (imported === null) {
          say("running", "Putting its parts in the BOM");
          await api.approveCad?.(planned.uploadId, bom.id);
        }
        cadImported++;
        parts.push(...await partsPlanned(name, imported ?? planned.uploadId, planned.plan, plan, bom.id, api, say, wait, stopped));
      } catch (error) {
        say("failed", messageOf(error));
      }
      continue;
    }
    try {
      if (imported === null) say("running", "Sending to the CAD import");
      const uploadId = imported ?? uploadIdOf(await api.importCad(bom.id, file));
      cadImported++;
      // Worth waiting for only when the BOM is still empty (with parts in it, a zip refused for holding no model holds no drawing either) and another file follows.
      const mayWait = /\.zip$/i.test(name) && !partsInBom() && plan.cadFiles.slice(at + 1).some(next => files.has(next));
      const took = await partsImported(name, uploadId, api, say, wait, stopped, mayWait);
      parts.push(...took.parts);
      if (took.waits !== undefined) heldFiles.push({ name, file, say, why: took.waits });
    } catch (error) {
      say("failed", messageOf(error));
    }
  }
  for (const held of heldFiles) {
    // The other files brought no part after all, or the person stopped: the refusal stands as it was given.
    if (stopped() || !partsInBom()) {
      held.say("failed", `The import failed: ${held.why}`);
      continue;
    }
    try {
      held.say("running", "Sending again, now that the parts are in the BOM");
      parts.push(...(await partsImported(held.name, uploadIdOf(await api.importCad(bom.id, held.file)), api, held.say, wait, stopped)).parts);
    } catch (error) {
      held.say("failed", messageOf(error));
    }
  }
  // Every cost that was made is shown in the BOM: each part's own, the assemblies' rolled up, and the total.
  if (parts.some(part => part.costed)) await showCosts(api, bom.id);
  return { projectId: project.id, bomId: bom.id, parts, cadImported, ...(stopped() ? { stopped: true } : {}), job };
}

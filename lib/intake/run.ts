// Carries an intake plan out: the project, its BOM, then each part (the record, the model built from its drawing, the files, the
// analysis, the cost), then the CAD files. Every step goes through an existing endpoint, given here as `api` so the order can be
// tested without a server. One part failing does not stop the others; the project or the BOM failing stops everything.
import type { DrawingHole, DrawingShape, DrawingSolid, OuterForm, PartSketch } from "@/lib/api/drawing-readings";
import type { WrittenAssemblyPlan } from "@/lib/api/intake-plans";
import type { LookSolid, LookState } from "@/lib/api/look-models";

import { planForPart } from "./assembly";
import { costable, modelOnly, type IntakePlan, type PlanPart } from "./plan";

export interface IntakeApi {
  createProject(name: string, description?: string): Promise<{ id: string }>;
  createBom(projectId: string, name: string): Promise<{ id: string }>;
  createItem(item: { bomId: string; name: string; partNumber: string; quantity: number; annualVolume?: number; material?: string; materialGrade?: string }): Promise<{ id: string }>;
  buildSolid(body: { shape: DrawingShape; holes: DrawingHole[]; name: string; form?: OuterForm; sketch?: PartSketch }): Promise<DrawingSolid>;
  uploadFiles(itemId: string, files: { file2d?: File; file3d?: File }): Promise<unknown>;
  setProcessGroup(itemId: string, processGroup: string): Promise<unknown>;
  /** Makes the part's analysis current; ready is false while something is still missing. */
  analyse(itemId: string): Promise<{ status: { ready: boolean; missing: string[] } }>;
  applyScenario(itemId: string, request: {
    location: string; route: { mode: "auto" }; materialGrade: string; annualVolume?: number; productionLifeYears?: number; batchSize?: number; scenarioPatch: Record<string, unknown>;
  }): Promise<unknown>;
  importCad(bomId: string, file: File): Promise<unknown>;
  /** Where an import stands (GET /cad-uploads/:id): the parts it created once it is done, or why it failed. */
  cadUpload?(uploadId: string): Promise<{ status: string; createdItemIds: string[]; errorDetail: string | null; result?: { items?: { id: string; definition: string | null }[]; withoutModel?: { definition: string; reason: string }[] } | null }>;
  /** Puts a CAD file read before anything was created (held) in the BOM: its items are made from that reading. */
  approveCad?(uploadId: string, bomId: string): Promise<unknown>;
  /**
   * Asks for the part's 3D look: a mesh an open model makes from the part's picture, shown beside its cost (lib/workspace/look.ts).
   * Optional, never waited for, and its refusal is nothing: a part and its cost do not depend on a look.
   */
  startLook?(itemId: string): Promise<unknown>;
  /** What was learnt of a part after it was created: how many are made a year, and its material. */
  updateItem?(itemId: string, fields: { annualVolume?: number; material?: string; materialGrade?: string }): Promise<unknown>;
  /** The part's approved 3D model rebuilt as a solid with true faces, at the stated size. Refused for a part that is not a stack of levels. */
  lookSolid?(itemId: string, body: { sizeMm: [number, number, number]; name: string }): Promise<LookSolid>;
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
 * What a conversation made before it asked anything: the project, its BOM, and a part for each picture, so each part's 3D model could
 * be made and shown first. `approved` names the pictures whose model the person chose to use. `cad` is a CAD file imported into
 * that BOM first, so its parts and their 3D models stand beside the chat while the questions are asked: it is not imported again.
 */
export interface Made { projectId: string; bomId: string; items: Record<string, string>; approved: string[]; cad?: { file: string; uploadId: string } }

/** The state of a part's look, as the conversation asks after it. */
export type LookOf = (itemId: string) => Promise<LookState | null>;

export type StepState = "running" | "done" | "failed";
/** One line of progress: the project, the BOM, a part or a CAD file, with what is happening to it now. */
export interface IntakeEvent { key: string; title: string; state: StepState; detail: string }

export interface PartOutcome { file: string; itemId: string | null; costed: boolean; detail: string }
export interface IntakeResult {
  projectId: string; bomId: string; parts: PartOutcome[]; cadImported: number;
  /** The person stopped it before everything was made: `parts` holds only what was begun. */
  stopped?: boolean;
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

/** A file a 3D look can be made from: a picture (PNG or JPEG). A PDF drawing is not one. */
const isPicture = (name: string): boolean => /\.(png|jpe?g)$/i.test(name);

/**
 * A part whose 3D model can be made from its file: a picture that shows the part itself (a photograph, a render, a shaded view).
 * A line drawing saved as a picture is not one: an image-to-3D model cannot read views and dimensions and makes a lump of them, so
 * such a part is built from what the drawing states, as a PDF drawing is. A picture the reading could not tell is taken as one.
 * A part that was given its own 3D model (a STEP beside its picture) needs none made.
 */
export const fromPicture = (part: Pick<PlanPart, "file" | "shows" | "model">): boolean => isPicture(part.file) && part.shows !== "line_drawing" && part.model === undefined;

/** Asks for the part's look and goes on at once. Whatever comes of it (no generator set up, the day's looks used, a failure) is left alone. */
function askForLook(api: IntakeApi, itemId: string): void {
  try {
    void api.startLook?.(itemId).catch(() => undefined);
  } catch { /* nothing: the part does not depend on its look */ }
}

/** The STEP of a built solid as a file to upload. */
export function stepFile(solid: Pick<DrawingSolid, "fileName" | "stepBase64">): File {
  const bytes = Uint8Array.from(atob(solid.stepBase64), char => char.charCodeAt(0));
  return new File([bytes], solid.fileName, { type: "application/octet-stream" });
}

/** Thrown between the steps of a part when the person has stopped: the part stays as far as it was made. */
class Stopped extends Error {}

const ANALYSIS_TRIES = 3;
const BUSY_TRIES = 4;

/**
 * The server limits how fast files are uploaded and analyses started (HTTP 429). A batch of drawings meets that limit as a matter of
 * course, so a busy answer is waited out and asked again; anything else is a failure at once.
 */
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
 * Why a part that has an approved 3D model is not costed from it, or null when it is. A generated model shows a part's outer shape:
 * a solid body's holes, steps and faces are in it; a wall's thickness and a hollow underside are not, so a thin-walled part costed
 * from it would come out several times too heavy.
 */
export function whyNotFromLook(shape: DrawingShape | null | undefined, form?: Pick<OuterForm, "open"> | null): string | null {
  if (!shape) return "its overall size is not known";
  if (shape.kind === "shell") return "it is thin-walled, and a generated model cannot show a wall's thickness";
  if (shape.kind === "sheet") return "it is sheet, and its thickness is taken as stated";
  if (shape.kind === "turned") return "it is a turned part, built from its stated diameters";
  // Read as a body with no wall stated, but seen to be open on a side: it is hollow. A model made from a picture that did not look
  // into the hollow comes out solid there, several times too heavy, and nothing in the model says so.
  if (form?.open) return `it is hollow (open at the ${form.open}), and a generated model cannot show how thick its wall is`;
  return null;
}

/** The three sides of a block, the longest first: a generated model has no size, so the stated one is given to it. */
const blockSize = (shape: DrawingShape): [number, number, number] | null => {
  if (shape.kind !== "block") return null;
  return [shape.lengthMm, shape.widthMm, shape.heightMm];
};

/**
 * `own` is the part's own 3D model, a STEP file the person gave beside its drawing: it is attached as the part's model as it is,
 * and the part is analysed and costed from it. Nothing is then built from the drawing's reading or from a generated model.
 */
async function createPart(part: PlanPart, plan: IntakePlan, bomId: string, drawing: File | undefined, api: IntakeApi,
  say: (state: StepState, detail: string) => void, wait: (ms: number) => Promise<void>, stopped: () => boolean, early?: { itemId: string; approved: boolean },
  own?: File): Promise<PartOutcome> {
  let itemId: string | null = early?.itemId ?? null;
  let doing = "creating the part";
  /** Before each step that follows the part's creation: a stop is honoured between steps, never in the middle of one. */
  const goOn = () => { if (stopped()) throw new Stopped(); };
  try {
    if (early) {
      // The part was created before the questions, for its 3D model: what was learnt since is written to it now.
      doing = "updating the part";
      say("running", "Updating the part");
      const fields = { ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}), ...(part.materialRead ? { material: part.materialRead } : {}), ...(part.grade ? { materialGrade: part.grade } : {}) };
      if (api.updateItem && Object.keys(fields).length > 0) await patiently(() => api.updateItem?.(early.itemId, fields) ?? Promise.resolve(null), wait);
    } else {
      say("running", "Creating the part");
      itemId = (await api.createItem({
        bomId, name: part.name.trim(), partNumber: part.partNumber.trim(), quantity: part.quantity,
        ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}),
        ...(part.materialRead ? { material: part.materialRead } : {}),
        ...(part.grade ? { materialGrade: part.grade } : {}),
      })).id;
    }
    if (itemId === null) throw new Error("The part was not created.");

    let note = "";
    let model: File | undefined;
    /** Where the costed model came from, as the part's last line says it. */
    let source = "Costed from a model built from the drawing (approximate).";
    let recipe = true;
    // An approved 3D model is what the part is costed from where it is sound: a solid body, rebuilt as CAD at the stated size.
    const size = part.shape ? blockSize(part.shape) : null;
    const unfit = early?.approved && !own ? whyNotFromLook(part.shape, part.form) : null;
    if (own) {
      // The person's own model of the part: it is the model, as it is. The drawing says what the model cannot (its material, its
      // notes), and is kept with the part as its reference.
      model = own;
      recipe = false;
      source = `Costed from your 3D model (${own.name})${drawing ? `, with ${drawing.name} kept as its drawing` : ""}.`;
    } else if (early?.approved && part.shape && size && unfit === null && api.lookSolid) {
      goOn();
      doing = "rebuilding the 3D model as CAD";
      say("running", "Rebuilding your 3D model as CAD");
      try {
        const rebuilt = await patiently(() => api.lookSolid?.(early.itemId, { sizeMm: size, name: part.partNumber.trim() }) ?? Promise.reject(new Error("not available")), wait);
        model = stepFile(rebuilt);
        recipe = false;
        const holes = rebuilt.holes.length;
        source = `Costed from your approved 3D model, rebuilt as CAD at ${rebuilt.sizeMm.map(side => Math.round(side * 10) / 10).join(" × ")} mm${holes > 0 ? ` with ${holes} round ${holes === 1 ? "hole" : "holes"}` : ""}. It is as exact as the model, not as a drawing.`;
        if (part.sizeAssumed) note = " Its overall size is a typical one chosen from the suggestions, not a measured one.";
      } catch (error) {
        // The model cannot be rebuilt (a domed or free-form body, or the engine is away): the shape read from the picture is built.
        note = ` Your 3D model could not be rebuilt as CAD (${messageOf(error).replace(/\.$/, "")}), so the shape read from the picture was built.`;
      }
    } else if (early?.approved && unfit) {
      note = ` Your 3D model is shown, and the cost is from the shape read from the picture: ${unfit}.`;
    }
    if (!model && part.shape) {
      goOn();
      doing = "building the 3D model";
      say("running", "Building the 3D model from the drawing");
      const { shape, holes, form, sketch } = part;
      const solid = await patiently(() => api.buildSolid({ shape, holes, name: part.partNumber.trim(), ...(form ? { form } : {}), ...(sketch ? { sketch } : {}) }), wait);
      model = stepFile(solid);
      // A body built from how the picture looks: what was assumed for it is said, as none of it was measured.
      if (solid.form) note = `${note} Built as the picture shows it, with these assumed: ${[...solid.form.assumptions, ...solid.form.notes].join(" ")}`;
      // A size chosen from the suggested typical ones was not measured: the cost stands on it, so it is said.
      if (part.sizeAssumed) note = ` Its overall size is a typical one chosen from the suggestions, not a measured one.${note}`;
      if (solid.holesLeftOut > 0) note += ` ${solid.holesLeftOut} ${solid.holesLeftOut === 1 ? "hole does" : "holes do"} not fit the model and ${solid.holesLeftOut === 1 ? "is" : "are"} not in the cost.`;
    }
    // A part created before the questions already has its picture and its look: only its model is attached now.
    const picture = early ? undefined : drawing;
    if (picture || model) {
      goOn();
      doing = "attaching the files";
      say("running", early ? "Attaching the model" : own ? "Attaching the drawing and your 3D model" : "Attaching the drawing and the model");
      const made = itemId;
      await patiently(() => api.uploadFiles(made, { ...(picture ? { file2d: picture } : {}), ...(model ? { file3d: model } : {}) }), wait);
      // The picture is stored with the part: its look is asked for now, so it is made while the part is analysed and costed.
      if (picture && fromPicture(part)) askForLook(api, made);
    }

    const cost = costable(part);
    if (!cost.ok || !part.processGroup || !part.grade) {
      const why = cost.ok ? "" : cost.why;
      say("done", `Created without a cost. ${why}`);
      return { file: part.file, itemId, costed: false, detail: why };
    }
    goOn();
    doing = "analysing the model";
    say("running", own ? `Analysing your 3D model for ${part.processGroup}` : `Analysing the model for ${part.processGroup}`);
    const item = itemId, { grade, processGroup } = part;
    await api.setProcessGroup(item, processGroup);          // before the analysis: it extracts the features of the chosen process
    for (let attempt = 1; ; attempt++) {
      const { status } = await patiently(() => api.analyse(item), wait);
      if (status.ready) break;
      if (attempt === ANALYSIS_TRIES) throw new Error(`The analysis is not complete (${status.missing.join(", ") || "still running"}).`);
      await wait(6000);
      goOn();
    }
    goOn();
    doing = "costing";
    say("running", `Costing in ${plan.location}`);
    await patiently(() => api.applyScenario(item, {
      // The recipe the model was built from is kept with the part's settings: the chat beside the part builds the model again from it.
      location: plan.location, route: { mode: "auto" }, materialGrade: grade,
      scenarioPatch: part.shape && recipe ? { modelRecipe: { shape: part.shape, holes: part.holes, form: part.form ?? null, ...(part.sketch ? { sketch: part.sketch } : {}) } } : {},
      ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}),
      ...(plan.productionLifeYears != null ? { productionLifeYears: plan.productionLifeYears } : {}),
      ...(plan.batchSize != null ? { batchSize: plan.batchSize } : {}),
    }), wait);
    say("done", `${source}${note}`);
    return { file: part.file, itemId, costed: true, detail: `${recipe ? "" : `${source} `}${note.trim()}`.trim() };
  } catch (error) {
    if (error instanceof Stopped) {
      say("done", "Created without a cost: stopped before it was costed.");
      return { file: part.file, itemId, costed: false, detail: "Stopped before it was costed." };
    }
    const detail = `Stopped while ${doing}: ${messageOf(error)}`;
    say("failed", detail);
    return { file: part.file, itemId, costed: false, detail };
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
 */
async function partsImported(file: string, uploadId: string | null, api: IntakeApi, say: (state: StepState, detail: string) => void,
  wait: (ms: number) => Promise<void>, stopped: () => boolean): Promise<PartOutcome[]> {
  const later = "Import started: its parts appear in the BOM as it finishes.";
  if (!uploadId || !api.cadUpload) {
    say("done", later);
    return [];
  }
  say("running", "Importing: reading its parts");
  let created: string[] | null = null;
  for (let waited = 0; waited <= IMPORT_WAIT_MS && !stopped(); waited += IMPORT_POLL_MS) {
    const upload = await api.cadUpload(uploadId).catch(() => null);      // not answered just now: asked again at the next turn
    if (upload?.status === "failed") {
      say("failed", `The import failed: ${upload.errorDetail ?? "the file could not be read"}`);
      return [];
    }
    if (upload?.status === "done") {
      created = upload.createdItemIds;
      break;
    }
    await wait(IMPORT_POLL_MS);
  }
  if (created === null) {
    say("done", later);
    return [];
  }
  if (created.length === 0) {
    say("done", "Imported: no part was found in the file.");
    return [];
  }
  const shown = created.slice(0, MOST_IMPORTED_SHOWN);
  const outcomes: PartOutcome[] = [];
  for (const [n, itemId] of shown.entries()) {
    if (stopped()) break;
    say("running", shown.length === 1 ? "Analysing its 3D model" : `Analysing part ${n + 1} of ${shown.length}`);
    let analysed = false;
    for (let attempt = 1; attempt <= ANALYSIS_TRIES && !analysed && !stopped(); attempt++) {
      const status = await patiently(() => api.analyse(itemId), wait).then(answer => answer.status, () => null);
      analysed = status?.ready === true;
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
  return outcomes;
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
  let costed = 0;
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
      let ready = false;
      for (let attempt = 1; attempt <= ANALYSIS_TRIES && !ready && !stopped(); attempt++) {
        ready = (await patiently(() => api.analyse(item.id), wait)).status.ready;
        if (!ready && attempt < ANALYSIS_TRIES) await wait(6000);
      }
      if (!ready) throw new Error("its analysis is not complete");
      await patiently(() => api.applyScenario(item.id, {
        location: plan.location, route: { mode: "auto" }, materialGrade: chosen.materialGrade, scenarioPatch: {},
        ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}),
        ...(plan.productionLifeYears != null ? { productionLifeYears: plan.productionLifeYears } : {}),
        ...(plan.batchSize != null ? { batchSize: plan.batchSize } : {}),
      }), wait);
      costed++;
      outcomes.push({ file, itemId: item.id, costed: true, detail: `Costed from its own 3D model as ${chosen.processGroup}, ${chosen.materialGrade}.` });
      if (costed % showEvery === 0 && n + 1 < own.length) await showCosts(api, bomId);
    } catch (error) {
      outcomes.push({ file, itemId: item.id, costed: false, detail: `Not costed: ${messageOf(error)}` });
    }
  }
  say(costed === own.length ? "done" : "failed", `${placed.length} ${placed.length === 1 ? "item" : "items"} in the BOM; ${costed} of ${own.length} ${own.length === 1 ? "part" : "parts"} costed${stopped() && costed < own.length ? " (stopped)" : ""}.`);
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
 * What a conversation makes before it asks anything, when it was given pictures: the project, its BOM, and a part for each picture
 * with the picture stored, so each part's 3D model is asked for at once and can be shown first. Nothing is analysed or costed here.
 * A part that cannot be created is left out (it is created with the rest, later); the project or the BOM failing stops everything.
 */
export async function beginIntake(plan: IntakePlan, files: ReadonlyMap<string, File>, api: IntakeApi, onEvent: (event: IntakeEvent) => void,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => { setTimeout(resolve, ms); })): Promise<Made> {
  const project = await createProject(plan.projectName.trim(), descriptionOf(plan), api, onEvent);
  onEvent({ key: "bom", title: `BOM "${plan.bomName.trim()}"`, state: "running", detail: "Creating the BOM" });
  let bomId: string;
  try {
    bomId = (await api.createBom(project.id, plan.bomName.trim())).id;
    onEvent({ key: "bom", title: `BOM "${plan.bomName.trim()}"`, state: "done", detail: "Created" });
  } catch (error) {
    onEvent({ key: "bom", title: `BOM "${plan.bomName.trim()}"`, state: "failed", detail: messageOf(error) });
    throw error;
  }
  const items: Record<string, string> = {};
  for (const part of plan.parts.filter(fromPicture)) {
    const picture = files.get(part.file);
    if (!picture) continue;
    const key = `part:${part.file}`, title = part.name.trim();
    onEvent({ key, title, state: "running", detail: "Creating the part" });
    try {
      const itemId = (await api.createItem({ bomId, name: title, partNumber: part.partNumber.trim(), quantity: part.quantity, ...(part.materialRead ? { material: part.materialRead } : {}) })).id;
      await patiently(() => api.uploadFiles(itemId, { file2d: picture }), wait);
      // Waited for, unlike a look asked for beside a cost: the conversation reads the model's state next, and a reading that
      // overtook the asking would find nothing asked.
      try { await api.startLook?.(itemId); } catch { /* no generator, or the day's models are used up: the reading says which */ }
      items[part.file] = itemId;
      onEvent({ key, title, state: "running", detail: "Created. Its cost follows your answers." });
    } catch (error) {
      onEvent({ key, title, state: "failed", detail: messageOf(error) });
    }
  }
  return { projectId: project.id, bomId, items, approved: [] };
}

/**
 * `stopped` says whether the person has asked to stop: no further part or file is begun then, and the part in hand ends after its
 * step. `made` is what the conversation created before it asked anything (beginIntake): that project, BOM and parts are carried on
 * with, and nothing of them is created twice.
 */
export async function runIntake(plan: IntakePlan, files: ReadonlyMap<string, File>, api: IntakeApi, onEvent: (event: IntakeEvent) => void,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => { setTimeout(resolve, ms); }), stopped: () => boolean = () => false, made?: Made): Promise<IntakeResult> {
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
  const bom = made ? { id: made.bomId } : await step("bom", `BOM "${plan.bomName.trim()}"`, "Creating the BOM", () => api.createBom(project.id, plan.bomName.trim()));
  // The yearly quantity is the project's too, whether the project was made just now or before the questions. A help to the list
  // of projects: the parts are costed with it whatever comes of this.
  if (plan.annualVolume != null && api.setProjectVolume) await api.setProjectVolume(project.id, plan.annualVolume).catch(() => undefined);

  const parts: PartOutcome[] = [];
  for (const part of plan.parts) {            // one at a time: the CAD engine limits how many analyses run at once
    if (stopped()) break;
    const title = part.name.trim();
    const itemId = made?.items[part.file];
    // A part that is only its own 3D model has no drawing: its file is the model, attached as the model and not as a 2D drawing.
    parts.push(await createPart(part, plan, bom.id, modelOnly(part) ? undefined : files.get(part.file), api, (state, detail) => { onEvent({ key: `part:${part.file}`, title, state, detail }); }, wait, stopped,
      itemId ? { itemId, approved: made.approved.includes(part.file) } : undefined, ownModel(part, files)));
  }
  let cadImported = 0;
  for (const name of plan.cadFiles) {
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
      parts.push(...await partsImported(name, uploadId, api, say, wait, stopped));
    } catch (error) {
      say("failed", messageOf(error));
    }
  }
  // Every cost that was made is shown in the BOM: each part's own, the assemblies' rolled up, and the total.
  if (parts.some(part => part.costed)) await showCosts(api, bom.id);
  return { projectId: project.id, bomId: bom.id, parts, cadImported, ...(stopped() ? { stopped: true } : {}) };
}

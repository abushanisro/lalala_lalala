import { castingProcessOfFamily } from './costing/casting/casting-cost-summary';
import { DRAWING_MEASURE_VERSION, knownWeightChanged } from '../drawing-readings/drawing-measure';
import { HYDROFORM_EXTRACTION_VERSION } from './costing/hydroforming/hydroforming-part';
import { materialClassFromName } from './costing/machining/process/cost-machining-engine';
import { PCB_GEOMETRY_VERSION } from './costing/pcb/board-graph/pcb-geometry';
import { ROLL_FORM_EXTRACTION_VERSION } from './costing/roll-forming/roll-forming-part';
import { familiesAnalysedForHint } from './costing/shared/core/part-family-process-group';
import { MACHINING_STOCK_EXTRACTION_VERSION } from './costing/stock/stock-envelope';
import { isMachiningFamily, MACHINING_FAMILIES } from '../../domain/part-family';
import { camPrecisionOf } from './costing/cam/cam-precision';
import { camDrawingCalls, camThreadsOf } from './costing/cam/cam-threads';
import { cuttingGroupOf } from './costing/cam/cutting-group';
import { isStockMachiningProcess } from './costing/shared/core/part-family-process-group';

// The one place that says whether a BOM item has been analysed well enough to cost. It is derived from what is already stored
// (the feature graph, the drawing, the casting-analysis rows), never kept in a column of its own, so it cannot drift from them.
// Pure: the callers read the data, this decides. "Analysed" is separate from "feasible" (the process fits the part) and from
// "may be applied" (every check for that operation passed): this answers only the first.

/** none: never run. running: queued or in progress. ready: finished and current. stale: finished by an older engine. failed: the last run failed. */
export type AnalysisKindStatus = 'none' | 'running' | 'ready' | 'stale' | 'failed';

/** An analysis the item does not need (no 3D file, no drawing, a family without a casting analysis). */
export type AnalysisKindStatusOrNotRequired = AnalysisKindStatus | 'not_required';

export type MissingAnalysis = 'cad_features' | 'casting_analysis' | 'cam_programs' | 'applied_cost';

/** What is still to finish, for each missing analysis. The analysis starts by itself (AnalysisRunService.start): nobody is told to run it. */
export const MISSING_ANALYSIS_TEXT: Readonly<Record<MissingAnalysis, string>> = {
  cad_features: 'the CAD features must be extracted',
  casting_analysis: 'the casting analysis must finish',
  cam_programs: 'its CAM programs must be generated',
  applied_cost: 'its saved cost must be worked out again from its current analysis',
};

/**
 * What an Apply may not go ahead without. CAM programs are not among them: a machined part whose CAM could not be generated is applied
 * with its cutting not costed (a cost gap), never refused (user decisions 2026-12-09: no CAM = not costed; Apply never fails). Nor is
 * an out-of-date saved cost: an Apply is what brings it up to date.
 */
export function blocksApply(missing: readonly MissingAnalysis[]): MissingAnalysis[] {
  return missing.filter((m) => m !== 'cam_programs' && m !== 'applied_cost');
}

export interface AnalysisStatus {
  /** CAD feature extraction: the feature graph and the part family. */
  cad: AnalysisKindStatusOrNotRequired;
  /** The 2D drawing's intelligence. Informational: a drawing is optional, so it never blocks. */
  drawing: AnalysisKindStatusOrNotRequired;
  /** The casting worker's analysis, for the families that have one (sand casting). */
  casting: AnalysisKindStatusOrNotRequired;
  /**
   * The part's CAM programs, generated from its 3D model or its drawing, for a machined part: its cutting is timed from them and from
   * nothing else (user decision 2026-12-09). Stale when the model, the drawing's measurement, the material's cutting group or the process
   * changed since they were generated.
   */
  cam: AnalysisKindStatusOrNotRequired;
  /**
   * The part's saved (applied) cost against the analysis and CAM programs it was costed from (appliedCostStatusOf). Stale when they changed
   * since: the run applies the saved scenario again, so nobody has to press Apply for a cost the app can work out by itself.
   */
  cost: AnalysisKindStatusOrNotRequired;
  /** Every required analysis is finished and current, and so is the saved cost worked out from it. */
  ready: boolean;
  /** What to run, in order, when not ready. */
  missing: MissingAnalysis[];
}

/**
 * Where a run in progress is. `step` and `elapsedSeconds` are always known. `percent` and `remainingSeconds` are the CAD engine's estimate,
 * measured against what an analysis of the same kind took before; null until one has been timed, and for the steps after the CAD analysis.
 */
export interface AnalysisProgress {
  step: string;
  percent: number | null;
  elapsedSeconds: number;
  remainingSeconds: number | null;
}

/**
 * The status with what only the running server knows (AnalysisRunService): whether a run is in progress for the item, and why the last one
 * left the part as it still is unanalysed. The kinds above stay what the stored data says; these two say what is being done about it.
 */
export interface LiveAnalysisStatus extends AnalysisStatus {
  running: boolean;
  /** Where the run in progress is; null when none is running. */
  progress: AnalysisProgress | null;
  /** Why the last run could not make the part's analysis current; null when it did, when none ran, or when the part has changed since. */
  failure: string | null;
  /**
   * Whether that failure may pass by itself (the CAD engine was busy, restarting or did not answer): the page then starts the run again
   * without anyone asking. False for one that running again cannot change (a model that cannot be read), and with no failure.
   */
  retryable: boolean;
}

/** Whether the part's cutting is timed by CAM: a machined part (milled, turned or mill-turn) whose Process is Stock Machining. */
export function camRequired(family: string | null | undefined, processGroup: string | null | undefined): boolean {
  return isMachiningFamily(family) && isStockMachiningProcess(processGroup);
}

/**
 * How the CAD engine plans the programs: raised when the planning changes the programs (cam/generate.py VERSION), so every part's earlier
 * programs go stale and are generated again. cam-gen-3 (2026-12-10): cutters slow down by their reach, long-reach cutters deep in, and
 * the work left uncut is listed; then milling from the piece the quote buys (BomItemCostingService.camStockOf). cam-gen-4: deep holes
 * drilled slower by their depth, from a pilot beyond 10 x D, none beyond 30 x D. cam-gen-5: side setups rough what neither the top
 * nor the bottom sees, wide side bores are milled in helices (from both ends when deep), angled holes are made in indexed setups.
 * cam-gen-6: 3D surfaces semi-finished and ball-nose finished to a cusp, inclined planes faced in a setup square to them.
 * cam-gen-7: chamfers, countersinks and rounds cut by edge tools; every floor and the part's bottom roughed at its own level (a floor
 * near the bottom took the bottom's level away). cam-gen-8: what the drawing asks (camPrecisionOf): reamed or fine bored holes,
 * semi-finished walls and floors, the 3D surfaces finished to its Ra. cam-gen-9: step-up roughing (a floor's level clears only what
 * stands over it, not the whole pocket again), an edge cut from whichever facing setup a tool reaches it from. cam-gen-11: each setup
 * states the side it is cut from (the machine's clampings are counted from them), and an inside corner of the smallest cutter's own
 * radius is cut whole, not listed as an EDM estimate of nothing. cam-gen-12: a turned part's programs hold its live tools' work too
 * (holes off the axis, their threads, slots, flats and pockets, planned from the turned piece: cam/turning.py live_tool_work).
 * cam-gen-13: the programs are told what the route makes elsewhere (a slot wire EDM cuts is neither milled nor estimated) and what the
 * drawing calls for on the turned diameters (threads turned, knurls rolled); a lathe plunges grooves, faces to an open bore and bores
 * from the end its bar reaches; a slot's rounded end is no hole; an estimate names its faces. cam-gen-14: the keyways the route broaches
 * are told to the programs too (they were milled by the programs and broached on their own line: costed twice). cam-gen-15: an
 * undercut (dovetail) groove is cut by a dovetail mill from the setup that looks at its floor (cam/undercut_groove.py); the fillets at
 * its walls' feet were listed as inside corners for sinker EDM, and its walls ball-milled from tilted setups they cannot be reached in.
 * cam-gen-16: inside corners tighter than the smallest cutter that are open at both ends state the wire EDM cut of them, which the
 * wire machine's own table times (they were a sinker EDM estimate at an assumed rate). With it the lathe planner's cam-turn-6: a bore
 * whose wall is cut away over most of its turn is bored, a ring groove in a face is plunged by a face-grooving insert and a thread the
 * model draws as a helix is turned (all three were milled by the live tools and what no cutter fits sent to sinker EDM), and the space
 * round a turned piece no longer counts as blocked when a cutter is fitted to what is left. cam-gen-17: a space or a blind corner
 * under the planned cutters is a small end mill's where one reaches it (the reference's flat end mill series runs from 0.1 mm) and an
 * EDM electrode's burn at the reference's own burn rate where none does (it was sinker EDM at an assumed 6 mm3/min for both); a slot
 * as wide as a cutter, or at an angle to the model's axes, is that cutter's; a wide thread on a turned part's axis is the lathe's.
 * cam-gen-18: the programs timed again, an M6 that calls the tool already in the spindle taking no tool change time (cam/nc_time.py
 * nc-time-3; a semi-finish and a finish with one ball nose were charged a change between them).
 * cam-gen-19: a cutter at a long reach turns slower (REACH_STEPS' speed share) and the program now writes that S, not the
 * full speed at the slowed feed; each operation states the feed and speed it cuts at (nc-time-4), which the CAM tab shows.
 * cam-gen-20: roughing plans no pass for the dust that two outlines of one edge leave between two setups (cam/generate.py _material);
 * on a plate with hundreds of bosses or holes the dust was thousands of pieces, each grown by the cutter's radius, and the planning
 * ran the engine out of memory (a tray of 437 bosses: over 4 GB, now 1.6 GB and under three minutes).
 * cam-gen-21: the same plans, made sooner (a housing of 1,900 faces: 169 s to 139 s, its programs byte for byte the same): the planner
 * asks the solid about a point once, and works a face's normals and a pass's thinning in plain arithmetic. The version steps because
 * the planner's code changed; a part's programs are planned again once and come out as they were.
 * cam-gen-22: each operation of a generated program states which operation of the machining catalog it is and the faces of the model
 * it cuts (cad-engine cam/catalog.py), kept with the program (result.generated.operations). The paths are the same; programs kept
 * before it state neither, so a part's programs are planned again once.
 * cam-gen-23: a ball nose runs at the tool maker's own ball nose table, a finishing pass feeds for its thin chip, two operations of
 * the same tool have no return to the tool change between them, and each cutting figure states its source with the reference
 * workbook's range beside it (cad-engine cam/cutting_data.py).
 * The engine's cam/planner.lock.json ties each planner's version to its code, and a test here keeps this one equal to the engine's.
 */
export const CAM_PLANNING_VERSION = 'cam-gen-23';

/** What a part's CAM programs are generated from. Programs kept with another one are stale: the next run generates them again. */
export function camFingerprint(item: {
  file3dPath?: string | null; fileStepPath?: string | null; file2dPath?: string | null; scenarioOverrides?: unknown;
  materialGrade?: string | null; material?: string | null; drawingIntelligence?: unknown; heatTreatment?: string | null;
  surfaceFinishRa?: number | null; tightestToleranceMm?: number | null;
  featureGraph?: { feature_graph_version?: number | null; summary?: Readonly<Record<string, unknown>> | null } | null;
}): string {
  const scenario = item.scenarioOverrides as Record<string, unknown> | null | undefined;
  const group = scenario?.['processGroup'];
  // The piece milled from follows the stock form asked for and the location's stock sizes (camStockOf).
  const stockForm = typeof scenario?.['stockForm'] === 'string' ? scenario['stockForm'] : null;
  const location = typeof scenario?.['location'] === 'string' ? scenario['location'] : null;
  const model = item.fileStepPath ?? item.file3dPath ?? null;
  // The threads the programs tap (camThreadsOf): a drawing read later, or a thread read from the model, plans them again.
  const threads = model ? camThreadsOf(item.drawingIntelligence, item.featureGraph)?.threads.map((t) => `${t.size}:${t.count}:${t.drill_mm ?? ''}:${t.length_mm ?? ''}`) ?? null : null;
  // What the drawing asks of the milling (camPrecisionOf): a drawing read later, or its tolerances changed, plans them again.
  const precision = model ? camPrecisionOf(item, null) : null;
  // What else of the drawing the programs are planned with (camDrawingCalls): its turned threads and knurls, its heat treatment.
  const calls = model ? camDrawingCalls(item.drawingIntelligence, item.heatTreatment) : [];
  // With no model, the drawing's measurement is what the programs are planned from: its version and the volume it came to.
  const measured = model ? null : item.featureGraph?.summary?.['drawingMeasure'] as { extractionVersion?: unknown; volumeMm3?: unknown } | null | undefined;
  return JSON.stringify([
    model, model ? item.featureGraph?.feature_graph_version ?? null : null,
    model ? null : item.file2dPath ?? null, measured?.extractionVersion ?? null, measured?.volumeMm3 ?? null,
    cuttingGroupOf(item.materialGrade, item.material), typeof group === 'string' ? group : null,
    // The machining class picks the reference workbook's rows shown beside the cutting data, and a ball nose's own (a tool steel is not a mild steel).
    materialClassFromName(item.materialGrade ?? item.material ?? null),
    ...(threads?.length ? [threads] : []),
    ...(precision ? [[precision.ra_um ?? null, precision.tightest_mm ?? null, precision.holes.map((h) => `${h.diameter}:${h.span}`)]] : []),
    ...(calls.length ? [calls] : []),
    CAM_PLANNING_VERSION, stockForm, location,                       // none to tap: the fingerprint it always had
  ]);
}

/** The status of a part's CAM programs from the fingerprints its generated programs were kept with (null: kept before fingerprints). */
export function camStatusOf(generated: readonly (string | null)[], fingerprint: string): AnalysisKindStatus {
  if (generated.length === 0) return 'none';
  return generated.every((f) => f === fingerprint) ? 'ready' : 'stale';
}

/** A part's NC program, as far as its saved cost is concerned: which one it is, and whether the app generated it. */
export interface StoredProgramRef {
  id: string;
  /** Generated by the app from the model or the drawing (cam-time.ts isGeneratedProgram), not uploaded. */
  generated: boolean;
  /** What a generated program was planned from (camFingerprint); null for an upload, or one kept before it was recorded. */
  fingerprint: string | null;
}

/**
 * What a saved cost is worked out from that the app itself makes and remakes: the CAD analysis, the drawing's reading and measurement,
 * the NC programs (generated or uploaded) that time the cutting, and the code that works the cost out (`costingBuild`: costing-build.ts).
 * Apply records it on the applied scenario (`costedFrom`); when it differs from the part's now, the saved cost is of an analysis, of
 * programs or of cost engines the part no longer has. What a person edits (the scenario, the route, calculator values, rates) is not in
 * it: a change of those is the person's, and is applied when they apply it.
 */
export function costedFromFingerprint(
  item: Pick<AnalysisStatusInput, 'featureGraph' | 'drawingIntelligence'>,
  programIds: readonly string[],
  costingBuild: string,
): string {
  const graph = item.featureGraph as { analyzed_at?: unknown; summary?: Readonly<Record<string, unknown>> | null } | null | undefined;
  const measured = graph?.summary?.['drawingMeasure'] as { extractionVersion?: unknown; volumeMm3?: unknown } | null | undefined;
  const drawing = item.drawingIntelligence as { analyzedAt?: unknown } | null | undefined;
  return JSON.stringify([
    graph?.analyzed_at ?? null, measured?.extractionVersion ?? null, measured?.volumeMm3 ?? null,
    drawing ? drawing.analyzedAt ?? true : null, [...programIds].sort(), costingBuild,
  ]);
}

/**
 * Whether the part's saved cost is current with what it was worked out from. Not required when there is no saved cost to keep current
 * (never applied, or no place it is made in). Stale when the applied scenario recorded none (applied before it was recorded).
 */
export function appliedCostStatusOf(scenarioOverrides: unknown, costedFrom: string): AnalysisKindStatusOrNotRequired {
  const scenario = (scenarioOverrides ?? {}) as Record<string, unknown>;
  const applied = scenario['appliedScenario'] as { revision?: unknown; costedFrom?: unknown } | null | undefined;
  const location = typeof scenario['location'] === 'string' ? scenario['location'].trim() : '';
  if (!applied || !(Number(applied.revision) > 0) || !location) return 'not_required';
  return applied.costedFrom === costedFrom ? 'ready' : 'stale';
}

/** What a run was given to analyse. A failure is remembered against it, so it stops counting once a file, the process or the engine changes. */
export function analysisRunFingerprint(item: {
  file3dPath?: string | null; fileStepPath?: string | null; fileBoardPath?: string | null; file2dPath?: string | null; scenarioOverrides?: unknown;
}): string {
  const group = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.['processGroup'];
  return JSON.stringify([item.file3dPath ?? null, item.fileStepPath ?? null, item.fileBoardPath ?? null, item.file2dPath ?? null,
    typeof group === 'string' ? group : null, currentFeatureGraphVersion(), MACHINING_FEATURES_VERSION]);
}

/** The status of an item's casting analysis for its current file and draw direction, from the stored rows' statuses (any order). */
export function castingStatusOf(rowStatuses: readonly string[]): AnalysisKindStatus {
  // A finished analysis answers the question even when a newer request is queued: it is the one the cost route measures by.
  if (rowStatuses.some((s) => s === 'succeeded' || s === 'partial')) return 'ready';
  if (rowStatuses.some((s) => s === 'queued' || s === 'running')) return 'running';
  if (rowStatuses.includes('failed')) return 'failed';
  return 'none';
}

/**
 * Processes priced from a measurement made inside a CAD family other processes share: a hydroformed or roll-formed part is analysed as sheet
 * metal, and its measurement (feature_graph.summary.hydroformGeometry, hf_v1; rollFormGeometry, rf_v3) came with a later engine; a Stock
 * Machining part is analysed as a machined part, and its stock envelope (machiningStock, stk_v1) came with a later engine too. The
 * feature-graph version and the family say nothing about it, so an analysis of that family made before it is otherwise current.
 * `families` are the CAD families whose analysis carries the measurement.
 */
const PROCESS_MEASUREMENT: Readonly<Record<string, { key: string; version: string; families: readonly string[] }>> = {
  'Sheet Metal - Hydroforming': { key: 'hydroformGeometry', version: HYDROFORM_EXTRACTION_VERSION, families: ['sheet_metal'] },
  'Sheet Metal Roll Forming': { key: 'rollFormGeometry', version: ROLL_FORM_EXTRACTION_VERSION, families: ['sheet_metal'] },
  'Stock Machining': { key: 'machiningStock', version: MACHINING_STOCK_EXTRACTION_VERSION, families: MACHINING_FAMILIES },
};

/**
 * Whether the stored analysis predates the measurement the chosen process is priced from: the summary has no such key, or another version of
 * it. A key the current engine wrote as null (it found nothing to measure) is current: analysing again gives the same. So is an analysis as
 * a family that does not carry the measurement (analysedFamily, when given): analysing it again as that family would not measure it, and
 * whether it should be analysed as another family is the family hint's question (deriveAnalysisStatus).
 */
export function predatesProcessMeasurement(
  summary: Readonly<Record<string, unknown>> | null | undefined,
  processGroup: string | null | undefined,
  analysedFamily?: string | null,
): boolean {
  const need = processGroup ? PROCESS_MEASUREMENT[processGroup] : undefined;
  if (!need) return false;
  if (analysedFamily && !need.families.includes(analysedFamily)) return false;
  if (!summary || !(need.key in summary)) return true;
  const measured = summary[need.key];
  if (measured === null) return false;
  const m = (typeof measured === 'object' ? measured : {}) as Record<string, unknown>;
  return (m.extractionVersion ?? m.extraction_version ?? m.version) !== need.version;
}

/**
 * The version of the CAD engine's part-family rules (cad-engine shared/component_feature_analyzer.py CLASSIFICATION_VERSION, kept equal by
 * a test). An analysis whose classification states an older one is out of date: the family it gave may be the one a later rule
 * corrects (v7, 2026-12-04: a 1060 x 910 mm block with a 640 mm boss stayed mill-turn, was bought as a 1000 mm round bar and turned).
 * An analysis that states none predates the stamp and is left as it is: there is no telling which rules made it.
 */
export const CLASSIFICATION_VERSION = 'v7';

/**
 * The version of the machining feature recognition the CAD engine runs now (cad-engine machining/: the features of a milled, turned or
 * mill-turn part and the faces each one takes). Every analysis of a machining part is stamped with it (auto-fill.service
 * feature_graph.machining_features_version). One that states another, or none, is read again when the part is next opened or costed: one
 * part at a time, by the run that keeps every analysis current, and only the machining parts. Raising FEATURE_GRAPH_VERSION instead
 * reads every part of every family again, whatever changed: on a small server that is a load for nothing.
 * mf_v2, 2026-12-12: an undercut (dovetail) groove is one Slot with its walls, foot fillets and floor (it was a pocket's floor, curved
 * walls and 18 faces in no feature), and every face of the model is in a feature or named as in none.
 * mf_v3, 2026-12-12: the stock is measured along a bore only where a tube round it is no more stock than the block (stock_envelope
 * stk_v3: a plate with a hole through its middle was measured along the hole and sawn from a bar of the plate's own face).
 * mf_v4, 2026-12-15: a recessed floor narrower than 0.02 mm is a sliver left by the export, not a pocket (a housing had two "pockets"
 * 0.006 mm wide and 25 mm deep, each three critical DFM findings on faces no cutter makes).
 * mf_v5, 2026-12-15: a cylinder face shorter than 0.02 mm along its axis is a sliver, not a hole (a liner had "blind holes" 654 mm
 * across and 0.0025 mm tall, read as 0.1 mm deep, and a 0.03 mm "wall" behind one on a 13 mm wall).
 * mf_v6, 2026-12-17: a hole keeps the diameter measured on it on its own occurrence (a 3.162 mm hole was known only as its 0.1 mm
 * size group, 3.2, and shown and judged as that).
 * mf_v7, 2026-12-17: a part's outside edges are stated apart from its inside corners, by the angle their faces meet at (the
 * deburring line travelled every crease, inside corners included).
 * It is the engine's own machining.VERSION (cad-engine/machining/__init__.py), which its lock ties to the package's code
 * (cam/planner_lock.py): a spec keeps the two equal.
 */
export const MACHINING_FEATURES_VERSION = 'mf_v7';

/** The feature-graph version the CAD engine currently writes. */
export function currentFeatureGraphVersion(): number {
  return parseInt(process.env.FEATURE_GRAPH_VERSION ?? '4', 10);
}

/** Where an analysis keeps the model file it was made from (the part's STEP file, else its 3D file), inside the feature graph. */
export const ANALYSED_MODEL_KEY = 'analysed_model';

/** When a stored file was put in storage, from its name: every stored file is named `<time in ms>_<name>` (file-storage.service.ts). */
function storedAt(path: string): number | null {
  const stamp = /^(\d{12,14})_/.exec(path.split('/').pop() ?? '')?.[1];
  return stamp ? Number(stamp) : null;
}

/**
 * True when a stored analysis is not of the model file the part has now.
 *
 * An analysis that says which file it was made from is of another model when that is not the part's file. One made before analyses
 * said so is of another model when it was made before the part's file was stored: an analysis cannot be of a file that did not exist
 * yet. With neither to go by, nothing is claimed.
 */
export function analysisOfAnotherModel(
  graph: { analysed_model?: string | null; analyzed_at?: string | null } | null | undefined, modelPath: string | null | undefined,
): boolean {
  if (!graph || !modelPath) return false;
  if (typeof graph.analysed_model === 'string' && graph.analysed_model !== '') return graph.analysed_model !== modelPath;
  const stored = storedAt(modelPath), analysed = typeof graph.analyzed_at === 'string' ? Date.parse(graph.analyzed_at) : Number.NaN;
  return stored !== null && Number.isFinite(analysed) && analysed < stored;
}

export interface AnalysisStatusInput {
  /** A specification line (an anodizing spec listed in an assembly, no 3D body) is never analysed: its PDF is a document, not a drawing. */
  itemType?: string | null;
  file3dPath?: string | null;
  /** The part's STEP file, when it has one beside its mesh: what its CAM programs are generated from. */
  fileStepPath?: string | null;
  /** The material, for the cutting group its CAM programs are planned with (camFingerprint). */
  materialGrade?: string | null;
  material?: string | null;
  scenarioOverrides?: unknown;
  /** The part's board set (Gerber, drill, Pick Place): measured into feature_graph.summary.pcbGeometry. */
  fileBoardPath?: string | null;
  file2dPath?: string | null;
  featureGraph?: {
    classification?: { family?: string | null; classificationSignals?: { classification_version?: string | null } | null } | null;
    feature_graph_version?: number | null;
    /** The machining feature recognition the analysis was made by (MACHINING_FEATURES_VERSION); none on one made before the stamp. */
    machining_features_version?: string | null;
    /** The model file the analysis was made from (ANALYSED_MODEL_KEY); none on one made before the stamp. */
    analysed_model?: string | null;
    analyzed_at?: string | null;
    summary?: Readonly<Record<string, unknown>> | null;
  } | null;
  drawingIntelligence?: unknown;
  /** The part's volume as stored: with no 3D model and no drawing measurement, one entered by hand is what it is costed from. */
  volume?: number | null;
  familyClassification?: string | null;
  manufacturingFamilyOverride?: string | null;
  /**
   * The CAD family the user's chosen process is extracted as (scenario_overrides.processGroup -> family hint), or null when that process has no
   * extractor of its own. When it differs from the family the stored features came from, those features are the wrong ones for the process.
   */
  chosenFamilyHint?: string | null;
  /** The user's chosen process (scenario_overrides.processGroup): a process priced from a measurement of its own needs that measurement. */
  chosenProcessGroup?: string | null;
}

/**
 * @param casting the item's casting-analysis status, read by the caller; only consulted for a family that has a casting analysis.
 * @param currentVersion the feature-graph version the engine writes now (see currentFeatureGraphVersion).
 * @param castingWorker whether a casting worker will run the analysis (castingWorkerAvailable). Without one it can never finish, so it is
 *   not waited for: the part is costed with the cad-engine's casting measurements (SandCostService's fallback).
 */
export function deriveAnalysisStatus(
  item: AnalysisStatusInput,
  casting: AnalysisKindStatus,
  currentVersion: number,
  castingWorker = true,
  /** The fingerprints the part's generated CAM programs were kept with (camFingerprint); omitted where CAM is not asked about. */
  camPrograms?: readonly (string | null)[],
  /** The saved cost against what it was worked out from (appliedCostStatusOf); omitted where it is not asked about. */
  cost: AnalysisKindStatusOrNotRequired = 'not_required',
): AnalysisStatus {
  if (item.itemType === 'specification') {
    return { cad: 'not_required', drawing: 'not_required', casting: 'not_required', cam: 'not_required', cost: 'not_required', ready: true, missing: [] };
  }
  const family = (item.manufacturingFamilyOverride ?? '').trim()
    || item.featureGraph?.classification?.family
    || item.familyClassification
    || null;

  // A part with no 3D file has nothing to extract features from: it is costed from what was entered, and that is not blocked here.
  const hasModel = !!item.file3dPath;
  let cad: AnalysisKindStatusOrNotRequired = 'not_required';
  if (hasModel) {
    // A featureGraph without a classification (geometry only, or a cache) is not an analysis.
    if (!item.featureGraph?.classification?.family) cad = 'none';
    else cad = (item.featureGraph.feature_graph_version ?? 0) < currentVersion ? 'stale' : 'ready';
    // The analysis is of a model file. A part whose model was replaced still holds the analysis of the file it had: its features, its
    // size and its cost are another model's until it is analysed again (2026-12-16: the right model uploaded over a wrong one kept
    // the wrong one's 375 x 375 x 12 mm box and its features, and was said not to match its own drawing).
    if (cad === 'ready' && analysisOfAnotherModel(item.featureGraph, item.fileStepPath ?? item.file3dPath)) cad = 'stale';
    // A family given by older part-family rules than the engine's (CLASSIFICATION_VERSION) is read again.
    const classifiedBy = item.featureGraph?.classification?.classificationSignals?.classification_version;
    if (cad === 'ready' && classifiedBy && classifiedBy !== CLASSIFICATION_VERSION) cad = 'stale';
    // A machining part's features read by an older recognition than the engine's (MACHINING_FEATURES_VERSION), or before the stamp.
    const graph = item.featureGraph;
    if (cad === 'ready' && graph && isMachiningFamily(graph.classification?.family)
      && graph.machining_features_version !== MACHINING_FEATURES_VERSION) cad = 'stale';
    // The chosen process has its own CAD extractor but the stored features came from another one (Die Casting chosen, machining features stored):
    // they are not this process's features. This rule used to live in the page; the status is the one place that says whether to analyse.
    const analysedFamily = item.featureGraph?.classification?.family;
    // A 2-Model Machining part (hint two_model) is stored as the machining family it was analysed as: that is its own analysis, not another's.
    if (cad === 'ready' && item.chosenFamilyHint && analysedFamily && !familiesAnalysedForHint(item.chosenFamilyHint).includes(analysedFamily)) cad = 'stale';
    // The chosen process is priced from a measurement this analysis predates (a part set to Sheet Metal - Hydroforming, analysed as sheet
    // metal before the hydroform measurement existed): the next run measures it. Without this, Apply took the part as analysed.
    if (cad === 'ready' && predatesProcessMeasurement(item.featureGraph?.summary, item.chosenProcessGroup, analysedFamily)) cad = 'stale';
  }

  // A board set is measured by the CAD engine's board routes into the summary (pcbGeometry). With no 3D model that measurement is the
  // analysis; with one, the analysis is not current until the board is measured too.
  if (item.fileBoardPath) {
    const measured = item.featureGraph?.summary?.pcbGeometry as { extractionVersion?: unknown } | null | undefined;
    const board: AnalysisKindStatus = !measured ? 'none' : measured.extractionVersion === PCB_GEOMETRY_VERSION ? 'ready' : 'stale';
    if (!hasModel) cad = board;
    else if (cad === 'ready' && board !== 'ready') cad = 'stale';
  }

  // A part with only its 2D drawing is measured from the sizes the drawing states (feature_graph.summary.drawingMeasure): that measurement is
  // its analysis. Not measured yet, it is not analysed, unless a volume was entered for it by hand: it is never priced from no size at all.
  if (!hasModel && !item.fileBoardPath && item.file2dPath) {
    const measured = item.featureGraph?.summary?.drawingMeasure as { extractionVersion?: unknown } | null | undefined;
    if (measured) {
      cad = measured.extractionVersion === DRAWING_MEASURE_VERSION ? 'ready' : 'stale';
      const analysedFamily = item.featureGraph?.classification?.family;
      if (cad === 'ready' && item.chosenFamilyHint && analysedFamily && !familiesAnalysedForHint(item.chosenFamilyHint).includes(analysedFamily)) cad = 'stale';
      // Measured with a finished weight that no longer stands (another was entered, or the material it was turned into a volume with changed).
      if (cad === 'ready' && knownWeightChanged(measured as Parameters<typeof knownWeightChanged>[0], item.scenarioOverrides, item.materialGrade)) cad = 'stale';
    } else if (!((item.volume ?? 0) > 0)) {
      cad = 'none';
    }
  }

  const needsCasting = castingWorker && hasModel && !!family && castingProcessOfFamily(family) === 'sand_casting';
  const castingStatus: AnalysisKindStatusOrNotRequired = needsCasting ? casting : 'not_required';

  const drawing: AnalysisKindStatusOrNotRequired = item.file2dPath ? (item.drawingIntelligence ? 'ready' : 'none') : 'not_required';

  // A machined part's CAM programs, once there is a model to plan them from. A part with only a drawing has none: its cutting is
  // timed by the calculators, on what the drawing states (user decision 2026-12-15).
  const analysedFamily = item.featureGraph?.classification?.family ?? family;
  const planFrom = hasModel;
  // And once there is a machine to plan them for: the machine of the part's route where it is made (NcProgramService.machineRecord). A
  // part that has no place yet (it was never costed) has no such machine, so nothing is missing: its programs are planned when it is
  // given its place (Apply does), not asked for run after run with nothing to plan them on. Programs it has are judged as ever.
  const place = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.['location'];
  const planFor = (typeof place === 'string' && place !== '') || (camPrograms?.length ?? 0) > 0;
  const cam: AnalysisKindStatusOrNotRequired = camPrograms === undefined || !planFrom || !planFor || !camRequired(analysedFamily, item.chosenProcessGroup)
    ? 'not_required'
    : camStatusOf(camPrograms, camFingerprint(item));

  const missing: MissingAnalysis[] = [];
  if (cad !== 'ready' && cad !== 'not_required') missing.push('cad_features');
  if (castingStatus !== 'ready' && castingStatus !== 'not_required') missing.push('casting_analysis');
  if (cam !== 'ready' && cam !== 'not_required') missing.push('cam_programs');
  // Last: the saved cost is worked out again from everything above, once it is current.
  if (cost !== 'ready' && cost !== 'not_required') missing.push('applied_cost');

  return { cad, drawing, casting: castingStatus, cam, cost, ready: missing.length === 0, missing };
}

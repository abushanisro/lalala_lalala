import { DRAWING_MEASURE_VERSION } from '../drawing-readings/drawing-measure';
import { camPrecisionOf } from './costing/cam/cam-precision';
import { camThreadsOf } from './costing/cam/cam-threads';
import { castingProcessOfFamily } from './costing/casting/casting-cost-summary';
import { HYDROFORM_EXTRACTION_VERSION } from './costing/hydroforming/hydroforming-part';
import { PCB_GEOMETRY_VERSION } from './costing/pcb/board-graph/pcb-geometry';
import { ROLL_FORM_EXTRACTION_VERSION } from './costing/roll-forming/roll-forming-part';
import { familiesAnalysedForHint } from './costing/shared/core/part-family-process-group';
import { MACHINING_STOCK_EXTRACTION_VERSION } from './costing/stock/stock-envelope';
import { isMachiningFamily, MACHINING_FAMILIES } from '../../domain/part-family';
import { cuttingGroupOf } from './costing/cam/cutting-group';
import { STOCK_MACHINING_PROCESS_GROUP } from './costing/shared/core/part-family-process-group';

// The one place that says whether a BOM item has been analysed well enough to cost. It is derived from what is already stored
// (the feature graph, the drawing, the casting-analysis rows), never kept in a column of its own, so it cannot drift from them.
// Pure: the callers read the data, this decides. "Analysed" is separate from "feasible" (the process fits the part) and from
// "may be applied" (every check for that operation passed): this answers only the first.

/** none: never run. running: queued or in progress. ready: finished and current. stale: finished by an older engine. failed: the last run failed. */
export type AnalysisKindStatus = 'none' | 'running' | 'ready' | 'stale' | 'failed';

/** An analysis the item does not need (no 3D file, no drawing, a family without a casting analysis). */
export type AnalysisKindStatusOrNotRequired = AnalysisKindStatus | 'not_required';

export type MissingAnalysis = 'cad_features' | 'casting_analysis' | 'cam_programs';

/** What is still to finish, for each missing analysis. The analysis starts by itself (AnalysisRunService.start): nobody is told to run it. */
export const MISSING_ANALYSIS_TEXT: Readonly<Record<MissingAnalysis, string>> = {
  cad_features: 'the CAD features must be extracted',
  casting_analysis: 'the casting analysis must finish',
  cam_programs: 'its CAM programs must be generated',
};

/**
 * What an Apply may not go ahead without. CAM programs are not among them: a machined part whose CAM could not be generated is applied
 * with its cutting not costed (a cost gap), never refused (user decisions 2026-12-09: no CAM = not costed; Apply never fails).
 */
export function blocksApply(missing: readonly MissingAnalysis[]): MissingAnalysis[] {
  return missing.filter((m) => m !== 'cam_programs');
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
  /** Every required analysis is finished and current. */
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
}

/** The process groups whose cutting is timed by CAM (a machining family's part with no process chosen is one too). */
const CAM_PROCESS_GROUPS: ReadonlySet<string> = new Set(['Machining', STOCK_MACHINING_PROCESS_GROUP]);

/** Whether the part's cutting is timed by CAM: a machined part (milled, turned or mill-turn) made by machining. */
export function camRequired(family: string | null | undefined, processGroup: string | null | undefined): boolean {
  return isMachiningFamily(family) && (!processGroup || CAM_PROCESS_GROUPS.has(processGroup));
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
 * stands over it, not the whole pocket again), an edge cut from whichever facing setup a tool reaches it from. cam-gen-10: a cutter's
 * reach is its stick-out below where its holder clears the part (not its depth below the setup's face); the bottom setup roughs what the
 * top did not (a band between the two was cut by neither); what the programs leave is measured on a stock model; 3D surfaces and edges
 * are cut from every setup, side and 5-axis tilt that reaches them; spline fillets are edges; angled tapped holes are tapped; rest
 * roughing steps down the end mills (a slot narrower than the finishing cutter was counted as cut); the sides take what the top and
 * bottom leave, then turned horizontal setups what the sides leave.
 */
export const CAM_PLANNING_VERSION = 'cam-gen-10';

/** What a part's CAM programs are generated from. Programs kept with another one are stale: the next run generates them again. */
export function camFingerprint(item: {
  file3dPath?: string | null; fileStepPath?: string | null; file2dPath?: string | null; scenarioOverrides?: unknown;
  materialGrade?: string | null; material?: string | null; drawingIntelligence?: unknown;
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
  // With no model, the drawing's measurement is what the programs are planned from: its version and the volume it came to.
  const measured = model ? null : item.featureGraph?.summary?.['drawingMeasure'] as { extractionVersion?: unknown; volumeMm3?: unknown } | null | undefined;
  return JSON.stringify([
    model, model ? item.featureGraph?.feature_graph_version ?? null : null,
    model ? null : item.file2dPath ?? null, measured?.extractionVersion ?? null, measured?.volumeMm3 ?? null,
    cuttingGroupOf(item.materialGrade, item.material), typeof group === 'string' ? group : null,
    ...(threads?.length ? [threads] : []),
    ...(precision ? [[precision.ra_um ?? null, precision.tightest_mm ?? null, precision.holes.map((h) => `${h.diameter}:${h.span}`)]] : []),
    CAM_PLANNING_VERSION, stockForm, location,                       // none to tap: the fingerprint it always had
  ]);
}

/** The status of a part's CAM programs from the fingerprints its generated programs were kept with (null: kept before fingerprints). */
export function camStatusOf(generated: readonly (string | null)[], fingerprint: string): AnalysisKindStatus {
  if (generated.length === 0) return 'none';
  return generated.every((f) => f === fingerprint) ? 'ready' : 'stale';
}

/** What a run was given to analyse. A failure is remembered against it, so it stops counting once a file, the process or the engine changes. */
export function analysisRunFingerprint(item: {
  file3dPath?: string | null; fileStepPath?: string | null; fileBoardPath?: string | null; file2dPath?: string | null; scenarioOverrides?: unknown;
}): string {
  const group = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.['processGroup'];
  return JSON.stringify([item.file3dPath ?? null, item.fileStepPath ?? null, item.fileBoardPath ?? null, item.file2dPath ?? null,
    typeof group === 'string' ? group : null, currentFeatureGraphVersion()]);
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
 * Machining part is analysed as a machined part, and its stock envelope (machiningStock, stk_v1; stk_v2 chose a bored axis among tied stocks) came with a later engine too. The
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

/** The feature-graph version the CAD engine currently writes. */
export function currentFeatureGraphVersion(): number {
  return parseInt(process.env.FEATURE_GRAPH_VERSION ?? '4', 10);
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
): AnalysisStatus {
  if (item.itemType === 'specification') {
    return { cad: 'not_required', drawing: 'not_required', casting: 'not_required', cam: 'not_required', ready: true, missing: [] };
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
    // A family given by older part-family rules than the engine's (CLASSIFICATION_VERSION) is read again.
    const classifiedBy = item.featureGraph?.classification?.classificationSignals?.classification_version;
    if (cad === 'ready' && classifiedBy && classifiedBy !== CLASSIFICATION_VERSION) cad = 'stale';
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
    } else if (!((item.volume ?? 0) > 0)) {
      cad = 'none';
    }
  }

  const needsCasting = castingWorker && hasModel && !!family && castingProcessOfFamily(family) === 'sand_casting';
  const castingStatus: AnalysisKindStatusOrNotRequired = needsCasting ? casting : 'not_required';

  const drawing: AnalysisKindStatusOrNotRequired = item.file2dPath ? (item.drawingIntelligence ? 'ready' : 'none') : 'not_required';

  // A machined part's CAM programs, once there is something to plan them from (its model or its drawing's measurement).
  const analysedFamily = item.featureGraph?.classification?.family ?? family;
  const planFrom = hasModel || !!item.featureGraph?.summary?.['drawingMeasure'];
  const cam: AnalysisKindStatusOrNotRequired = camPrograms === undefined || !planFrom || !camRequired(analysedFamily, item.chosenProcessGroup)
    ? 'not_required'
    : camStatusOf(camPrograms, camFingerprint(item));

  const missing: MissingAnalysis[] = [];
  if (cad !== 'ready' && cad !== 'not_required') missing.push('cad_features');
  if (castingStatus !== 'ready' && castingStatus !== 'not_required') missing.push('casting_analysis');
  if (cam !== 'ready' && cam !== 'not_required') missing.push('cam_programs');

  return { cad, drawing, casting: castingStatus, cam, ready: missing.length === 0, missing };
}

import { CAM_FEATURE_VERSION } from './costing/cam/cam-time';
import { castingProcessOfFamily } from './costing/casting/casting-cost-summary';
import {
  DRAWING_MEASURE_VERSION,
  knownWeightChanged,
} from '../drawing-readings/drawing-measure';
import {
  COMPOSITES_EXTRACTION_VERSION,
  COMPOSITES_PROCESS_GROUP,
  type CompositeRouterGeometry,
} from './costing/composites/composites-route';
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

export type AnalysisKindStatus = 'none' | 'running' | 'ready' | 'stale' | 'failed';

export type AnalysisKindStatusOrNotRequired = AnalysisKindStatus | 'not_required';

export type MissingAnalysis =
  'cad_features' | 'casting_analysis' | 'cam_programs' | 'applied_cost';

export const MISSING_ANALYSIS_TEXT: Readonly<Record<MissingAnalysis, string>> = {
  cad_features: 'the CAD features must be extracted',
  casting_analysis: 'the casting analysis must finish',
  cam_programs: 'its CAM programs must be generated',
  applied_cost: 'its saved cost must be worked out again from its current analysis',
};

export function blocksApply(missing: readonly MissingAnalysis[]): MissingAnalysis[] {
  return missing.filter((m) => m !== 'cam_programs' && m !== 'applied_cost');
}

export interface AnalysisStatus {
  cad: AnalysisKindStatusOrNotRequired;
  drawing: AnalysisKindStatusOrNotRequired;
  casting: AnalysisKindStatusOrNotRequired;
  cam: AnalysisKindStatusOrNotRequired;
  cost: AnalysisKindStatusOrNotRequired;
  ready: boolean;
  missing: MissingAnalysis[];
}

export interface AnalysisProgress {
  step: string;
  percent: number | null;
  elapsedSeconds: number;
  remainingSeconds: number | null;
}

export interface LiveAnalysisStatus extends AnalysisStatus {
  running: boolean;
  progress: AnalysisProgress | null;
  failure: string | null;
  retryable: boolean;
}

export function camRequired(
  family: string | null | undefined,
  processGroup: string | null | undefined,
): boolean {
  return (
    (isMachiningFamily(family) && isStockMachiningProcess(processGroup)) ||
    (family === 'composite' && processGroup === COMPOSITES_PROCESS_GROUP)
  );
}

export const CAM_PLANNING_VERSION = 'cam-gen-23';

export function plannedFromCadFeatures(item: { scenarioOverrides?: unknown }): boolean {
  return (
    (item.scenarioOverrides as Record<string, unknown> | null | undefined)
      ?.processGroup === COMPOSITES_PROCESS_GROUP
  );
}

export function compositeRouterOf(item: {
  scenarioOverrides?: unknown;
  featureGraph?: { summary?: Readonly<Record<string, unknown>> | null } | null;
}): CompositeRouterGeometry | null {
  if (!plannedFromCadFeatures(item)) return null;
  const laminate = item.featureGraph?.summary?.compositeLaminate as
    { router?: CompositeRouterGeometry | null } | null | undefined;
  return laminate?.router ?? null;
}

function routerSignature(router: CompositeRouterGeometry): string[] {
  return [
    ...router.holes.map(
      (h) => `${h.id}:${h.diameter_mm}:${h.depth_mm}:${h.center_uv.join(',')}`,
    ),
    ...router.cutouts.map(
      (c) => `${c.id}:${c.ring_uv.length}:${c.ring_uv[0]?.join(',') ?? ''}`,
    ),
    ...router.outline.map((r) => `outline:${r.length}:${r[0]?.join(',') ?? ''}`),
    `height:${router.frame.hi - router.frame.lo}`,
  ];
}

export function camFingerprint(item: {
  file3dPath?: string | null;
  fileStepPath?: string | null;
  file2dPath?: string | null;
  scenarioOverrides?: unknown;
  materialGrade?: string | null;
  material?: string | null;
  drawingIntelligence?: unknown;
  heatTreatment?: string | null;
  surfaceFinishRa?: number | null;
  tightestToleranceMm?: number | null;
  featureGraph?: {
    feature_graph_version?: number | null;
    summary?: Readonly<Record<string, unknown>> | null;
  } | null;
}): string {
  const scenario = item.scenarioOverrides as Record<string, unknown> | null | undefined;
  const group = scenario?.['processGroup'];
  const stockForm =
    typeof scenario?.['stockForm'] === 'string' ? scenario['stockForm'] : null;
  const location =
    typeof scenario?.['location'] === 'string' ? scenario['location'] : null;
  const model = item.fileStepPath ?? item.file3dPath ?? null;
  const threads = model
    ? (camThreadsOf(item.drawingIntelligence, item.featureGraph)?.threads.map(
        (t) => `${t.size}:${t.count}:${t.drill_mm ?? ''}:${t.length_mm ?? ''}`,
      ) ?? null)
    : null;
  const precision = model ? camPrecisionOf(item, null) : null;
  const calls = model
    ? camDrawingCalls(item.drawingIntelligence, item.heatTreatment)
    : [];
  const router = compositeRouterOf(item);
  const measured = model
    ? null
    : (item.featureGraph?.summary?.['drawingMeasure'] as
        { extractionVersion?: unknown; volumeMm3?: unknown } | null | undefined);
  return JSON.stringify([
    model,
    model ? (item.featureGraph?.feature_graph_version ?? null) : null,
    model ? null : (item.file2dPath ?? null),
    measured?.extractionVersion ?? null,
    measured?.volumeMm3 ?? null,
    cuttingGroupOf(item.materialGrade, item.material),
    typeof group === 'string' ? group : null,
    materialClassFromName(item.materialGrade ?? item.material ?? null),
    ...(threads?.length ? [threads] : []),
    ...(precision
      ? [
          [
            precision.ra_um ?? null,
            precision.tightest_mm ?? null,
            precision.holes.map((h) => `${h.diameter}:${h.span}`),
          ],
        ]
      : []),
    ...(calls.length ? [calls] : []),
    CAM_PLANNING_VERSION,
    stockForm,
    location,
    ...(plannedFromCadFeatures(item)
      ? [[CAM_FEATURE_VERSION, ...(router ? routerSignature(router) : [])]]
      : []),
  ]);
}

export function camStatusOf(
  generated: readonly (string | null)[],
  fingerprint: string,
): AnalysisKindStatus {
  if (generated.length === 0) return 'none';
  return generated.every((f) => f === fingerprint) ? 'ready' : 'stale';
}

export interface StoredProgramRef {
  id: string;
  generated: boolean;
  fingerprint: string | null;
}

export function costedFromFingerprint(
  item: Pick<AnalysisStatusInput, 'featureGraph' | 'drawingIntelligence'>,
  programIds: readonly string[],
  costingBuild: string,
): string {
  const graph = item.featureGraph as
    | { analyzed_at?: unknown; summary?: Readonly<Record<string, unknown>> | null }
    | null
    | undefined;
  const measured = graph?.summary?.['drawingMeasure'] as
    { extractionVersion?: unknown; volumeMm3?: unknown } | null | undefined;
  const drawing = item.drawingIntelligence as { analyzedAt?: unknown } | null | undefined;
  return JSON.stringify([
    graph?.analyzed_at ?? null,
    measured?.extractionVersion ?? null,
    measured?.volumeMm3 ?? null,
    drawing ? (drawing.analyzedAt ?? true) : null,
    [...programIds].sort(),
    costingBuild,
  ]);
}

export function appliedCostStatusOf(
  scenarioOverrides: unknown,
  costedFrom: string,
): AnalysisKindStatusOrNotRequired {
  const scenario = (scenarioOverrides ?? {}) as Record<string, unknown>;
  const applied = scenario['appliedScenario'] as
    { revision?: unknown; costedFrom?: unknown } | null | undefined;
  const location =
    typeof scenario['location'] === 'string' ? scenario['location'].trim() : '';
  if (!applied || !(Number(applied.revision) > 0) || !location) return 'not_required';
  return applied.costedFrom === costedFrom ? 'ready' : 'stale';
}

export function analysisRunFingerprint(item: {
  file3dPath?: string | null;
  fileStepPath?: string | null;
  fileBoardPath?: string | null;
  file2dPath?: string | null;
  scenarioOverrides?: unknown;
}): string {
  const group = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.[
    'processGroup'
  ];
  return JSON.stringify([
    item.file3dPath ?? null,
    item.fileStepPath ?? null,
    item.fileBoardPath ?? null,
    item.file2dPath ?? null,
    typeof group === 'string' ? group : null,
    currentFeatureGraphVersion(),
    MACHINING_FEATURES_VERSION,
  ]);
}

export function castingStatusOf(rowStatuses: readonly string[]): AnalysisKindStatus {
  if (rowStatuses.some((s) => s === 'succeeded' || s === 'partial')) return 'ready';
  if (rowStatuses.some((s) => s === 'queued' || s === 'running')) return 'running';
  if (rowStatuses.includes('failed')) return 'failed';
  return 'none';
}

const PROCESS_MEASUREMENT: Readonly<
  Record<
    string,
    {
      key: string;
      version: string;
      families: readonly string[];
      fields?: readonly string[];
    }
  >
> = {
  Composites: {
    key: 'compositeLaminate',
    version: COMPOSITES_EXTRACTION_VERSION,
    families: ['composite'],
    fields: ['router'],
  },
  'Sheet Metal - Hydroforming': {
    key: 'hydroformGeometry',
    version: HYDROFORM_EXTRACTION_VERSION,
    families: ['sheet_metal'],
  },
  'Sheet Metal Roll Forming': {
    key: 'rollFormGeometry',
    version: ROLL_FORM_EXTRACTION_VERSION,
    families: ['sheet_metal'],
  },
  'Stock Machining': {
    key: 'machiningStock',
    version: MACHINING_STOCK_EXTRACTION_VERSION,
    families: MACHINING_FAMILIES,
  },
};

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
  if (need.fields?.some((field) => !(field in m))) return true;
  return (m.extractionVersion ?? m.extraction_version ?? m.version) !== need.version;
}

export const CLASSIFICATION_VERSION = 'v7';

export const MACHINING_FEATURES_VERSION = 'mf_v7';

export function currentFeatureGraphVersion(): number {
  return parseInt(process.env.FEATURE_GRAPH_VERSION ?? '4', 10);
}

export const ANALYSED_MODEL_KEY = 'analysed_model';

function storedAt(path: string): number | null {
  const stamp = /^(\d{12,14})_/.exec(path.split('/').pop() ?? '')?.[1];
  return stamp ? Number(stamp) : null;
}

export function analysisOfAnotherModel(
  graph:
    { analysed_model?: string | null; analyzed_at?: string | null } | null | undefined,
  modelPath: string | null | undefined,
): boolean {
  if (!graph || !modelPath) return false;
  if (typeof graph.analysed_model === 'string' && graph.analysed_model !== '')
    return graph.analysed_model !== modelPath;
  const stored = storedAt(modelPath),
    analysed =
      typeof graph.analyzed_at === 'string' ? Date.parse(graph.analyzed_at) : Number.NaN;
  return stored !== null && Number.isFinite(analysed) && analysed < stored;
}

export interface AnalysisStatusInput {
  itemType?: string | null;
  file3dPath?: string | null;
  fileStepPath?: string | null;
  materialGrade?: string | null;
  material?: string | null;
  scenarioOverrides?: unknown;
  fileBoardPath?: string | null;
  file2dPath?: string | null;
  featureGraph?: {
    classification?: {
      family?: string | null;
      classificationSignals?: { classification_version?: string | null } | null;
    } | null;
    feature_graph_version?: number | null;
    machining_features_version?: string | null;
    analysed_model?: string | null;
    analyzed_at?: string | null;
    summary?: Readonly<Record<string, unknown>> | null;
  } | null;
  drawingIntelligence?: unknown;
  volume?: number | null;
  familyClassification?: string | null;
  manufacturingFamilyOverride?: string | null;
  chosenFamilyHint?: string | null;
  chosenProcessGroup?: string | null;
}

export function deriveAnalysisStatus(
  item: AnalysisStatusInput,
  casting: AnalysisKindStatus,
  currentVersion: number,
  castingWorker = true,
  camPrograms?: readonly (string | null)[],
  cost: AnalysisKindStatusOrNotRequired = 'not_required',
): AnalysisStatus {
  if (item.itemType === 'specification') {
    return {
      cad: 'not_required',
      drawing: 'not_required',
      casting: 'not_required',
      cam: 'not_required',
      cost: 'not_required',
      ready: true,
      missing: [],
    };
  }
  const family =
    (item.manufacturingFamilyOverride ?? '').trim() ||
    item.featureGraph?.classification?.family ||
    item.familyClassification ||
    null;

  const hasModel = !!item.file3dPath;
  let cad: AnalysisKindStatusOrNotRequired = 'not_required';
  if (hasModel) {
    if (!item.featureGraph?.classification?.family) cad = 'none';
    else
      cad =
        (item.featureGraph.feature_graph_version ?? 0) < currentVersion
          ? 'stale'
          : 'ready';
    if (
      cad === 'ready' &&
      analysisOfAnotherModel(item.featureGraph, item.fileStepPath ?? item.file3dPath)
    )
      cad = 'stale';
    const classifiedBy =
      item.featureGraph?.classification?.classificationSignals?.classification_version;
    if (cad === 'ready' && classifiedBy && classifiedBy !== CLASSIFICATION_VERSION)
      cad = 'stale';
    const graph = item.featureGraph;
    if (
      cad === 'ready' &&
      graph &&
      isMachiningFamily(graph.classification?.family) &&
      graph.machining_features_version !== MACHINING_FEATURES_VERSION
    )
      cad = 'stale';
    const analysedFamily = item.featureGraph?.classification?.family;
    if (
      cad === 'ready' &&
      item.chosenFamilyHint &&
      analysedFamily &&
      !familiesAnalysedForHint(item.chosenFamilyHint).includes(analysedFamily)
    )
      cad = 'stale';
    if (
      cad === 'ready' &&
      predatesProcessMeasurement(
        item.featureGraph?.summary,
        item.chosenProcessGroup,
        analysedFamily,
      )
    )
      cad = 'stale';
  }

  if (item.fileBoardPath) {
    const measured = item.featureGraph?.summary?.pcbGeometry as
      { extractionVersion?: unknown } | null | undefined;
    const board: AnalysisKindStatus = !measured
      ? 'none'
      : measured.extractionVersion === PCB_GEOMETRY_VERSION
        ? 'ready'
        : 'stale';
    if (!hasModel) cad = board;
    else if (cad === 'ready' && board !== 'ready') cad = 'stale';
  }

  if (!hasModel && !item.fileBoardPath && item.file2dPath) {
    const measured = item.featureGraph?.summary?.drawingMeasure as
      { extractionVersion?: unknown } | null | undefined;
    if (measured) {
      cad = measured.extractionVersion === DRAWING_MEASURE_VERSION ? 'ready' : 'stale';
      const analysedFamily = item.featureGraph?.classification?.family;
      if (
        cad === 'ready' &&
        item.chosenFamilyHint &&
        analysedFamily &&
        !familiesAnalysedForHint(item.chosenFamilyHint).includes(analysedFamily)
      )
        cad = 'stale';
      if (
        cad === 'ready' &&
        knownWeightChanged(
          measured as Parameters<typeof knownWeightChanged>[0],
          item.scenarioOverrides,
          item.materialGrade,
        )
      )
        cad = 'stale';
    } else if (!((item.volume ?? 0) > 0)) {
      cad = 'none';
    }
  }

  const needsCasting =
    castingWorker &&
    hasModel &&
    !!family &&
    castingProcessOfFamily(family) === 'sand_casting';
  const castingStatus: AnalysisKindStatusOrNotRequired = needsCasting
    ? casting
    : 'not_required';

  const drawing: AnalysisKindStatusOrNotRequired = item.file2dPath
    ? item.drawingIntelligence
      ? 'ready'
      : 'none'
    : 'not_required';

  const analysedFamily = item.featureGraph?.classification?.family ?? family;
  const planFrom = hasModel;
  const place = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.[
    'location'
  ];
  const planFor =
    (typeof place === 'string' && place !== '') || (camPrograms?.length ?? 0) > 0;
  const cam: AnalysisKindStatusOrNotRequired =
    camPrograms === undefined ||
    !planFrom ||
    !planFor ||
    !camRequired(analysedFamily, item.chosenProcessGroup)
      ? 'not_required'
      : camStatusOf(camPrograms, camFingerprint(item));

  const missing: MissingAnalysis[] = [];
  if (cad !== 'ready' && cad !== 'not_required') missing.push('cad_features');
  if (castingStatus !== 'ready' && castingStatus !== 'not_required')
    missing.push('casting_analysis');
  if (cam !== 'ready' && cam !== 'not_required') missing.push('cam_programs');
  if (cost !== 'ready' && cost !== 'not_required') missing.push('applied_cost');

  return {
    cad,
    drawing,
    casting: castingStatus,
    cam,
    cost,
    ready: missing.length === 0,
    missing,
  };
}

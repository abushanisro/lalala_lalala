import { type DraftSummary, undercutCountFromDraftSummary } from './draft-signals';
import type { InjectionMoldingCostInput } from './process/cost-injection-molding-engine';
import { sideActionSignals } from './side-action-signals';
import { ribSignals } from './process/rib-inserts';
import { resolveMoldingSecondaryChecks } from '../shared/physics/scenario-overrides';
import type { PlasticFeatureGraph } from './operation/plastic-catalog-operations.service';

export function partBboxLongestFirst(item: {
  maxLength?: number | null;
  maxWidth?: number | null;
  maxHeight?: number | null;
}): [number, number, number] {
  const [a = 0, b = 0, c = 0] = [
    item.maxLength ?? 0,
    item.maxWidth ?? 0,
    item.maxHeight ?? 0,
  ].sort((x, y) => y - x);
  return [a, b, c];
}

export type MoldingSummary = DraftSummary & {
  wallThicknessNominalMm?: number | null;
  wallThicknessMinMm?: number | null;
  wallThicknessMaxMm?: number | null;
  ribCount?: number | null;
  ribCountProxy?: number | null;
  blindFeatureCount?: number | null;
  insertCandidateCount?: number | null;
  partingComplexity?: number | null;
  plasticFeatureGraph?: PlasticFeatureGraph | null;
};

const positive = (n: number | null | undefined): number | null =>
  n != null && n > 0 ? n : null;

function partingLineLengthMm(
  graph: MoldingSummary['plasticFeatureGraph'],
): number | null {
  const line = graph?.items.find((f) => f.feature_type === 'PartingLine');
  return positive(Number(line?.attributes?.length_mm));
}

function partingLineFeatureId(
  graph: MoldingSummary['plasticFeatureGraph'],
): string | null {
  const line = graph?.items.find((f) => f.feature_type === 'PartingLine');
  return line &&
    typeof line.id === 'string' &&
    line.id &&
    positive(Number(line.attributes?.length_mm)) != null
    ? line.id
    : null;
}

export function moldingSignals(
  summary: MoldingSummary,
  bbox: readonly [number, number, number],
): NonNullable<InjectionMoldingCostInput['signals']> {
  const sideActions = sideActionSignals(summary.plasticFeatureGraph);
  return {
    projectedAreaMm2: bbox[0] * bbox[1] > 0 ? bbox[0] * bbox[1] : null,
    wallThicknessMinMm: positive(summary.wallThicknessMinMm),
    wallThicknessMaxMm: positive(summary.wallThicknessMaxMm),
    ribCount: positive(summary.ribCount) ?? positive(summary.ribCountProxy),
    bossCount: positive(summary.blindFeatureCount),
    undercutCount:
      sideActions?.undercutFeatures ?? undercutCountFromDraftSummary(summary),
    slideBundleCount: sideActions?.slideBundles ?? null,
    slideOrLifterBundleCount: sideActions?.slideOrLifterBundles ?? null,
    sideActionBlocks: sideActions?.blocks ?? null,
    maxSlideStrokeMm: sideActions?.maxSlideStrokeMm ?? null,
    maxSlideStrokeBundleId: sideActions?.maxSlideStrokeBundleId ?? null,
    sideActionBundleIds: sideActions?.blockBundleIds ?? null,
    ribs: ribSignals(summary.plasticFeatureGraph),
    partingComplexity: summary.partingComplexity ?? null,
    partingLineLengthMm: partingLineLengthMm(summary.plasticFeatureGraph),
    partingLineFeatureId: partingLineFeatureId(summary.plasticFeatureGraph),
    insertCount: positive(summary.insertCandidateCount),
  };
}

export type MoldingCommonInput = Omit<
  InjectionMoldingCostInput,
  | 'mhrRate'
  | 'machineClampTonnes'
  | 'machineShotCapacityG'
  | 'pressTiming'
  | 'goodPartYield'
>;

export interface MoldingCommonFacts {
  item: {
    volume?: number | null;
    surfaceArea?: number | null;
    maxLength?: number | null;
    maxWidth?: number | null;
    maxHeight?: number | null;
    scenarioOverrides?: Record<string, unknown> | null;
  };
  summary: MoldingSummary;
  grade: string | null;
  family: string;
  material: Pick<
    InjectionMoldingCostInput,
    | 'materialCostPerKg'
    | 'materialDensityKgM3'
    | 'materialSource'
    | 'materialType'
    | 'materialStockForm'
    | 'materialMatlState'
    | 'materialClamp'
    | 'realResinInputs'
    | 'materialRecord'
  >;
  plasticReference: Pick<
    InjectionMoldingCostInput,
    'plasticReference' | 'plasticReferenceMissing'
  >;
  location: string;
  currencySymbol: string;
  usdToLocal: number;
  batchSize: number;
  deburrRate: InjectionMoldingCostInput['deburrRate'];
  inspectionRate: InjectionMoldingCostInput['inspectionRate'];
  annualVolume: number | null;
  productionLifeYears: number;
  cavityCountOverride: number | null;
  calculators: InjectionMoldingCostInput['calculators'];
  calculatorOverrides?: InjectionMoldingCostInput['calculatorOverrides'];
  cadFaceCount?: number | null;
  electricity?: { usdPerKwh: number; source: string } | null;
}

export function cadFaceCount(featureGraph: unknown): number | null {
  const faces = (
    featureGraph as { face_graph?: { face_attributes?: unknown } } | null | undefined
  )?.face_graph?.face_attributes;
  return Array.isArray(faces) && faces.length > 0 ? faces.length : null;
}

export function buildMoldingCommonInput(f: MoldingCommonFacts): MoldingCommonInput {
  const bbox = partBboxLongestFirst(f.item);
  return {
    ...f.plasticReference,
    ...f.material,
    currencySymbol: f.currencySymbol,
    usdToLocal: f.usdToLocal,
    location: f.location,
    volume: f.item.volume ?? 0,
    surfaceArea: f.item.surfaceArea ?? 0,
    wallThicknessNominalMm: f.summary.wallThicknessNominalMm ?? 0,
    materialGrade: f.grade,
    batchSize: f.batchSize,
    family: f.family,
    deburrRate: f.deburrRate,
    inspectionRate: f.inspectionRate,
    cavityCountOverride: f.cavityCountOverride,
    secondaryChecks: resolveMoldingSecondaryChecks(f.item.scenarioOverrides),
    calculators: f.calculators,
    calculatorOverrides: f.calculatorOverrides ?? null,
    cadFaceCount: f.cadFaceCount ?? null,
    electricity: f.electricity ?? null,
    annualVolume: f.annualVolume ?? undefined,
    productionLifeYears: f.productionLifeYears,
    bboxMaxMm: bbox[0],
    bboxMidMm: bbox[1],
    bboxMinMm: bbox[2],
    signals: moldingSignals(f.summary, bbox),
  };
}

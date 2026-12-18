// formula-registry: F-39
import { buildCalculationSnapshot } from '../calculation-snapshot';
import { PLASTIC_ENGINE_BUILD } from '../engine-build.generated';
import { buildQuoteValidation } from '../quote-validation';
import { COST_ENGINE_CONTRACT_VERSION } from '../../shared/core/persisted-process-cost';
import { RATES_SOURCE_LABEL } from '../../shared/core/default-rates.constants';
import type { MHRRateInput } from '../../shared/core/cost-engine';
import { computeSustainability } from '../../shared/core/cost-engine';
import type {
  CalculationTraceStep,
  CostSummaryDto,
  ProcessLineCost,
  CavityOption,
  InjectionMoldingBreakdown,
  SourceRef,
  ToolingCostDto,
} from '../../../dto/cost-breakdown.dto';
import {
  cavitiesRef,
  insertsRef,
  shotRefs,
  testedPartRef,
  type InsertBasis,
} from '../calculators/plastic-derived-refs';

export interface ShotCycleRefs {
  molding: SourceRef;
  cavities: SourceRef;
}
import type { IMProcessTree, MoldingSubtype } from './process-tree';
import { isSiliconeGrade } from './process-tree';
import type { InjectionMoldingSignals } from './routing-engine';
import { computeMoldToolingCost, toolingGapIds } from './mold-tooling-engine';
import { planRibInserts } from './rib-inserts';
import {
  dryerModels,
  dryingConditionFor,
  equipmentEconomics,
  gateWidthConstant,
  insertPullTestReference,
  steelTreatment,
  weightCheckReference,
} from '../reference/im-reference';
import type { MoldClass, PlasticReference } from '../plastic-reference';
import { toolroomRatesFor } from '../plastic-reference';
import {
  requiredClampForce,
  type ClampForceResult,
  type MaterialClampProperties,
  type RunnerSystem,
} from '../clamp-force';
import { shotGppsGramsPerCavity, shotWeightKgPerPart } from '../shot-size';
import {
  buildInjectionMoldingRoute,
  NO_SECONDARY_CHECKS,
  type MoldingSecondaryChecks,
} from './routing-engine';
import {
  runDeflashingTime,
  runGateTrimmingTime,
  runInjectionCycleTime,
  runInsertPullTest,
  runMaterialDrying,
  runSlideMovementTime,
  runVisualInspectionTime,
  runWeightCheck,
} from '../calculators/plastic-cycle-time';
import { runMoldTooling } from '../calculators/mold-tooling-calculator';
import { selectMoldBase } from './mold-base';
import { moldCavityLookup } from './mold-cavity';
import type { MaterialRecord } from '../calculators/plastic-input-sources';
import {
  type ReferenceCalculators,
  withFieldOverrides,
  type CalculatorFieldOverrides,
} from '../../shared/calculators/reference-calculator';
import {
  type CycleTimeResult,
  type GateType,
  type PressTiming,
  type RealResinInputs,
} from './cycle-time';

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}
function r4(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}
function r6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

import {
  injectionMoldabilityGap,
  type MoldabilityGap,
} from '../../../../raw-materials/material-moldability';
export { IM_RUNNER_SCRAP_PCT } from '../shot-size';

const MOLDING_RESIN_PRICE_ALERT_USD_PER_KG = 50;

const UNCOSTED_OPERATION_LABELS: Record<string, string> = {
  mold_setup: 'Mold Setup (mounting + trial shots)',
  material_drying: 'Material Drying',
  gate_trimming: 'Gate Trimming',
  deflashing: 'Deflashing',
  side_action: 'Side Action (Slide/Lifter)',
  core_unscrewing: 'Core Unscrewing',
  insert_loading: 'Insert Loading (In-Mold)',
  insert_inspection: 'Insert Pull Test',
  insert_installation: 'Insert Installation',
  lsr_compound_dosing: 'LSR Compound Dosing',
  secondary_cure_oven: 'Secondary Cure Oven',
  ultrasonic_welding: 'Ultrasonic Welding',
  visual_inspection: 'Visual Inspection',
  dimensional_inspection: 'Dimensional Inspection (First Article)',
  weight_check: 'Weight Check',
};

const UNREAD_REFERENCE_DATA: Partial<
  Record<keyof typeof UNCOSTED_OPERATION_LABELS, string>
> = {
  side_action:
    'the slide speed (slideCycleRate), which the cost model reads once the CAD side-action bundles are recognised',
  core_unscrewing: 'the unscrewing mechanism cost (costPerUnscrewingMechanism)',
  insert_loading:
    'the in-mold insert loading time and insert cost (cmInsertManualLoadingTime, defaultInsertCost)',
  insert_installation: 'the insert install rate (insertInstallRate)',
};
const UNREAD_BY_LABEL = new Map(
  Object.entries(UNREAD_REFERENCE_DATA).map(([key, data]) => [
    UNCOSTED_OPERATION_LABELS[key],
    data,
  ]),
);

function uncostedWhy(label: string): string {
  const unread = UNREAD_BY_LABEL.get(label);
  return unread
    ? `the reference has ${unread}, not yet read by the model`
    : 'no sourced time/rate data exists';
}

function uncostedOpWarning(label: string, detail?: string): string {
  return `${label} required${detail ? ` (${detail})` : ''}: not costed, ${uncostedWhy(label)}.`;
}

const SELF_DEGATE_TYPES: ReadonlySet<GateType> = new Set(['hot_tip', 'sub']);

export type { MoldClass } from '../plastic-reference';

export function recommendMoldClass(
  lifetimeShots: number,
  spiClasses: PlasticReference['spiClasses'],
  partingComplexity: number | null,
  undercutCount: number | null,
): PlasticReference['spiClasses'][number] {
  const needsBump = (partingComplexity ?? 0) > 0.6 || (undercutCount ?? 0) > 2;
  let idx = spiClasses.findIndex((c) => c.cycleRating >= lifetimeShots);
  if (idx < 0) idx = spiClasses.length - 1;
  if (needsBump) idx = Math.min(spiClasses.length - 1, idx + 1);
  return spiClasses[idx]!;
}

function computeCostConfidence(
  signals: Partial<InjectionMoldingSignals>,
  hasSelectedMachine: boolean,
  cavityConstrainedBy: InjectionMoldingBreakdown['cavityConstrainedBy'],
): number {
  let confidence = 1.0;
  if (signals.undercutCount == null) confidence -= 0.15;
  if (signals.gateType == null) confidence -= 0.1;
  if ((signals.wallThicknessNominalMm ?? 0) <= 0) confidence -= 0.2;
  if (!hasSelectedMachine) confidence -= 0.15;
  if (signals.partingComplexity == null) confidence -= 0.1;
  if (cavityConstrainedBy === 'shot_capacity') confidence -= 0.05;
  return Math.max(0.2, Math.round(confidence * 100) / 100);
}

export interface InjectionMoldingCostInput {
  volume: number;
  surfaceArea: number;
  wallThicknessNominalMm: number;
  materialGrade: string | null;
  materialCostPerKg: number;
  materialDensityKgM3: number;
  materialSource: 'db' | 'default';
  batchSize: number;
  family: string;
  mhrRate: MHRRateInput;
  deburrRate: MHRRateInput;
  electricity?: { usdPerKwh: number; source: string; ref?: SourceRef } | null;
  inspectionRate: MHRRateInput;
  signals?: Partial<InjectionMoldingSignals>;
  bboxMaxMm?: number;
  bboxMidMm?: number;
  bboxMinMm?: number;
  cadFaceCount?: number | null;
  cavityCountOverride?: number | null;
  secondaryChecks?: MoldingSecondaryChecks | null;
  pressTiming?: PressTiming | null;
  calculators?: ReferenceCalculators | null;
  multiShotMold?: {
    surfaceAreaMm2: number;
    designHoursFactor: number;
    tryouts: number;
  } | null;
  shotCycle?:
    | ((
        moldingCycleSec: number,
        cavities: number,
        refs?: ShotCycleRefs,
      ) => { sec: number; trace: CalculationTraceStep[] } | null)
    | null;
  inserts?: readonly InsertBasis[] | null;
  calculatorOverrides?: CalculatorFieldOverrides | null;
  goodPartYield?: number | null;
  machineClampTonnes?: number | null;
  machineShotCapacityG?: number | null;
  materialClamp?: MaterialClampProperties;
  annualVolume?: number;
  productionLifeYears?: number;
  moldingSubtype?: MoldingSubtype;
  currencySymbol?: string;
  usdToLocal?: number;
  realResinInputs?: RealResinInputs | null;
  materialRecord?: MaterialRecord | null;
  plasticReference?: PlasticReference | null;
  plasticReferenceMissing?: string[];
  location?: string;
  materialType?: string | null;
  materialStockForm?: string | null;
  materialMatlState?: string | null;
}

function materialNotMoldable(input: InjectionMoldingCostInput): MoldabilityGap | null {
  if (resolveSubtype(input) === 'lsr') return null;
  const gap = injectionMoldabilityGap({
    grade: input.materialGrade,
    stockForm: input.materialStockForm ?? null,
    matlState: input.materialMatlState ?? null,
    injectionPressureMaxMpa: input.materialClamp?.injectionPressureMaxMpa ?? null,
    flowLengthRatio: input.materialClamp?.flowLengthRatio ?? null,
    meltingTempC: input.realResinInputs?.meltingTempC ?? null,
    moldTempC: input.realResinInputs?.moldTempC ?? null,
    densityOfMeltKgM3: input.realResinInputs?.densityOfMeltKgM3 ?? null,
    cureTimeMin: null,
    materialType: input.materialType ?? null,
  });
  if (!gap) return null;
  const unsizable =
    gap.missing.includes('injection pressure') ||
    gap.missing.includes('flow length ratio');
  return gap.kind !== 'no_injection_data' || unsizable ? gap : null;
}

function resolveSubtype(input: InjectionMoldingCostInput): MoldingSubtype {
  if (isSiliconeGrade(input.materialGrade)) return 'lsr';
  if (input.moldingSubtype) return input.moldingSubtype;
  if ((input.signals?.insertCount ?? 0) > 0 && !input.moldingSubtype) return 'insert';
  if ((input.signals as any)?.unscrewingCoreCount > 0) return 'unscrewing';
  return 'standard';
}

function grouped(
  step: string,
  trace: readonly CalculationTraceStep[],
): CalculationTraceStep[] {
  return trace.map((t) => ({
    ...t,
    fieldName: `${step} · ${t.fieldName}`,
    displayLabel: `${step} · ${t.displayLabel}`,
    group: step,
    groupField: t.fieldName,
  }));
}

function noOwnSetup(line: ProcessLineCost): ProcessLineCost {
  line.setupTimeMin = 0;
  line.setupTimeSource = 'none';
  return line;
}

function makeLine(
  process: string,
  setupMin: number | null,
  batchSize: number,
  cycleTimeMin: number,
  rate: MHRRateInput,
): ProcessLineCost {
  const operators = rate.operators ?? 1;
  const labourPerHr = (rate.labourRate ?? 0) * operators;
  const runPerPart = (hourly: number) => (cycleTimeMin / 60) * hourly;
  const setupCost =
    (((setupMin ?? 0) / 60) * (rate.rate + labourPerHr)) / Math.max(batchSize, 1);
  const totalCost = setupCost + runPerPart(rate.rate + labourPerHr);
  return {
    process,
    setupCost: r6(setupCost),
    runCost: r6(totalCost - setupCost),
    totalCost: r6(totalCost),
    machineCostPerPart: r6(runPerPart(rate.rate)),
    laborCostPerPart: r6(runPerPart(labourPerHr)),
    cycleTimeMin: r6(cycleTimeMin),
    hourlyRate: rate.rate,
    labourRate: rate.labourRate ?? null,
    operators,
    rateSource: rate.source,
    machineClass: rate.machineClass,
    machineName: rate.machineName,
    commodityCode: rate.commodityCode,
  };
}

type EngineResult = CostSummaryDto & { processTree: IMProcessTree };
type CavitySizing = {
  count: number;
  constrainedBy: InjectionMoldingBreakdown['cavityConstrainedBy'];
  unverifiedReason: string | null;
  materialGap?: MoldabilityGap;
};

function pressSizingBasis(input: InjectionMoldingCostInput) {
  const plasticRef = input.plasticReference ?? null;
  const isLsr = resolveSubtype(input) === 'lsr';
  const projectedAreaMm2 =
    (input.signals?.projectedAreaMm2 ?? 0) > 0
      ? (input.signals!.projectedAreaMm2 as number)
      : (input.bboxMaxMm ?? 0) > 0 && (input.bboxMidMm ?? 0) > 0
        ? input.bboxMaxMm! * input.bboxMidMm!
        : null;
  const callerGate = (input.signals?.gateType ?? null) as GateType | null;
  const gate: GateType | null = isLsr
    ? 'sub'
    : (callerGate ??
      (plasticRef
        ? plasticRef.cycleModel.defaultRunner === 'hot'
          ? 'hot_tip'
          : 'edge'
        : null));
  const runner: RunnerSystem =
    gate != null && SELF_DEGATE_TYPES.has(gate) ? 'hot' : 'cold';
  const clampPerCavity: ClampForceResult = !plasticRef
    ? {
        derivable: false,
        reason: `Clamp force not derivable: Plastic reference data missing (${(input.plasticReferenceMissing ?? ['not loaded']).join('; ')}).`,
      }
    : requiredClampForce({
        model: plasticRef.clampModel,
        material: input.materialClamp ?? {
          injectionPressureMaxMpa: null,
          flowLengthRatio: null,
          referenceMaterial: null,
        },
        materialLabel: input.materialGrade ?? 'this material',
        projectedAreaMm2: projectedAreaMm2 ?? 0,
        cavityCount: 1,
        runner,
      });
  const netWeightKg = (Math.max(input.volume, 0) / 1e9) * input.materialDensityKgM3;
  const shotWeightKg = shotWeightKgPerPart(netWeightKg, runner);
  const meltDensity = input.realResinInputs?.densityOfMeltKgM3 ?? null;
  const shotGppsGPerCavity = shotGppsGramsPerCavity({
    shotWeightKg,
    meltDensityKgM3: meltDensity,
    reference: plasticRef,
  });
  return {
    plasticRef,
    isLsr,
    projectedAreaMm2,
    callerGate,
    gate,
    runner,
    clampPerCavity,
    netWeightKg,
    shotWeightKg,
    meltDensity,
    shotGppsGPerCavity,
  };
}

export function computeInjectionMoldedCostSummary(
  input: InjectionMoldingCostInput,
): EngineResult {
  const materialGap = materialNotMoldable(input);
  if (materialGap) {
    return computeAtCavities(input, {
      count: input.cavityCountOverride ?? input.plasticReference?.defaultNumCavities ?? 1,
      constrainedBy: 'unverified',
      unverifiedReason: materialGap.reason,
      materialGap,
    });
  }
  const b = pressSizingBasis(input);
  const clampT = input.machineClampTonnes ?? null;
  const shotG = input.machineShotCapacityG ?? null;
  const ref = b.plasticRef;
  const requested = input.cavityCountOverride ?? null;
  const n = requested ?? ref?.defaultNumCavities ?? 1;
  const unverified = (reason: string) =>
    computeAtCavities(input, {
      count: n,
      constrainedBy: 'unverified',
      unverifiedReason: reason,
    });

  if (requested != null && ref && !ref.cavityLayouts.includes(requested)) {
    return unverified(
      `${requested} cavities has no reference mold layout (layoutNumCav: ${ref.cavityLayouts.join(', ')}).`,
    );
  }
  if (!b.clampPerCavity.derivable) return unverified(b.clampPerCavity.reason);
  if (clampT == null || shotG == null)
    return unverified(
      'No press selected with a real clamp tonnage and shot capacity: press fit is not checked.',
    );
  if (b.shotGppsGPerCavity == null)
    return unverified(
      'Shot size not derivable: the material has no reference melt density (migration 831).',
    );
  if (n * b.clampPerCavity.requiredTonnes > clampT) {
    return unverified(
      `The selected press (${clampT.toFixed(1)} t) cannot hold ${n} cavit${n === 1 ? 'y' : 'ies'} closed: it needs ${(n * b.clampPerCavity.requiredTonnes).toFixed(1)} t (${b.clampPerCavity.trace}).`,
    );
  }
  if (n * b.shotGppsGPerCavity > shotG) {
    return unverified(
      `The selected press shot size (${shotG} g GPPS) cannot fill ${n} cavit${n === 1 ? 'y' : 'ies'}: it needs ${(n * b.shotGppsGPerCavity).toFixed(1)} g GPPS-equivalent.`,
    );
  }
  return computeAtCavities(input, {
    count: n,
    constrainedBy: requested != null ? 'user' : 'default',
    unverifiedReason: null,
  });
}

export type MoldingPress = Pick<
  InjectionMoldingCostInput,
  | 'mhrRate'
  | 'machineClampTonnes'
  | 'machineShotCapacityG'
  | 'pressTiming'
  | 'goodPartYield'
> & {
  tieBarXMm?: number | null;
  tieBarYMm?: number | null;
};

export interface MoldOnPress {
  result: EngineResult;
  press: number;
}

type CavityBasis = InjectionMoldingBreakdown['cavityConstrainedBy'];

export function costMoldOnPresses(
  part: Omit<InjectionMoldingCostInput, keyof MoldingPress>,
  presses: readonly MoldingPress[],
): MoldOnPress {
  if (presses.length === 0) throw new Error('costMoldOnPresses: no press to mold on');
  const onPress = (p: MoldingPress) => moldingInputOn(part, p);
  const input = onPress(presses[0]!);
  const first = (): MoldOnPress => ({
    result: computeInjectionMoldedCostSummary(input),
    press: 0,
  });
  if (materialNotMoldable(input)) return first();
  const b = pressSizingBasis(input);
  const ref = b.plasticRef;
  if (!ref || !b.clampPerCavity.derivable || b.shotGppsGPerCavity == null) return first();
  const clampPerCavityT = b.clampPerCavity.requiredTonnes;
  const shotPerCavityG = b.shotGppsGPerCavity;
  const requested = input.cavityCountOverride ?? null;
  if (requested != null && !ref.cavityLayouts.includes(requested)) return first();
  const usdToLocal = input.usdToLocal ?? 1;
  const moldPriced =
    (input.annualVolume ?? 0) > 0 && (input.productionLifeYears ?? 0) > 0;
  const plans: Array<{ counts: readonly number[]; basis: CavityBasis }> =
    requested != null
      ? [{ counts: [requested], basis: 'user' }]
      : [
          ...(moldPriced
            ? [
                {
                  counts: [...ref.cavityLayouts].sort((x, y) => x - y),
                  basis: 'lowest_cost' as const,
                },
              ]
            : []),
          { counts: [ref.defaultNumCavities], basis: 'default' },
        ];

  let notOptimised: string | null =
    requested != null
      ? null
      : moldPriced
        ? null
        : 'Not optimised: the mold is priced only with an annual volume and a production life, so the reference default is used.';
  for (const plan of plans) {
    type Candidate = {
      result: EngineResult;
      press: number;
      key: number;
      complete: boolean;
      option: CavityOption;
    };
    const candidates: Candidate[] = [];
    presses.forEach((p, i) => {
      const clampT = p.machineClampTonnes ?? null;
      const shotG = p.machineShotCapacityG ?? null;
      if (clampT == null || shotG == null) return;
      for (const n of plan.counts) {
        if (n * clampPerCavityT > clampT || n * shotPerCavityG > shotG) break;
        if (!moldBaseFitsTieBars(input, ref, n, clampT, p)) break;
        const result = computeAtCavities(onPress(p), {
          count: n,
          constrainedBy: plan.basis,
          unverifiedReason: null,
        });
        const complete = result.processLines.every((l) => !l.physicsGap);
        const moldPerPartUsd = result.tooling?.moldCostPerPartUsd ?? null;
        if (plan.basis === 'lowest_cost' && (moldPerPartUsd == null || !complete)) {
          const gap = result.warnings
            .find((w) => w.startsWith('Tooling not costed: '))
            ?.replace(/^Tooling not costed: /, '')
            .replace(/\.$/, '');
          notOptimised ??=
            moldPerPartUsd == null
              ? `Not optimised: the mold is not priced (${gap ?? 'no mold price'}), so the reference default is used.`
              : null;
          continue;
        }
        const key = result.totalCost + (moldPerPartUsd ?? 0) * usdToLocal;
        candidates.push({
          result,
          press: i,
          key,
          complete,
          option: {
            cavityCount: n,
            machineName: p.mhrRate.machineName ?? null,
            clampMachineT: clampT,
            pieceCostUsd: r6(result.totalCost / usdToLocal),
            moldCostPerPartUsd: moldPerPartUsd,
            costPerPartUsd: r6(key / usdToLocal),
            chosen: false,
          },
        });
      }
    });
    if (candidates.length === 0) continue;
    const best = candidates.reduce((a, c) =>
      (a.complete !== c.complete ? c.complete : c.key < a.key) ? c : a,
    );
    if (plan.basis === 'lowest_cost' && best.result.injectionMolding) {
      const byCount = new Map<number, CavityOption>();
      for (const c of candidates) {
        const was = byCount.get(c.option.cavityCount);
        if (!was || c.option.costPerPartUsd < was.costPerPartUsd)
          byCount.set(c.option.cavityCount, { ...c.option, chosen: c === best });
      }
      best.result.injectionMolding.cavityOptions = [...byCount.values()].sort(
        (x, y) => x.costPerPartUsd - y.costPerPartUsd,
      );
    }
    if (plan.basis === 'default' && notOptimised && best.result.injectionMolding)
      best.result.injectionMolding.cavityNote = notOptimised;
    return { result: best.result, press: best.press };
  }
  return first();
}

export function moldingInputOn(
  part: Omit<InjectionMoldingCostInput, keyof MoldingPress>,
  p: MoldingPress,
  cavities?: number,
): InjectionMoldingCostInput {
  return {
    ...part,
    mhrRate: p.mhrRate,
    machineClampTonnes: p.machineClampTonnes ?? null,
    machineShotCapacityG: p.machineShotCapacityG ?? null,
    pressTiming: p.pressTiming ?? null,
    goodPartYield: p.goodPartYield ?? null,
    ...(cavities != null ? { cavityCountOverride: cavities } : {}),
  };
}

function moldBaseFitsTieBars(
  input: InjectionMoldingCostInput,
  ref: PlasticReference,
  cavities: number,
  clampT: number,
  press: MoldingPress,
): boolean {
  const horizontal = press.tieBarXMm ?? null;
  if (horizontal == null || horizontal <= 0) return true;
  const choice = selectMoldBase({
    partLengthMm: input.bboxMaxMm ?? 0,
    partWidthMm: input.bboxMidMm ?? 0,
    cavities,
    clampKn: clampT * 9.80665,
    ref: ref.moldBase,
  });
  if ('missing' in choice) return true;
  return Math.min(choice.base.widthMm, choice.base.lengthMm) <= horizontal;
}

function computeAtCavities(
  input: InjectionMoldingCostInput,
  sizing: CavitySizing,
): EngineResult {
  const {
    volume,
    wallThicknessNominalMm,
    materialGrade,
    materialCostPerKg,
    materialDensityKgM3,
    materialSource,
    batchSize,
    family,
    mhrRate,
  } = input;
  const b = pressSizingBasis(input);
  const {
    plasticRef,
    isLsr,
    projectedAreaMm2,
    callerGate,
    gate,
    clampPerCavity,
    netWeightKg,
    shotWeightKg,
    shotGppsGPerCavity,
  } = b;
  const cavityCount = sizing.count;
  const cavityConstrainedBy = sizing.constrainedBy;
  const cavityRef = cavitiesRef({
    count: cavityCount,
    basis: cavityConstrainedBy,
    override: input.cavityCountOverride ?? null,
    defaultCount: plasticRef?.defaultNumCavities ?? null,
    layouts: plasticRef?.cavityLayouts ?? [],
    annualVolume: input.annualVolume ?? null,
    productionLifeYears: input.productionLifeYears ?? null,
  });
  const shotSource = shotRefs({
    volumeMm3: volume,
    densityKgM3: materialDensityKgM3,
    material: input.materialRecord ?? null,
    densityFromRecord: materialSource === 'db',
    runner: b.runner,
    shotWeightKg,
    cavities: cavityCount,
    cavitiesRef: cavityRef,
    meltDensityKgM3: b.meltDensity,
  });

  const warnings: string[] = [];
  const uncosted: string[] = [];
  const uncostedReasons: Record<string, string> = {};
  const notCosted = (
    operation: string,
    why: string,
    warning = `${operation} not costed: ${why}.`,
  ) => {
    if (!uncosted.includes(operation)) uncosted.push(operation);
    uncostedReasons[operation] = why;
    warnings.push(warning);
  };
  const processLines: ProcessLineCost[] = [];
  const moldingSubtype = resolveSubtype(input);

  if (!materialGrade) warnings.push('Material grade not set');
  if (volume <= 0)
    warnings.push(
      'Part volume is zero — shot weight and material cost may be inaccurate',
    );
  if (isLsr) {
    warnings.push(
      'LSR (thermoset) — Arrhenius cure model used; Menges cooling does NOT apply. Mold temperature 180°C (heated).',
    );
  }
  const usdToLocal = input.usdToLocal ?? 1;
  const materialUsdPerKg = materialCostPerKg / usdToLocal;
  if (materialUsdPerKg > MOLDING_RESIN_PRICE_ALERT_USD_PER_KG) {
    const local =
      usdToLocal === 1
        ? ''
        : ` (${input.currencySymbol ?? ''}${materialCostPerKg.toFixed(2)}/kg in the quote currency)`;
    warnings.push(
      `MATERIAL COST ALERT: ${materialGrade ?? 'Unknown'} resolved to $${materialUsdPerKg.toFixed(2)}/kg${local}, above the ` +
        `$${MOLDING_RESIN_PRICE_ALERT_USD_PER_KG}/kg this check expects of a molding resin (most are under $40/kg). ` +
        `Verify the material grade; the cost breakdown below is unreliable until it is confirmed.`,
    );
  }
  if (sizing.unverifiedReason) warnings.push(sizing.unverifiedReason);
  if (gate != null && callerGate == null && !isLsr) {
    warnings.push(
      `Gate: ${gate} (reference defaultRunnerSystem ${plasticRef!.cycleModel.defaultRunner} runner; no gate signal on the part)`,
    );
  }

  const cycle: CycleTimeResult = plasticRef
    ? runInjectionCycleTime(
        {
          wallMm: wallThicknessNominalMm > 0 ? wallThicknessNominalMm : null,
          isLsr,
          real: input.realResinInputs,
          model: plasticRef.cycleModel,
          press: input.pressTiming ?? null,
          shotMeltVolumeMm3:
            b.meltDensity && b.meltDensity > 0
              ? ((shotWeightKg * cavityCount) / b.meltDensity) * 1e9
              : null,
          shotMeltVolumeRef: shotSource?.shotMeltVolume ?? null,
          cavityCount,
          gatesPerCavity: plasticRef.defaultGatesPerCavity,
          material: input.materialRecord ?? null,
        },
        withFieldOverrides(input.calculators, input.calculatorOverrides) ?? null,
        mhrRate.machineClass === 'structural_foam_molding'
          ? 'structural_foam'
          : 'injection',
      )
    : {
        derivable: false,
        missing: [
          `Plastic reference data (${(input.plasticReferenceMissing ?? ['not loaded']).join('; ')})`,
        ],
      };
  const cycleGapReason = cycle.derivable
    ? null
    : cycle.calculatorProblem
      ? `Cycle time not derivable: ${cycle.calculatorProblem}.`
      : `Cycle time not derivable: missing ${cycle.missing.join('; ')}.`;
  if (cycleGapReason) warnings.push(cycleGapReason);

  const signals: InjectionMoldingSignals = {
    materialGrade,
    projectedAreaMm2: input.signals?.projectedAreaMm2 ?? null,
    partVolumeMm3: volume > 0 ? volume : null,
    partMassKg: netWeightKg > 0 ? netWeightKg : null,
    wallThicknessNominalMm: wallThicknessNominalMm > 0 ? wallThicknessNominalMm : null,
    wallThicknessMinMm: input.signals?.wallThicknessMinMm ?? null,
    wallThicknessMaxMm: input.signals?.wallThicknessMaxMm ?? null,
    ribCount: input.signals?.ribCount ?? null,
    bossCount: input.signals?.bossCount ?? null,
    undercutCount: input.signals?.undercutCount ?? null,
    slideBundleCount: input.signals?.slideBundleCount ?? null,
    slideOrLifterBundleCount: input.signals?.slideOrLifterBundleCount ?? null,
    sideActionBlocks: input.signals?.sideActionBlocks ?? null,
    maxSlideStrokeMm: input.signals?.maxSlideStrokeMm ?? null,
    maxSlideStrokeBundleId: input.signals?.maxSlideStrokeBundleId ?? null,
    sideActionBundleIds: input.signals?.sideActionBundleIds ?? null,
    ribs: input.signals?.ribs ?? null,
    insertCount: input.signals?.insertCount ?? null,
    textFeatureCount: input.signals?.textFeatureCount ?? null,
    assemblyFeatureCount: input.signals?.assemblyFeatureCount ?? null,
    gateType: gate,
    partingComplexity: input.signals?.partingComplexity ?? null,
    partingLineLengthMm: input.signals?.partingLineLengthMm ?? null,
    unscrewingCoreCount: (input.signals as any)?.unscrewingCoreCount ?? null,
    overmoldSubstrate: (input.signals as any)?.overmoldSubstrate ?? null,
  };
  const processTree = buildInjectionMoldingRoute(
    signals,
    moldingSubtype,
    input.secondaryChecks ?? NO_SECONDARY_CHECKS,
  );
  warnings.push(...processTree.routingWarnings);
  const routed = new Set<string>(processTree.operations.map((o) => o.id));

  const yieldFrac =
    input.goodPartYield != null && input.goodPartYield > 0 && input.goodPartYield <= 1
      ? input.goodPartYield
      : null;
  const yieldGapReason =
    input.machineClampTonnes != null && yieldFrac == null
      ? 'The selected press has no good-part yield on its HR Rates record (good_part_yield): cost per good part is not derivable.'
      : null;
  if (yieldGapReason) warnings.push(yieldGapReason);
  const perGood = yieldFrac ?? 1;

  const materialCost = r6((shotWeightKg * materialCostPerKg) / perGood);

  let setupMin = 0;
  let moldingMin = 0;
  const secondaryMin = 0;
  const inspectionMin = 0;

  if (routed.has('lsr_compound_dosing')) {
    notCosted(
      UNCOSTED_OPERATION_LABELS.lsr_compound_dosing,
      uncostedWhy(UNCOSTED_OPERATION_LABELS.lsr_compound_dosing),
      uncostedOpWarning(
        UNCOSTED_OPERATION_LABELS.lsr_compound_dosing,
        'LSR two-component A+B metering',
      ),
    );
  }
  const pressSetupMin =
    mhrRate.setupTimeHr != null && mhrRate.setupTimeHr >= 0
      ? mhrRate.setupTimeHr * 60
      : null;
  if (routed.has('mold_setup') && pressSetupMin === null) {
    notCosted(
      UNCOSTED_OPERATION_LABELS.mold_setup,
      uncostedWhy(UNCOSTED_OPERATION_LABELS.mold_setup),
      uncostedOpWarning(UNCOSTED_OPERATION_LABELS.mold_setup),
    );
  }

  let slideMove: { perPartSec: number; trace: CalculationTraceStep[] } | null = null;
  if (routed.has('side_action')) {
    if ((signals.slideBundleCount ?? 0) > 0) {
      const move = runSlideMovementTime(
        {
          slideStrokeMm: signals.maxSlideStrokeMm ?? null,
          slideStrokeBundleId: signals.maxSlideStrokeBundleId ?? null,
          rateMmPerS: plasticRef?.featureRules.slideCycleRateMmPerS ?? null,
          cavities: cavityCount,
          cavitiesRef: cavityRef,
        },
        withFieldOverrides(input.calculators, input.calculatorOverrides) ?? null,
      );
      if (move.derivable)
        slideMove = {
          perPartSec: move.cycleSec,
          trace: grouped('Slide Movement', move.trace),
        };
      else
        notCosted(
          UNCOSTED_OPERATION_LABELS.side_action,
          `missing ${move.missing.join('; ')}`,
        );
    } else if (
      signals.slideBundleCount === 0 &&
      (signals.slideOrLifterBundleCount ?? 0) > 0
    ) {
      warnings.push(
        `${UNCOSTED_OPERATION_LABELS.side_action}: the ${signals.slideOrLifterBundleCount} side-action bundle(s) are costed as lifters, which ride on the ejector stroke and add no cycle time; their blocks are in the tooling.`,
      );
    } else {
      notCosted(
        UNCOSTED_OPERATION_LABELS.side_action,
        uncostedWhy(UNCOSTED_OPERATION_LABELS.side_action),
        uncostedOpWarning(
          UNCOSTED_OPERATION_LABELS.side_action,
          `${signals.undercutCount ?? '?'} undercut feature(s) — slide/lifter tooling required`,
        ),
      );
    }
  }

  const MOLDING_PROCESS_LABEL: Record<string, string> = {
    injection_molding: 'Injection Molding',
    structural_foam_molding: 'Structural Foam Molding',
    assembly_molding_insert_injection_molding: 'Insert Injection Molding',
    assembly_plastic_molding_multi_shot_molding: 'Multi-Shot Molding',
  };
  const processLabel = MOLDING_PROCESS_LABEL[mhrRate.machineClass] ?? 'Injection Molding';
  const shot =
    cycle.derivable && input.shotCycle
      ? input.shotCycle(cycle.totalCycleSec, cavityCount, {
          molding: {
            kind: 'calculation',
            name: cycle.calculator.name,
            evidence: null,
            steps: cycle.trace,
          },
          cavities: cavityRef,
        })
      : null;
  const shotSec = shot?.sec ?? (cycle.derivable ? cycle.totalCycleSec : 0);
  const inCycleMin = cycle.derivable
    ? shotSec / cavityCount / perGood / 60 + (slideMove?.perPartSec ?? 0) / 60
    : 0;
  moldingMin += inCycleMin;
  const line = makeLine(processLabel, pressSetupMin, batchSize, inCycleMin, mhrRate);
  if (pressSetupMin !== null) {
    line.setupTimeMin = pressSetupMin;
    line.setupTimeSource = 'machine';
  }
  const labourGapReason =
    mhrRate.labourRate == null
      ? `No labour rate on file for ${mhrRate.machineName ?? 'this press'}: the operator cost cannot be charged.`
      : null;
  if (labourGapReason) warnings.push(labourGapReason);
  const gapReason =
    sizing.unverifiedReason ?? cycleGapReason ?? yieldGapReason ?? labourGapReason;
  if (gapReason) {
    line.physicsGap = {
      gapType: 'unsupported_operation',
      process: processLabel,
      machineClass: mhrRate.machineClass,
      reason: gapReason,
      requiredCapability: sizing.materialGap
        ? 'An injection-molding material'
        : sizing.unverifiedReason
          ? 'Press sizing (reference clamp force + a real press)'
          : cycleGapReason
            ? 'Cycle time (material thermal data + press timing)'
            : yieldGapReason
              ? 'Press good-part yield'
              : 'Labour rate (HR Rates)',
      ...(!sizing.materialGap &&
      !sizing.unverifiedReason &&
      !cycle.derivable &&
      cycle.calculatorProblem
        ? {
            requiredAction: `Apply migrations 975 and 976 to this database (npm run db:migrate): ${cycle.calculatorProblem}.`,
          }
        : {}),
    };
  }
  if (cycle.derivable) {
    line.calculationTrace = [
      ...cycle.trace,
      ...(shot?.trace ?? []),
      ...(slideMove?.trace ?? []),
    ];
    if (Object.keys(cycle.lookups).length > 0) line.lookupMatches = cycle.lookups;
    if (cycle.calculator.id) line.calculatorId = cycle.calculator.id;
    line.calculatorName = cycle.calculator.name;
    if (cycle.calculator.version != null)
      line.calculatorVersion = cycle.calculator.version;
  }
  processLines.push(line);

  if (routed.has('gate_trimming')) {
    const trim = runGateTrimmingTime(
      {
        surfaceAreaMm2: input.surfaceArea > 0 ? input.surfaceArea : null,
        gateConstant: gateWidthConstant(input.materialType),
        gatesPerCavity: plasticRef?.defaultGatesPerCavity ?? null,
        rateMmPerS: plasticRef?.featureRules.manualTrimRateMmPerS ?? null,
      },
      withFieldOverrides(input.calculators, input.calculatorOverrides) ?? null,
    );
    if (trim.derivable) {
      const trimmer: MHRRateInput = {
        ...input.deburrRate,
        machineClass: 'gate_trimming',
        machineName: 'Gate trimming (operator)',
      };
      const trimLine = noOwnSetup(
        makeLine(
          UNCOSTED_OPERATION_LABELS.gate_trimming,
          null,
          batchSize,
          trim.cycleSec / 60,
          trimmer,
        ),
      );
      trimLine.calculationTrace = trim.trace;
      if (trim.calculator.id) trimLine.calculatorId = trim.calculator.id;
      trimLine.calculatorName = trim.calculator.name;
      if (trim.calculator.version != null)
        trimLine.calculatorVersion = trim.calculator.version;
      processLines.push(trimLine);
    } else {
      notCosted(
        UNCOSTED_OPERATION_LABELS.gate_trimming,
        `missing ${trim.missing.join('; ')}`,
      );
    }
  }
  let dryingCosted = false;
  if (routed.has('material_drying')) {
    const dry = runMaterialDrying(
      {
        grade: materialGrade,
        condition: dryingConditionFor(materialGrade),
        resinPerPartKg: shotWeightKg > 0 ? shotWeightKg : null,
        pressTimePerPartSec: inCycleMin > 0 ? inCycleMin * 60 : null,
        pressTimeRef: cycle.derivable
          ? {
              kind: 'calculation',
              name: cycle.calculator.name,
              evidence: null,
              steps: cycle.trace,
            }
          : null,
        resinPerPartRef: shotSource?.resinPerPart ?? null,
        dryers: dryerModels(),
        electricity: input.electricity ?? null,
        economics: equipmentEconomics(),
      },
      withFieldOverrides(input.calculators, input.calculatorOverrides) ?? null,
    );
    if (dry.derivable && dry.dryerHourlyUsd != null) {
      const usd = r6((dry.cycleSec / 3600) * dry.dryerHourlyUsd);
      const local = r6(usd * usdToLocal);
      line.runCost = r6(line.runCost + local);
      line.totalCost = r6(line.totalCost + local);
      line.otherCostPerPartUsd = r6((line.otherCostPerPartUsd ?? 0) + usd);
      line.otherCostPerPart = r6((line.otherCostPerPart ?? 0) + local);
      line.otherCostDetail = `material drying: the desiccant dryer runs with the press, ${usd.toFixed(4)} USD per part`;
      if (line.calculationTrace)
        line.calculationTrace = [
          ...line.calculationTrace,
          ...grouped(UNCOSTED_OPERATION_LABELS.material_drying, dry.trace),
        ];
      dryingCosted = true;
    } else {
      notCosted(
        UNCOSTED_OPERATION_LABELS.material_drying,
        `missing ${dry.derivable ? 'the dryer hourly cost' : dry.missing.join('; ')}`,
      );
    }
  }
  if (routed.has('deflashing')) {
    const trim = runDeflashingTime(
      {
        partingLineLengthMm: signals.partingLineLengthMm ?? null,
        partingLineFeatureId: input.signals?.partingLineFeatureId ?? null,
        rateMmPerS: plasticRef?.featureRules.manualFlashTrimmingRateMmPerS ?? null,
      },
      withFieldOverrides(input.calculators, input.calculatorOverrides) ?? null,
    );
    if (trim.derivable) {
      const deflasher: MHRRateInput = {
        ...input.deburrRate,
        machineClass: 'deflashing',
        machineName: 'Deflashing (operator)',
      };
      const deflashLine = noOwnSetup(
        makeLine(
          UNCOSTED_OPERATION_LABELS.deflashing,
          null,
          batchSize,
          trim.cycleSec / 60,
          deflasher,
        ),
      );
      deflashLine.calculationTrace = trim.trace;
      if (trim.calculator.id) deflashLine.calculatorId = trim.calculator.id;
      deflashLine.calculatorName = trim.calculator.name;
      if (trim.calculator.version != null)
        deflashLine.calculatorVersion = trim.calculator.version;
      processLines.push(deflashLine);
    } else {
      notCosted(
        UNCOSTED_OPERATION_LABELS.deflashing,
        `missing ${trim.missing.join('; ')}`,
      );
    }
  }
  if (routed.has('core_unscrewing')) {
    notCosted(
      UNCOSTED_OPERATION_LABELS.core_unscrewing,
      uncostedWhy(UNCOSTED_OPERATION_LABELS.core_unscrewing),
      uncostedOpWarning(
        UNCOSTED_OPERATION_LABELS.core_unscrewing,
        `${(signals as any).unscrewingCoreCount ?? '?'} unscrewing core(s) — hydraulic/servo rotation required`,
      ),
    );
  }
  const insertPress =
    mhrRate.machineClass === 'assembly_molding_insert_injection_molding';
  if (routed.has('insert_loading') && !insertPress) {
    notCosted(
      UNCOSTED_OPERATION_LABELS.insert_loading,
      uncostedWhy(UNCOSTED_OPERATION_LABELS.insert_loading),
      uncostedOpWarning(
        UNCOSTED_OPERATION_LABELS.insert_loading,
        `${signals.insertCount ?? '?'} insert(s)`,
      ),
    );
  }
  if (routed.has('insert_inspection')) {
    const testedPartUsd = r6(
      (materialCost + processLines.reduce((s, l) => s + l.totalCost, 0)) / usdToLocal,
    );
    const pull = runInsertPullTest(
      {
        ref: insertPullTestReference(),
        insertsPerPart: signals.insertCount ?? null,
        insertsRef:
          (signals.insertCount ?? 0) > 0
            ? insertsRef(signals.insertCount!, input.inserts)
            : null,
        batchSize,
        aql: plasticRef?.aqlSamples ?? null,
        testedPartUsd,
        testedPartRef: testedPartRef({
          materialCost,
          lines: processLines,
          usdToLocal,
          usd: testedPartUsd,
        }),
      },
      withFieldOverrides(input.calculators, input.calculatorOverrides) ?? null,
    );
    if (
      pull.derivable &&
      pull.testerRateUsdPerHr != null &&
      pull.scrapUsdPerPart != null &&
      mhrRate.labourRate != null
    ) {
      const tester: MHRRateInput = {
        rate: pull.testerRateUsdPerHr * usdToLocal,
        labourRate: mhrRate.labourRate,
        operators: 1,
        source: mhrRate.source,
        machineClass: 'insert_pull_test',
        machineName: 'Pull-test station (reference)',
        commodityCode: null,
      };
      const base = noOwnSetup(
        makeLine(
          UNCOSTED_OPERATION_LABELS.insert_inspection,
          null,
          batchSize,
          pull.cycleSec / 60,
          tester,
        ),
      );
      const scrap = r6(pull.scrapUsdPerPart);
      const scrapLocal = r6(scrap * usdToLocal);
      const pullLine: ProcessLineCost = {
        ...base,
        runCost: r6(base.runCost + scrapLocal),
        totalCost: r6(base.totalCost + scrapLocal),
        otherCostPerPartUsd: scrap,
        otherCostPerPart: scrapLocal,
        otherCostDetail: `the scrapped test samples ${scrap.toFixed(4)} USD per part`,
        calculationTrace: pull.trace,
        calculatorName: pull.calculator.name,
        ...(pull.calculator.id ? { calculatorId: pull.calculator.id } : {}),
        ...(pull.calculator.version != null
          ? { calculatorVersion: pull.calculator.version }
          : {}),
      };
      processLines.push(pullLine);
    } else {
      const why = !pull.derivable
        ? pull.missing.join('; ')
        : `the operator labour rate of ${mhrRate.machineName ?? 'the press'}`;
      notCosted(UNCOSTED_OPERATION_LABELS.insert_inspection, `missing ${why}`);
    }
  }
  if (routed.has('insert_installation') && !insertPress) {
    notCosted(
      UNCOSTED_OPERATION_LABELS.insert_installation,
      uncostedWhy(UNCOSTED_OPERATION_LABELS.insert_installation),
      uncostedOpWarning(
        UNCOSTED_OPERATION_LABELS.insert_installation,
        `${signals.insertCount ?? '?'} insert candidate(s)`,
      ),
    );
  }
  if (routed.has('secondary_cure_oven'))
    notCosted(
      UNCOSTED_OPERATION_LABELS.secondary_cure_oven,
      uncostedWhy(UNCOSTED_OPERATION_LABELS.secondary_cure_oven),
      uncostedOpWarning(UNCOSTED_OPERATION_LABELS.secondary_cure_oven),
    );
  if (routed.has('ultrasonic_welding')) {
    notCosted(
      UNCOSTED_OPERATION_LABELS.ultrasonic_welding,
      uncostedWhy(UNCOSTED_OPERATION_LABELS.ultrasonic_welding),
      uncostedOpWarning(
        UNCOSTED_OPERATION_LABELS.ultrasonic_welding,
        `${signals.assemblyFeatureCount ?? '?'} assembly/weld feature(s)`,
      ),
    );
  }
  if (routed.has('visual_inspection')) {
    const look = runVisualInspectionTime(
      {
        surfaceAreaMm2: input.surfaceArea > 0 ? input.surfaceArea : null,
        minPerM2: plasticRef?.featureRules.visualInspectMinPerM2 ?? null,
        percent: plasticRef?.featureRules.inspectedPercent ?? null,
      },
      withFieldOverrides(input.calculators, input.calculatorOverrides) ?? null,
    );
    if (look.derivable && mhrRate.labourRate != null) {
      const inspector: MHRRateInput = {
        rate: 0,
        labourRate: mhrRate.labourRate,
        operators: 1,
        source: mhrRate.source,
        machineClass: 'visual_inspection',
        machineName: 'Visual inspection (operator)',
        commodityCode: null,
      };
      const inspectLine = noOwnSetup(
        makeLine(
          UNCOSTED_OPERATION_LABELS.visual_inspection,
          null,
          batchSize,
          look.cycleSec / 60,
          inspector,
        ),
      );
      inspectLine.calculationTrace = look.trace;
      if (look.calculator.id) inspectLine.calculatorId = look.calculator.id;
      inspectLine.calculatorName = look.calculator.name;
      if (look.calculator.version != null)
        inspectLine.calculatorVersion = look.calculator.version;
      processLines.push(inspectLine);
    } else {
      notCosted(
        UNCOSTED_OPERATION_LABELS.visual_inspection,
        `missing ${look.derivable ? `the operator labour rate of ${mhrRate.machineName ?? 'the press'}` : look.missing.join('; ')}`,
      );
    }
  }
  if (routed.has('weight_check')) {
    const weigh = runWeightCheck(
      weightCheckReference(),
      withFieldOverrides(input.calculators, input.calculatorOverrides) ?? null,
    );
    if (
      weigh.derivable &&
      weigh.scaleRateUsdPerHr != null &&
      mhrRate.labourRate != null
    ) {
      const scaleRate: MHRRateInput = {
        rate: weigh.scaleRateUsdPerHr * usdToLocal,
        labourRate: mhrRate.labourRate,
        operators: 1,
        source: mhrRate.source,
        machineClass: 'weight_check',
        machineName: 'Bench scale (reference)',
        commodityCode: null,
      };
      const weighLine = noOwnSetup(
        makeLine(
          UNCOSTED_OPERATION_LABELS.weight_check,
          null,
          batchSize,
          weigh.cycleSec / 60,
          scaleRate,
        ),
      );
      weighLine.calculationTrace = weigh.trace;
      if (weigh.calculator.id) weighLine.calculatorId = weigh.calculator.id;
      weighLine.calculatorName = weigh.calculator.name;
      if (weigh.calculator.version != null)
        weighLine.calculatorVersion = weigh.calculator.version;
      processLines.push(weighLine);
    } else {
      const why = !weigh.derivable
        ? weigh.missing.join('; ')
        : `the operator labour rate of ${mhrRate.machineName ?? 'the press'}`;
      notCosted(UNCOSTED_OPERATION_LABELS.weight_check, `missing ${why}`);
    }
  }

  const totalProcessCost = r6(processLines.reduce((s, l) => s + l.totalCost, 0));
  const totalCost = r6(materialCost + totalProcessCost);
  const totalMin = r6(processLines.reduce((s, l) => s + l.cycleTimeMin, 0));

  const sustainability = computeSustainability(
    materialGrade,
    materialCostPerKg,
    netWeightKg,
    shotWeightKg,
    batchSize,
    processLines,
  );

  const runnerScrapKg = r6(Math.max(0, shotWeightKg - netWeightKg) * cavityCount);
  const runnerSystemType: 'hot' | 'cold' = b.runner;

  const hasSelectedMachine = mhrRate.source === 'mhr_database';
  const confidence = computeCostConfidence(
    {
      ...signals,
      wallThicknessNominalMm: wallThicknessNominalMm > 0 ? wallThicknessNominalMm : 0,
    },
    hasSelectedMachine,
    cavityConstrainedBy,
  );

  const clampRequiredT = clampPerCavity.derivable
    ? clampPerCavity.requiredTonnes * cavityCount
    : null;
  const shotRequiredG =
    shotGppsGPerCavity != null ? shotGppsGPerCavity * cavityCount : null;
  const machineClampTonnes = input.machineClampTonnes ?? null;
  const machineShotG = input.machineShotCapacityG ?? null;
  const pct = (req: number | null, cap: number | null) =>
    req != null && cap != null && cap > 0 ? Math.round((req / cap) * 1000) / 10 : null;
  const imBreakdown: InjectionMoldingBreakdown = {
    moldingSubtype,
    cavityCount,
    cavityConstrainedBy,
    cavityLayouts: plasticRef?.cavityLayouts ?? [],
    defaultCavityCount: plasticRef?.defaultNumCavities ?? null,
    runnerSystemType,
    runnerScrapKg,
    gateType: gate ?? 'unknown',
    undercutCount: signals.undercutCount ?? null,
    partingComplexity: signals.partingComplexity ?? null,
    cycleTimeSec: cycle.derivable ? r2(cycle.totalCycleSec) : 0,
    cavityCycleTimeSec: cycle.derivable ? r2(cycle.totalCycleSec / cavityCount) : 0,
    costConfidence: confidence,
    projectedAreaCm2:
      projectedAreaMm2 != null ? Math.round(projectedAreaMm2 / 10) / 10 : null,
    flowClass: clampPerCavity.derivable ? clampPerCavity.flowClass : null,
    cavityPressureMpa: clampPerCavity.derivable
      ? r2(clampPerCavity.cavityPressureMpa)
      : null,
    clampTrace: sizing.materialGap
      ? sizing.materialGap.reason
      : clampPerCavity.derivable
        ? clampPerCavity.trace
        : clampPerCavity.reason,
    clampRequiredT: clampRequiredT != null ? Math.round(clampRequiredT * 10) / 10 : null,
    clampMachineT: machineClampTonnes,
    clampUtilPct: pct(clampRequiredT, machineClampTonnes),
    shotRequiredG: shotRequiredG != null ? Math.round(shotRequiredG * 10) / 10 : null,
    shotMachineG: machineShotG,
    shotUtilPct: pct(shotRequiredG, machineShotG),
  };

  let toolingResult: ToolingCostDto | undefined;
  let toolingGaps: string[] = [];
  const annualVol = input.annualVolume;
  const prodLife = input.productionLifeYears;
  if (
    annualVol != null &&
    prodLife != null &&
    annualVol > 0 &&
    prodLife > 0 &&
    !plasticRef
  ) {
    warnings.push(
      `Tooling cost not computed: Plastic reference data missing (${(input.plasticReferenceMissing ?? ['not loaded']).join('; ')}).`,
    );
  }
  if (
    annualVol != null &&
    prodLife != null &&
    annualVol > 0 &&
    prodLife > 0 &&
    plasticRef
  ) {
    const annualShotsPerCavity = annualVol / cavityCount;
    const lifetimeShots = annualShotsPerCavity * prodLife;
    const effectiveUndercutCount =
      (signals.undercutCount ?? 0) + ((signals as any).unscrewingCoreCount ?? 0);
    const mold = recommendMoldClass(
      lifetimeShots,
      plasticRef.spiClasses,
      signals.partingComplexity ?? null,
      effectiveUndercutCount,
    );
    const treatment = steelTreatment(plasticRef.moldBase.steel.name);
    const toolingScope = {
      runner: runnerSystemType,
      classUsesInserts: mold.useInsert,
      cavityTexture: plasticRef.moldExtras.cavityTexture,
      sideActionsPriced:
        signals.sideActionBlocks != null && signals.sideActionBlocks.unsized === 0,
      ribInsertsPriced: planRibInserts(
        signals.ribs ?? null,
        plasticRef.moldExtras.ribInsert,
      ).priced,
      steelTreatmentKnown: treatment != null,
    };
    toolingGaps = toolingGapIds(toolingScope);

    const moldBaseAreaMm2 = Math.max(0, projectedAreaMm2 ?? 0) * cavityCount;
    const moldTooling = computeMoldToolingCost({
      moldBaseAreaMm2,
      cavityCount,
      undercutCount: effectiveUndercutCount,
      slideBundles: signals.slideBundleCount ?? null,
      slideOrLifterBundles: signals.slideOrLifterBundleCount ?? 0,
      tables: plasticRef.tooling,
      scope: toolingScope,
    });
    const lifeRow = plasticRef.toolLifeShotsByType.find(
      (t) => t.materialType === input.materialType,
    );
    const toolLifeShots = lifeRow?.shots ?? plasticRef.defaultToolLifeShots;
    if (!lifeRow) {
      warnings.push(
        `No tblToolLife row for material type ${input.materialType ?? '(unknown)'}: mold life uses the reference default ${plasticRef.defaultToolLifeShots.toLocaleString()} shots.`,
      );
    }
    const msMold = input.multiShotMold ?? null;
    const moldSurfaceMm2 = msMold
      ? msMold.surfaceAreaMm2
      : input.surfaceArea > 0
        ? input.surfaceArea
        : null;
    const tooling = runMoldTooling(
      {
        components: moldTooling.items,
        componentsSubtotalUsd: moldTooling.bomSubtotalUsd,
        moldBaseAreaMm2,
        designHours: moldTooling.estimatedDesignHrs * (msMold?.designHoursFactor ?? 1),
        designHoursRowAreaMm2: moldTooling.designHoursRowAreaMm2,
        assemblyHours: moldTooling.estimatedAssemblyHrs,
        tables: plasticRef.tooling,
        toolroomRates: toolroomRatesFor(plasticRef, input.location),
        location: input.location ?? '(unknown location)',
        annualVolume: annualVol,
        productionLifeYears: prodLife,
        cavityCount,
        toolLifeShots,
        toolLifeMaterialType: lifeRow?.materialType ?? null,
        toolLifeSource: lifeRow
          ? `memory/Plastic Modeling/lookup/tblToolLife: ${input.materialType}`
          : `memory/Plastic Modeling/variables: defaultToolLife (no tblToolLife row for ${input.materialType ?? 'the material type'})`,
        moldBase: selectMoldBase({
          partLengthMm: input.bboxMaxMm ?? 0,
          partWidthMm: input.bboxMidMm ?? 0,
          cavities: cavityCount,
          clampKn:
            input.machineClampTonnes != null && input.machineClampTonnes > 0
              ? input.machineClampTonnes * 9.80665
              : null,
          ref: plasticRef.moldBase,
        }),
        moldBaseRef: plasticRef.moldBase,
        partHeightMm: (input.bboxMinMm ?? 0) > 0 ? input.bboxMinMm! : null,
        cavity: moldCavityLookup({
          faceCount: input.cadFaceCount ?? null,
          surfaceAreaMm2: moldSurfaceMm2,
          ref: plasticRef.moldBase,
        }),
        partSurfaceAreaMm2: moldSurfaceMm2,
        extras: msMold
          ? { ...plasticRef.moldExtras, tryouts: msMold.tryouts }
          : plasticRef.moldExtras,
        pressClampTonnes:
          input.machineClampTonnes != null && input.machineClampTonnes > 0
            ? input.machineClampTonnes
            : null,
        sideActionBlocks: signals.sideActionBlocks ?? null,
        sideActionBundleIds: signals.sideActionBundleIds ?? null,
        ribs: signals.ribs ?? null,
        steelTreatment: treatment,
        runner: runnerSystemType,
        gatesPerCavity: plasticRef.defaultGatesPerCavity,
        runnerBasis: isLsr ? 'lsr' : callerGate != null ? 'gate' : 'reference',
        cavitiesRef: cavityRef,
        bboxMm:
          (input.bboxMaxMm ?? 0) > 0 &&
          (input.bboxMidMm ?? 0) > 0 &&
          (input.bboxMinMm ?? 0) > 0
            ? [input.bboxMaxMm!, input.bboxMidMm!, input.bboxMinMm!]
            : null,
        projectedAreaSource:
          (input.signals?.projectedAreaMm2 ?? 0) > 0
            ? "CAD: the part's projected area along the pull"
            : "CAD: the bounding box's footprint (its two longest sides), no projected area measured",
      },
      withFieldOverrides(input.calculators, input.calculatorOverrides),
    );
    if (!tooling.derivable) {
      warnings.push(`Tooling not costed: missing ${tooling.missing.join('; ')}.`);
    } else {
      const o = tooling.outputs;
      toolingResult = {
        moldClass: mold.moldClass,
        moldLifeShotRating: mold.cycleRating,
        moldCostUsd: o['Tooling Investment']!,
        moldCostPerPartUsd: tooling.perPartUsd,
        annualVolume: annualVol,
        productionLifeYears: prodLife,
        moldBomSubtotalUsd: moldTooling.bomSubtotalUsd,
        moldMissingComponents: moldTooling.missingComponents,
        moldEstimatedDesignHrs: moldTooling.estimatedDesignHrs,
        moldEstimatedMachiningHrs: o['Machining Hours']!,
        moldEstimatedAssemblyHrs: moldTooling.estimatedAssemblyHrs,
        moldEstimatedAssemblyOperators: moldTooling.estimatedAssemblyOperators,
        moldLabourCostUsd: r2(o['Toolroom Labour Cost']!),
        moldToolLifeShots: toolLifeShots,
        moldsRequired: o['Molds Required']!,
        moldBaseSteelUsd: o['Mold Base Steel Cost']!,
        moldCavityMachiningUsd: o['Cavity Machining Cost']!,
        moldPolishUsd: o['Polish Cost']!,
        moldEjectorSystemUsd: o['Ejector System Cost']!,
        moldSprueAndLocatingRingUsd: o['Sprue and Locating Ring Cost']!,
        moldTryoutUsd: o['Tryout Cost']!,
        moldSideActionUsd: o['Side Action Cost']!,
        moldHeatTreatmentUsd: o['Heat Treatment Cost']!,
        moldCoolingUsd: o['Cooling Cost']!,
        moldRibInsertUsd: o['Rib Insert Cost']!,
        moldHotDropUsd: o['Hot Drop Cost']!,
        moldBaffleUsd: o['Baffle Cost']!,
        calculationTrace: tooling.trace,
        calculatorName: tooling.calculator.name,
      };
    }
    warnings.push(...moldTooling.warnings);
    if (
      toolingResult &&
      toolingResult.moldCostPerPartUsd >
        (materialCostPerKg / usdToLocal) * netWeightKg * 2
    ) {
      warnings.push(
        `Tooling-dominated: mold cost $${toolingResult.moldCostUsd.toFixed(0)} amortizes to $${toolingResult.moldCostPerPartUsd.toFixed(3)}/part — ` +
          `consider higher volumes or shared tooling (indicative tooling cost only)`,
      );
    }
  }

  const validation = sizing.materialGap
    ? undefined
    : buildQuoteValidation(
        usedFormulas({
          isLsr,
          clampDerivable: clampPerCavity.derivable,
          pressSelected: machineClampTonnes != null,
          cycleDerivable: cycle.derivable,
          yieldKnown: yieldFrac != null,
          tooling: toolingResult != null,
          routedVisualInspection: processLines.some(
            (l) => l.process === UNCOSTED_OPERATION_LABELS.visual_inspection,
          ),
          routedWeightCheck: processLines.some(
            (l) => l.process === UNCOSTED_OPERATION_LABELS.weight_check,
          ),
          routedDrying: dryingCosted,
        }),
        unsupportedFormulas({
          toolingGaps: toolingResult != null ? toolingGaps : [],
          routed,
          dryingCosted,
        }),
      );
  if (validation && plasticRef)
    line.calculationSnapshot = buildCalculationSnapshot(
      validation,
      plasticRef,
      COST_ENGINE_CONTRACT_VERSION,
      PLASTIC_ENGINE_BUILD,
      { ...input, cavityCountOverride: cavityCount } as unknown as Record<
        string,
        unknown
      >,
      cycle.derivable ? [cycle.calculator] : [],
    );

  return {
    ...(uncosted.length ? { uncostedOperations: uncosted, uncostedReasons } : {}),
    materialCost,
    materialGrade: materialGrade ?? 'Unknown',
    grossWeightKg: r6(shotWeightKg),
    materialCostPerKg,
    materialSource,
    processLines,
    totalProcessCost,
    totalCost,
    cycleTimes: {
      laserMin: r6(moldingMin),
      pressBrakeMin: r6(setupMin),
      tappingMin: 0,
      deburrMin: r2(secondaryMin + inspectionMin),
      totalMin,
    },
    batchSize,
    family,
    warnings: sizing.materialGap ? [sizing.materialGap.reason] : warnings,
    ratesSource: RATES_SOURCE_LABEL,
    sustainability,
    processTree,
    injectionMolding: imBreakdown,
    ...(toolingResult ? { tooling: toolingResult } : {}),
    ...(validation ? { validation } : {}),
  };
}

function usedFormulas(q: {
  isLsr: boolean;
  clampDerivable: boolean;
  pressSelected: boolean;
  cycleDerivable: boolean;
  yieldKnown: boolean;
  tooling: boolean;
  routedVisualInspection: boolean;
  routedWeightCheck: boolean;
  routedDrying: boolean;
}): string[] {
  return [
    'F-02',
    'F-03',
    'F-10',
    'F-12',
    'F-14',
    ...(q.clampDerivable ? ['F-01'] : []),
    ...(q.pressSelected ? ['F-11'] : []),
    ...(q.cycleDerivable
      ? [q.isLsr ? 'F-09' : 'F-04', ...(q.isLsr ? [] : ['F-06']), 'F-05', 'F-07', 'F-08']
      : []),
    ...(q.yieldKnown ? ['F-13'] : []),
    ...(q.tooling
      ? [
          'F-15',
          'F-16',
          'F-17',
          'F-18',
          'F-25',
          'F-26',
          'F-27',
          'F-28',
          'F-29',
          'F-30',
          'F-31',
          'F-33',
        ]
      : []),
    ...(q.routedWeightCheck ? ['F-35'] : []),
    ...(q.routedDrying ? ['F-36'] : []),
    ...(q.routedVisualInspection ? ['F-34'] : []),
  ];
}

function unsupportedFormulas(q: {
  toolingGaps: readonly string[];
  routed: ReadonlySet<string>;
  dryingCosted: boolean;
}): string[] {
  const noData =
    ['ultrasonic_welding', 'secondary_cure_oven', 'lsr_compound_dosing'].some((op) =>
      q.routed.has(op),
    ) ||
    (q.routed.has('material_drying') && !q.dryingCosted);
  return [...q.toolingGaps, 'G-09', 'G-10', ...(noData ? ['G-11'] : [])];
}

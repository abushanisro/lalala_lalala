import type { CostEngineInput, MHRRateInput } from '../../shared/core/cost-engine';
import type { ProcessLineCost } from '../../../dto/cost-breakdown.dto';
import { TIGHT_TOLERANCE_REAM_THRESHOLD_MM } from '../../shared/core/default-rates.constants';
import { computeHoleExtrusionCost } from './hole-extrusion-engine';
import { computeTappingCost } from './tapping-engine';
import { computeDeburringCost } from './deburring-engine';
import { computeCounterboringCost } from './counterboring-engine';
import { computeCountersinkingCost } from './countersinking-engine';
import { computePemInsertionCost } from './pem-insertion-engine';
import { computeReamingCost } from './reaming-engine';
import { computeSurfaceTreatmentLine } from '../../shared/process/cost-surface-treatment';
import { preferRealRate } from '../../shared/core/engine-kernel';

export type FeatureDrivenOperationInput = Pick<
  CostEngineInput,
  | 'batchSize'
  | 'cutLengthMm'
  | 'threads'
  | 'location'
  | 'extrudedFlangeCount'
  | 'counterboreCount'
  | 'countersinkCount'
  | 'pemCount'
  | 'holeCount'
  | 'tightestToleranceMm'
  | 'opSetupMinByOp'
  | 'mhrRates'
  | 'processIdentityByMachineClass'
  | 'burringCycleTimeSecFromCalculator'
  | 'burringCalculatorId'
  | 'burringCalculatorVersion'
  | 'burringPhysicsGap'
  | 'burringConfidence'
  | 'tappingCycleTimeSecFromCalculator'
  | 'tappingCalculatorId'
  | 'tappingCalculatorVersion'
  | 'tappingPhysicsGap'
  | 'tappingConfidence'
  | 'deburrCycleTimeSecFromCalculator'
  | 'deburrCalculatorId'
  | 'deburrCalculatorVersion'
  | 'deburrPhysicsGap'
  | 'deburrConfidence'
  | 'counterboreCycleTimeSecFromCalculator'
  | 'counterboreCalculatorId'
  | 'counterboreCalculatorVersion'
  | 'counterborePhysicsGap'
  | 'counterboreConfidence'
  | 'countersinkCycleTimeSecFromCalculator'
  | 'countersinkCalculatorId'
  | 'countersinkCalculatorVersion'
  | 'countersinkPhysicsGap'
  | 'countersinkConfidence'
  | 'pemCycleTimeSecFromCalculator'
  | 'pemCalculatorId'
  | 'pemCalculatorVersion'
  | 'pemPhysicsGap'
  | 'pemConfidence'
  | 'reamCycleTimeSecFromCalculator'
  | 'reamCalculatorId'
  | 'reamCalculatorVersion'
  | 'reamPhysicsGap'
  | 'reamConfidence'
  | 'inspectionResult'
  | 'surfaceTreatment'
  | 'surfaceAreaMm2'
  | 'surfaceTreatmentDbRate'
>;

export interface EMithranSharedContext {
  dlrPerHr: number;
  qairPerHr: number;
  inspTimeMin: number;
  samplingRate: number;
  yieldPct: number;
  netMatCost: number;
  netWeightKg: number;
  scrapPricePerKg: number;
}

interface FeatureDrivenOperations {
  preForm: ProcessLineCost[];
  postForm: ProcessLineCost[];
  warnings: string[];
  cycleMinutes: { tappingMin: number; deburrMin: number };
}

export function composeFeatureDrivenOperations(
  input: FeatureDrivenOperationInput,
  ctx: EMithranSharedContext,
): FeatureDrivenOperations {
  const warnings: string[] = [];
  const preForm: ProcessLineCost[] = [];
  const postForm: ProcessLineCost[] = [];

  const batchSize = input.batchSize;
  const noRate = (machineClass: string) => ({
    rate: 0,
    source: 'no_db_rate' as const,
    machineClass,
    machineName: null,
    commodityCode: null,
  });

  const location = input.location ?? 'this location';
  const costable = (
    operation: string,
    featureCount: number,
    rate: MHRRateInput,
  ): number => {
    if (featureCount <= 0) return featureCount;
    if (rate.source === 'mhr_database') return featureCount;
    warnings.push(
      `${operation} not costed — the part needs it (${featureCount} feature${featureCount === 1 ? '' : 's'}) ` +
        `but HR Rates has no ${rate.machineClass} machine for ${location}. Add the machine to memory/ and seed it to cost this operation.`,
    );
    return 0;
  };

  const holeFormingRate = input.mhrRates?.holeForming ?? noRate('hole_forming');
  const extrudedFlangeCount = costable(
    'Hole Extrusion (Burring)',
    input.extrudedFlangeCount ?? 0,
    holeFormingRate,
  );
  const burringResult = computeHoleExtrusionCost({
    extrudedFlangeCount,
    batchSize,
    rate: holeFormingRate,
    processIdentity: input.processIdentityByMachineClass?.[holeFormingRate.machineClass],
    cycleTimeSecFromCalculator: input.burringCycleTimeSecFromCalculator,
    operationSetupMin: input.opSetupMinByOp?.burring ?? null,
    calculatorId: input.burringCalculatorId,
    calculatorVersion: input.burringCalculatorVersion,
    physicsGap: input.burringPhysicsGap,
    confidence: input.burringConfidence,
    ...ctx,
  });
  warnings.push(...burringResult.warnings);
  preForm.push(...burringResult.processLines);

  const drillPressRate = input.mhrRates?.drillPress ?? noRate('drill_press');

  const tappingRate = preferRealRate(
    input.mhrRates?.tapping ?? noRate('tapping'),
    drillPressRate,
  );
  const tappingResult = computeTappingCost({
    threadCount: costable('Tapping', input.threads.length, tappingRate),
    batchSize,
    rate: tappingRate,
    processIdentity: input.processIdentityByMachineClass?.[tappingRate.machineClass],
    cycleTimeSecFromCalculator: input.tappingCycleTimeSecFromCalculator,
    operationSetupMin: input.opSetupMinByOp?.tapping ?? null,
    calculatorId: input.tappingCalculatorId,
    calculatorVersion: input.tappingCalculatorVersion,
    physicsGap: input.tappingPhysicsGap,
    confidence: input.tappingConfidence,
    ...ctx,
  });
  warnings.push(...tappingResult.warnings);
  preForm.push(...tappingResult.processLines);

  const deburrRate = input.mhrRates?.deburring ?? noRate('deburring');
  const deburrResult = computeDeburringCost({
    cutLengthMm: input.cutLengthMm,
    rate: deburrRate,
    processIdentity: input.processIdentityByMachineClass?.[deburrRate.machineClass],
    cycleTimeSecFromCalculator: input.deburrCycleTimeSecFromCalculator,
    calculatorId: input.deburrCalculatorId,
    calculatorVersion: input.deburrCalculatorVersion,
    physicsGap: input.deburrPhysicsGap,
    confidence: input.deburrConfidence,
    ...ctx,
  });
  warnings.push(...deburrResult.warnings);
  postForm.push(...deburrResult.processLines);

  const counterboreCount = costable(
    'Counterboring',
    input.counterboreCount ?? 0,
    drillPressRate,
  );
  const counterboreResult = computeCounterboringCost({
    counterboreCount,
    batchSize,
    rate: drillPressRate,
    processIdentity: input.processIdentityByMachineClass?.[drillPressRate.machineClass],
    cycleTimeSecFromCalculator: input.counterboreCycleTimeSecFromCalculator,
    operationSetupMin: input.opSetupMinByOp?.counterbore ?? null,
    calculatorId: input.counterboreCalculatorId,
    calculatorVersion: input.counterboreCalculatorVersion,
    physicsGap: input.counterborePhysicsGap,
    confidence: input.counterboreConfidence,
    ...ctx,
  });
  warnings.push(...counterboreResult.warnings);
  postForm.push(...counterboreResult.processLines);

  const countersinkCount = costable(
    'Countersinking',
    input.countersinkCount ?? 0,
    drillPressRate,
  );
  const countersinkResult = computeCountersinkingCost({
    countersinkCount,
    batchSize,
    rate: drillPressRate,
    processIdentity: input.processIdentityByMachineClass?.[drillPressRate.machineClass],
    cycleTimeSecFromCalculator: input.countersinkCycleTimeSecFromCalculator,
    operationSetupMin: input.opSetupMinByOp?.countersink ?? null,
    calculatorId: input.countersinkCalculatorId,
    calculatorVersion: input.countersinkCalculatorVersion,
    physicsGap: input.countersinkPhysicsGap,
    confidence: input.countersinkConfidence,
    ...ctx,
  });
  warnings.push(...countersinkResult.warnings);
  postForm.push(...countersinkResult.processLines);

  const pemRate = input.mhrRates?.pemPress ?? noRate('pem_press');
  const pemCount = costable('PEM Insertion', input.pemCount ?? 0, pemRate);
  const pemResult = computePemInsertionCost({
    pemCount,
    batchSize,
    rate: pemRate,
    processIdentity: input.processIdentityByMachineClass?.[pemRate.machineClass],
    cycleTimeSecFromCalculator: input.pemCycleTimeSecFromCalculator,
    operationSetupMin: input.opSetupMinByOp?.pem_insertion ?? null,
    calculatorId: input.pemCalculatorId,
    calculatorVersion: input.pemCalculatorVersion,
    physicsGap: input.pemPhysicsGap,
    confidence: input.pemConfidence,
    ...ctx,
  });
  warnings.push(...pemResult.warnings);
  postForm.push(...pemResult.processLines);

  const tightTolerance = input.tightestToleranceMm ?? null;
  const tightToleranceHit =
    tightTolerance != null &&
    tightTolerance > 0 &&
    tightTolerance < TIGHT_TOLERANCE_REAM_THRESHOLD_MM;
  const allHoleCount = tightToleranceHit
    ? costable('Reaming', input.holeCount ?? 0, drillPressRate)
    : 0;
  const reamTriggered = tightToleranceHit && allHoleCount > 0;
  const reamResult = computeReamingCost({
    reamHoleCount: reamTriggered ? allHoleCount : 0,
    tightestToleranceMm: tightTolerance,
    batchSize,
    rate: drillPressRate,
    processIdentity: input.processIdentityByMachineClass?.[drillPressRate.machineClass],
    cycleTimeSecFromCalculator: input.reamCycleTimeSecFromCalculator,
    operationSetupMin: input.opSetupMinByOp?.ream ?? null,
    calculatorId: input.reamCalculatorId,
    calculatorVersion: input.reamCalculatorVersion,
    physicsGap: input.reamPhysicsGap,
    confidence: input.reamConfidence,
    ...ctx,
  });
  warnings.push(...reamResult.warnings);
  postForm.push(...reamResult.processLines);

  if (input.inspectionResult) {
    postForm.push(...input.inspectionResult.processLines);
    warnings.push(...input.inspectionResult.warnings);
  }

  const stLine = computeSurfaceTreatmentLine(
    input.surfaceTreatment ?? null,
    input.surfaceAreaMm2 ?? 0,
    batchSize,
    input.location ?? '__default__',
    warnings,
    input.surfaceTreatmentDbRate,
  );
  if (stLine) postForm.push(stLine);

  return {
    preForm,
    postForm,
    warnings,
    cycleMinutes: {
      tappingMin: tappingResult.cycleTimeMin,
      deburrMin: deburrResult.cycleTimeMin,
    },
  };
}

export function composeOperationSequence(args: {
  coreCutting: readonly ProcessLineCost[];
  coreForming: readonly ProcessLineCost[];
  featureDriven: FeatureDrivenOperations;
}): ProcessLineCost[] {
  const { coreCutting, coreForming, featureDriven } = args;
  return [
    ...coreCutting,
    ...featureDriven.preForm,
    ...coreForming,
    ...featureDriven.postForm,
  ];
}

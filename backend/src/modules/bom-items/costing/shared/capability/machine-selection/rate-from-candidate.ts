import type {
  MachineCandidate,
  MachineRecommendation,
  MachineSelectionResult,
} from '../../../../dto/machine-selection.dto';
import type { MHRRateInput } from '../../core/cost-engine';
import type { MachineClass } from '../../core/default-rates.constants';

export function convertSelectionRates(
  ms: MachineSelectionResult,
  conv: (v: number) => number,
): MachineSelectionResult;
export function convertSelectionRates(
  ms: MachineSelectionResult | undefined,
  conv: (v: number) => number,
): MachineSelectionResult | undefined;
export function convertSelectionRates(
  ms: MachineSelectionResult | undefined,
  conv: (v: number) => number,
): MachineSelectionResult | undefined {
  if (!ms) return ms;
  const candidate = (c: MachineCandidate): MachineCandidate => ({
    ...c,
    hourlyRate: conv(c.hourlyRate),
  });
  const recommendation = (r: MachineRecommendation): MachineRecommendation => ({
    ...r,
    candidate: candidate(r.candidate),
  });
  return {
    ...ms,
    balanced: recommendation(ms.balanced),
    cheapest: recommendation(ms.cheapest),
    alternatives: ms.alternatives.map(candidate),
    ...(ms.ranking
      ? {
          ranking: ms.ranking.map((r) => ({
            ...r,
            hourlyRate: conv(r.hourlyRate),
            ...(r.costPerPart != null ? { costPerPart: conv(r.costPerPart) } : {}),
          })),
        }
      : {}),
  };
}

export function mhrRateFromCandidate(
  cand: MachineCandidate,
  machineClass: MachineClass,
  usdToLocal: number,
  selection?: MachineSelectionResult,
): MHRRateInput {
  const real = cand.machineId != null;
  const labourUsd = real ? cand.laborRateUsdHr : null;
  const labourRate = labourUsd != null && labourUsd > 0 ? labourUsd * usdToLocal : null;
  const local = (v: number) => v * usdToLocal;
  return {
    rate: real ? local(cand.hourlyRate) : 0,
    source: real ? 'mhr_database' : 'no_db_rate',
    machineClass,
    machineName: cand.machineName,
    commodityCode: cand.commodityCode,
    ...(selection
      ? {
          selection:
            usdToLocal === 1 ? selection : convertSelectionRates(selection, local),
        }
      : {}),
    operators: cand.operators,
    machineLaborRateUsdHr: cand.laborRateUsdHr,
    labourRate,
    labourRateSource: labourRate != null ? 'mhr_machine_specific' : 'no_lhr_rate',
    pressCycleTimeS: cand.pressCycleTimeS,
    handlingConstS: cand.handlingConstS,
    handlingMassCoeffSPerKg: cand.handlingMassCoeffSPerKg,
    cutToLengthCycleConstS: cand.cutToLengthCycleConstS,
    cutToLengthCycleMassCoeffSPerKg: cand.cutToLengthCycleMassCoeffSPerKg,
    cutToLengthCutSpeedS: cand.cutToLengthCutSpeedS,
    numberSpindles: cand.numberSpindles,
    drumIndexTimeS: cand.drumIndexTimeS,
    transferTimeS: cand.transferTimeS,
    stockFeedTimeS: cand.stockFeedTimeS,
    speedSynchronizationTimeS: cand.speedSynchronizationTimeS,
    maxSpindleRpm: cand.maxSpindleRpm,
    liveToolingMaxRpm: cand.liveToolingMaxRpm,
    wireEdmTech: cand.wireEdmTech ?? null,
    maxTiltDeg: cand.maxTiltDeg ?? null,
    rapidTraverseMmPerMin: cand.rapidTraverseMmPerMin,
    setupTimeHr: cand.setupTimeHr,
    directOverheadRate: cand.directOverheadRate,
    indirectOverheadRate: cand.indirectOverheadRate,
  };
}

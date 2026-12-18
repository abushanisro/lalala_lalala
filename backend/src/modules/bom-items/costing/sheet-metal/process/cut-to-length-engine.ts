import { resolveYieldPct } from '../../shared/core/default-rates.constants';
import type { MHRRateInput } from '../../shared/core/cost-engine';
import type { ProcessLineCost } from '../../../dto/cost-breakdown.dto';
import type {
  CuttingProcessContext,
  CuttingProcessResult,
} from '../../shared/core/manufacturing-process.types';
import {
  noRateFallback,
  eMithranTerms,
  resolveSetupMinutes,
} from '../../shared/core/engine-kernel';
import {
  BaseCuttingEngine,
  buildCuttingProcessLine,
} from '../../shared/core/engine-orchestrator';

export interface CutToLengthInput {
  batchSize: number;
  ctlRate?: MHRRateInput;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
  setupMin?: number;
  dlrPerHr?: number;
  qairPerHr?: number;
  inspTimeMin?: number;
  samplingRate?: number;
  yieldPct?: number;
  netMatCost?: number;
  netWeightKg?: number;
  scrapPricePerKg?: number;
}

interface CutToLengthResult {
  processLines: ProcessLineCost[];
  cuttingMin: number;
  abrasiveCost: number;
  warnings: string[];
}

export function computeCutToLengthCost(input: CutToLengthInput): CutToLengthResult {
  const warnings: string[] = [];
  const rate = input.ctlRate ?? noRateFallback('cut_to_length');
  const netWeightKg = input.netWeightKg ?? 0;

  let cycleMin = 0;
  const hasRealFormula =
    rate.cutToLengthCycleConstS != null &&
    rate.cutToLengthCycleMassCoeffSPerKg != null &&
    rate.cutToLengthCutSpeedS != null;

  if (hasRealFormula && netWeightKg > 0) {
    const ownCycleSec =
      rate.cutToLengthCycleConstS! +
      rate.cutToLengthCycleMassCoeffSPerKg! * netWeightKg +
      rate.cutToLengthCutSpeedS!;
    const handlingSec =
      rate.handlingConstS != null && rate.handlingMassCoeffSPerKg != null
        ? rate.handlingConstS + rate.handlingMassCoeffSPerKg * netWeightKg
        : 0;
    cycleMin = Math.max(0, ownCycleSec + handlingSec) / 60;
  } else if (rate.machineName == null || rate.rate <= 0) {
    warnings.push(
      'Cut To Length Line: no capable machine on file for this part in this location, so no ' +
        'machine was selected and no cycle time could be resolved. This is a machine ' +
        'capability/rate gap, not missing formula data — check the capability limits ' +
        '(thickness, coil width) on the candidate machines.',
    );
  } else if (netWeightKg <= 0) {
    warnings.push(
      'Cut To Length Line: no real part weight resolved, so no cycle time could be computed ' +
        `for ${rate.machineName}.`,
    );
  } else {
    warnings.push(
      `Cut To Length Line: no real cut-to-length cycle formula on file for ${rate.machineName} — ` +
        'cycle time is $0 until real data is added for it, not an estimate.',
    );
  }

  const setup = resolveSetupMinutes({
    process: 'Cut To Length Line',
    machineSetupTimeHr: rate.setupTimeHr,
    operationSetupMin: input.setupMin,
    machineName: rate.machineName,
  });
  const setupMin = setup.setupMin;
  if (setup.warning) warnings.push(setup.warning);

  const t = eMithranTerms({
    mhrPerHr: rate.rate,
    dlrPerHr: rate.labourRate ?? input.dlrPerHr ?? 0,
    qairPerHr: input.qairPerHr ?? 0,
    setupNDL: rate.operators ?? 1,
    cycleNDL: rate.operators ?? 1,
    cycleTimeMin: cycleMin,
    setupTimeMin: setupMin / Math.max(input.batchSize, 1),
    inspTimeMin: input.inspTimeMin ?? 0,
    samplingRate: input.samplingRate ?? 0,
    yieldPct: resolveYieldPct(input.yieldPct, 'Cut to Length', warnings),
    netMatCost: input.netMatCost ?? 0,
    netWeightKg,
    scrapPricePerKg: input.scrapPricePerKg ?? 0,
  });

  return {
    processLines: [
      buildCuttingProcessLine({
        process: 'Cut To Length Line',
        processIdentity: input.processIdentity,
        setupTimeMin: setup.setupMin,
        setupTimeSource: setup.source,
        setupCost: t.setupCost,
        runCost: t.machineCost + t.laborCost,
        totalCost: t.total,
        cycleTimeMin: cycleMin,
        rate,
        extra: {
          labourRate: rate.labourRate ?? null,
        },
      }),
    ],
    cuttingMin: cycleMin,
    abrasiveCost: 0,
    warnings,
  };
}

export class CutToLengthEngine extends BaseCuttingEngine {
  readonly machineClass = 'cut_to_length';
  readonly processFamily = 'sheet_metal_cutting';
  readonly processLabel = 'Cut To Length Line';

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    const result = computeCutToLengthCost({
      batchSize: context.batchSize,
      ctlRate: context.rate,
      processIdentity: context.processIdentity,
      setupMin: context.opSetupMin,
      dlrPerHr: context.dlrPerHr,
      qairPerHr: context.qairPerHr,
      inspTimeMin: context.inspTimeMin,
      samplingRate: context.samplingRate,
      yieldPct: context.yieldPct,
      netMatCost: context.netMatCost,
      netWeightKg: context.netWeightKg,
      scrapPricePerKg: context.scrapPricePerKg,
    });
    return result;
  }
}

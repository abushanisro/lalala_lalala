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

interface RollBendingInput {
  rollFeedLengthMm: number;
  batchSize: number;
  rollBendingRate?: MHRRateInput;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
  rollingSpeedMmPerSec?: number;
  prebendTimeSec?: number;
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

interface RollBendingResult {
  processLines: ProcessLineCost[];
  cuttingMin: number;
  abrasiveCost: number;
  warnings: string[];
}

export function computeRollBendingCost(
  processLabel: string,
  machineClass: 'roll_bending_2' | 'roll_bending_3' | 'roll_bending_4',
  input: RollBendingInput,
): RollBendingResult {
  const warnings: string[] = [];
  const rate = input.rollBendingRate ?? noRateFallback(machineClass);

  let cycleSec = 0;
  if (input.rollingSpeedMmPerSec != null && input.rollingSpeedMmPerSec > 0) {
    const rollingSec =
      input.rollFeedLengthMm > 0
        ? input.rollFeedLengthMm / input.rollingSpeedMmPerSec
        : 0;
    const prebendSec = input.prebendTimeSec ?? 0;
    cycleSec = rollingSec + prebendSec;
  } else if (input.rollFeedLengthMm > 0) {
    warnings.push(
      `${processLabel}: no real rolling-speed data on file for ${rate.machineName ?? 'the selected machine'} (sm_reference_data 'rollBenderMachine:*') — cycle time is $0 until real data is added for it, not an estimate`,
    );
  }
  const cycleMin = cycleSec / 60;

  const setup = resolveSetupMinutes({
    process: processLabel,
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
    yieldPct: resolveYieldPct(input.yieldPct, 'Roll Bending', warnings),
    netMatCost: input.netMatCost ?? 0,
    netWeightKg: input.netWeightKg ?? 0,
    scrapPricePerKg: input.scrapPricePerKg ?? 0,
  });

  const processLines: ProcessLineCost[] = [
    buildCuttingProcessLine({
      process: processLabel,
      processIdentity: input.processIdentity,
      setupTimeMin: setup.setupMin,
      setupTimeSource: setup.source,
      setupCost: t.setupCost,
      runCost: t.machineCost + t.laborCost,
      totalCost: t.total,
      cycleTimeMin: cycleMin,
      rate,
      extra: { labourRate: rate.labourRate ?? null },
    }),
  ];

  return { processLines, cuttingMin: cycleMin, abrasiveCost: 0, warnings };
}

export class RollBendingEngine extends BaseCuttingEngine {
  readonly machineClass: 'roll_bending_2' | 'roll_bending_3' | 'roll_bending_4';
  readonly processFamily = 'sheet_metal_forming';
  readonly processLabel: string;

  constructor(
    machineClass: 'roll_bending_2' | 'roll_bending_3' | 'roll_bending_4',
    processLabel: string,
  ) {
    super();
    this.machineClass = machineClass;
    this.processLabel = processLabel;
  }

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    return computeRollBendingCost(this.processLabel, this.machineClass, {
      rollFeedLengthMm: context.flatPatternLengthMm ?? 0,
      batchSize: context.batchSize,
      rollBendingRate: context.rate,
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
      ...(context.rollBendingParams?.dataFound
        ? {
            rollingSpeedMmPerSec: context.rollBendingParams.rollingSpeedMmPerSec,
            prebendTimeSec: context.rollBendingParams.prebendTimeSec,
          }
        : {}),
    });
  }
}

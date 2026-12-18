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

interface LaserPunchInput {
  pierceCount: number;
  holeCount: number;
  cutLengthMm: number;
  batchSize: number;
  laserPunchRate?: MHRRateInput;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
  punchRateCyclesPerMin?: number;
  nibbleMmPerMin?: number;
  toolChangeSec?: number;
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

interface LaserPunchResult {
  processLines: ProcessLineCost[];
  cuttingMin: number;
  abrasiveCost: number;
  warnings: string[];
}

export function computeLaserPunchCost(input: LaserPunchInput): LaserPunchResult {
  const warnings: string[] = [];
  const rate = input.laserPunchRate ?? noRateFallback('laser_punch');

  const hasRealParams =
    input.punchRateCyclesPerMin != null &&
    input.nibbleMmPerMin != null &&
    input.toolChangeSec != null;
  if (!hasRealParams && (input.pierceCount > 0 || input.cutLengthMm > 0)) {
    warnings.push(
      `Laser Punch: no real punch/nibble-rate data on file for ${rate.machineName ?? 'the selected machine'} (sm_reference_data 'laserPunchMachine:*') — punch/nibble time is $0 until real data is added for it, not an estimate`,
    );
  }

  const punchingSec =
    hasRealParams && input.pierceCount > 0
      ? (input.pierceCount / input.punchRateCyclesPerMin!) * 60
      : 0;
  const toolChangeSec = hasRealParams
    ? (input.holeCount * input.toolChangeSec!) / Math.max(input.batchSize, 1)
    : 0;
  const nibblingSec =
    hasRealParams && input.cutLengthMm > 0
      ? (input.cutLengthMm / input.nibbleMmPerMin!) * 60
      : 0;

  const cuttingMin = (punchingSec + toolChangeSec + nibblingSec) / 60;

  const setup = resolveSetupMinutes({
    process: 'Laser Punch',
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
    cycleTimeMin: cuttingMin,
    setupTimeMin: setupMin / Math.max(input.batchSize, 1),
    inspTimeMin: input.inspTimeMin ?? 0,
    samplingRate: input.samplingRate ?? 0,
    yieldPct: resolveYieldPct(input.yieldPct, 'Laser Punch', warnings),
    netMatCost: input.netMatCost ?? 0,
    netWeightKg: input.netWeightKg ?? 0,
    scrapPricePerKg: input.scrapPricePerKg ?? 0,
  });

  const processLines: ProcessLineCost[] = [
    buildCuttingProcessLine({
      process: 'Laser Punch',
      processIdentity: input.processIdentity,
      setupTimeMin: setup.setupMin,
      setupTimeSource: setup.source,
      setupCost: t.setupCost,
      runCost: t.machineCost + t.laborCost,
      totalCost: t.total,
      cycleTimeMin: cuttingMin,
      rate,
      extra: { labourRate: rate.labourRate ?? null },
    }),
  ];

  return { processLines, cuttingMin, abrasiveCost: 0, warnings };
}

export class LaserPunchEngine extends BaseCuttingEngine {
  readonly machineClass = 'laser_punch';
  readonly processFamily = 'sheet_metal_cutting';
  readonly processLabel = 'Laser Punch';

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    return computeLaserPunchCost({
      pierceCount: context.pierceCount,
      holeCount: context.holeCount,
      cutLengthMm: context.cutLengthMm,
      batchSize: context.batchSize,
      laserPunchRate: context.rate,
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
      ...(context.laserPunchParams?.dataFound
        ? {
            punchRateCyclesPerMin: context.laserPunchParams.punchRateCyclesPerMin,
            nibbleMmPerMin: context.laserPunchParams.nibbleMmPerMin,
            toolChangeSec: context.laserPunchParams.toolChangeSec,
          }
        : {}),
    });
  }
}

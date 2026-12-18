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

export interface PlasmaCutInput {
  sheetThicknessMm: number;
  cutLengthMm: number;
  pierceCount: number;
  batchSize: number;
  plasmaCutRate?: MHRRateInput;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
  feedRateLargeFeaturesMmPerMin?: number;
  pierceTimeSec?: number;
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

interface PlasmaCutResult {
  processLines: ProcessLineCost[];
  cuttingMin: number;
  abrasiveCost: number;
  warnings: string[];
}

export function computePlasmaCutCost(input: PlasmaCutInput): PlasmaCutResult {
  const warnings: string[] = [];
  const rate = input.plasmaCutRate ?? noRateFallback('plasma_cut');

  let cuttingSec = 0;
  let pierceSec = 0;
  if (input.feedRateLargeFeaturesMmPerMin != null && input.pierceTimeSec != null) {
    cuttingSec =
      input.cutLengthMm > 0
        ? (input.cutLengthMm / input.feedRateLargeFeaturesMmPerMin) * 60
        : 0;
    pierceSec = input.pierceCount * input.pierceTimeSec;
  } else if (input.cutLengthMm > 0 || input.pierceCount > 0) {
    warnings.push(
      "Plasma Cut: no real feed-rate/pierce-time data for this machine/material/thickness (sm_reference_data 'nestingCutRate:*:PlasmaCut:*') — cutting/pierce time is $0 until real data is added for it, not an estimate",
    );
  }
  const cuttingMin = (cuttingSec + pierceSec) / 60;

  const setup = resolveSetupMinutes({
    process: 'Plasma Cut',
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
    yieldPct: resolveYieldPct(input.yieldPct, 'Plasma Cutting', warnings),
    netMatCost: input.netMatCost ?? 0,
    netWeightKg: input.netWeightKg ?? 0,
    scrapPricePerKg: input.scrapPricePerKg ?? 0,
  });

  const processLines: ProcessLineCost[] = [
    buildCuttingProcessLine({
      process: 'Plasma Cut',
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

export class PlasmaCuttingEngine extends BaseCuttingEngine {
  readonly machineClass = 'plasma_cut';
  readonly processFamily = 'sheet_metal_cutting';
  readonly processLabel = 'Plasma Cut';

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    const result = computePlasmaCutCost({
      sheetThicknessMm: context.sheetThicknessMm,
      cutLengthMm: context.cutLengthMm,
      pierceCount: context.pierceCount,
      batchSize: context.batchSize,
      plasmaCutRate: context.rate,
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
      ...(context.plasmaCutParams?.dataFound
        ? {
            feedRateLargeFeaturesMmPerMin:
              context.plasmaCutParams.feedRateLargeFeaturesMmPerMin,
            pierceTimeSec: context.plasmaCutParams.pierceTimeSec,
          }
        : {}),
    });
    const source = context.plasmaCutParams?.dataFound
      ? context.plasmaCutParams.source
      : undefined;
    return source ? { ...result, warnings: [...result.warnings, source] } : result;
  }
}

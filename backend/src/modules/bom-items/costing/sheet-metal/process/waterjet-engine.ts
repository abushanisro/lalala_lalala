import {
  WATERJET_ABRASIVE_KG_PER_MIN,
  resolveYieldPct,
} from '../../shared/core/default-rates.constants';
import type { MHRRateInput } from '../../shared/core/cost-engine';
import type {
  ConfidenceLevel,
  PhysicsGap,
  ProcessLineCost,
} from '../../../dto/cost-breakdown.dto';
import type {
  CuttingProcessContext,
  CuttingProcessResult,
} from '../../shared/core/manufacturing-process.types';
import {
  r2,
  noRateFallback,
  eMithranTerms,
  resolveSetupMinutes,
} from '../../shared/core/engine-kernel';
import {
  BaseCuttingEngine,
  buildCuttingProcessLine,
} from '../../shared/core/engine-orchestrator';

export interface WaterjetInput {
  sheetThicknessMm: number;
  cutLengthMm: number;
  pierceCount: number;
  batchSize: number;
  waterjetRate?: MHRRateInput;
  abrasivePricePerKg?: number | null;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
  cuttingSecFromCalculator?: number;
  activeCuttingSecFromCalculator?: number;
  calculatorId?: string | null;
  calculatorVersion?: number | null;
  physicsGap?: PhysicsGap | null;
  confidence?: ConfidenceLevel;
  abrasiveKgPerMin?: number;
  setupMin?: number;
  nozzleRate?: { costPerHr: number; dataFound: boolean };
  dlrPerHr?: number;
  qairPerHr?: number;
  inspTimeMin?: number;
  samplingRate?: number;
  yieldPct?: number;
  netMatCost?: number;
  netWeightKg?: number;
  scrapPricePerKg?: number;
}

interface WaterjetResult {
  processLines: ProcessLineCost[];
  cuttingMin: number;
  abrasiveCost: number;
  warnings: string[];
}

export const WATERJET_REFERENCE_MACHINE = 'Flow Mach 2 1313b';

export function waterjetSpeedFactor(
  machineTubeMm: number | null,
  referenceTubeMm: number | null,
): number | null {
  if (
    machineTubeMm == null ||
    referenceTubeMm == null ||
    machineTubeMm <= 0 ||
    referenceTubeMm <= 0
  )
    return null;
  return machineTubeMm / referenceTubeMm;
}

export function waterjetMissingInputs(input: {
  machineName: string | null | undefined;
  hasCuttingSpeed: boolean;
  speedFactor: number | null;
  nozzleDelaySec: number | null;
  leadInMm: number | null;
  adjustmentFactor: number | null;
}): string | null {
  if (!input.machineName) {
    return 'no waterjet machine could be selected for this part, so there is no machine pierce time to read; see the capability warning for the thickness and bed size that ruled every machine out';
  }
  if (input.nozzleDelaySec == null)
    return `${input.machineName} has no nozzle_delay_s on file (machine library)`;
  if (!input.hasCuttingSpeed)
    return 'no sm_lookup_waterjet_cut cutting speed for this material and thickness';
  if (input.speedFactor == null)
    return `${input.machineName} or the reference machine ${WATERJET_REFERENCE_MACHINE} has no mixing_tube_diameter_mm on file (machine library)`;
  if (input.leadInMm == null)
    return 'variable standardWaterjetCutLeadInAmount is not staged';
  if (input.adjustmentFactor == null)
    return 'variable waterjetCutTimeAdjustmentFactor is not staged';
  return null;
}

export function computeWaterjetCost(input: WaterjetInput): WaterjetResult {
  const warnings: string[] = [];
  if (input.sheetThicknessMm === 0)
    warnings.push(
      'Waterjet: thickness 0 — cutting speed lookup cannot resolve without a real thickness',
    );

  const rate = input.waterjetRate ?? noRateFallback('waterjet');

  let totalSec = 0;
  let cuttingSec = 0;
  let physicsGap: PhysicsGap | undefined;
  if (
    typeof input.cuttingSecFromCalculator === 'number' &&
    Number.isFinite(input.cuttingSecFromCalculator)
  ) {
    totalSec = input.cuttingSecFromCalculator;
    cuttingSec = input.activeCuttingSecFromCalculator ?? input.cuttingSecFromCalculator;
  } else if (input.cutLengthMm > 0 || input.pierceCount > 0) {
    physicsGap = input.physicsGap ?? {
      gapType: 'unsupported_operation',
      process: 'Waterjet Cutting',
      machineClass: 'waterjet',
      reason:
        'Not priced: the Sheet Metal - Waterjet Cutting Manufacturing calculator returned no cycle time and reported no gap (unexpected; check resolvePhysicsQuantity).',
    };
  }
  const cuttingMin = totalSec / 60;

  if (input.abrasivePricePerKg == null && cuttingSec > 0) {
    warnings.push(
      'Waterjet: no garnet abrasive price in consumable_prices for this location — abrasive cost excluded from quote; add a consumable_prices row to price it',
    );
  }
  const abrasivePricePerKg = input.abrasivePricePerKg ?? 0;
  if (input.abrasiveKgPerMin == null && cuttingSec > 0) {
    warnings.push(
      'Waterjet: abrasive consumption rate from fallback — seed sm_lookup_waterjet_abrasive_rate for this pump tier',
    );
  }
  const abrasiveKgPerMin = input.abrasiveKgPerMin ?? WATERJET_ABRASIVE_KG_PER_MIN;
  const abrasiveCost = r2((cuttingSec / 60) * abrasiveKgPerMin * abrasivePricePerKg);

  const setup = resolveSetupMinutes({
    process: 'Waterjet Cutting',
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
    yieldPct: resolveYieldPct(input.yieldPct, 'Waterjet', warnings),
    netMatCost: input.netMatCost ?? 0,
    netWeightKg: input.netWeightKg ?? 0,
    scrapPricePerKg: input.scrapPricePerKg ?? 0,
  });

  const processLines: ProcessLineCost[] = [
    buildCuttingProcessLine({
      process: 'Waterjet Cutting',
      processIdentity: input.processIdentity,
      setupTimeMin: setup.setupMin,
      setupTimeSource: setup.source,
      setupCost: t.setupCost,
      runCost: t.machineCost + t.laborCost,
      totalCost: t.total,
      cycleTimeMin: cuttingMin,
      rate,
      extra: {
        labourRate: rate.labourRate ?? null,
        ...(input.calculatorId ? { calculatorId: input.calculatorId } : {}),
        ...(input.calculatorVersion != null
          ? { calculatorVersion: input.calculatorVersion }
          : {}),
        ...(physicsGap ? { physicsGap } : {}),
        ...(input.confidence ? { confidence: input.confidence } : {}),
      },
    }),
  ];

  if (input.nozzleRate?.dataFound && cuttingSec > 0) {
    const nozzleCost = r2((cuttingSec / 3600) * input.nozzleRate.costPerHr);
    processLines.push({
      process: 'Nozzle Wear',
      setupCost: 0,
      runCost: nozzleCost,
      totalCost: nozzleCost,
      cycleTimeMin: 0,
      hourlyRate: 0,
      rateSource: 'consumable_allowance',
      machineClass: rate.machineClass,
      machineName: null,
      commodityCode: null,
    });
  } else if (cuttingSec > 0) {
    warnings.push(
      'Waterjet: no nozzle-wear rate seeded — nozzle cost excluded from quote',
    );
  }

  if (abrasiveCost > 0) {
    processLines.push({
      process: 'Waterjet Abrasive',
      setupCost: 0,
      runCost: abrasiveCost,
      totalCost: abrasiveCost,
      cycleTimeMin: 0,
      hourlyRate: 0,
      rateSource: 'consumable_allowance',
      machineClass: rate.machineClass,
      machineName: null,
      commodityCode: null,
    });
  }

  return {
    processLines,
    cuttingMin,
    abrasiveCost,
    warnings,
  };
}

export class WaterjetEngine extends BaseCuttingEngine {
  readonly machineClass = 'waterjet';
  readonly processFamily = 'sheet_metal_cutting';
  readonly processLabel = 'Waterjet Cutting';

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    return computeWaterjetCost({
      sheetThicknessMm: context.sheetThicknessMm,
      cutLengthMm: context.cutLengthMm,
      pierceCount: context.pierceCount,
      batchSize: context.batchSize,
      waterjetRate: context.rate,
      abrasivePricePerKg: context.abrasivePricePerKg,
      abrasiveKgPerMin: context.abrasiveKgPerMin,
      setupMin: context.opSetupMin,
      nozzleRate: context.nozzleRate,
      processIdentity: context.processIdentity,
      dlrPerHr: context.dlrPerHr,
      qairPerHr: context.qairPerHr,
      inspTimeMin: context.inspTimeMin,
      samplingRate: context.samplingRate,
      yieldPct: context.yieldPct,
      netMatCost: context.netMatCost,
      netWeightKg: context.netWeightKg,
      scrapPricePerKg: context.scrapPricePerKg,
      cuttingSecFromCalculator: context.cuttingSecFromCalculator,
      activeCuttingSecFromCalculator: context.activeCuttingSecFromCalculator,
      calculatorId: context.calculatorId,
      calculatorVersion: context.calculatorVersion,
      physicsGap: context.physicsGap,
      confidence: context.confidence,
    });
  }
}

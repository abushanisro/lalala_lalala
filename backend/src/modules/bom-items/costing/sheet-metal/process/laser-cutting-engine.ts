import {
  DEFAULT_YIELD_PCT,
  resolveYieldPct,
} from '../../shared/core/default-rates.constants';
import type { MHRRateInput } from '../../shared/core/cost-engine';
import type {
  ProcessLineCost,
  PhysicsGap,
  ConfidenceLevel,
} from '../../../dto/cost-breakdown.dto';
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

export interface LaserCuttingInput {
  cutLengthMm: number;
  pierceCount: number;
  batchSize: number;
  grade: string | null;
  laserRate?: MHRRateInput;
  sheetThicknessMm: number;
  cuttingSecFromCalculator?: number;
  calculatorId?: string | null;
  calculatorVersion?: number | null;
  physicsGap?: PhysicsGap | null;
  confidence?: ConfidenceLevel;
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

interface LaserCuttingResult {
  processLines: ProcessLineCost[];
  cuttingMin: number;
  warnings: string[];
}

export function computeLaserCuttingCost(input: LaserCuttingInput): LaserCuttingResult {
  const warnings: string[] = [];
  if (input.cutLengthMm <= 0 && input.pierceCount <= 0) {
    return { processLines: [], cuttingMin: 0, warnings };
  }

  let totalLaserSec: number;
  if (
    typeof input.cuttingSecFromCalculator === 'number' &&
    Number.isFinite(input.cuttingSecFromCalculator)
  ) {
    totalLaserSec = input.cuttingSecFromCalculator;
  } else if (input.physicsGap) {
    const gap = input.physicsGap;
    warnings.push(
      gap.gapType === 'missing_lookup'
        ? `Laser cutting cycle time unavailable — ${gap.requiredAction}`
        : `Laser cutting cycle time unavailable — ${gap.reason}`,
    );
    totalLaserSec = 0;
  } else {
    warnings.push(
      'Laser cutting cycle time unavailable — no calculator result and no reported gap (unexpected; check resolvePhysicsQuantity).',
    );
    totalLaserSec = 0;
  }
  const cuttingMin = totalLaserSec / 60;
  const rate = input.laserRate ?? noRateFallback('fiber_laser');
  const setup = resolveSetupMinutes({
    process: 'Laser Cutting',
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
    yieldPct: resolveYieldPct(input.yieldPct, 'Laser Cutting', warnings),
    netMatCost: input.netMatCost ?? 0,
    netWeightKg: input.netWeightKg ?? 0,
    scrapPricePerKg: input.scrapPricePerKg ?? 0,
  });

  return {
    processLines: [
      buildCuttingProcessLine({
        process: 'Laser Cutting',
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
          ...(input.physicsGap ? { physicsGap: input.physicsGap } : {}),
          ...(input.confidence ? { confidence: input.confidence } : {}),
        },
      }),
    ],
    cuttingMin,
    warnings,
  };
}

export class LaserCuttingEngine extends BaseCuttingEngine {
  readonly machineClass = 'fiber_laser';
  readonly processFamily = 'sheet_metal_cutting';
  readonly processLabel = 'Laser Cutting';

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    const result = computeLaserCuttingCost({
      cutLengthMm: context.cutLengthMm,
      pierceCount: context.pierceCount,
      batchSize: context.batchSize,
      grade: context.grade,
      laserRate: context.rate,
      sheetThicknessMm: context.sheetThicknessMm,
      cuttingSecFromCalculator: context.cuttingSecFromCalculator,
      calculatorId: context.calculatorId,
      calculatorVersion: context.calculatorVersion,
      physicsGap: context.physicsGap,
      confidence: context.confidence,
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
    return { ...result, abrasiveCost: 0 };
  }
}

export class Co2LaserCuttingEngine extends BaseCuttingEngine {
  readonly machineClass = 'co2_laser';
  readonly processFamily = 'sheet_metal_cutting';
  readonly processLabel = 'Laser Cutting';

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    const result = computeLaserCuttingCost({
      cutLengthMm: context.cutLengthMm,
      pierceCount: context.pierceCount,
      batchSize: context.batchSize,
      grade: context.grade,
      laserRate: context.rate,
      sheetThicknessMm: context.sheetThicknessMm,
      cuttingSecFromCalculator: context.cuttingSecFromCalculator,
      calculatorId: context.calculatorId,
      calculatorVersion: context.calculatorVersion,
      physicsGap: context.physicsGap,
      confidence: context.confidence,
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
    return { ...result, abrasiveCost: 0 };
  }
}

export class ThreeDLaserCuttingEngine extends BaseCuttingEngine {
  readonly machineClass = 'laser_3d';
  readonly processFamily = 'sheet_metal_cutting';
  readonly processLabel = 'Laser Cutting';

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    const result = computeLaserCuttingCost({
      cutLengthMm: context.cutLengthMm,
      pierceCount: context.pierceCount,
      batchSize: context.batchSize,
      grade: context.grade,
      laserRate: context.rate,
      sheetThicknessMm: context.sheetThicknessMm,
      cuttingSecFromCalculator: context.cuttingSecFromCalculator,
      calculatorId: context.calculatorId,
      calculatorVersion: context.calculatorVersion,
      physicsGap: context.physicsGap,
      confidence: context.confidence,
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
    return { ...result, abrasiveCost: 0 };
  }
}

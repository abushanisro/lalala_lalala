import { resolveYieldPct } from '../../shared/core/default-rates.constants';
import type { MHRRateInput } from '../../shared/core/cost-engine';
import type { ProcessLineCost } from '../../../dto/cost-breakdown.dto';
import type {
  CuttingProcessContext,
  CuttingProcessResult,
} from '../../shared/core/manufacturing-process.types';
import { noRateFallback, eMithranTerms } from '../../shared/core/engine-kernel';
import { resolveSetupMinutes } from '../../shared/core/engine-kernel';
import {
  BaseCuttingEngine,
  buildCuttingProcessLine,
} from '../../shared/core/engine-orchestrator';

export interface PressStrokeInput {
  numberOfStrokes: number;
  batchSize: number;
  partWeightKg?: number;
  pressRate?: MHRRateInput;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
  setupMin?: number;
  progressiveDieSetupMinFromMachine?: number | null;
  dlrPerHr?: number;
  qairPerHr?: number;
  inspTimeMin?: number;
  samplingRate?: number;
  yieldPct?: number;
  netMatCost?: number;
  netWeightKg?: number;
  scrapPricePerKg?: number;
}

export interface PressStrokeResult {
  processLines: ProcessLineCost[];
  cuttingMin: number;
  abrasiveCost: number;
  warnings: string[];
}

export function computePressStrokeCost(
  processLabel: string,
  machineClass:
    | 'standard_press'
    | 'tandem_press'
    | 'progressive_die_press'
    | 'shear'
    | 'compression_molding'
    | 'reaction_injection_molding',
  input: PressStrokeInput,
): PressStrokeResult {
  const warnings: string[] = [];
  const rate = input.pressRate ?? noRateFallback(machineClass);

  let cycleMin = 0;
  if (rate.pressCycleTimeS != null && input.numberOfStrokes > 0) {
    const handlingSec =
      rate.handlingConstS != null &&
      rate.handlingMassCoeffSPerKg != null &&
      input.partWeightKg != null
        ? rate.handlingConstS + rate.handlingMassCoeffSPerKg * input.partWeightKg
        : 0;
    cycleMin = (rate.pressCycleTimeS * input.numberOfStrokes + handlingSec) / 60;
  } else if (rate.machineName == null || rate.rate <= 0) {
    warnings.push(
      `${processLabel}: no capable machine on file for this part in this location, so no ` +
        `machine was selected and no cycle time could be resolved. This is a machine ` +
        `capability/rate gap, not missing press_cycle_time_s — check the capability limits ` +
        `(thickness, bed, press force) on the candidate machines.`,
    );
  } else if (input.numberOfStrokes <= 0) {
    warnings.push(
      `${processLabel}: no stroke count was derived for this part, so no cycle time could be ` +
        `resolved for ${rate.machineName}.`,
    );
  } else {
    warnings.push(
      `${processLabel}: no real press_cycle_time_s on file for ${rate.machineName} — cycle time is $0 until real data is added for it, not an estimate`,
    );
  }

  const progressiveDieMachineSetupHr =
    machineClass === 'progressive_die_press' &&
    input.progressiveDieSetupMinFromMachine != null
      ? input.progressiveDieSetupMinFromMachine / 60
      : null;
  const setup = resolveSetupMinutes({
    process: processLabel,
    machineSetupTimeHr: rate.setupTimeHr ?? progressiveDieMachineSetupHr,
    operationSetupMin: input.setupMin,
    machineName: rate.machineName,
  });
  const setupMin = setup.setupMin;
  const setupSource = setup.source;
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
    yieldPct: resolveYieldPct(input.yieldPct, 'Press Stroke', warnings),
    netMatCost: input.netMatCost ?? 0,
    netWeightKg: input.netWeightKg ?? 0,
    scrapPricePerKg: input.scrapPricePerKg ?? 0,
  });

  const processLines: ProcessLineCost[] = [
    buildCuttingProcessLine({
      process: processLabel,
      processIdentity: input.processIdentity,
      setupTimeMin: setupMin,
      setupTimeSource: setupSource,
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

export class PressStrokeEngine extends BaseCuttingEngine {
  readonly machineClass: 'standard_press' | 'tandem_press' | 'progressive_die_press';
  readonly processFamily = 'sheet_metal_forming';
  readonly processLabel: string;

  constructor(
    machineClass: 'standard_press' | 'tandem_press' | 'progressive_die_press',
    processLabel: string,
  ) {
    super();
    this.machineClass = machineClass;
    this.processLabel = processLabel;
  }

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    return computePressStrokeCost(this.processLabel, this.machineClass, {
      numberOfStrokes: 1,
      batchSize: context.batchSize,
      partWeightKg: context.partWeightKg,
      pressRate: context.rate,
      processIdentity: context.processIdentity,
      setupMin: context.opSetupMin,
      progressiveDieSetupMinFromMachine: context.progressiveDieSetupMinFromMachine,
      dlrPerHr: context.dlrPerHr,
      qairPerHr: context.qairPerHr,
      inspTimeMin: context.inspTimeMin,
      samplingRate: context.samplingRate,
      yieldPct: context.yieldPct,
      netMatCost: context.netMatCost,
      netWeightKg: context.netWeightKg,
      scrapPricePerKg: context.scrapPricePerKg,
    });
  }
}

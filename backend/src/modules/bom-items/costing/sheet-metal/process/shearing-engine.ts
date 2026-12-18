import { SHEARING_CUTS_PER_BLANK } from '../../shared/core/default-rates.constants';
import { computePressStrokeCost } from './press-stroke-engine';
import type {
  CuttingProcessContext,
  CuttingProcessResult,
} from '../../shared/core/manufacturing-process.types';
import { BaseCuttingEngine } from '../../shared/core/engine-orchestrator';

export class ShearingEngine extends BaseCuttingEngine {
  readonly machineClass = 'shear';
  readonly processFamily = 'sheet_metal_cutting';
  readonly processLabel = 'Shearing';

  computeCost(context: CuttingProcessContext): CuttingProcessResult {
    return computePressStrokeCost('Shearing', 'shear', {
      numberOfStrokes: SHEARING_CUTS_PER_BLANK,
      batchSize: context.batchSize,
      partWeightKg: context.partWeightKg,
      pressRate: context.rate,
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
  }
}

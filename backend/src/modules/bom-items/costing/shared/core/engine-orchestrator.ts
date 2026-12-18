import type { ProcessLineCost } from '../../../dto/cost-breakdown.dto';
import type { MHRRateInput } from './cost-engine';
import type {
  CapabilityCheck,
  PartGeometryForCapability,
} from '../capability/machine-capability';
import { checkMachineCapability } from '../capability/machine-capability';
import type { MachineCapability } from '../capability/machine-selection/seed-registry';
import type {
  ManufacturingProcessEngine,
  CuttingProcessContext,
  CuttingProcessResult,
} from './manufacturing-process.types';
import type { MachineClass } from './default-rates.constants';
import { r2 } from './engine-kernel';

export abstract class BaseCuttingEngine implements ManufacturingProcessEngine {
  abstract readonly machineClass: MachineClass;
  abstract readonly processFamily: string;

  checkCapability(
    geometry: PartGeometryForCapability,
    commodityCode: string | null,
    realCapability?: MachineCapability | null,
    capabilitySource?: 'imported' | 'seed' | 'default_class',
  ): CapabilityCheck {
    return checkMachineCapability(
      this.machineClass,
      commodityCode,
      geometry,
      realCapability,
      capabilitySource,
    );
  }

  abstract computeCost(context: CuttingProcessContext): CuttingProcessResult;
}

interface CuttingProcessLineInput {
  process: string;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
  setupCost: number;
  runCost: number;
  cycleTimeMin: number;
  rate: MHRRateInput;
  totalCost?: number;
  setupTimeMin?: number;
  setupTimeSource?: 'calculator' | 'machine' | 'operation_lookup' | 'workholder' | 'none';
  extra?: Partial<ProcessLineCost>;
}

export function buildCuttingProcessLine(input: CuttingProcessLineInput): ProcessLineCost {
  const setupCost = input.setupCost;
  const runCost = input.runCost;
  return {
    process: input.process,
    ...(input.processIdentity
      ? {
          processGroup: input.processIdentity.processGroup,
          processRoute: input.processIdentity.processRoute,
          operation: input.processIdentity.operation,
        }
      : {}),
    setupCost,
    runCost,
    totalCost: input.totalCost ?? setupCost + runCost,
    cycleTimeMin: r2(input.cycleTimeMin),
    ...(input.setupTimeMin !== undefined ? { setupTimeMin: r2(input.setupTimeMin) } : {}),
    ...(input.setupTimeSource ? { setupTimeSource: input.setupTimeSource } : {}),
    ...(input.rate.operators != null ? { operators: input.rate.operators } : {}),
    hourlyRate: input.rate.rate,
    rateSource: input.rate.source,
    machineClass: input.rate.machineClass,
    machineName: input.rate.machineName,
    commodityCode: input.rate.commodityCode,
    ...input.extra,
  };
}

import {
  computeTurningCostSummary,
  checkMachiningCapability,
  type MachiningCostInput,
  type MachineClassId,
  type MachiningCapabilityResult,
} from './cost-machining-engine';
import type { CostSummaryDto } from '../../../dto/cost-breakdown.dto';
import type { ManufacturingProcessEngine } from '../../shared/core/manufacturing-process.types';
import type { MachiningCapabilityGeometry } from './milling-registry-engine';
import type { MachineClass } from '../../shared/core/default-rates.constants';

export class TurningEngine implements ManufacturingProcessEngine<
  MachiningCostInput,
  CostSummaryDto,
  MachiningCapabilityGeometry,
  MachiningCapabilityResult
> {
  readonly machineClass: MachineClass;
  readonly processFamily = 'turning';

  constructor(machineClass: string) {
    this.machineClass = machineClass as MachineClass;
  }

  checkCapability(geometry: MachiningCapabilityGeometry): MachiningCapabilityResult {
    return checkMachiningCapability(
      this.machineClass as MachineClassId,
      geometry.maxLength,
      geometry.maxWidth,
      geometry.maxHeight,
      geometry.weightKg,
    );
  }

  computeCost(context: MachiningCostInput): CostSummaryDto {
    return computeTurningCostSummary(context, this.machineClass as MachineClassId);
  }
}

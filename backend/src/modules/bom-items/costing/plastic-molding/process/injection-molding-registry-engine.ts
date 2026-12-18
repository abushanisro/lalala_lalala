import {
  computeInjectionMoldedCostSummary,
  type InjectionMoldingCostInput,
} from './cost-injection-molding-engine';
import type { IMProcessTree } from './process-tree';
import type { CostSummaryDto } from '../../../dto/cost-breakdown.dto';
import type { CapabilityCheck } from '../../shared/capability/machine-capability';
import type { ManufacturingProcessEngine } from '../../shared/core/manufacturing-process.types';

export class InjectionMoldingEngine implements ManufacturingProcessEngine<
  InjectionMoldingCostInput,
  CostSummaryDto & { processTree: IMProcessTree },
  Record<string, never>,
  CapabilityCheck
> {
  readonly machineClass = 'injection_molding' as const;
  readonly processFamily = 'injection_molding';

  checkCapability(): CapabilityCheck {
    return {
      capable: true,
      confidence: 'low',
      reasonCodes: [],
      reasons: [
        'Injection Molding capability is evaluated per-machine-candidate via evaluateIMCandidate/selectIMmachinesByTier, not through this registry-level check.',
      ],
      estimatedTonnage: null,
    };
  }

  computeCost(
    context: InjectionMoldingCostInput,
  ): CostSummaryDto & { processTree: IMProcessTree } {
    return computeInjectionMoldedCostSummary(context);
  }
}

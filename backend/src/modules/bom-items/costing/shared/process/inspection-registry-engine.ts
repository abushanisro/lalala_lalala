import {
  finalizeInspectionLine,
  type InspectionInput,
  type InspectionPlan,
  type InspectionResolvedTime,
  type InspectionResult,
} from './inspection-engine';
import type { CapabilityCheck } from '../capability/machine-capability';
import type { ManufacturingProcessEngine } from '../core/manufacturing-process.types';

interface InspectionContext {
  input: InspectionInput;
  plan: InspectionPlan;
  resolved: InspectionResolvedTime;
}

export class InspectionRegistryEngine implements ManufacturingProcessEngine<
  InspectionContext,
  InspectionResult,
  Record<string, never>,
  CapabilityCheck
> {
  readonly machineClass = 'cmm' as const;
  readonly processFamily = 'inspection';

  checkCapability(): CapabilityCheck {
    return {
      capable: true,
      confidence: 'low',
      reasonCodes: [],
      reasons: [
        'Inspection resource/method capability is resolved via planInspection() + resolveCmmSpecificRate/resolveGenericInspectionRate, not through this registry-level check.',
      ],
      estimatedTonnage: null,
    };
  }

  computeCost(context: InspectionContext): InspectionResult {
    return finalizeInspectionLine(context.input, context.plan, context.resolved);
  }
}

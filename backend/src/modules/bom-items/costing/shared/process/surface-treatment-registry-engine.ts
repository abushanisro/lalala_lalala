import { computeSurfaceTreatmentLine } from './cost-surface-treatment';
import type { SurfaceTreatmentDbRate } from '../core/default-rates.constants';
import type { ProcessLineCost } from '../../../dto/cost-breakdown.dto';
import type { CapabilityCheck } from '../capability/machine-capability';
import type { ManufacturingProcessEngine } from '../core/manufacturing-process.types';

interface SurfaceTreatmentContext {
  surfaceTreatment: string | null;
  surfaceAreaMm2: number;
  batchSize: number;
  location: string;
  dbRate?: SurfaceTreatmentDbRate | null;
}

interface SurfaceTreatmentResult {
  processLines: ProcessLineCost[];
  warnings: string[];
}

export class SurfaceTreatmentEngine implements ManufacturingProcessEngine<
  SurfaceTreatmentContext,
  SurfaceTreatmentResult,
  Record<string, never>,
  CapabilityCheck
> {
  readonly machineClass = 'surface_treatment' as const;
  readonly processFamily = 'surface_treatment';

  checkCapability(): CapabilityCheck {
    return {
      capable: true,
      confidence: 'low',
      reasonCodes: [],
      reasons: [],
      estimatedTonnage: null,
    };
  }

  computeCost(context: SurfaceTreatmentContext): SurfaceTreatmentResult {
    const warnings: string[] = [];
    const line = computeSurfaceTreatmentLine(
      context.surfaceTreatment,
      context.surfaceAreaMm2,
      context.batchSize,
      context.location,
      warnings,
      context.dbRate,
    );
    return { processLines: line ? [line] : [], warnings };
  }
}

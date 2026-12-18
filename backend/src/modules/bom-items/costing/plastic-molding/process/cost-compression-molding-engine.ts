import {
  computePressStrokeCost,
  type PressStrokeResult,
} from '../../sheet-metal/process/press-stroke-engine';
import type { MHRRateInput } from '../../shared/core/cost-engine';
import {
  type ReferenceCalculators,
  withFieldOverrides,
  type CalculatorFieldOverrides,
} from '../../shared/calculators/reference-calculator';
import { runCompressionCycleTime } from '../calculators/plastic-cycle-time';
import type { MachineRecord, MaterialRecord } from '../calculators/plastic-input-sources';

interface CompressionMoldingCostInput {
  batchSize: number;
  partWeightKg?: number;
  rate: MHRRateInput;
  cureTimeMinFromMaterial?: number | null;
  machineRecord?: MachineRecord | null;
  materialRecord?: MaterialRecord | null;
  calculators?: ReferenceCalculators | null;
  calculatorOverrides?: CalculatorFieldOverrides | null;
  dlrPerHr?: number;
  qairPerHr?: number;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
}

export function computeCompressionMoldingCost(
  input: CompressionMoldingCostInput,
): PressStrokeResult {
  const realCureTimeSec =
    input.cureTimeMinFromMaterial != null ? input.cureTimeMinFromMaterial * 60 : null;

  const cycle = runCompressionCycleTime(
    {
      pressCycleTimeS: input.rate.pressCycleTimeS ?? null,
      cureTimeMin: input.cureTimeMinFromMaterial ?? null,
      machine: input.machineRecord ?? null,
      material: input.materialRecord ?? null,
    },
    withFieldOverrides(input.calculators, input.calculatorOverrides) ?? null,
  );
  const effectiveRate: MHRRateInput = {
    ...input.rate,
    pressCycleTimeS: cycle.derivable ? cycle.cycleSec : null,
  };

  const result = computePressStrokeCost('Compression Molding', 'compression_molding', {
    numberOfStrokes: 1,
    batchSize: input.batchSize,
    partWeightKg: input.partWeightKg,
    pressRate: effectiveRate,
    setupMin: input.rate.setupTimeHr != null ? input.rate.setupTimeHr * 60 : undefined,
    processIdentity: input.processIdentity,
    dlrPerHr: input.dlrPerHr,
    qairPerHr: input.qairPerHr,
  });

  if (cycle.derivable) {
    const line = result.processLines[0];
    if (line) {
      line.calculationTrace = cycle.trace;
      if (Object.keys(cycle.lookups).length > 0) line.lookupMatches = cycle.lookups;
      if (cycle.calculator.id) line.calculatorId = cycle.calculator.id;
      line.calculatorName = cycle.calculator.name;
      if (cycle.calculator.version != null)
        line.calculatorVersion = cycle.calculator.version;
    }
  } else if (input.rate.pressCycleTimeS != null) {
    result.warnings = result.warnings.filter(
      (w) => !w.includes('no real press_cycle_time_s on file'),
    );
    result.warnings.push(
      cycle.calculatorProblem
        ? `Compression Molding cycle time not derivable: ${cycle.calculatorProblem}.`
        : `Compression Molding cycle time not derivable: missing ${cycle.missing.join('; ')}.`,
    );
  }

  if (cycle.derivable) {
    result.warnings.push(
      realCureTimeSec != null
        ? `Compression Molding cycle time includes real cure time (${input.cureTimeMinFromMaterial} min) for this material, plus real press open/close motion.`
        : 'Compression Molding cycle time reflects only real press open/close motion — ' +
            'no real cure-time data on file for this material; total cycle time is understated ' +
            'until real data is sourced, not fabricated to fill the gap.',
    );
  }

  return result;
}

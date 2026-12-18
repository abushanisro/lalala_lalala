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
import { runRimCycleTime } from '../calculators/plastic-cycle-time';
import type { MachineRecord, MaterialRecord } from '../calculators/plastic-input-sources';

interface ReactionInjectionMoldingCostInput {
  batchSize: number;
  partWeightKg?: number;
  rate: MHRRateInput;
  cureTimeMinFromMaterial?: number | null;
  partVolumeMm3?: number | null;
  injectionRateMm3PerS?: number | null;
  machineRecord?: MachineRecord | null;
  materialRecord?: MaterialRecord | null;
  calculators?: ReferenceCalculators | null;
  calculatorOverrides?: CalculatorFieldOverrides | null;
  dlrPerHr?: number;
  qairPerHr?: number;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
}

export function computeReactionInjectionMoldingCost(
  input: ReactionInjectionMoldingCostInput,
): PressStrokeResult {
  const realCureTimeSec =
    input.cureTimeMinFromMaterial != null ? input.cureTimeMinFromMaterial * 60 : null;

  const cycle = runRimCycleTime(
    {
      machineCycleTimeS: input.rate.pressCycleTimeS ?? null,
      partVolumeMm3: input.partVolumeMm3 ?? null,
      injectionRateMm3PerS: input.injectionRateMm3PerS ?? null,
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

  const result = computePressStrokeCost(
    'Reaction Injection Molding',
    'reaction_injection_molding',
    {
      numberOfStrokes: 1,
      batchSize: input.batchSize,
      partWeightKg: input.partWeightKg,
      pressRate: effectiveRate,
      setupMin: input.rate.setupTimeHr != null ? input.rate.setupTimeHr * 60 : undefined,
      processIdentity: input.processIdentity,
      dlrPerHr: input.dlrPerHr,
      qairPerHr: input.qairPerHr,
    },
  );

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
        ? `Reaction Injection Molding cycle time not derivable: ${cycle.calculatorProblem}.`
        : `Reaction Injection Molding cycle time not derivable: missing ${cycle.missing.join('; ')}.`,
    );
  }

  if (cycle.derivable) {
    result.warnings.push(
      realCureTimeSec != null
        ? `Reaction Injection Molding cycle time = machine dry cycle + fill time (part volume over the machine injection rate, F-19) + real cure/reaction time (${input.cureTimeMinFromMaterial} min) ` +
            'for this material. Runner volume, mix-head purge and handling are not modelled.'
        : 'Reaction Injection Molding cycle time = machine dry cycle + fill time (part volume over the machine injection rate, F-19) ' +
            '— no real cure/reaction-time data on file for this material; total cycle time is ' +
            'understated until real data is sourced, not fabricated to fill the gap.',
    );
  }

  return result;
}

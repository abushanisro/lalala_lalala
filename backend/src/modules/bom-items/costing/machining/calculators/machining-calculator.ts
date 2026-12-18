import {
  CYCLE_TIME_FIELD,
  runReferenceCalculator,
  type CalcRun,
  type CalcSeed,
  type LookupMatch,
  type ReferenceCalcRun,
  type ReferenceCalculatorDef,
  type ReferenceCalculatorField,
  type ReferenceCalculators,
} from '../../shared/calculators/reference-calculator';

export { CYCLE_TIME_FIELD };
export type { CalcRun, CalcSeed, LookupMatch };
export type MachiningCalculatorField = ReferenceCalculatorField;
export type MachiningCalculators = ReferenceCalculators;

export function runMachiningCalculator(
  calculators: MachiningCalculators | null | undefined,
  operation: string,
  seeds: Record<string, CalcSeed>,
): ReferenceCalcRun {
  return runReferenceCalculator(calculators, operation, seeds);
}

export interface PlannedRun {
  operation: string;
  seeds: Record<string, CalcSeed>;
  calculators?: MachiningCalculators;
  label?: string;
  lookupMissing?: string[];
}

export function runPlanned(
  calculators: MachiningCalculators | null | undefined,
  plan: PlannedRun,
  machine: Record<string, CalcSeed> = {},
): ReferenceCalcRun {
  const run = runReferenceCalculator(plan.calculators ?? calculators, plan.operation, {
    ...plan.seeds,
    ...machine,
  });
  return run.missing.length > 0 && plan.lookupMissing?.length
    ? { ...run, missing: [...plan.lookupMissing, ...run.missing] }
    : run;
}

import type { CalculationTraceStep, SourceRef } from '../../../dto/cost-breakdown.dto';
import type { CadEvidenceKey } from '../cad-evidence';
import type { CalcSeed } from './reference-calculator';

export const BATCH_SIZE_REF: SourceRef = { kind: 'costingInput', field: 'batchSize' };

export const batchSizeSeed = (batchSize: number, source = 'batch size'): CalcSeed => ({
  value: batchSize,
  source,
  ref: BATCH_SIZE_REF,
});

const round = (v: number): number =>
  Math.abs(v) >= 100 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000;

export function inputStep(
  label: string,
  unit: string | null,
  value: number | string,
  source: string,
  ref?: SourceRef,
): CalculationTraceStep {
  return {
    fieldName: label,
    displayLabel: unit ? `${label} (${unit})` : label,
    kind: 'input',
    value: typeof value === 'number' ? round(value) : value,
    unit,
    source,
    ...(ref ? { ref } : {}),
  };
}

export function seedStep(
  label: string,
  unit: string | null,
  seed: CalcSeed,
): CalculationTraceStep {
  return inputStep(label, unit, seed.value, seed.source, seed.ref);
}

export function resultStep(
  label: string,
  unit: string | null,
  value: number,
  formula: string,
): CalculationTraceStep {
  return {
    fieldName: label,
    displayLabel: unit ? `${label} (${unit})` : label,
    kind: 'calculated',
    value: round(value),
    unit,
    formula,
    stepType: 'physics',
  };
}

export function calculationRef(
  name: string,
  steps: CalculationTraceStep[],
  evidence: CadEvidenceKey | null = null,
): SourceRef {
  return { kind: 'calculation', name, evidence, steps };
}

export function derivedSeed(
  value: number,
  source: string,
  name: string,
  steps: CalculationTraceStep[],
  evidence: CadEvidenceKey | null = null,
): CalcSeed {
  return { value, source, ref: calculationRef(name, steps, evidence) };
}

export function runRef(
  name: string,
  run: { trace: readonly CalculationTraceStep[] } | null | undefined,
): SourceRef | undefined {
  return run && run.trace.length > 0 ? calculationRef(name, [...run.trace]) : undefined;
}

export function withSeedRef(seed: CalcSeed, ref: SourceRef | undefined): CalcSeed {
  return ref ? { ...seed, ref } : seed;
}

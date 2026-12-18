import type { CalculationTraceStep, SourceRef } from '../../../dto/cost-breakdown.dto';
import type { CalcSeed, LookupMatch } from './machining-calculator';

export const MACHINING_REFERENCE_DOMAIN = 'machining';

const VARIABLES_TABLE = 'variables';

export function machiningLookupRef(match: LookupMatch, column: string): SourceRef {
  if (match.table === VARIABLES_TABLE && typeof match.row.key === 'string') {
    return { kind: 'variable', domain: MACHINING_REFERENCE_DOMAIN, name: match.row.key };
  }
  return {
    kind: 'lookup',
    domain: MACHINING_REFERENCE_DOMAIN,
    table: match.table,
    column,
    row: match.row,
  };
}

export function rowKeys(
  row: Record<string, unknown>,
  columns: readonly string[],
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const c of columns) {
    const v = row[c];
    if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)))
      out[c] = v;
  }
  return out;
}

export function lookupSeed(
  value: number,
  source: string,
  match: LookupMatch,
  column: string,
): CalcSeed {
  return { value, source, lookup: true, match, ref: machiningLookupRef(match, column) };
}

export function variableSeed(value: number, key: string): CalcSeed {
  return lookupSeed(
    value,
    `variables: ${key}`,
    { table: VARIABLES_TABLE, row: { key } },
    'value',
  );
}

export function seedStep(
  label: string,
  unit: string | null,
  seed: CalcSeed,
): CalculationTraceStep {
  return {
    fieldName: label,
    displayLabel: unit ? `${label} (${unit})` : label,
    kind: 'input',
    value: round(seed.value),
    unit,
    source: seed.source,
    ...(seed.lookup ? { stepType: 'lookup' as const } : {}),
    ...(seed.ref ? { ref: seed.ref } : {}),
  };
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

export function calculationRef(name: string, steps: CalculationTraceStep[]): SourceRef {
  return { kind: 'calculation', name, evidence: null, steps };
}

function round(v: number): number {
  return Math.abs(v) >= 100 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000;
}

export function withSourceRef(seed: CalcSeed, ref: SourceRef | undefined): CalcSeed {
  return ref ? { ...seed, ref } : seed;
}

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

export function graphFeatureRef(
  feature: { id?: unknown; occurrences?: unknown },
  label: string,
  occurrences?: readonly number[],
): SourceRef | undefined {
  if (typeof feature.id !== 'string' || !feature.id) return undefined;
  const featureId = feature.id;
  const all = Array.isArray(feature.occurrences)
    ? feature.occurrences.map((_: unknown, i: number) => i)
    : [];
  const picked = occurrences ?? all;
  return {
    kind: 'features',
    label,
    features:
      picked.length > 0
        ? picked.map((occurrenceIndex) => ({ featureId, occurrenceIndex }))
        : [{ featureId }],
  };
}

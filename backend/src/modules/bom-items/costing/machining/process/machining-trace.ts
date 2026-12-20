import type { CalculationTraceStep, SourceRef } from '../../../dto/cost-breakdown.dto';
import type { CalcRun } from '../../shared/calculators/reference-calculator';

export function traceInput(
  label: string,
  value: number | string | null,
  unit: string | null,
  source: string,
  lookup = false,
): CalculationTraceStep {
  return {
    fieldName: label,
    displayLabel: label,
    kind: 'input',
    value: typeof value === 'number' ? round(value) : value,
    unit,
    source,
    ...(lookup ? { stepType: 'lookup' as const } : {}),
  };
}

export function traceCalc(
  label: string,
  value: number,
  unit: string | null,
  formula: string,
): CalculationTraceStep {
  return {
    fieldName: label,
    displayLabel: label,
    kind: 'calculated',
    value: round(value),
    unit,
    formula,
    stepType: 'physics',
  };
}

export function traceHasAssumption(trace: CalculationTraceStep[]): boolean {
  return trace.some(
    (s) =>
      s.kind === 'input' &&
      ((typeof s.source === 'string' && s.source.startsWith('Assumption')) ||
        s.ref?.kind === 'calculatorField'),
  );
}

export function prefixTrace(
  prefix: string,
  trace: CalculationTraceStep[],
): CalculationTraceStep[] {
  const group = prefix.replace(/\s*·\s*$/, '').trim();
  return trace.map((s) => ({
    ...s,
    fieldName: `${prefix} ${s.fieldName}`,
    displayLabel: `${prefix} ${s.displayLabel}`,
    group,
    groupField: s.groupField ?? s.fieldName,
  }));
}

function round(v: number): number {
  return Math.abs(v) >= 100 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000;
}

export function calculatorInputSteps(
  trace: readonly CalculationTraceStep[],
): CalculationTraceStep[] {
  const inputs = trace.filter((st) => st.kind === 'input');
  const groups = [
    ...new Set(inputs.map((st) => st.group).filter((g): g is string => !!g)),
  ];
  if (groups.length === 0) return inputs;
  const first = groups[0]!;
  const note =
    groups.length > 1
      ? ` · ${first}, the first of ${groups.length} groups (${groups.join(', ')})`
      : ` · ${first}`;
  return inputs
    .filter((st) => !st.group || st.group === first)
    .map((st) =>
      st.group
        ? {
            ...st,
            fieldName: st.groupField ?? st.fieldName,
            ...(st.source ? { source: `${st.source}${note}` } : {}),
          }
        : st,
    );
}

export function sumRuns(
  runs: readonly { label: string; run: CalcRun }[],
  total: string,
): CalcRun {
  if (runs.length === 1) return runs[0].run;
  const trace: CalculationTraceStep[] = [];
  const missing: string[] = [];
  const lookups: CalcRun['lookups'] = {};
  let sec = 0;
  let anyPriced = false;
  for (const { label, run } of runs) {
    trace.push(...prefixTrace(`${label} ·`, run.trace));
    missing.push(...run.missing.map((m) => `${m} (${label})`));
    Object.assign(lookups, run.lookups);
    if (run.sec != null) {
      sec += run.sec;
      anyPriced = true;
    }
  }
  if (anyPriced) trace.push(traceCalc(total, sec, 's', 'Sum of every group Cycle Time'));
  const first = runs.find((r) => r.run.calculatorId)?.run;
  return {
    sec: anyPriced ? sec : null,
    trace,
    missing,
    calculatorId: first?.calculatorId ?? null,
    calculatorVersion: first?.calculatorVersion ?? null,
    lookups,
  };
}

export function groupedRunsTrace(
  process: string,
  groups: readonly { label: string; trace: CalculationTraceStep[] }[],
  allowance: { label: string; sec: number; source: string; ref?: SourceRef },
  totalSec: number,
): CalculationTraceStep[] {
  if (groups.length === 0) return [];
  const multi = groups.length > 1;
  return [
    ...groups.flatMap((g) => (multi ? prefixTrace(`${g.label} ·`, g.trace) : g.trace)),
    {
      ...traceInput(allowance.label, allowance.sec, 's', allowance.source),
      ...(allowance.ref ? { ref: allowance.ref } : {}),
    },
    traceCalc(
      `${process} cycle time`,
      totalSec,
      's',
      `Sum over the groups of (Tool Change Time + No of Uses × Time per Use) + ${allowance.label}`,
    ),
  ];
}

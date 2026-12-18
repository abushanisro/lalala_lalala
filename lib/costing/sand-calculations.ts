import type { CalculationTraceStep } from '@/lib/api/hooks/useBOMItems';

export interface CalculatorRun {
  calculatorId: string | null;
  calculatorVersion: number | null;
  name: string;
  output: string;
  value: number | null;
  trace: CalculationTraceStep[];
  lookupMatches: Record<string, { table: string; row: Record<string, string | number> }>;
  missing: string[];
}

export interface CalculationEntry {
  key: string;
  title: string;
  result: string | null;
  trace: CalculationTraceStep[];
  calculatorId: string | null;
  calculatorVersion: number | null;
  missing: string[];
  noTraceReason: string | null;
}

export function splitSandRuns(runs: Record<string, CalculatorRun> | undefined): {
  material: Record<string, CalculatorRun>;
  tooling: Record<string, CalculatorRun>;
} {
  const material: Record<string, CalculatorRun> = {};
  const tooling: Record<string, CalculatorRun> = {};
  for (const [key, run] of Object.entries(runs ?? {}))
    (key.startsWith('Sand core box') ? tooling : material)[key] = run;
  return { material, tooling };
}

export function calculatorRunEntries(
  runs: Record<string, CalculatorRun> | undefined,
): CalculationEntry[] {
  return Object.entries(runs ?? {}).map(([name, r]) => ({
    key: `run:${name}`,
    title: r.name || name,
    result: r.value == null ? null : `${round(r.value)}${r.output ? ` ${r.output}` : ''}`,
    trace: r.trace,
    calculatorId: r.calculatorId,
    calculatorVersion: r.calculatorVersion,
    missing: r.missing,
    noTraceReason: r.trace.length ? null : 'The calculator returned no trace.',
  }));
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function variableOfSource(source: string | undefined): string | null {
  const m = /^(?:Sand|Your value for sand) casting variable ([A-Za-z][A-Za-z0-9_]*)/.exec(
    source ?? '',
  );
  return m?.[1] ?? null;
}

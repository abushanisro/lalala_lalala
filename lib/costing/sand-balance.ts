import type { CalculationTraceStep } from '@/lib/api/hooks/useBOMItems';
import type { CalculatorRun } from '@/lib/costing/sand-calculations';

export interface MetalBalance {
  netKg: number;
  gatesAndRisersKg: number;
  pouredKg: number;
  meltLossKg: number;
  returnedKg: number;
  boughtKg: number;
  yieldPct: number;
  residualKg: number;
}

const valueOf = (
  trace: readonly CalculationTraceStep[] | undefined,
  field: string,
): number | null => {
  const v = trace?.find((s) => s.displayLabel === field || s.fieldName === field)?.value;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

export function metalBalance(
  runs: Record<string, CalculatorRun> | undefined,
): MetalBalance | null {
  const trace = runs?.['Sand material cost']?.trace;
  const net = valueOf(trace, 'Net Weight');
  const poured = valueOf(trace, 'Poured Weight');
  const melt = valueOf(trace, 'Melt Loss');
  const bought = valueOf(trace, 'Bought Weight');
  const allowance = valueOf(trace, 'Remelt Allowance');
  if (
    net == null ||
    poured == null ||
    melt == null ||
    bought == null ||
    allowance == null ||
    !(poured > 0)
  )
    return null;
  const gates = poured - net;
  const returned = gates * Math.min(Math.max(allowance, 0), 1);
  return {
    netKg: net,
    gatesAndRisersKg: gates,
    pouredKg: poured,
    meltLossKg: melt,
    returnedKg: returned,
    boughtKg: bought,
    yieldPct: (100 * net) / poured,
    residualKg: bought - (net + melt + (gates - returned)),
  };
}

import type { MachineChoiceDto } from '../../dto/cost-breakdown.dto';

export interface ChoiceEval {
  name: string;
  reasons: string[];
  cost?: number | null;
  note?: string;
  rank?: number;
}

export const roundPerPart = (n: number) =>
  Math.abs(n) >= 0.01
    ? Math.round(n * 10000) / 10000
    : n === 0
      ? 0
      : Number(n.toPrecision(3));

export const MACHINE_CHOICES = 3;

export function machineChoice(input: {
  rule: string;
  criteria: string[];
  evals: readonly ChoiceEval[];
  chosen: string | null;
}): MachineChoiceDto {
  const capable = input.evals
    .filter((e) => e.reasons.length === 0)
    .sort(
      (a, b) =>
        Number(b.name === input.chosen) - Number(a.name === input.chosen) ||
        (a.rank ?? a.cost ?? Infinity) - (b.rank ?? b.cost ?? Infinity),
    );
  return {
    rule: input.rule,
    criteria: input.criteria,
    chosen: input.chosen,
    capableCount: capable.length,
    checkedCount: input.evals.length,
    candidates:
      capable.length > 0
        ? capable.slice(0, MACHINE_CHOICES).map((e) => ({
            name: e.name,
            status: e.name === input.chosen ? ('chosen' as const) : ('capable' as const),
            perPartCost: e.cost != null ? roundPerPart(e.cost) : null,
            reasons: e.note ? [e.note] : [],
          }))
        : input.evals.slice(0, MACHINE_CHOICES).map((e) => ({
            name: e.name,
            status: 'rejected' as const,
            perPartCost: null,
            reasons: e.reasons,
          })),
  };
}

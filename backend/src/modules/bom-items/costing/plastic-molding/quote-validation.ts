import { formulaById, weakestState, type ValidationState } from './formula-registry';

export interface QuoteValidation {
  state: ValidationState;
  complete: boolean;
  formulas: Array<{ id: string; version: number; name: string; state: ValidationState }>;
  assumptions: string[];
  unsupported: Array<{ id: string; name: string; stagedData: string }>;
}

export function buildQuoteValidation(
  used: readonly string[],
  unsupported: readonly string[],
): QuoteValidation {
  const entry = (id: string) => {
    const f = formulaById(id);
    if (!f) throw new Error(`Formula ${id} is not in the plastic formula registry`);
    return f;
  };
  const formulas = [...new Set(used)].map(entry);
  const gaps = [...new Set(unsupported)].map(entry);
  return {
    state: weakestState(formulas.map((f) => f.state)),
    complete: gaps.length === 0,
    formulas: formulas.map((f) => ({
      id: f.id,
      version: f.version,
      name: f.name,
      state: f.state,
    })),
    assumptions: formulas.flatMap((f) => f.assumptions.map((a) => `${f.id}: ${a}`)),
    unsupported: gaps.map((g) => ({
      id: g.id,
      name: g.name,
      stagedData: g.stagedData ?? '',
    })),
  };
}

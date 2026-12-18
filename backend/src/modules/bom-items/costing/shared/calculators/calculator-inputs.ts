import type {
  CalculationTraceStep,
  CalculatorRunDto,
  ProcessLineCost,
} from '../../../dto/cost-breakdown.dto';
import type { LookupMatch } from './reference-calculator';

export interface CalculatorInputsDto {
  calculatorId: string;
  operation: string;
  processGroup?: string;
  materialClass?: string;
  inputs: Record<string, number>;
  provenance: Record<string, string>;
  lookupMatches: Record<string, LookupMatch>;
  missing: string[];
  run?: string;
}

interface EngineCalculatorRun {
  key: string;
  trace: CalculationTraceStep[];
  lookupMatches: Record<string, LookupMatch>;
  missing: string[];
}

export function engineRunsOf(
  calculatorId: string,
  processLines: readonly ProcessLineCost[],
  calculatorRuns: Record<string, CalculatorRunDto> | undefined,
): EngineCalculatorRun[] {
  const lines = processLines
    .filter((l) => l.calculatorId === calculatorId && l.calculationTrace?.length)
    .map((l) => ({
      key: l.process,
      trace: l.calculationTrace!,
      lookupMatches: l.lookupMatches ?? {},
      missing: l.physicsGap ? [physicsGapReason(l)] : [],
    }));
  const runs = Object.entries(calculatorRuns ?? {})
    .filter(([, r]) => r.calculatorId === calculatorId)
    .map(([key, r]) => ({
      key,
      trace: r.trace,
      lookupMatches: r.lookupMatches,
      missing: r.missing,
    }));
  return [...lines, ...runs];
}

function physicsGapReason(l: ProcessLineCost): string {
  const g = l.physicsGap;
  return g && 'reason' in g ? g.reason : `${l.process}: not costed`;
}

export function inputsOfRun(
  run: EngineCalculatorRun,
  inputFields: ReadonlySet<string>,
): Pick<CalculatorInputsDto, 'inputs' | 'provenance' | 'lookupMatches' | 'missing'> {
  const inputs: Record<string, number> = {};
  const provenance: Record<string, string> = {};
  const lookupMatches: Record<string, LookupMatch> = {};
  for (const st of run.trace) {
    if (
      st.kind !== 'input' ||
      typeof st.value !== 'number' ||
      !inputFields.has(st.fieldName)
    )
      continue;
    inputs[st.fieldName] = st.value;
    provenance[st.fieldName] = st.source ?? 'Cost engine';
    const m = run.lookupMatches[st.fieldName];
    if (m) lookupMatches[st.fieldName] = m;
  }
  return { inputs, provenance, lookupMatches, missing: [...run.missing] };
}

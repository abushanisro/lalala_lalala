import { createHash } from 'crypto';
import {
  runReferenceCalculator,
  type LookupMatch,
  type ReferenceCalculatorDef,
  type ReferenceCalculators,
} from '../../shared/calculators/reference-calculator';
import type { CalculationTraceStep } from '../../../dto/cost-breakdown.dto';
import { formulaById } from '../formula-registry';
import type { CycleTimeInput, CycleTimeResult } from '../process/cycle-time';
import { loadPlasticMoldingCalculatorSpec } from './plastic-molding-calculator-spec';
import { REGISTRY_FORMULA_OF_FIELD } from './plastic-calculator-formulas';
import { cadEvidenceKey } from '../../shared/cad-evidence';
import {
  deflashingSeeds,
  gateTrimmingSeeds,
  GATE_TRIM_CALCULATOR,
  insertPullTestSeeds,
  INSERT_PULL_TEST_CALCULATOR,
  type InsertPullTestInput,
  injectionCalculatorName,
  injectionCycleTimeSeeds,
  pressCycleTimeSeeds,
  rimCycleTimeSeeds,
  slideMovementSeeds,
  visualInspectionSeeds,
  weightCheckSeeds,
  materialDryingSeeds,
  MATERIAL_DRYING_CALCULATOR,
  type MaterialDryingInput,
  COMPRESSION_CALCULATOR,
  DEFLASH_CALCULATOR,
  RIM_CALCULATOR,
  SLIDE_MOVEMENT_CALCULATOR,
  VISUAL_INSPECTION_CALCULATOR,
  WEIGHT_CHECK_CALCULATOR,
} from './plastic-cycle-time-seeds';
import type { WeightCheckReference } from '../reference/im-reference';

export function calculatorFingerprint(def: ReferenceCalculatorDef): string {
  const hash = createHash('sha256');
  for (const f of [...def.fields].sort(
    (a, b) => (a.display_order ?? 0) - (b.display_order ?? 0),
  )) {
    hash.update(
      `${f.field_name}|${f.field_type === 'calculated' ? 'calculated' : 'input'}|${f.unit ?? ''}|${f.field_type === 'calculated' ? String(f.default_value ?? '') : ''}\n`,
    );
  }
  return hash.digest('hex').slice(0, 16);
}

function keyOf(name: string): string | undefined {
  return loadPlasticMoldingCalculatorSpec().calculators.find((c) => c.name === name)?.key;
}

export function withRegistryFormulas(
  trace: readonly CalculationTraceStep[],
  calculatorName: string,
): CalculationTraceStep[] {
  const ids = REGISTRY_FORMULA_OF_FIELD[keyOf(calculatorName) ?? ''] ?? {};
  return trace.map((t) => {
    const f = ids[t.fieldName] ? formulaById(ids[t.fieldName]!) : undefined;
    const evidence =
      t.kind === 'input' ? cadEvidenceKey(t.fieldName, t.source ?? undefined) : undefined;
    return {
      ...t,
      ...(f ? { formulaId: f.id, formulaVersion: f.version, state: f.state } : {}),
      ...(evidence ? { evidence } : {}),
    };
  });
}

export const PLASTIC_CALCULATOR_MIGRATIONS =
  '975, 976, 977, 1007, 1008, 1010, 1012, 1013 and 1014';

export function requirePlasticCalculator(
  calculators: ReferenceCalculators | null | undefined,
  name: string,
): { def: ReferenceCalculatorDef } | { problem: string } {
  const def = calculators?.[name];
  if (!def) {
    return {
      problem: `the stored calculator "${name}" is not in this database: migrations ${PLASTIC_CALCULATOR_MIGRATIONS} (the plastic molding cycle-time calculators) have not been applied to it, so no cycle time can be computed (run npm run db:migrate)`,
    };
  }
  const wanted =
    loadPlasticMoldingCalculatorSpec().calculators.find((c) => c.name === name)
      ?.version ?? 1;
  if ((def.version ?? 1) < wanted) {
    return {
      problem: `the stored calculator "${name}" in this database is version ${def.version ?? 1}, and this engine needs version ${wanted}: migrations ${PLASTIC_CALCULATOR_MIGRATIONS} have not all been applied to it (run npm run db:migrate)`,
    };
  }
  return { def };
}

export function runInjectionCycleTime(
  input: CycleTimeInput,
  calculators: ReferenceCalculators | null | undefined,
  process: 'injection' | 'structural_foam',
): CycleTimeResult {
  const seeded = injectionCycleTimeSeeds(input);
  if ('missing' in seeded) return { derivable: false, missing: seeded.missing };
  const name = injectionCalculatorName(input.isLsr, process);
  const found = requirePlasticCalculator(calculators, name);
  if ('problem' in found)
    return {
      derivable: false,
      missing: [found.problem],
      calculatorProblem: found.problem,
    };
  const def = found.def;
  const run = runReferenceCalculator(calculators, name, seeded.seeds);
  if (run.missing.length > 0 || run.value == null)
    return {
      derivable: false,
      missing: run.missing.length > 0 ? run.missing : [`${name} produced no cycle time`],
    };
  const cool = run.outputs[input.isLsr ? 'Cure Time' : 'Cooling Time'];
  const fill = run.outputs['Fill Time'];
  if (cool == null || fill == null)
    return {
      derivable: false,
      missing: [`${name} produced no ${cool == null ? 'cooling' : 'fill'} time`],
    };
  return {
    derivable: true,
    fillSec: fill,
    packSec: input.isLsr ? 0 : (run.outputs['Pack Time'] ?? 0),
    coolSec: cool,
    moldMotionSec: seeded.seeds['Press Dry Cycle Time']!.value,
    totalCycleSec: run.value,
    trace: withRegistryFormulas(run.trace, name),
    lookups: run.lookups,
    calculator: {
      id: run.calculatorId,
      version: run.calculatorVersion,
      name,
      fingerprint: calculatorFingerprint(def),
    },
  };
}

export type PressCycle =
  | {
      derivable: true;
      cycleSec: number;
      trace: CalculationTraceStep[];
      lookups: Record<string, LookupMatch>;
      calculator: {
        id: string | null;
        version: number | null;
        name: string;
        fingerprint: string;
      };
    }
  | { derivable: false; missing: string[]; calculatorProblem?: string };

function runPress(
  name: string,
  seeded: ReturnType<typeof pressCycleTimeSeeds>,
  calculators: ReferenceCalculators | null | undefined,
): PressCycle {
  if ('missing' in seeded) return { derivable: false, missing: seeded.missing };
  const found = requirePlasticCalculator(calculators, name);
  if ('problem' in found)
    return {
      derivable: false,
      missing: [found.problem],
      calculatorProblem: found.problem,
    };
  const def = found.def;
  const run = runReferenceCalculator(calculators, name, seeded.seeds);
  if (run.missing.length > 0 || run.value == null)
    return {
      derivable: false,
      missing: run.missing.length > 0 ? run.missing : [`${name} produced no cycle time`],
    };
  return {
    derivable: true,
    cycleSec: run.value,
    trace: withRegistryFormulas(run.trace, name),
    lookups: run.lookups,
    calculator: {
      id: run.calculatorId,
      version: run.calculatorVersion,
      name,
      fingerprint: calculatorFingerprint(def),
    },
  };
}

export function runCompressionCycleTime(
  input: Parameters<typeof pressCycleTimeSeeds>[0],
  calculators: ReferenceCalculators | null | undefined,
): PressCycle {
  return runPress(COMPRESSION_CALCULATOR, pressCycleTimeSeeds(input), calculators);
}

export function runDeflashingTime(
  input: Parameters<typeof deflashingSeeds>[0],
  calculators: ReferenceCalculators | null | undefined,
): PressCycle {
  return runPress(DEFLASH_CALCULATOR, deflashingSeeds(input), calculators);
}

export function runGateTrimmingTime(
  input: Parameters<typeof gateTrimmingSeeds>[0],
  calculators: ReferenceCalculators | null | undefined,
): PressCycle {
  return runPress(GATE_TRIM_CALCULATOR, gateTrimmingSeeds(input), calculators);
}

export function runInsertPullTest(
  input: InsertPullTestInput,
  calculators: ReferenceCalculators | null | undefined,
): PressCycle & { testerRateUsdPerHr?: number; scrapUsdPerPart?: number } {
  const run = runPress(
    INSERT_PULL_TEST_CALCULATOR,
    insertPullTestSeeds(input),
    calculators,
  );
  if (!run.derivable) return run;
  const out = (name: string) => run.trace.find((t) => t.fieldName === name)?.value;
  const rate = out('Tester Rate');
  const scrap = out('Scrap Cost Per Part');
  return typeof rate === 'number' && typeof scrap === 'number'
    ? { ...run, testerRateUsdPerHr: rate, scrapUsdPerPart: scrap }
    : {
        derivable: false,
        missing: ['the tester rate or the scrap cost (Tester Rate, Scrap Cost Per Part)'],
      };
}

export function runSlideMovementTime(
  input: Parameters<typeof slideMovementSeeds>[0],
  calculators: ReferenceCalculators | null | undefined,
): PressCycle {
  return runPress(SLIDE_MOVEMENT_CALCULATOR, slideMovementSeeds(input), calculators);
}

export function runVisualInspectionTime(
  input: {
    surfaceAreaMm2: number | null;
    minPerM2: number | null;
    percent: number | null;
  },
  calculators: ReferenceCalculators | null | undefined,
): PressCycle {
  return runPress(
    VISUAL_INSPECTION_CALCULATOR,
    visualInspectionSeeds(input),
    calculators,
  );
}

export function runMaterialDrying(
  input: MaterialDryingInput,
  calculators: ReferenceCalculators | null | undefined,
): PressCycle & { dryerHourlyUsd?: number } {
  const run = runPress(
    MATERIAL_DRYING_CALCULATOR,
    materialDryingSeeds(input),
    calculators,
  );
  if (!run.derivable) return run;
  const rate = run.trace.find((t) => t.fieldName === 'Dryer Hourly Cost')?.value;
  return typeof rate === 'number'
    ? { ...run, dryerHourlyUsd: rate }
    : { derivable: false, missing: ['the dryer hourly cost (Dryer Hourly Cost)'] };
}

export function runWeightCheck(
  ref: WeightCheckReference,
  calculators: ReferenceCalculators | null | undefined,
): PressCycle & { scaleRateUsdPerHr?: number } {
  const run = runPress(WEIGHT_CHECK_CALCULATOR, weightCheckSeeds(ref), calculators);
  if (!run.derivable) return run;
  const rate = run.trace.find((t) => t.fieldName === 'Scale Rate')?.value;
  return typeof rate === 'number'
    ? { ...run, scaleRateUsdPerHr: rate }
    : { derivable: false, missing: ['the scale rate (Scale Rate)'] };
}

export function runRimCycleTime(
  input: Parameters<typeof rimCycleTimeSeeds>[0],
  calculators: ReferenceCalculators | null | undefined,
): PressCycle {
  return runPress(RIM_CALCULATOR, rimCycleTimeSeeds(input), calculators);
}

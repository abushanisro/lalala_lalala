import type {
  CalcRun,
  CalcSeed,
  ReferenceCalcRun,
} from '../shared/calculators/reference-calculator';
import type {
  CalculationTraceStep,
  CalculatorRunDto,
  CostingInputField,
  ProcessLineCost,
  SourceRef,
} from '../../dto/cost-breakdown.dto';
import type { CadEvidenceKey } from '../shared/cad-evidence';
import {
  CASTING_MATERIALS_TABLE,
  CASTING_VARIABLES_TABLE,
} from './calculators/die-casting-calculator-spec';

export const DIE_CASTING_DOMAIN = 'die_casting';

export interface AlloyRecord {
  id: string | null;
  name: string;
}

export interface MachineRecord {
  id: string;
  name: string;
}

const fmt = (v: number) =>
  Math.abs(v) >= 100 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000;

export const castingSeed = {
  cad: (value: number, what: string, evidence?: CadEvidenceKey): CalcSeed => ({
    value,
    source: `CAD: ${what}`,
    ...(evidence ? { ref: { kind: 'cad', evidence } } : {}),
  }),
  alloy: (
    alloy: AlloyRecord,
    column: string,
    label: string,
    value: number,
  ): CalcSeed => ({
    value,
    source: `${alloy.name}: ${label} (memory/Die Casting materials_master)`,
    lookup: true,
    match: { table: CASTING_MATERIALS_TABLE, row: { Name: alloy.name } },
    ...(alloy.id
      ? {
          ref: {
            kind: 'material',
            materialId: alloy.id,
            materialName: alloy.name,
            column,
          },
        }
      : {}),
  }),
  variable: (name: string, value: number): CalcSeed => ({
    value,
    source: `variables ${name} = ${fmt(value)} (memory/Die Casting)`,
    lookup: true,
    match: { table: CASTING_VARIABLES_TABLE, row: { 'Variable Name': name } },
    ref: { kind: 'variable', domain: DIE_CASTING_DOMAIN, name },
  }),
  lookup: (
    table: string,
    column: string,
    value: number,
    row: Record<string, string | number>,
    domain: string = DIE_CASTING_DOMAIN,
  ): CalcSeed => ({
    value,
    source: `${table} ${column} (${Object.entries(row)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')})`,
    lookup: true,
    match: { table, row },
    ref: { kind: 'lookup', domain, table, column, row },
  }),
  machine: (
    machine: MachineRecord,
    column: string,
    label: string,
    value: number,
  ): CalcSeed => ({
    value,
    source: `${machine.name}: ${label} (HR Rates)`,
    ref: { kind: 'machine', machineId: machine.id, machineName: machine.name, column },
  }),
  scenario: (value: number, what: string, field: CostingInputField): CalcSeed => ({
    value,
    source: `Scenario: ${what}`,
    ref: { kind: 'costingInput', field },
  }),
  engine: (value: number, why: string, ref: SourceRef): CalcSeed => ({
    value,
    source: why,
    ref,
  }),
  calculator: (
    value: number,
    calculatorName: string,
    run?: { trace: CalculationTraceStep[] },
    evidence: CadEvidenceKey | null = null,
  ): CalcSeed => ({
    value,
    source: `${calculatorName} calculator`,
    ...(run
      ? { ref: { kind: 'calculation', name: calculatorName, evidence, steps: run.trace } }
      : {}),
  }),
};

export class SeedSet {
  readonly seeds: Record<string, CalcSeed> = {};
  readonly missing: string[] = [];

  put(
    field: string,
    value: number | null | undefined,
    make: (v: number) => CalcSeed,
    what: string,
  ): this {
    if (value == null || !Number.isFinite(value)) this.missing.push(what);
    else this.seeds[field] = make(value);
    return this;
  }

  with(extra: Record<string, CalcSeed>): Record<string, CalcSeed> {
    return { ...this.seeds, ...extra };
  }
}

export function runView(
  name: string,
  output: string,
  run: ReferenceCalcRun,
): CalculatorRunDto {
  return {
    calculatorId: run.calculatorId,
    calculatorVersion: run.calculatorVersion,
    name,
    output,
    value: run.value,
    trace: run.trace,
    lookupMatches: run.lookups,
    missing: run.missing,
  };
}

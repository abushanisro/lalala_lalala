import {
  runReferenceCalculator,
  type CalcSeed,
  type ReferenceCalcRun,
  type ReferenceCalculatorDef,
} from './reference-calculator';
import { batchSizeSeed } from './seed-refs';
import { machineValue, type SandMachine } from '../../casting/sand/sand-machines';
import {
  seedsFor,
  type SeedProvider,
  type SeedProviders,
} from '../../casting/sand/sand-seeds';
import {
  selectAndCost,
  type CostedStep,
  type StepOutcome,
} from '../../casting/sand/sand-steps';

import type { DomainCalculatorSpec } from './domain-calculator-spec';
import type { CostContext } from '../../casting/casting-finishing';
import type { SandReference } from '../../casting/sand/sand-reference';

export type KitRow = Readonly<Record<string, unknown>>;

export const cell = (row: KitRow | null | undefined, col: string): number | null =>
  row?.[col] != null && Number.isFinite(Number(row[col])) ? Number(row[col]) : null;

export const fail = (...reasons: string[]): StepOutcome => ({ ok: false, reasons });

export interface RouteKitInput {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  machinesByClass: Readonly<Record<string, readonly SandMachine[]>>;
  batchSize: number;
  costContext: CostContext;
  domain: string;
  domainLabel: string;
  processGroup: string;
  processClass: Readonly<Record<string, string>>;
  partName: string;
  cad?: Readonly<Record<string, CalcSeed | undefined>>;
  material?: SeedProvider;
}

export interface StepOptions {
  machines?: readonly SandMachine[];
  processRoute?: string;
}

export type KitRun = { run: ReferenceCalcRun; sec: number } | { reasons: string[] };

export interface RouteKit {
  variable: SeedProvider;
  run: (
    calculator: string,
    machine: SandMachine | null,
    engine: Record<string, CalcSeed | undefined>,
    lookups?: Record<string, CalcSeed | undefined>,
  ) => KitRun;
  seed: (value: number, source: string) => CalcSeed;
  lookupSeed: (
    table: string,
    row: KitRow | null | undefined,
    column: string,
    identity: readonly string[],
  ) => CalcSeed | undefined;
  calcOf: (process: string) => string;
  timed: (
    process: string,
    m: SandMachine,
    engine: Record<string, CalcSeed | undefined>,
    lookups?: Record<string, CalcSeed | undefined>,
    extra?: Partial<Extract<StepOutcome, { ok: true }>>,
  ) => StepOutcome;
  step: (
    process: string,
    evaluate: (m: SandMachine) => StepOutcome,
    criteria: string[],
    options?: StepOptions,
  ) => CostedStep;
}

export function routeKit(inp: RouteKitInput): RouteKit {
  const { ref, batchSize } = inp;
  const variable: SeedProvider = (name) => {
    const value = ref.number(name);
    const unit = ref.unit(name);
    return value == null
      ? null
      : {
          value,
          source: `${inp.domainLabel} variable ${name}${unit ? ` (${unit})` : ''}`,
          ref: { kind: 'variable', domain: inp.domain, name },
        };
  };
  const named =
    (values: Readonly<Record<string, CalcSeed | undefined>>): SeedProvider =>
    (key) =>
      values[key] ?? values[key.split(' (')[0].trim()] ?? null;
  const run: RouteKit['run'] = (calculator, machine, engine, lookups = {}) => {
    const calc = inp.spec.calculators.find((c) => c.name === calculator);
    if (!calc) return { reasons: [`${calculator} is not in the calculator spec`] };
    const providers: SeedProviders = {
      variable,
      engine: named(engine),
      lookup: named(lookups),
      scenario: named({ batch_size: batchSizeSeed(batchSize) }),
      ...(inp.cad ? { cad: named(inp.cad) } : {}),
      ...(inp.material ? { material: inp.material } : {}),
      machine: (key) => {
        const value = machine ? machineValue(machine, key) : null;
        return value == null || !machine
          ? null
          : {
              value,
              source: `machine ${machine.name}: ${key}`,
              ref: {
                kind: 'machine',
                machineId: machine.id,
                machineName: machine.name,
                machineClass: machine.machineClass,
                location: machine.location,
                column: key,
              },
            };
      },
    };
    const { seeds, missing } = seedsFor(calc, providers);
    if (missing.length) return { reasons: missing.map((m) => `${calculator}: ${m}`) };
    const result = runReferenceCalculator(
      inp.calculators,
      calculator,
      seeds,
      calc.output ?? 'Cycle Time',
    );
    return result.value == null || !Number.isFinite(result.value)
      ? {
          reasons: result.missing.length
            ? result.missing
            : [`${calculator}: no finite result`],
        }
      : { run: result, sec: result.value };
  };
  const seed: RouteKit['seed'] = (value, source) => ({ value, source });
  const lookupSeed: RouteKit['lookupSeed'] = (table, row, column, identity) => {
    const value = cell(row, column);
    if (!row || value == null) return undefined;
    const id = Object.fromEntries(identity.map((c) => [c, row[c] as string | number]));
    return {
      value,
      source: `${table} (${identity.map((c) => `${c} ${String(row[c])}`).join(', ')}): ${column}`,
      lookup: true,
      match: { table, row: id },
      ref: { kind: 'lookup', domain: inp.domain, table, column, row: id },
    };
  };
  const calcOf: RouteKit['calcOf'] = (process) =>
    inp.spec.calculators.find((c) => c.operations.includes(process))?.name ??
    `${inp.domainLabel} - ${process}`;
  const timed: RouteKit['timed'] = (process, m, engine, lookups = {}, extra = {}) => {
    const r = run(calcOf(process), m, engine, lookups);
    return 'run' in r
      ? { ok: true, sec: r.sec, run: r.run, energyCostUsd: 0, notes: [], ...extra }
      : fail(...r.reasons);
  };
  const step: RouteKit['step'] = (process, evaluate, criteria, options = {}) => {
    const machineClass = inp.processClass[process];
    return selectAndCost({
      process,
      machineClass,
      machines: options.machines ?? inp.machinesByClass[machineClass] ?? [],
      evaluate,
      criteria,
      batchSize,
      costContext: inp.costContext,
      ref,
      partName: inp.partName,
      processGroup: inp.processGroup,
      ...(options.processRoute ? { processRoute: options.processRoute } : {}),
    });
  };
  return { variable, run, seed, lookupSeed, calcOf, timed, step };
}

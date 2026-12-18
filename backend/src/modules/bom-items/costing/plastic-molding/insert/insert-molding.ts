import {
  machineText,
  machineValue,
  type SandMachine,
} from '../../casting/sand/sand-machines';
import { seedsFor, type SeedProvider } from '../../casting/sand/sand-seeds';
import { gap } from '../../casting/casting-finishing';
import { selectAndCost, type CostedStep } from '../../casting/sand/sand-steps';
import {
  runReferenceCalculator,
  type CalcSeed,
  type ReferenceCalcRun,
  type ReferenceCalculatorDef,
} from '../../shared/calculators/reference-calculator';
import { noCostFeatureLine } from '../../shared/core/engine-kernel';
import { INSERT_MOLDING_PROCESS_GROUP } from '../../shared/core/part-family-process-group';

import type {
  CalculationTraceStep,
  CostSummaryDto,
  ProcessLineCost,
  SourceRef,
} from '../../../dto/cost-breakdown.dto';
import type { ShotCycleRefs } from '../process/cost-injection-molding-engine';
import type { MachineRecord } from '../calculators/plastic-input-sources';
import { calc, inputStep, resultStep } from '../calculators/plastic-cycle-time-seeds';
import type { AssemblyComponent } from '../../assembly/assembly-joints';
import type { CostContext } from '../../casting/casting-finishing';
import type { SandReference } from '../../casting/sand/sand-reference';
import type { DomainCalculatorSpec } from '../../shared/calculators/domain-calculator-spec';

export { INSERT_MOLDING_PROCESS_GROUP };

export const INSERT_MOLDING_DOMAIN = 'assembly_molding';
export const INSERT_PRESS_CLASS = 'assembly_molding_insert_injection_molding';
export const INSERT_LOADER_CLASS = 'assembly_molding_insert_pick_and_place';
export const INSERT_LOADING_CALC = 'Assembly Molding - Insert loading';
export const SHOT_CYCLE_CALC = 'Assembly Molding - Shot cycle';

export const INSERT_MOLDING_ROUTE_KEY = 'insertMoldingRoute';
export const INSERT_MOLDING_INSERTS_KEY = 'insertMoldingInserts';

export const INSERT_MOLDING_ROUTES = [
  {
    key: 'manual',
    label: 'Insert molding · manual load',
    loading: 'manual',
    method: 'Manual',
  },
  {
    key: '3_axis',
    label: 'Insert molding · 3-axis robot',
    loading: '3-axis',
    method: 'Robotic',
  },
  {
    key: '6_axis',
    label: 'Insert molding · 6-axis robot',
    loading: '6-axis',
    method: 'Robotic',
  },
] as const;
export type InsertMoldingRouteKey = (typeof INSERT_MOLDING_ROUTES)[number]['key'];
export const insertMoldingRouteId = (key: string) => `im-insert-${key.replace('_', '-')}`;
export const INSERT_MOLDING_ROUTE_IDS: readonly string[] = INSERT_MOLDING_ROUTES.map(
  (r) => insertMoldingRouteId(r.key),
);
export const insertMoldingRouteKeyOf = (routeId: string): InsertMoldingRouteKey | null =>
  INSERT_MOLDING_ROUTES.find((r) => insertMoldingRouteId(r.key) === routeId)?.key ?? null;

export interface MoldInsert {
  id: string | null;
  name: string;
  perPart: number;
  massKg: number | null;
  source: 'bom' | 'cost_guide' | 'cad';
}

type Row = Readonly<Record<string, unknown>>;
const num = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const r2 = (n: number) => Math.round(n * 100) / 100;

export function insertsOf(
  children: readonly AssemblyComponent[],
  overrides: Record<string, unknown> | null | undefined,
  cadInsertCandidates?: number | null,
): MoldInsert[] {
  if (children.length > 0)
    return children.map((c) => ({
      id: c.id,
      name: c.name,
      perPart: c.quantity,
      massKg: c.massKg,
      source: 'bom',
    }));
  const entry = (overrides?.[INSERT_MOLDING_INSERTS_KEY] ?? null) as Row | null;
  const count = num(entry?.count);
  if (count == null || !(count > 0)) {
    const cad =
      cadInsertCandidates != null && cadInsertCandidates > 0
        ? Math.round(cadInsertCandidates)
        : 0;
    return cad > 0
      ? [
          {
            id: null,
            name: 'Insert candidate (CAD)',
            perPart: cad,
            massKg: null,
            source: 'cad',
          },
        ]
      : [];
  }
  const weight = num(entry?.weightKg);
  return [
    {
      id: null,
      name:
        typeof entry?.name === 'string' && entry.name.trim()
          ? entry.name.trim()
          : 'Insert',
      perPart: Math.round(count),
      massKg: weight != null && weight > 0 ? weight : null,
      source: 'cost_guide',
    },
  ];
}

export interface LoadingStep {
  process: string;
  processGroup: string;
  machineClass: string;
  calculator: string;
  domain: string;
  loadTimeTable: string;
  noun: string;
}
export const INSERT_LOADING_STEP: LoadingStep = {
  process: 'Insert Pick and Place',
  processGroup: INSERT_MOLDING_PROCESS_GROUP,
  machineClass: INSERT_LOADER_CLASS,
  calculator: INSERT_LOADING_CALC,
  domain: INSERT_MOLDING_DOMAIN,
  loadTimeTable: 'componentLoadTime',
  noun: 'insert',
};

export function loadTimeRow(
  ref: SandReference,
  method: 'Manual' | 'Robotic',
  massKg: number | null,
  table = 'componentLoadTime',
): Row | null {
  const rows = ref
    .table(table)
    .filter((r) => r['Load Method'] === method)
    .sort((a, b) => num(a['Weight (kg)'])! - num(b['Weight (kg)'])!);
  return (
    rows.find(
      (r) => num(r['Weight (kg)'])! >= (massKg ?? 0) && num(r['Weight (kg)'])! > 0,
    ) ?? null
  );
}

export const isTablePress = (tableConfiguration: string | null | undefined): boolean =>
  /^(rotary|shuttle)$/i.test((tableConfiguration ?? '').trim());

export interface InsertLoading {
  step: CostedStep;
  secPerPart: number | null;
}

export function insertLoading(input: {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  inserts: readonly MoldInsert[];
  route: (typeof INSERT_MOLDING_ROUTES)[number];
  loaders: readonly SandMachine[];
  batchSize: number;
  costContext: CostContext;
  step?: LoadingStep;
}): InsertLoading {
  const { ref, inserts, route } = input;
  const kind = input.step ?? INSERT_LOADING_STEP;
  const variable: SeedProvider = (name) => {
    const value = ref.number(name);
    return value == null
      ? null
      : {
          value,
          source: `${kind.processGroup} variable ${name}`,
          ref: { kind: 'variable', domain: kind.domain, name },
        };
  };
  const rows = inserts.map((i) => ({
    insert: i,
    row: loadTimeRow(ref, route.method, i.massKg, kind.loadTimeTable),
  }));
  const heaviest = Math.max(
    0,
    ...rows.map(({ insert, row }) => insert.massKg ?? num(row?.['Weight (kg)']) ?? 0),
  );
  const weightOf = ({ insert, row }: (typeof rows)[number]) =>
    insert.massKg != null
      ? `${String(insert.massKg)} kg`
      : `no weight given, so the lightest band (up to ${String(num(row?.['Weight (kg)']))} kg)`;
  const loadSec = rows.reduce(
    (s, { insert, row }) => s + insert.perPart * (num(row?.['Load Time (s)']) ?? 0),
    0,
  );
  const loadSeed: CalcSeed = {
    value: loadSec,
    source: `${kind.loadTimeTable} (${route.method}): ${rows.map((x) => `${x.insert.perPart} x ${x.insert.name} at ${weightOf(x)}, ${String(x.row?.['Load Time (s)'])} s`).join('; ')}`,
    lookup: true,
    ...(rows[0]?.row
      ? {
          ref: {
            kind: 'lookup' as const,
            domain: kind.domain,
            table: kind.loadTimeTable,
            column: 'Load Time (s)',
            row: {
              'Load Method': route.method,
              'Weight (kg)': num(rows[0].row['Weight (kg)'])!,
            },
          },
        }
      : {}),
  };
  if (inserts.length === 0) {
    const line = noCostFeatureLine({
      reason: `${kind.process}: the part has no inserts, so none are loaded or costed. Add them under it in the BOM, or their count and weight in the Cost Guide.`,
      processGroup: kind.processGroup,
    });
    return { step: { line, machine: null, outcome: null, warnings: [] }, secPerPart: 0 };
  }
  const missingRow = rows.find((x) => !x.row);
  const partGap = missingRow
    ? `${kind.loadTimeTable} has no ${route.method} row for ${missingRow.insert.name} at ${String(missingRow.insert.massKg)} kg.`
    : null;
  if (partGap) {
    return {
      step: {
        line: gap(kind.process, kind.processGroup, kind.machineClass, partGap),
        machine: null,
        outcome: null,
        warnings: [],
      },
      secPerPart: null,
    };
  }
  const calc = input.spec.calculators.find((c) => c.name === kind.calculator)!;
  const step = selectAndCost({
    process: kind.process,
    machineClass: kind.machineClass,
    machines: input.loaders.filter((m) => machineText(m, 'loading') === route.loading),
    criteria: [
      `A ${route.loading} loader`,
      'Its payload carries the heaviest insert (a manual station has no limit)',
    ],
    batchSize: input.batchSize,
    costContext: input.costContext,
    ref,
    partName: 'part',
    processGroup: kind.processGroup,
    evaluate: (m) => {
      const payload = machineValue(m, 'max_payload') ?? 0;
      if (route.loading !== 'manual' && payload < heaviest)
        return {
          ok: false,
          reasons: [`its ${payload} kg payload does not carry the ${heaviest} kg insert`],
        };
      const { seeds, missing } = seedsFor(calc, {
        variable,
        engine: (key) =>
          key.startsWith('load_time_s')
            ? loadSeed
            : key.startsWith('manual')
              ? {
                  value: route.loading === 'manual' ? 1 : 0,
                  source:
                    route.loading === 'manual'
                      ? 'a manual load'
                      : `a ${route.loading} robot`,
                  ref: {
                    kind: 'machine',
                    machineId: m.id,
                    machineName: m.name,
                    machineClass: m.machineClass,
                    location: m.location,
                    column: 'loading',
                  },
                }
              : null,
      });
      if (missing.length)
        return { ok: false, reasons: missing.map((x) => `${kind.calculator}: ${x}`) };
      const run = runReferenceCalculator(
        input.calculators,
        kind.calculator,
        seeds,
        calc.output ?? 'Cycle Time',
      );
      if (run.value == null) return { ok: false, reasons: run.missing };
      return { ok: true, sec: run.value, run, energyCostUsd: 0, notes: [] };
    },
  });
  return { step, secPerPart: step.outcome ? step.outcome.sec : null };
}

export function shotCycle(input: {
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  spec: DomainCalculatorSpec;
  loadSecPerPart: number;
  tablePress: boolean;
  pressName: string | null;
  loadRef?: SourceRef | null;
  pressRecord?: MachineRecord | null;
  tableConfiguration?: string | null;
}): (
  moldingCycleSec: number,
  cavities: number,
  refs?: ShotCycleRefs,
) => { sec: number; trace: CalculationTraceStep[]; run: ReferenceCalcRun } | null {
  return (moldingCycleSec, cavities, refs) => {
    const shotCalc = input.spec.calculators.find((c) => c.name === SHOT_CYCLE_CALC);
    if (!shotCalc) return null;
    const load = r2(input.loadSecPerPart * cavities);
    const press = input.pressName ?? 'the press';
    const tableRef: SourceRef = input.pressRecord
      ? {
          kind: 'machine',
          machineId: input.pressRecord.id,
          machineName: input.pressRecord.name,
          machineClass: input.pressRecord.machineClass,
          location: input.pressRecord.location,
          column: 'table_configuration',
        }
      : calc('Table Press', [
          inputStep(
            'Table configuration',
            null,
            input.tableConfiguration ?? 'none named',
            `${press}: its HR Rates record's table_configuration`,
          ),
          resultStep(
            'Table Press',
            null,
            input.tablePress ? 1 : 0,
            '1 for a rotary or shuttle table (it loads while it molds), else 0',
          ),
        ]);
    const values: Record<string, CalcSeed> = {
      molding_cycle_s: {
        value: moldingCycleSec,
        source: 'the injection cycle of the shot (Injection Molding - Cycle Time)',
        ...(refs ? { ref: refs.molding } : {}),
      },
      insert_load_s: {
        value: load,
        source: `the insert loading of the part x ${cavities} cavit${cavities === 1 ? 'y' : 'ies'}`,
        ref: calc('Load Time: the insert loading of the shot', [
          inputStep(
            'Insert loading per part',
            's',
            input.loadSecPerPart,
            "Insert Pick and Place: the loader's time per part",
            input.loadRef ?? undefined,
          ),
          inputStep(
            'Cavities per Mold',
            null,
            cavities,
            'The costed cavity count',
            refs?.cavities,
          ),
          resultStep(
            'Load Time',
            's',
            load,
            '{Insert loading per part} * {Cavities per Mold}',
          ),
        ]),
      },
      table_press: {
        value: input.tablePress ? 1 : 0,
        source: input.tablePress
          ? `${press} has a rotary or shuttle table: it loads while it molds`
          : `${press} has no table: it loads with the mold open`,
        ref: tableRef,
      },
    };
    const { seeds, missing } = seedsFor(shotCalc, {
      engine: (key) => values[key.split(' (')[0].trim()] ?? null,
    });
    if (missing.length) return null;
    const run = runReferenceCalculator(
      input.calculators,
      SHOT_CYCLE_CALC,
      seeds,
      shotCalc.output ?? 'Shot Cycle',
    );
    return run.value == null ? null : { sec: run.value, trace: run.trace, run };
  };
}

export const isGapLine = (l: ProcessLineCost) => l.physicsGap != null;

export interface InsertRoute {
  key: InsertMoldingRouteKey;
  label: string;
  summary: CostSummaryDto;
  complete: boolean;
  loaderName: string | null;
  loadSecPerPart: number | null;
  moldingCycleSec: number | null;
  shotSec: number | null;
}

export function priceInsertRoutes(input: {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  inserts: readonly MoldInsert[];
  loaders: readonly SandMachine[];
  batchSize: number;
  costContext: CostContext;
  press: {
    name: string | null;
    tablePress: boolean;
    record?: MachineRecord | null;
    tableConfiguration?: string | null;
  };
  toLocal: (line: ProcessLineCost) => ProcessLineCost;
  runEngine: (shot: ReturnType<typeof shotCycle> | null) => CostSummaryDto;
  appendLines: (dto: CostSummaryDto, lines: ProcessLineCost[]) => CostSummaryDto;
}): InsertRoute[] {
  return INSERT_MOLDING_ROUTES.map((route) => {
    const loading = insertLoading({ ...input, route });
    const seen: { moldingCycleSec: number | null; shotSec: number | null } = {
      moldingCycleSec: null,
      shotSec: null,
    };
    const loadTrace = loading.step.line.calculationTrace ?? [];
    const hook =
      loading.secPerPart != null
        ? shotCycle({
            ...input,
            loadSecPerPart: loading.secPerPart,
            tablePress: input.press.tablePress,
            pressName: input.press.name,
            loadRef:
              loadTrace.length > 0
                ? {
                    kind: 'calculation',
                    name: `${INSERT_LOADING_STEP.process}: ${loading.step.machine?.name ?? route.label}`,
                    evidence: null,
                    steps: loadTrace,
                  }
                : null,
            pressRecord: input.press.record ?? null,
            tableConfiguration: input.press.tableConfiguration ?? null,
          })
        : null;
    const recorded = hook
      ? (mold: number, cavities: number, refs?: ShotCycleRefs) => {
          const out = hook(mold, cavities, refs);
          seen.moldingCycleSec = mold;
          seen.shotSec = out?.sec ?? null;
          return out;
        }
      : null;
    const loadOperation = route.method === 'Manual' ? 'Manual Load' : 'Robotic Load';
    const loaderLine: ProcessLineCost = {
      ...input.toLocal(loading.step.line),
      ...(input.inserts.length
        ? {
            catalogOperations: input.inserts.map((i) => ({
              operations: [loadOperation],
              featureType: 'AssemblyComponentGcd',
              variant: i.name,
              diameterMm: null,
              count: i.perPart,
              featureIds: [],
              status: 'resolved' as const,
              children: [],
            })),
          }
        : {}),
    };
    const summary = input.appendLines(input.runEngine(recorded), [loaderLine]);
    return {
      key: route.key,
      label: route.label,
      summary,
      complete: !summary.processLines.some(isGapLine),
      loaderName: loading.step.machine?.name ?? null,
      loadSecPerPart: loading.secPerPart != null ? r2(loading.secPerPart) : null,
      moldingCycleSec: seen.moldingCycleSec != null ? r2(seen.moldingCycleSec) : null,
      shotSec: seen.shotSec != null ? r2(seen.shotSec) : null,
    };
  });
}

export function chooseInsertRoute(
  routes: readonly InsertRoute[],
  chosen: string | null | undefined,
): InsertRoute {
  const set = routes.find((r) => r.key === chosen);
  if (set) return set;
  const complete = routes
    .filter((r) => r.complete)
    .sort((a, b) => a.summary.totalCost - b.summary.totalCost);
  return (
    complete[0] ??
    [...routes].sort(
      (a, b) =>
        a.summary.processLines.filter(isGapLine).length -
        b.summary.processLines.filter(isGapLine).length,
    )[0]
  );
}

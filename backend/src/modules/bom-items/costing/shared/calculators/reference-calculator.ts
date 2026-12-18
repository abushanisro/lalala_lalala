import {
  evaluateCalculatorFormulas,
  normalizeFieldName,
  type CalculatorFieldRow,
} from '../../../../calculators/calculator-formula-evaluator';
import type {
  CalculationTraceStep,
  CalculatorFieldDefault,
  ProcessLineCost,
  SourceRef,
} from '../../../dto/cost-breakdown.dto';

export interface ReferenceCalculatorField {
  field_name: string;
  display_label?: string | null;
  field_type: string;
  default_value?: string | number | null;
  unit?: string | null;
  display_order?: number | null;
  data_source?: string | null;
  source_table?: string | null;
  source_field?: string | null;
  note?: string | null;
}

export interface ReferenceCalculatorDef {
  calculatorId: string;
  name: string;
  version: number;
  fields: ReferenceCalculatorField[];
  overrides?: Readonly<Record<string, FieldOverride>>;
  settable?: boolean;
}

export interface FieldOverride {
  value: number;
  reason: string;
}

export type CalculatorFieldOverrides = Readonly<
  Record<string, Readonly<Record<string, FieldOverride>>>
>;

export function withFieldOverrides(
  calculators: ReferenceCalculators | null | undefined,
  overrides: CalculatorFieldOverrides | null | undefined,
): ReferenceCalculators | null | undefined {
  if (!calculators || !overrides || Object.keys(overrides).length === 0)
    return calculators;
  return Object.fromEntries(
    Object.entries(calculators).map(([key, def]) => {
      const own = overrides[def.name];
      return [key, own && Object.keys(own).length > 0 ? { ...def, overrides: own } : def];
    }),
  );
}

export function forPart<T extends ReferenceCalculators | null | undefined>(
  calculators: T,
  overrides: CalculatorFieldOverrides | null | undefined,
): T {
  if (!calculators) return calculators;
  return Object.fromEntries(
    Object.entries(calculators).map(([key, def]) => {
      const own = overrides?.[def.name];
      return [
        key,
        {
          ...def,
          settable: true,
          ...(own && Object.keys(own).length > 0 ? { overrides: own } : {}),
        },
      ];
    }),
  ) as T;
}

const PARAMETER_SOURCES: ReadonlySet<SourceRef['kind']> = new Set([
  'calculatorField',
  'lookup',
  'smTable',
  'variable',
  'machine',
  'material',
]);

function settableStep(
  def: ReferenceCalculatorDef,
  field: string,
  parameter: boolean,
): Pick<CalculationTraceStep, 'settable'> {
  return def.settable && parameter ? { settable: { calculator: def.name, field } } : {};
}

const overrideSource = (o: FieldOverride, was: string) =>
  `Engineer's value for this part: ${o.reason} (instead of ${was})`;

function overrideRef(
  def: ReferenceCalculatorDef,
  f: ReferenceCalculatorField,
  own: FieldOverride,
  seeded: CalcSeed | undefined,
): SourceRef {
  const unit = f.unit ?? null;
  const label = (name: string) => (unit ? `${name} (${unit})` : name);
  const replaced: CalculationTraceStep | null =
    seeded && Number.isFinite(seeded.value)
      ? {
          fieldName: 'Value it replaces',
          displayLabel: label('Value it replaces'),
          kind: 'input',
          value: round(seeded.value),
          unit,
          source: seeded.source,
          ...(seeded.ref ? { ref: seeded.ref } : {}),
        }
      : hasValue(f.default_value) && Number.isFinite(Number(f.default_value))
        ? {
            fieldName: 'Value it replaces',
            displayLabel: label('Value it replaces'),
            kind: 'input',
            value: Number(f.default_value),
            unit,
            source: calculatorDefaultSource(def.name, f.note),
            ref: calculatorFieldRef(def, f.field_name),
          }
        : null;
  return {
    kind: 'calculation',
    name: `${f.field_name}: set by the engineer on this part`,
    evidence: null,
    steps: [
      {
        fieldName: 'Set for this part',
        displayLabel: label('Set for this part'),
        kind: 'input',
        value: round(own.value),
        unit,
        source: `The engineer's value for this part (calculator field override): ${own.reason}`,
      },
      ...(replaced ? [replaced] : []),
      {
        fieldName: f.field_name,
        displayLabel: label(f.field_name),
        kind: 'calculated',
        value: round(own.value),
        unit,
        formula:
          "The engineer's value for this part, used instead of the value it replaces",
      },
    ],
  };
}

export type ReferenceCalculators = Record<string, ReferenceCalculatorDef>;

export interface CalcSeed {
  value: number;
  source: string;
  lookup?: boolean;
  match?: LookupMatch;
  ref?: SourceRef;
  sumOf?: CalculationTraceStep['sumOf'];
}

export interface LookupMatch {
  table: string;
  row: Record<string, string | number>;
}

function evidenceOf(ref: SourceRef): CalculationTraceStep['evidence'] | null {
  if (ref.kind === 'cad') return ref.evidence;
  if (ref.kind === 'calculation') return ref.evidence;
  return null;
}

export interface CalcRun {
  sec: number | null;
  trace: CalculationTraceStep[];
  missing: string[];
  calculatorId: string | null;
  calculatorVersion: number | null;
  lookups: Record<string, LookupMatch>;
}

export interface ReferenceCalcRun extends CalcRun {
  value: number | null;
  outputs: Record<string, number>;
  inputs?: Record<string, number>;
}

export const CYCLE_TIME_FIELD = 'Cycle Time';

const hasValue = (v: unknown) => v !== undefined && v !== null && v !== '';

export function calculatorDefaultSource(
  calculator: string,
  note: string | null | undefined,
): string {
  return note?.trim()
    ? note.trim()
    : `${calculator}'s own value for this field — not yet sourced`;
}

const defaultsCache = new WeakMap<object, CalculatorFieldDefault[]>();

const NUMBER_LITERAL = /^\s*-?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*$/;

export function isConstantField(
  f: Pick<ReferenceCalculatorField, 'field_type' | 'default_value'>,
): boolean {
  return (
    f.field_type === 'calculated' && NUMBER_LITERAL.test(String(f.default_value ?? ''))
  );
}

export function calculatorFieldDefaults(
  def: Pick<ReferenceCalculatorDef, 'fields'>,
): CalculatorFieldDefault[] {
  const cached = defaultsCache.get(def.fields);
  if (cached) return cached;
  const rows = [...def.fields]
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
    .filter(
      (f) =>
        (f.field_type !== 'calculated' || isConstantField(f)) &&
        hasValue(f.default_value),
    )
    .map((f) => ({
      field: f.field_name,
      value: Number.isFinite(Number(f.default_value))
        ? Number(f.default_value)
        : String(f.default_value),
      unit: f.unit ?? null,
      source: f.note?.trim() ? f.note.trim() : null,
    }));
  defaultsCache.set(def.fields, rows);
  return rows;
}

export function calculatorFieldRef(
  def: Pick<ReferenceCalculatorDef, 'name' | 'fields'>,
  field: string,
): SourceRef {
  return {
    kind: 'calculatorField',
    calculator: def.name,
    field,
    defaults: calculatorFieldDefaults(def),
  };
}

export function calculatorDefaultSeed(
  calculators: ReferenceCalculators | null | undefined,
  operation: string,
  field: string,
): CalcSeed | null {
  const def = calculators?.[operation];
  const f = def?.fields.find(
    (x) => x.field_name === field && x.field_type !== 'calculated',
  );
  if (
    !def ||
    !f ||
    !hasValue(f.default_value) ||
    !Number.isFinite(Number(f.default_value))
  )
    return null;
  return {
    value: Number(f.default_value),
    source: calculatorDefaultSource(def.name, f.note),
    ref: calculatorFieldRef(def, field),
  };
}

export function runReferenceCalculator(
  calculators: ReferenceCalculators | null | undefined,
  operation: string,
  seeds: Record<string, CalcSeed>,
  outputField: string = CYCLE_TIME_FIELD,
): ReferenceCalcRun {
  const def = calculators?.[operation];
  if (!def) {
    return {
      value: null,
      sec: null,
      outputs: {},
      trace: [],
      calculatorId: null,
      calculatorVersion: null,
      lookups: {},
      missing: [
        `a calculator for "${operation}" (none mapped in process_calculator_mappings)`,
      ],
    };
  }

  const ordered = [...def.fields].sort(
    (a, b) => (a.display_order ?? 0) - (b.display_order ?? 0),
  );
  const inputs: CalculationTraceStep[] = [];
  const scope: Record<string, number> = {};
  const missingInputs: string[] = [];
  const lookups: Record<string, LookupMatch> = {};

  for (const f of ordered) {
    if (f.field_type === 'calculated') continue;
    const own = def.overrides?.[f.field_name];
    const seeded = seeds[f.field_name];
    const replaced =
      seeded && Number.isFinite(seeded.value)
        ? { value: seeded.value, source: seeded.source }
        : hasValue(f.default_value) && Number.isFinite(Number(f.default_value))
          ? {
              value: Number(f.default_value),
              source: calculatorDefaultSource(def.name, f.note),
            }
          : null;
    const seed: CalcSeed | undefined = own
      ? {
          value: own.value,
          source: overrideSource(
            own,
            replaced ? `${round(replaced.value)}, ${replaced.source}` : 'no seeded value',
          ),
        }
      : seeded;
    if (seed && Number.isFinite(seed.value)) {
      scope[f.field_name] = seed.value;
      if (seed.match) lookups[f.field_name] = seed.match;
      inputs.push({
        fieldName: f.field_name,
        displayLabel: f.display_label ?? f.field_name,
        kind: 'input',
        value: round(seed.value),
        unit: f.unit ?? null,
        source: seed.source,
        ...(seed.lookup ? { stepType: 'lookup' as const } : {}),
        ...(seed.ref && !own
          ? {
              ref: seed.ref,
              ...(evidenceOf(seed.ref) ? { evidence: evidenceOf(seed.ref)! } : {}),
            }
          : {}),
        ...(own ? { ref: overrideRef(def, f, own, seeded) } : {}),
        ...(own
          ? {
              override: {
                original: replaced ? round(replaced.value) : null,
                reason: own.reason,
              },
            }
          : {}),
        ...(seed.sumOf?.length ? { sumOf: seed.sumOf } : {}),
        ...settableStep(
          def,
          f.field_name,
          !!own || !!seed.lookup || (!!seed.ref && PARAMETER_SOURCES.has(seed.ref.kind)),
        ),
      });
    } else if (hasValue(f.default_value) && Number.isFinite(Number(f.default_value))) {
      scope[f.field_name] = Number(f.default_value);
      inputs.push({
        fieldName: f.field_name,
        displayLabel: f.display_label ?? f.field_name,
        kind: 'input',
        value: Number(f.default_value),
        unit: f.unit ?? null,
        source: calculatorDefaultSource(def.name, f.note),
        ref: calculatorFieldRef(def, f.field_name),
        ...settableStep(def, f.field_name, true),
      });
    } else {
      missingInputs.push(f.field_name);
    }
  }

  const base = {
    calculatorId: def.calculatorId,
    calculatorVersion: def.version,
    lookups,
  };
  if (missingInputs.length > 0) {
    return withInputs(
      {
        ...base,
        value: null,
        sec: null,
        outputs: {},
        trace: inputs,
        missing: [`${operation}: ${missingInputs.join(', ')}`],
      },
      scope,
    );
  }

  const rows: CalculatorFieldRow[] = ordered.map((f) => ({
    id: f.field_name,
    field_name: f.field_name,
    field_type: f.field_type,
    default_value: f.default_value ?? null,
    display_order: f.display_order ?? null,
  }));
  const calcOverrides = ordered.filter(
    (f) => f.field_type === 'calculated' && def.overrides?.[f.field_name],
  );
  const stated =
    calcOverrides.length > 0
      ? evaluateCalculatorFormulas(rows, [], { ...scope }).scope
      : null;
  const fixed = Object.fromEntries(
    calcOverrides.map((f) => [f.field_name, def.overrides![f.field_name]!.value]),
  );
  const { scope: out } = evaluateCalculatorFormulas(
    rows.map((r) =>
      r.field_name in fixed ? { ...r, field_type: 'number', default_value: null } : r,
    ),
    [],
    { ...scope, ...fixed },
  );
  for (const [name, v] of Object.entries(fixed)) out[normalizeFieldName(name)] = v;

  const outputs: Record<string, number> = {};
  const formulas: CalculationTraceStep[] = ordered
    .filter((f) => f.field_type === 'calculated')
    .map((f) => {
      const v = out[normalizeFieldName(f.field_name)];
      const finite = typeof v === 'number' && Number.isFinite(v);
      if (finite) outputs[f.field_name] = v as number;
      const own = def.overrides?.[f.field_name];
      const was = stated?.[normalizeFieldName(f.field_name)];
      return {
        fieldName: f.field_name,
        displayLabel: f.display_label ?? f.field_name,
        kind: 'calculated' as const,
        value: finite ? round(v as number) : null,
        unit: f.unit ?? null,
        formula: String(f.default_value ?? ''),
        stepType: 'physics' as const,
        ...(!own && f.note?.trim() && isConstantField(f)
          ? { source: f.note.trim(), ref: calculatorFieldRef(def, f.field_name) }
          : {}),
        ...(own
          ? {
              source: overrideSource(own, 'the formula'),
              override: {
                original:
                  typeof was === 'number' && Number.isFinite(was) ? round(was) : null,
                reason: own.reason,
              },
            }
          : {}),
        ...settableStep(def, f.field_name, !!own || isConstantField(f)),
      };
    });

  const value = out[normalizeFieldName(outputField)];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return withInputs(
      {
        ...base,
        value: null,
        sec: null,
        outputs,
        trace: [...inputs, ...formulas],
        missing: [
          `${def.name} produced no finite ${outputField.toLowerCase()} from these inputs`,
        ],
      },
      scope,
    );
  }
  return withInputs(
    { ...base, value, sec: value, outputs, trace: [...inputs, ...formulas], missing: [] },
    scope,
  );
}

function withInputs(
  run: ReferenceCalcRun,
  scope: Record<string, number>,
): ReferenceCalcRun {
  return Object.defineProperty(run, 'inputs', { value: scope, enumerable: false });
}

function round(v: number): number {
  return Math.abs(v) >= 100 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000;
}

export function runOnLine(
  run: CalcRun,
): Pick<
  ProcessLineCost,
  'calculationTrace' | 'lookupMatches' | 'calculatorId' | 'calculatorVersion'
> {
  return {
    calculationTrace: run.trace,
    ...(Object.keys(run.lookups).length ? { lookupMatches: run.lookups } : {}),
    ...(run.calculatorId ? { calculatorId: run.calculatorId } : {}),
    ...(run.calculatorVersion != null
      ? { calculatorVersion: run.calculatorVersion }
      : {}),
  };
}

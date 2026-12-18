import type {
  ReferenceCalculatorDef,
  ReferenceCalculatorField,
  ReferenceCalculators,
} from './reference-calculator';

export type DomainFieldSource =
  | { cad: string }
  | { material: string }
  | { machine: string }
  | { variable: string }
  | { lookup: string }
  | { scenario: string }
  | { engine: string };

export interface DomainSpecField {
  name: string;
  unit: string | null;
  formula?: string;
  source?: DomainFieldSource;
  dataSource?: string;
  sourceTable?: string;
  sourceField?: string;
  note?: string;
}

export interface DomainSpecCalculator {
  key: string;
  name: string;
  description: string;
  operations: string[];
  helper?: boolean;
  version?: number;
  migration?: number;
  supersededBy?: number;
  output?: string;
  results?: string[];
  fields: DomainSpecField[];
}

export const DEFAULT_CALCULATOR_OUTPUT = 'Cycle Time';

export interface DomainCalculatorSpec {
  domain: string;
  processGroup: string;
  calculators: DomainSpecCalculator[];
}

const REFERENCE = /\{([^{}]+)\}/g;

export function validateDomainCalculatorSpec(
  raw: DomainCalculatorSpec,
): DomainCalculatorSpec {
  const names = new Set<string>();
  const operations = new Set<string>();
  for (const c of raw.calculators) {
    if (names.has(c.name))
      throw new Error(`${raw.domain}: calculator "${c.name}" appears twice`);
    names.add(c.name);
    if (c.operations.length === 0 && c.helper !== true)
      throw new Error(
        `${raw.domain}: calculator "${c.name}" computes no operation and is not marked helper`,
      );
    if (c.operations.length > 0 && c.helper === true)
      throw new Error(
        `${raw.domain}: calculator "${c.name}" is marked helper but computes operations`,
      );
    for (const op of c.operations) {
      if (operations.has(op))
        throw new Error(
          `${raw.domain}: operation "${op}" is computed by two calculators`,
        );
      operations.add(op);
    }
    const seen = new Set<string>();
    for (const f of c.fields) {
      if (seen.has(f.name))
        throw new Error(`${raw.domain}: "${c.name}" has field "${f.name}" twice`);
      for (const m of (f.formula ?? '').matchAll(REFERENCE)) {
        if (!seen.has(m[1]!))
          throw new Error(
            `${raw.domain}: "${c.name}" field "${f.name}" uses {${m[1]}}, which is not an earlier field`,
          );
      }
      seen.add(f.name);
    }
    const output = c.output ?? DEFAULT_CALCULATOR_OUTPUT;
    if (!c.fields.some((f) => f.name === output && f.formula)) {
      throw new Error(`${raw.domain}: "${c.name}" has no calculated "${output}" field`);
    }
    if (c.helper !== true && output !== DEFAULT_CALCULATOR_OUTPUT) {
      throw new Error(
        `${raw.domain}: "${c.name}" computes an operation, so its output must be "${DEFAULT_CALCULATOR_OUTPUT}"`,
      );
    }
    for (const r of c.results ?? []) {
      if (!c.fields.some((f) => f.name === r && f.formula))
        throw new Error(
          `${raw.domain}: "${c.name}" result "${r}" is not a calculated field`,
        );
    }
    for (const f of c.fields) {
      if (f.formula && f.source)
        throw new Error(
          `${raw.domain}: "${c.name}" field "${f.name}" is calculated, so it has no source`,
        );
    }
  }
  return raw;
}

export function domainFieldToRow(
  f: DomainSpecField,
  order: number,
): ReferenceCalculatorField {
  return {
    field_name: f.name,
    display_label: f.unit ? `${f.name} (${f.unit})` : f.name,
    field_type: f.formula ? 'calculated' : 'number',
    default_value: f.formula ?? null,
    unit: f.unit,
    display_order: order,
    data_source: f.dataSource ?? null,
    source_table: f.sourceTable ?? null,
    source_field: f.sourceField ?? null,
  };
}

function domainFieldAsReference(
  f: DomainSpecField,
  order: number,
): ReferenceCalculatorField {
  return { ...domainFieldToRow(f, order), ...(f.note ? { note: f.note } : {}) };
}

export function domainCalculatorsAsReference(
  spec: DomainCalculatorSpec,
): ReferenceCalculators {
  const out: ReferenceCalculators = {};
  for (const c of spec.calculators) {
    const def = {
      calculatorId: c.name,
      name: c.name,
      version: c.version ?? 1,
      fields: c.fields.map((f, i) => domainFieldAsReference(f, i + 1)),
    };
    for (const op of c.operations) out[op] = def;
  }
  return out;
}

export function domainCalculatorsByName(
  spec: DomainCalculatorSpec,
): Record<string, ReferenceCalculatorDef> {
  const out: Record<string, ReferenceCalculatorDef> = {};
  for (const c of spec.calculators) {
    out[c.name] = {
      calculatorId: c.name,
      name: c.name,
      version: c.version ?? 1,
      fields: c.fields.map((f, i) => domainFieldAsReference(f, i + 1)),
    };
  }
  return out;
}

export function withDomainSpecNotes<F extends ReferenceCalculatorField>(
  spec: DomainCalculatorSpec,
  calculatorName: string,
  fields: readonly F[],
): (F & { note?: string | null })[] {
  const notes = new Map(
    (spec.calculators.find((c) => c.name === calculatorName)?.fields ?? []).flatMap(
      (f) => (f.note ? [[f.name, f.note] as const] : []),
    ),
  );
  return fields.map((f) => {
    const note = notes.get(f.field_name);
    return note ? { ...f, note } : f;
  });
}

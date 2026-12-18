import spec from './machining-calculators.json';
import type {
  MachiningCalculatorField,
  MachiningCalculators,
} from './machining-calculator';

export interface SpecField {
  name: string;
  unit: string | null;
  source?: 'cad' | 'lookup' | 'machine' | 'bom' | 'drawing' | 'engine' | 'default';
  table?: string;
  alsoTables?: string[];
  column?: string;
  where?: Record<string, string | number>;
  nearest?: { column: string; product: string[] };
  materialType?: string;
  band?: { column: string; input: string };
  group?: {
    column: string;
    map: 'TurningGroup' | 'DrillReamMaterial' | 'HssGroup' | 'MillingMaterial';
  };
  range?: { min: string; max: string; input: string };
  default?: number;
  formula?: string;
  note?: string;
}

export const STATION_OPERATION = '{station}';

interface SpecCalculator {
  name: string;
  operation: string;
  migration?: number;
  reissue?: number;
  supersededBy?: number;
  description: string;
  machineClasses: string[];
  fields: SpecField[];
}

export interface MachiningCalculatorSpec {
  stations: Record<string, string>;
  calculators: SpecCalculator[];
  retire: string[];
}

const shippedIn = (c: any): number => Number(c.migration ?? c.reissue ?? 804);

function versionShippedWith(entries: any[], name: string, at: number): any {
  return entries.find(
    (e) =>
      e.name === name &&
      shippedIn(e) <= at &&
      (e.supersededBy == null || Number(e.supersededBy) > at),
  );
}

export function loadMachiningCalculatorSpec(
  opts: { includeSuperseded?: boolean } = {},
): MachiningCalculatorSpec {
  const raw = spec as any;
  const groups: Record<string, string[]> = { lathes: raw.lathes, mills: raw.mills };
  const entries = (raw.calculators as any[]).filter(
    (c) => opts.includeSuperseded || !c.supersededBy,
  );
  const byName = new Map<string, any>(entries.map((c: any) => [c.name, c]));
  const calculators: SpecCalculator[] = entries.map((c: any) => {
    const classes: string[] = Array.isArray(c.machineClasses)
      ? c.machineClasses
      : String(c.machineClasses)
          .split('+')
          .flatMap((g: string) => groups[g] ?? []);
    const copied =
      (c.sameFieldsAs
        ? versionShippedWith(raw.calculators as any[], c.sameFieldsAs, shippedIn(c))
        : undefined) ?? byName.get(c.sameFieldsAs);
    const fields: SpecField[] = c.fields ?? copied?.fields;
    if (!fields) throw new Error(`machining calculator "${c.name}" has no fields`);
    for (const cls of classes) {
      if (!raw.stations[cls])
        throw new Error(
          `machining calculator "${c.name}": no catalog station for machine class "${cls}"`,
        );
    }
    return {
      name: c.name,
      operation: c.operation,
      description: c.description,
      machineClasses: classes,
      fields,
      ...(c.migration ? { migration: c.migration } : {}),
      ...(c.reissue ? { reissue: c.reissue } : {}),
      ...(c.supersededBy ? { supersededBy: c.supersededBy } : {}),
    };
  });
  return { stations: raw.stations, calculators, retire: raw.retire };
}

export function specFieldToRow(f: SpecField, order: number): MachiningCalculatorField {
  return {
    field_name: f.name,
    display_label: f.unit ? `${f.name} (${f.unit})` : f.name,
    field_type: f.formula ? 'calculated' : 'number',
    default_value: f.formula ?? (f.default != null ? String(f.default) : null),
    unit: f.unit,
    display_order: order,
    data_source: f.source === 'lookup' ? 'machining_lookup' : null,
    source_table: f.table ?? null,
    source_field: f.column ?? null,
  };
}

export function specFieldNotes(
  s: MachiningCalculatorSpec = loadMachiningCalculatorSpec(),
): ReadonlyMap<string, ReadonlyMap<string, string>> {
  return new Map(
    s.calculators.map((c) => [
      c.name,
      new Map(c.fields.flatMap((f) => (f.note ? [[f.name, f.note] as const] : []))),
    ]),
  );
}

let notesCache: ReadonlyMap<string, ReadonlyMap<string, string>> | null = null;

export function withSpecNotes<F extends MachiningCalculatorField>(
  calculatorName: string,
  fields: readonly F[],
): F[] {
  notesCache ??= specFieldNotes();
  const notes = notesCache.get(calculatorName);
  return fields.map((f) => {
    const note = notes?.get(f.field_name);
    return note ? { ...f, note } : f;
  });
}

export function specAsCalculators(
  s: MachiningCalculatorSpec = loadMachiningCalculatorSpec(),
): MachiningCalculators {
  return Object.fromEntries(
    s.calculators.flatMap((c) => {
      const def = {
        calculatorId: c.name,
        name: c.name,
        version: 1,
        fields: c.fields.map((f, i) => ({
          ...specFieldToRow(f, i + 1),
          ...(f.note ? { note: f.note } : {}),
        })),
      };
      const operations =
        c.operation === STATION_OPERATION
          ? c.machineClasses.map((cls) => s.stations[cls]!)
          : [c.operation];
      return operations.map((op) => [op, def]);
    }),
  );
}

export function machineSourcedFields(
  calculatorName: string,
  s: MachiningCalculatorSpec = loadMachiningCalculatorSpec(),
): string[] {
  return (
    s.calculators
      .find((c) => c.name === calculatorName)
      ?.fields.filter((f) => f.source === 'machine')
      .map((f) => f.name) ?? []
  );
}

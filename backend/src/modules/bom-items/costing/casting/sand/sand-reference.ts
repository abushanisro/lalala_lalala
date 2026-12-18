import MANIFEST from '../../../../processes/memory-reference-domains.json';

export const SAND_CASTING_SOURCE_VERSION: string = MANIFEST.domains.find(
  (d) => d.key === 'sand_casting',
)!.sourceVersion;

const LOOKUP_KEY_PREFIX = 'lookupTables_Component_';

type Row = Readonly<Record<string, unknown>>;

export interface StagedVariable {
  key: string;
  value: string | null;
  unit_type?: string | null;
}
export interface StagedLookup {
  key: string;
  raw?: { rows?: unknown } | readonly unknown[] | null;
}

export interface SandVariable {
  value: string | null;
  unit: string | null;
}

export const lookupName = (stagedKey: string): string =>
  stagedKey.startsWith(LOOKUP_KEY_PREFIX)
    ? stagedKey.slice(LOOKUP_KEY_PREFIX.length)
    : stagedKey;

export const stagedLookupKey = (name: string): string => `${LOOKUP_KEY_PREFIX}${name}`;

export class SandReference {
  constructor(
    private readonly variables: ReadonlyMap<string, SandVariable>,
    private readonly tables: ReadonlyMap<string, readonly Row[]>,
    private readonly plantValues: ReadonlyMap<string, string | null> = new Map(),
  ) {}

  withOverrides(values: ReadonlyMap<string, string>): SandReference {
    if (values.size === 0) return this;
    const variables = new Map(this.variables);
    const plant = new Map<string, string | null>();
    for (const [name, value] of values) {
      const original = this.variables.get(name);
      if (!original) continue;
      plant.set(name, original.value);
      variables.set(name, { ...original, value });
    }
    return new SandReference(variables, this.tables, plant);
  }

  plantOrSharedValue(name: string): string | null | undefined {
    if (this.plantValues.has(name)) return this.plantValues.get(name) ?? null;
    const v = this.variables.get(name);
    return v === undefined ? undefined : v.value;
  }

  overridden(name: string): boolean {
    return this.plantValues.has(name);
  }
  plantValue(name: string): string | null {
    return this.plantValues.get(name) ?? null;
  }

  number(name: string): number | null {
    const v = this.variables.get(name)?.value;
    if (v == null || v.trim() === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  text(name: string): string | null {
    const v = this.variables.get(name)?.value;
    return v == null || v.trim() === '' ? null : v;
  }

  flag(name: string): boolean | null {
    const v = this.text(name)?.trim().toLowerCase();
    return v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : null;
  }

  unit(name: string): string | null {
    return this.variables.get(name)?.unit ?? null;
  }

  table(name: string): readonly Row[] {
    return this.tables.get(name) ?? [];
  }

  absent(needs: {
    numbers?: readonly string[];
    texts?: readonly string[];
    tables?: readonly string[];
  }): string[] {
    return [
      ...(needs.numbers ?? [])
        .filter((n) => this.number(n) == null)
        .map((n) => `sand variable ${n}`),
      ...(needs.texts ?? [])
        .filter((n) => this.text(n) == null)
        .map((n) => `sand variable ${n}`),
      ...(needs.tables ?? [])
        .filter((n) => this.table(n).length === 0)
        .map((n) => `sand lookup ${n} (not staged, migration 853)`),
    ];
  }

  get variableCount(): number {
    return this.variables.size;
  }
  get tableNames(): string[] {
    return [...this.tables.keys()].sort();
  }
}

const THOUSANDS = /^\s*-?\d{1,3}(,\d{3})+(\.\d+)?\s*$/;

export const plainCell = (v: unknown): unknown =>
  typeof v === 'string' && THOUSANDS.test(v) ? v.replace(/[\s,]/g, '') : v;

export function resolveSandReference(rows: {
  variables: readonly StagedVariable[];
  lookups: readonly StagedLookup[];
}): SandReference {
  const variables = new Map(
    rows.variables.map(
      (v) => [v.key, { value: v.value ?? null, unit: v.unit_type ?? null }] as const,
    ),
  );
  const tables = new Map<string, readonly Row[]>();
  for (const l of rows.lookups) {
    const staged = Array.isArray(l.raw)
      ? l.raw
      : (l.raw as { rows?: unknown } | null | undefined)?.rows;
    if (!Array.isArray(staged)) continue;
    tables.set(
      lookupName(l.key),
      (staged as unknown[]).map(
        (row) =>
          (row != null && typeof row === 'object' && !Array.isArray(row)
            ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k, plainCell(v)]))
            : row) as Row,
      ),
    );
  }
  return new SandReference(variables, tables);
}

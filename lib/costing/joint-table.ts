export type TableRow<F extends string = string> = {
  id: string;
  process: string;
  label?: string;
  enabled?: boolean;
} & Partial<Record<F, string | number | boolean>>;

export interface RowVocabulary<F extends string> {
  fields: readonly F[];
  kinds: readonly { process: string; label: string; key?: string }[];
  kindOf?: (row: TableRow<F>) => string;
  required: (row: TableRow<F>) => readonly F[];
  optional: (row: TableRow<F>) => readonly F[];
  choices: (field: F, row: TableRow<F>) => readonly string[] | null;
  label: (field: F, row: TableRow<F>) => string;
  placeholder?: (field: F, row: TableRow<F>) => string | undefined;
  flags: ReadonlySet<F>;
  rekind: (row: TableRow<F>, kind: string) => TableRow<F>;
}

const isRow = (r: unknown): r is TableRow =>
  !!r &&
  typeof r === 'object' &&
  typeof (r as TableRow).id === 'string' &&
  typeof (r as TableRow).process === 'string';

export function tableOf<F extends string>(
  key: string,
  overrides: Record<string, unknown> | null | undefined,
): TableRow<F>[] {
  const raw = overrides?.[key];
  return Array.isArray(raw) ? raw.filter(isRow) : [];
}

export function withRow<F extends string>(
  table: readonly TableRow<F>[],
  row: TableRow<F>,
): TableRow<F>[] {
  return table.some((r) => r.id === row.id)
    ? table.map((r) => (r.id === row.id ? row : r))
    : [...table, row];
}

export function withoutRow<F extends string>(
  table: readonly TableRow<F>[],
  id: string,
): TableRow<F>[] {
  return table.filter((r) => r.id !== id);
}

export function newRowId(table: readonly TableRow[], prefix: string): string {
  let n = table.length + 1;
  while (table.some((r) => r.id === `${prefix}-${n}`)) n += 1;
  return `${prefix}-${n}`;
}

export function tablePatch(
  key: string,
  table: readonly TableRow[],
): Record<string, unknown> {
  return { [key]: table.length ? table : null };
}

const isSet = (v: unknown) => v != null && v !== '' && (typeof v !== 'number' || v > 0);

export function missingMeasures<F extends string>(
  vocabulary: RowVocabulary<F>,
  row: TableRow<F>,
): F[] {
  return vocabulary.required(row).filter((f) => !isSet(row[f]));
}

export function prunedRow<F extends string>(
  vocabulary: RowVocabulary<F>,
  row: TableRow<F>,
): TableRow<F> {
  const takes = new Set<string>([
    ...vocabulary.required(row),
    ...vocabulary.optional(row),
  ]);
  const measures = new Set<string>(vocabulary.fields);
  return Object.fromEntries(
    Object.entries(row).filter(([k]) => !measures.has(k) || takes.has(k)),
  ) as TableRow<F>;
}

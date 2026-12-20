import type { QuoteLine } from './ex-works-quote';

export type CostUnit =
  | 'usd'
  | 'usd_per_kg'
  | 'usd_per_hr'
  | 'minutes'
  | 'seconds'
  | 'kg'
  | 'percent'
  | 'count'
  | 'text';

export interface CostColumn {
  key: string;
  label: string;
  group: string;
  unit: CostUnit;
  modelled: boolean;
  note?: string;
  basic: boolean;
}

export type CostRowKind =
  | 'part'
  | 'material'
  | 'group'
  | 'process'
  | 'phase'
  | 'logistics'
  | 'procured'
  | 'tooling';

export type CellEdit =
  | { kind: 'scenario'; field: 'annualVolume' | 'batchSize' }
  | {
      kind: 'calculator';
      calculator: string;
      field: string;
      secondsPerUnit: number;
      fieldSeconds?: number;
    };

export interface CostRow {
  id: string;
  parentId: string | null;
  kind: CostRowKind;
  name: string;
  status: 'ok' | 'attention';
  statusNote?: string;
  note?: string;
  values: Record<string, number | string | null | undefined>;
  edits?: Record<string, CellEdit | undefined>;
}

export interface CostTable {
  currency: 'USD';
  columns: CostColumn[];
  rows: CostRow[];
  quote?: {
    location: string;
    source: 'organization' | 'default';
    partCost: number;
    additions: number;
    total: number;
    lines?: QuoteLine[];
  } | null;
  display?: CostDisplay;
}

export type ColumnSet = 'basic' | 'all';

export function columnsFor(table: CostTable, set: ColumnSet): CostColumn[] {
  return set === 'all' ? table.columns : table.columns.filter((c) => c.basic);
}

export function columnGroups(
  columns: readonly CostColumn[],
): { group: string; span: number }[] {
  const out: { group: string; span: number }[] = [];
  for (const c of columns) {
    const last = out[out.length - 1];
    if (last?.group === c.group) last.span += 1;
    else out.push({ group: c.group, span: 1 });
  }
  return out;
}

export interface VisibleRow extends CostRow {
  depth: number;
  hasChildren: boolean;
}

export function visibleRows(
  rows: readonly CostRow[],
  collapsed: ReadonlySet<string>,
): VisibleRow[] {
  const children = new Map<string | null, CostRow[]>();
  for (const r of rows)
    children.set(r.parentId, [...(children.get(r.parentId) ?? []), r]);
  const out: VisibleRow[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const r of children.get(parent) ?? []) {
      const kids = children.get(r.id) ?? [];
      out.push({ ...r, depth, hasChildren: kids.length > 0 });
      if (!collapsed.has(r.id)) walk(r.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export interface Display {
  symbol: string;
  fromUsd: number;
}

export interface CostDisplay extends Display {
  currency: string;
  note: string | null;
}

const grouped = (n: number, digits: number) =>
  n.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

export function formatCell(
  value: number | string | null | undefined,
  column: CostColumn,
  display: Display,
): string {
  if (value === null || value === undefined || value === '') return 'Not set';
  if (column.unit === 'text') return String(value);
  const n = Number(value);
  if (!Number.isFinite(n)) return 'Not set';
  switch (column.unit) {
    case 'usd':
      return `${display.symbol}${grouped(n * display.fromUsd, 3)}`;
    case 'usd_per_hr':
      return `${display.symbol}${grouped(n * display.fromUsd, 2)}`;
    case 'minutes':
      return grouped(n, 2);
    case 'usd_per_kg':
      return `${display.symbol}${grouped(n * display.fromUsd, 3)}`;
    case 'seconds':
      return grouped(n, 1);
    case 'kg':
      return grouped(n, 3);
    case 'percent':
      return grouped(n, 2);
    case 'count':
      return grouped(n, 0);
    default:
      return String(value);
  }
}

export function notModelled(table: CostTable): { label: string; note: string }[] {
  return table.columns
    .filter((c) => !c.modelled)
    .map((c) => ({ label: c.label, note: c.note ?? 'Not modelled.' }));
}

export interface CellChange {
  scenario?: { annualVolume?: number; batchSize?: number };
  calculatorInputs?: { calculator: string; field: string; value: number }[];
}

export function readCellInput(
  text: string,
  edit: CellEdit,
): { ok: true; value: number } | { ok: false; error: string } {
  const n = Number(text.replace(/,/g, '').trim());
  if (text.trim() === '' || !Number.isFinite(n))
    return { ok: false, error: 'Enter a number.' };
  if (n <= 0) return { ok: false, error: 'Enter a number above zero.' };
  if (edit.kind === 'scenario' && !Number.isInteger(n))
    return { ok: false, error: 'Enter a whole number.' };
  return { ok: true, value: n };
}

export function cellChange(edit: CellEdit, value: number): CellChange {
  if (edit.kind === 'scenario') return { scenario: { [edit.field]: value } };
  return {
    calculatorInputs: [
      {
        calculator: edit.calculator,
        field: edit.field,
        value: value / edit.secondsPerUnit,
      },
    ],
  };
}

export function cellChangeReason(
  row: Pick<CostRow, 'name'>,
  column: Pick<CostColumn, 'label'>,
  text: string,
): string {
  return `Set ${column.label} of ${row.name} to ${text.trim()} in the Excel view`.slice(
    0,
    300,
  );
}

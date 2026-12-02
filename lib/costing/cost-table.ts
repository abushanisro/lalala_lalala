/**
 * The part's applied cost as a table (backend GET /bom-items/:id/cost-table), and how the page lays it out. Pure, so it is tested. The backend states every
 * number and which columns it has no data for; nothing here computes a cost.
 */
import type { QuoteLine } from "./ex-works-quote";

export type CostUnit = "usd" | "usd_per_kg" | "usd_per_hr" | "minutes" | "seconds" | "kg" | "percent" | "count" | "text";

export interface CostColumn {
  key: string;
  label: string;
  group: string;
  unit: CostUnit;
  /** false: the cost model has no data for this column; `note` says why. */
  modelled: boolean;
  note?: string;
  /** In the compact table; the dialog shows every column. */
  basic: boolean;
}

/** "phase": a part of an operation's cycle, as its calculator gave it: a time, never money. */
export type CostRowKind = "part" | "material" | "group" | "process" | "phase" | "logistics" | "procured" | "tooling";

/**
 * A cell that can be set, as the backend states it (cost-table.ts CellEdit): a scenario input of the part, or the part's own value for one field of
 * the calculator that computed the line, kept in that field's unit (`secondsPerUnit`: the cell shows seconds).
 */
export type CellEdit =
  | { kind: "scenario"; field: "annualVolume" | "batchSize" }
  /** `fieldSeconds`: the field's own value in seconds. For an operation's cycle it is one cycle of the machine, more than the time per part when a cycle makes several parts. */
  | { kind: "calculator"; calculator: string; field: string; secondsPerUnit: number; fieldSeconds?: number };

export interface CostRow {
  id: string;
  parentId: string | null;
  kind: CostRowKind;
  name: string;
  status: "ok" | "attention";
  statusNote?: string;
  /** Where the row's cost came from, when on file (a tooling item's catalog row). */
  note?: string;
  values: Record<string, number | string | null | undefined>;
  /** The cells of this row that can be set, by column key. */
  edits?: Record<string, CellEdit | undefined>;
}

export interface CostTable {
  /** The currency every figure of the table is in. How the part's scenario shows them is `display`. */
  currency: "USD";
  columns: CostColumn[];
  rows: CostRow[];
  /**
   * The part's ex-works quote in USD (backend CostTableQuote): the piece part cost plus the period costs, at the quote rates of the factory the part is
   * made in. Null or absent when no cost is applied or that factory has no rates on file. Its figures are also on the part's row, by column.
   * `lines` are the additions, each with its rate and the amount it is a percentage of.
   */
  quote?: { location: string; source: "organization" | "default"; partCost: number; additions: number; total: number; lines?: QuoteLine[] } | null;
  /** The currency the part's scenario shows its cost in, and what a dollar of the table is in it (backend core/display-currency.ts). Absent: the dollar. */
  display?: CostDisplay;
}

export type ColumnSet = "basic" | "all";

export function columnsFor(table: CostTable, set: ColumnSet): CostColumn[] {
  return set === "all" ? table.columns : table.columns.filter((c) => c.basic);
}

/** The header band over the columns: consecutive columns of one group share one cell. */
export function columnGroups(columns: readonly CostColumn[]): { group: string; span: number }[] {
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

/** The rows to draw, in tree order, without those under a collapsed row. The tree is the parentId links the backend states. */
export function visibleRows(rows: readonly CostRow[], collapsed: ReadonlySet<string>): VisibleRow[] {
  const children = new Map<string | null, CostRow[]>();
  for (const r of rows) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r]);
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
  /** Display currency symbol, e.g. "$". */
  symbol: string;
  /** Multiplier from USD (the table's currency) to the display currency. */
  fromUsd: number;
}

/** How the table says it is shown: the currency by its ISO 4217 code, and the exchange rate behind it in words (null for the dollar). */
export interface CostDisplay extends Display {
  currency: string;
  note: string | null;
}

const grouped = (n: number, digits: number) => n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** One cell as text; "—" for an empty one. */
export function formatCell(value: number | string | null | undefined, column: CostColumn, display: Display): string {
  if (value === null || value === undefined || value === "") return "—";
  if (column.unit === "text") return String(value);
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  switch (column.unit) {
    case "usd": return `${display.symbol}${grouped(n * display.fromUsd, 3)}`;
    case "usd_per_hr": return `${display.symbol}${grouped(n * display.fromUsd, 2)}`;
    case "minutes": return grouped(n, 2);
    case "usd_per_kg": return `${display.symbol}${grouped(n * display.fromUsd, 3)}`;
    case "seconds": return grouped(n, 1);
    case "kg": return grouped(n, 3);
    case "percent": return grouped(n, 2);
    case "count": return grouped(n, 0);
    default: return String(value);
  }
}

/** The columns the dialog says it cannot fill, with why: one line each, for its legend. */
export function notModelled(table: CostTable): { label: string; note: string }[] {
  return table.columns.filter((c) => !c.modelled).map((c) => ({ label: c.label, note: c.note ?? "Not modelled." }));
}

/** The inputs of one cost change (POST cost-studio-changes): never a cost; the engines compute the cost from them. */
export interface CellChange {
  scenario?: { annualVolume?: number; batchSize?: number };
  calculatorInputs?: { calculator: string; field: string; value: number }[];
}

/**
 * What the person typed in a cell, read as the cell's input: a number above zero (a whole one for a volume or a batch), in the cell's own unit.
 * An error says why it cannot be used.
 */
export function readCellInput(text: string, edit: CellEdit): { ok: true; value: number } | { ok: false; error: string } {
  const n = Number(text.replace(/,/g, "").trim());
  if (text.trim() === "" || !Number.isFinite(n)) return { ok: false, error: "Enter a number." };
  if (n <= 0) return { ok: false, error: "Enter a number above zero." };
  if (edit.kind === "scenario" && !Number.isInteger(n)) return { ok: false, error: "Enter a whole number." };
  return { ok: true, value: n };
}

/** The change that sets a cell: the scenario input, or the calculator field in its own unit (the cell's seconds divided by the unit's). */
export function cellChange(edit: CellEdit, value: number): CellChange {
  if (edit.kind === "scenario") return { scenario: { [edit.field]: value } };
  return { calculatorInputs: [{ calculator: edit.calculator, field: edit.field, value: value / edit.secondsPerUnit }] };
}

/** Why the change was made, as it is kept with the change and the audit event: the row and the column, from the Excel view. */
export function cellChangeReason(row: Pick<CostRow, "name">, column: Pick<CostColumn, "label">, text: string): string {
  return `Set ${column.label} of ${row.name} to ${text.trim()} in the Excel view`.slice(0, 300);
}

import type { CostDisplay, CostRow, CostTable } from '@/lib/costing/cost-table';
import { QUOTE_BASE_LABELS, formatPct } from '@/lib/costing/ex-works-quote';
import { formatDuration } from '@/lib/costing/format-cycle';

type Value = number | string | null | undefined;
const num = (value: Value): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const words = (value: Value): string => (typeof value === 'string' ? value.trim() : '');

export interface MiniSplit {
  key: 'material' | 'process' | 'setup' | 'tooling' | 'logistics' | 'other';
  label: string;
  value: number;
}
export interface MiniOperation {
  id: string;
  name: string;
  group: string;
  machine: string;
  cycleSec: number | null;
  machineCycleSec: number | null;
  cost: number | null;
  attention: string | null;
  phases: { name: string; seconds: number }[];
}
export interface MiniMaterial {
  id: string;
  name: string;
  cost: number | null;
}
export interface MiniTooling {
  id: string;
  name: string;
  perPart: number | null;
  investment: number | null;
  note: string | null;
}
export interface MiniQuoteLine {
  key: string;
  label: string;
  of: string;
  amount: number;
}
export interface MiniQuote {
  factory: string;
  own: boolean;
  partCost: number;
  lines: MiniQuoteLine[];
  total: number;
}
export interface MiniMi {
  name: string;
  total: number | null;
  split: MiniSplit[];
  materials: MiniMaterial[];
  materialUnitCost: number | null;
  finishMassKg: number | null;
  operations: MiniOperation[];
  tooling: MiniTooling[];
  investment: number | null;
  attention: string | null;
  quote: MiniQuote | null;
  display: CostDisplay;
}

export const USD_DISPLAY: CostDisplay = {
  currency: 'USD',
  symbol: '$',
  fromUsd: 1,
  note: null,
};

export function displayOf(given: Partial<CostDisplay> | null | undefined): CostDisplay {
  const { currency, symbol, fromUsd, note } = given ?? {};
  if (
    typeof currency !== 'string' ||
    typeof symbol !== 'string' ||
    typeof fromUsd !== 'number' ||
    !Number.isFinite(fromUsd) ||
    fromUsd <= 0
  )
    return USD_DISPLAY;
  return {
    currency,
    symbol,
    fromUsd,
    note: typeof note === 'string' && note.trim() !== '' ? note : null,
  };
}

const SPLIT: readonly { key: MiniSplit['key']; column: string; label: string }[] = [
  { key: 'material', column: 'materialCost', label: 'Material' },
  { key: 'process', column: 'processCost', label: 'Process' },
  { key: 'setup', column: 'amortizedBatchSetup', label: 'Setup' },
  { key: 'tooling', column: 'tooling', label: 'Tooling' },
  { key: 'logistics', column: 'logistics', label: 'Logistics' },
  { key: 'other', column: 'otherDirect', label: 'Procured' },
];

function machineCycle(row: CostRow, perPart: number | null): number | null {
  const cell = row.edits?.laborTimeSec;
  const own = cell?.kind === 'calculator' ? (cell.fieldSeconds ?? null) : null;
  return own !== null &&
    perPart !== null &&
    Math.abs(own - perPart) > 1e-6 * Math.max(1, perPart)
    ? own
    : null;
}

export function miniMiFrom(table: CostTable | null | undefined): MiniMi | null {
  const part = table?.rows.find((r) => r.kind === 'part');
  if (!table || !part) return null;
  const children = new Map<string, CostRow[]>();
  for (const row of table.rows)
    if (row.parentId)
      children.set(row.parentId, [...(children.get(row.parentId) ?? []), row]);
  const groupOf = new Map(
    table.rows
      .filter((r) => r.kind === 'group')
      .flatMap((g) => (children.get(g.id) ?? []).map((p) => [p.id, g.name] as const)),
  );
  const total = num(part.values.pieceCost);
  const costed = table.rows.some(
    (r) => r.kind !== 'part' && r.kind !== 'group' && r.kind !== 'phase',
  );
  return {
    name: part.name,
    total: costed ? total : null,
    split: SPLIT.flatMap(({ key, column, label }) => {
      const value = num(part.values[column]);
      return value !== null && value !== 0 ? [{ key, label, value }] : [];
    }),
    materials: table.rows
      .filter((r) => r.kind === 'material')
      .map((r) => ({ id: r.id, name: r.name, cost: num(r.values.materialCost) })),
    materialUnitCost: num(part.values.materialUnitCost),
    finishMassKg: num(part.values.finishMassKg),
    operations: table.rows
      .filter((r) => r.kind === 'process')
      .map((r) => {
        const process = num(r.values.processCost),
          setup = num(r.values.amortizedBatchSetup),
          cycleSec = num(r.values.laborTimeSec);
        return {
          id: r.id,
          name: r.name,
          group: groupOf.get(r.id) ?? '',
          machine: words(r.values.machineName),
          cycleSec,
          machineCycleSec: machineCycle(r, cycleSec),
          cost: process === null && setup === null ? null : (process ?? 0) + (setup ?? 0),
          attention:
            r.status === 'attention'
              ? (r.statusNote ?? 'This operation needs a look.')
              : null,
          phases: (children.get(r.id) ?? []).flatMap((ph) => {
            const seconds = num(ph.values.laborTimeSec);
            return ph.kind === 'phase' && seconds !== null
              ? [{ name: ph.name, seconds }]
              : [];
          }),
        };
      }),
    tooling: table.rows
      .filter((r) => r.kind === 'tooling')
      .map((r) => ({
        id: r.id,
        name: r.name,
        perPart: num(r.values.tooling),
        investment: num(r.values.capitalInvestment),
        note: r.note ?? null,
      })),
    investment: num(part.values.capitalInvestment),
    attention: part.status === 'attention' ? (part.statusNote ?? null) : null,
    quote: costed ? quoteOf(table.quote) : null,
    display: displayOf(table.display),
  };
}

function quoteOf(quote: CostTable['quote']): MiniQuote | null {
  if (!quote || !Array.isArray(quote.lines) || quote.lines.length === 0) return null;
  return {
    factory: quote.location,
    own: quote.source === 'organization',
    partCost: quote.partCost,
    total: quote.total,
    lines: quote.lines.map((line) => ({
      key: line.key,
      label: line.label,
      of: `${formatPct(line.pct)} of ${QUOTE_BASE_LABELS[line.base]}`,
      amount: line.amount,
    })),
  };
}

export interface MiniItem {
  materialGrade?: string | null | undefined;
  annualVolume?: number | null | undefined;
  scenarioOverrides?: Record<string, unknown> | null | undefined;
  resolvedCostingInputs?:
    { batchSize?: number | null; productionLifeYears?: number | null } | null | undefined;
}
export interface MiniInput {
  label: string;
  value: string;
}

export function miniInputs(
  item: MiniItem,
  regions: readonly { region: string; name: string; isDefault: boolean }[] = [],
): MiniInput[] {
  const set = item.scenarioOverrides ?? {};
  const text = (key: string): string =>
    typeof set[key] === 'string' ? set[key].trim() : '';
  const count = (key: string): number | null => num(set[key] as Value);
  const resolved = item.resolvedCostingInputs ?? {};
  const life = count('productionLifeYears') ?? num(resolved.productionLifeYears);
  const batch = count('batchSize') ?? num(resolved.batchSize);
  return [
    { label: 'Material', value: (item.materialGrade ?? '').trim() || 'Not chosen' },
    { label: 'Process', value: text('processGroup') || 'Not chosen' },
    {
      label: 'Made in',
      value:
        [
          text('location'),
          (
            regions.find((r) => r.region === text('costRegion')) ??
            regions.find((r) => r.isDefault)
          )?.name,
        ]
          .filter(Boolean)
          .join(' · ') || 'Not chosen',
    },
    {
      label: 'Quantity a year',
      value:
        item.annualVolume != null
          ? item.annualVolume.toLocaleString('en-US')
          : 'Not stated',
    },
    {
      label: 'Production life',
      value: life !== null ? `${life} ${life === 1 ? 'year' : 'years'}` : "Engine's own",
    },
    {
      label: 'Batch size',
      value: batch !== null ? batch.toLocaleString('en-US') : 'From the quantity',
    },
  ];
}

export function appliedRevision(item: MiniItem | null | undefined): number {
  const applied = item?.scenarioOverrides?.appliedScenario;
  const revision =
    typeof applied === 'object' && applied !== null
      ? (applied as { revision?: unknown }).revision
      : null;
  return typeof revision === 'number' && Number.isFinite(revision) ? revision : 0;
}

export function money(value: number | null, display?: CostDisplay | number): string {
  if (value === null) return 'Not set';
  const { symbol, fromUsd } = typeof display === 'object' ? display : USD_DISPLAY;
  const shown = value * fromUsd;
  const digits = Math.abs(shown) >= 1 || shown === 0 ? 2 : 3;
  return `${symbol}${shown.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function currencyNote(display: CostDisplay): string | null {
  if (display.currency === 'USD') return null;
  return display.note
    ? `Shown in ${display.currency}. ${display.note}.`
    : `Shown in ${display.currency}.`;
}

export function cycle(seconds: number | null): string {
  return seconds === null ? 'Not set' : formatDuration(seconds);
}

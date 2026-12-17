import type { CostChangeResult } from '@/lib/api/cost-studio';

/**
 * What entering tolerances did to the part's cost, as the Tolerance Editor says it: the cost per part before and after in the
 * currency the part is shown in, and each operation that was added, removed or changed with its own cost. The figures are the
 * stored cost's (POST /cost-studio-changes): nothing is worked out here.
 */
export interface ToleranceCostChange {
  before: string;
  after: string;
  /** False when the cost per part is the same to the cent it is shown at. */
  moved: boolean;
  rows: { name: string; text: string }[];
  warnings: string[];
}

const money = (usd: number | null, display: { symbol: string; fromUsd: number }): string =>
  (usd === null ? '—' : `${display.symbol}${(usd * display.fromUsd).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export function toleranceCostChange(result: CostChangeResult): ToleranceCostChange {
  const dollars = { symbol: '$', fromUsd: 1 };
  const shown = { before: result.display?.before ?? dollars, after: result.display?.after ?? dollars };
  const before = money(result.before.total, shown.before), after = money(result.after.total, shown.after);
  const rows = (result.rows ?? []).filter((row) => row.kind === 'process').map((row) => ({
    name: row.name,
    text: row.before === null ? `added, ${money(row.after, shown.after)}`
      : row.after === null ? `removed, was ${money(row.before, shown.before)}`
        : `${money(row.before, shown.before)} to ${money(row.after, shown.after)}`,
  }));
  return { before, after, moved: before !== after, rows, warnings: result.warnings };
}

import type { CostChangeResult } from '@/lib/api/cost-studio';

export interface ToleranceCostChange {
  before: string;
  after: string;
  moved: boolean;
  rows: { name: string; text: string }[];
  warnings: string[];
}

const money = (
  usd: number | null,
  display: { symbol: string; fromUsd: number },
): string =>
  usd === null
    ? 'Not set'
    : `${display.symbol}${(usd * display.fromUsd).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function toleranceCostChange(result: CostChangeResult): ToleranceCostChange {
  const dollars = { symbol: '$', fromUsd: 1 };
  const shown = {
    before: result.display?.before ?? dollars,
    after: result.display?.after ?? dollars,
  };
  const before = money(result.before.total, shown.before),
    after = money(result.after.total, shown.after);
  const rows = (result.rows ?? [])
    .filter((row) => row.kind === 'process')
    .map((row) => ({
      name: row.name,
      text:
        row.before === null
          ? `added, ${money(row.after, shown.after)}`
          : row.after === null
            ? `removed, was ${money(row.before, shown.before)}`
            : `${money(row.before, shown.before)} to ${money(row.after, shown.after)}`,
    }));
  return { before, after, moved: before !== after, rows, warnings: result.warnings };
}

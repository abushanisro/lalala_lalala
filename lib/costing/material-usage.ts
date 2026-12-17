import type { BlankSpecDto } from '@/lib/api/hooks/useBOMItems';

// The material record's usage is derived by the backend (costing/shared/material-usage.ts) when a scenario is applied. The web app only needs to
// know whether a blank is a real machining stock, to show where the record's Gross Usage came from.

const STOCK_DRIVEN_FORMS: readonly BlankSpecDto['form'][] = ['round_bar', 'hex_bar', 'rectangular_bar', 'square_bar', 'plate', 'round_tube', 'billet', 'extrusion'];

/**
 * True when `blankSpec` describes a real, density-resolved machining stock whose weight drives Gross Usage: both weights real and the stock at least
 * as heavy as the part (a blank lighter than the part it is cut from is inconsistent geometry or units, and is not trusted).
 */
export function isStockDrivenBlank(
  blankSpec: Pick<BlankSpecDto, 'form' | 'grossWeightKg' | 'netWeightKg'> | null | undefined,
): boolean {
  if (!blankSpec || !STOCK_DRIVEN_FORMS.includes(blankSpec.form)) return false;
  return blankSpec.grossWeightKg > 0 && blankSpec.netWeightKg > 0 && blankSpec.grossWeightKg >= blankSpec.netWeightKg;
}

/**
 * The scrap of a usage, per cent of the gross usage: the share of the stock that is not in the part. To two places, as the dialog
 * shows it. Null without a gross usage.
 */
export function scrapPctOf(grossKg: number, netKg: number): number | null {
  return grossKg > 0 ? Number((((grossKg - netKg) / grossKg) * 100).toFixed(2)) : null;
}

/**
 * The gross usage that leaves `scrapPct` of itself as scrap around a net usage: net / (1 - scrap). To four places of a kg, as a
 * record keeps it. Null without a net usage, and for a figure that is no share of a stock (below 0, or 100 and above).
 */
export function grossForScrap(netKg: number, scrapPct: number): number | null {
  if (!(netKg > 0) || !(scrapPct >= 0) || scrapPct >= 100) return null;
  return Number((netKg / (1 - scrapPct / 100)).toFixed(4));
}

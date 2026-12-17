/**
 * Opening a saved material cost record to edit it: the dialog starts from the record's own figures, and its money is typed and
 * shown in the currency the cost is shown in.
 *
 * A record's money is kept in USD per kg (unit cost, reclaim rate), whatever currency the part is costed in. The dialog converts
 * both ways through the cost summary's one rate.
 */

/** The fields of a saved record this module reads. */
export interface SavedMaterialRecord {
  scrap?: number | null;
  overhead?: number | null;
  /** USD per kg. */
  unitCost?: number | null;
  /** USD per kg of scrap. */
  reclaimRate?: number | null;
  quarter?: string | null;
  /** The record's gross usage was typed by hand over the calculated one, and the reason given for it, if any. */
  grossUsageIsOverridden?: boolean | null;
  grossUsageOverrideReason?: string | null;
}

/**
 * What the dialog's fields start from when a saved record is opened: every figure the record holds. Its reclaim rate is one of
 * them (it was left at zero, so saving an edit wrote the record's reclaim value off), and so is its unit cost: `priceIsTheRecords`
 * says the record has a price of its own to cost at (a record saved with none is priced from the material database).
 * `grossIsTyped`: its gross usage was typed by hand, so the calculated one must not be written over it when the record is opened
 * (it was, and saving then wrote the typed figure off).
 */
export function fieldsOfRecord(record: SavedMaterialRecord): {
  scrap: number; overhead: number; unitCostUsd: number; reclaimRateUsd: number; quarter: string; priceIsTheRecords: boolean;
  grossIsTyped: boolean; grossTypedReason: string;
} {
  const unitCostUsd = Number(record.unitCost) || 0;
  const quarter = record.quarter ?? '';
  return {
    scrap: record.scrap ?? 0,
    overhead: record.overhead ?? 0,
    unitCostUsd,
    reclaimRateUsd: Number(record.reclaimRate) || 0,
    quarter: quarter.length > 0 ? quarter : 'q1',
    priceIsTheRecords: unitCostUsd > 0,
    grossIsTyped: record.grossUsageIsOverridden === true,
    grossTypedReason: record.grossUsageIsOverridden === true ? record.grossUsageOverrideReason ?? '' : '',
  };
}

/**
 * The unit cost (USD per kg) the dialog costs at. The record's own price while the record is being edited as it is: opening a
 * record must show the record, not re-price it from the material database, whose price may be another day's or another source's
 * than the one the record was costed at. `recordUsd` is zero once a material is chosen or a price typed, and for a record saved
 * with no price: then the database's price for the location, then a price typed by hand.
 */
export function unitCostInUseUsd(prices: { recordUsd: number; databaseUsd: number; typedUsd: number }): number {
  return prices.recordUsd || prices.databaseUsd || prices.typedUsd || 0;
}

/** A USD rate as its field shows it in the display currency: to four places, so a figure typed there reads back as typed. */
export function rateInDisplay(usd: number, usdToDisplayRate: number): number {
  return Number((usd * usdToDisplayRate).toFixed(4));
}

/** A rate typed in the display currency, as the USD figure the record keeps. */
export function rateFromDisplay(shown: number, usdToDisplayRate: number): number {
  return usdToDisplayRate > 0 ? shown / usdToDisplayRate : shown;
}

/** Two prices differ when they are more than half a percent apart: less is the rounding of a price shown to two places. */
export function pricesDiffer(a: number, b: number): boolean {
  return a > 0 && b > 0 && Math.abs(a - b) / a > 0.005;
}

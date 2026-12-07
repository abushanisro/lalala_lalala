// What a BOM shows as an item's cost, and how an amount is written. One place for the list and the tree, so a part shows the same
// figure in both. Pure.
import { formatProjectMoney } from '@/lib/costing/project-costs';

/** The fields of an item its shown cost is read from. */
export interface CostedItem { computedCost?: number | undefined; computedCostCurrency?: string | undefined; unitCost?: number | undefined }

/**
 * The cost an item shows, with its currency: its latest computed cost (in its snapshot's currency; an assembly's is rolled up from
 * its children), else its bought price (no currency is stored for it).
 */
export const shownCostOf = (item: CostedItem): { amount: number | undefined; currency: string | undefined } =>
  (item.computedCost !== undefined && item.computedCost > 0
    ? { amount: item.computedCost, currency: item.computedCostCurrency }
    : { amount: item.unitCost, currency: undefined });

/** An amount with its currency's symbol ("$2,623.89", "₹5,644.44"); without a known currency, the bare number. Undefined for no amount. */
export function moneyOf(amount: number | undefined, currency?: string): string | undefined {
  if (amount === undefined) return undefined;
  if (currency) {
    try {
      return formatProjectMoney(amount, currency);
    } catch {
      return `${currency} ${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
  }
  return amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** The currency a BOM total is reported in when the server does not say (an older server): the rollup's dollar. */
export const BOM_TOTAL_CURRENCY = 'USD';

/** The currency a BOM's total is in: the one the server reports with it (its parts' factory currency), else the rollup's dollar. */
export const bomTotalCurrency = (bom: { totalCostCurrency?: string | undefined } | null | undefined): string => bom?.totalCostCurrency ?? BOM_TOTAL_CURRENCY;

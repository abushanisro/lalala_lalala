/**
 * The hourly rate of a machine (mhr_records) in US dollars: the one currency every costing reader works in before it converts to
 * the factory's own.
 *
 * The reference machines hold `total_machine_hour_rate` in USD whatever their location (`currency` = USD). A machine a person
 * saves in HR Rates for a location with another currency is different: MHRService stores its `total_machine_hour_rate` (and
 * `manual_mhr_value`) in that currency, says so in `currency`, and keeps the dollar figure in `mhr_usd_per_hour`. Reading such a
 * row's total as dollars priced an Indian machine about 94 times too high, so the row's own currency decides which column is read.
 */

/** The columns of a mhr_records row that say what the machine costs an hour, and in which currency. */
export interface MachineRateColumns {
  total_machine_hour_rate?: number | string | null;
  manual_mhr_value?: number | string | null;
  is_manual_entry?: boolean | null;
  mhr_usd_per_hour?: number | string | null;
  currency?: string | null;
}

/**
 * Which stored figure is the row's rate, where its total and its manual value differ. Each reader keeps the rule it had:
 *  - 'total_then_manual': the total, the manual value only when there is no total (machine selection);
 *  - 'manual_when_flagged': the manual value on a row flagged as a manual entry, else the total (the inspection resources).
 */
export type RatePick = 'total_then_manual' | 'manual_when_flagged';

const positive = (value: number | string | null | undefined): number => {
  const n = typeof value === 'string' ? parseFloat(value) : value;
  return n != null && Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * The machine's rate in USD per hour, or 0 when the row has none that can be read as dollars (the readers treat 0 as "no rate":
 * the machine is not a candidate, and nothing is charged from a figure in an unknown currency).
 */
export function machineRateUsd(row: MachineRateColumns, pick: RatePick = 'total_then_manual'): number {
  const currency = (row.currency ?? 'USD').trim().toUpperCase();
  if (currency === '' || currency === 'USD') {
    const total = positive(row.total_machine_hour_rate);
    const manual = positive(row.manual_mhr_value);
    if (pick === 'manual_when_flagged') return row.is_manual_entry ? manual : total;
    return total > 0 ? total : manual;
  }
  // Another currency: the stored total is not dollars. The dollar figure is the row's own mhr_usd_per_hour.
  return positive(row.mhr_usd_per_hour);
}

/** The columns a query must select for machineRateUsd to read a row. */
export const MACHINE_RATE_COLUMNS = 'total_machine_hour_rate, manual_mhr_value, is_manual_entry, mhr_usd_per_hour, currency';

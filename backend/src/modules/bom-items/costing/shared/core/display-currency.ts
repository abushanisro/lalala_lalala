/**
 * The currency a part's cost is shown in, and how its stored figures get there. One rule for every view of a cost: the cost summary of
 * the part's own page, the stored cost table, the panel beside a chat and the chat's own tools. Pure: the rates are handed in.
 *
 * A scenario may name a currency to be shown in (the Currency & Ask Price widget, or the chat beside the part). It is kept with the
 * rate from the factory's own currency to it, as an FX snapshot (see physics/scenario-overrides.ts), so the same scenario shows the
 * same cost tomorrow.
 */
import { resolveScenarioFxSnapshot } from '../physics/scenario-overrides';

import { CURRENCY_SYMBOLS, LOCATION_INFO } from './default-rates.constants';

/** The budget rates a display currency is worked out with: an organization's rate snapshot, or anything that converts like one. */
export interface DisplayRates { convertStrict(fromCurrency: string, toCurrency: string): number }

export interface DisplayCurrency {
  currency: string;
  currencySymbol: string;
  /** An amount in the factory's own currency times this is the amount in `currency`. */
  rate: number;
  /** An amount in USD times this is the amount in `currency`. */
  usdToDisplayRate: number;
}

/** The currency of the Digital Factory a part is made in; a place the table does not name is priced as 'Other'. */
export function factoryCurrencyOf(location: string): string {
  return (LOCATION_INFO[location] ?? LOCATION_INFO['Other']).code;
}

/**
 * The display currency for a costing response: the scenario's saved FX snapshot when one is on file AND its factoryCurrency still
 * matches the factory's actual currency, using its EXACT stored rate, never re-derived, so reopening a scenario reproduces the same
 * cost even if today's rate has since changed. A stale snapshot from a Digital Factory that has since changed is deliberately ignored
 * rather than misapplied to the wrong native currency. With no usable snapshot the cost is shown in USD, through the budget rate.
 *
 * usdToDisplayRate is a SEPARATE concept from `rate`: it answers "how many units of the display currency is 1 USD worth?", for
 * converting fields that are ALWAYS stored in USD regardless of factory (raw material unit costs, packaging / procured / tooling
 * totals, a process record's machine and labour rates). `rate` converts what an engine computed in the factory's own currency.
 * Confusing the two is how a real $1.175/kg was once relabelled ₹1.175/kg instead of converted, where the factory's own currency was
 * itself the display currency (rate is 1 there, usdToDisplayRate is not).
 */
export function displayCurrencyOf(
  scenarioOverrides: Record<string, unknown> | null | undefined,
  localCurrencyCode: string,
  rates: DisplayRates,
): DisplayCurrency {
  const snapshot = resolveScenarioFxSnapshot(scenarioOverrides);
  if (snapshot && snapshot.factoryCurrency === localCurrencyCode) {
    const currency = snapshot.scenarioCurrency;
    return {
      currency,
      currencySymbol: CURRENCY_SYMBOLS[currency] ?? currency,
      rate: snapshot.rate,
      usdToDisplayRate: currency === 'USD' ? 1 : rates.convertStrict('USD', localCurrencyCode) * snapshot.rate,
    };
  }
  if (localCurrencyCode === 'USD') {
    return { currency: 'USD', currencySymbol: '$', rate: 1, usdToDisplayRate: 1 };
  }
  return {
    currency: 'USD', currencySymbol: '$',
    rate: rates.convertStrict(localCurrencyCode, 'USD'),
    usdToDisplayRate: 1,
  };
}

// ── The stored cost table (kept in USD) and what shows it ───────────────────────────────────────────────────────────────────────

/** How a cost kept in USD is shown: the currency, its symbol, and what one dollar is in it. */
export interface CostDisplay {
  /** ISO 4217. */
  currency: string;
  symbol: string;
  /** A stored (USD) figure times this is the figure shown. 1 for the dollar. */
  fromUsd: number;
  /** The exchange rate behind it, in words ("1 USD = 89.92 INR, the reference rate of 2026-12-02"); null when the cost is shown in dollars. */
  note: string | null;
}

export const USD_DISPLAY: CostDisplay = { currency: 'USD', symbol: '$', fromUsd: 1, note: null };

const placeOf = (scenarioOverrides: Record<string, unknown> | null | undefined): string => {
  const location = scenarioOverrides?.['location'];
  return typeof location === 'string' ? location.trim() : '';
};

/**
 * True when the part's scenario shows its cost in a currency other than the dollar: it names one, with a rate taken for the factory
 * the part is made in now. Only then are the organization's rates needed to show the stored table.
 */
export function shownInAnotherCurrency(scenarioOverrides: Record<string, unknown> | null | undefined): boolean {
  const location = placeOf(scenarioOverrides), snapshot = resolveScenarioFxSnapshot(scenarioOverrides);
  return location !== '' && !!snapshot && snapshot.scenarioCurrency !== 'USD' && snapshot.factoryCurrency === factoryCurrencyOf(location);
}

/** A rate as it is said: two decimals from a hundred up, four below, so a rate under one keeps its figures. */
const rateText = (rate: number): string => rate.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: rate >= 100 ? 2 : 4 });

/**
 * How the part's stored cost (USD) is shown, by the same rule as its cost summary: displayCurrencyOf. A part with no place it is made
 * in, or with no currency chosen for the factory it is made in now, is shown in dollars.
 */
export function costDisplayOf(scenarioOverrides: Record<string, unknown> | null | undefined, rates: DisplayRates): CostDisplay {
  if (!shownInAnotherCurrency(scenarioOverrides)) return USD_DISPLAY;
  const local = factoryCurrencyOf(placeOf(scenarioOverrides));
  const shown = displayCurrencyOf(scenarioOverrides, local, rates);
  const snapshot = resolveScenarioFxSnapshot(scenarioOverrides);
  if (!snapshot || !(shown.usdToDisplayRate > 0) || !Number.isFinite(shown.usdToDisplayRate)) return USD_DISPLAY;
  const taken = snapshot.rateType === 'custom' ? 'a rate entered by hand'
    : snapshot.rateType === 'budget' ? "the organization's budget rate"
      : `the reference rate${snapshot.rateDate ? ` of ${snapshot.rateDate}` : ''}`;
  const rate = `1 USD = ${rateText(shown.usdToDisplayRate)} ${shown.currency}`;
  // The dollar reaches the factory's own currency at the organization's budget rate; the snapshot's rate goes on from there.
  const note = local === 'USD' ? `${rate}, ${taken}`
    : local === shown.currency ? `${rate}, the organization's budget rate`
      : `${rate}: the organization's budget rate to ${local}, then ${taken} to ${shown.currency}`;
  return { currency: shown.currency, symbol: shown.currencySymbol, fromUsd: shown.usdToDisplayRate, note };
}

/**
 * Money as a view of the stored cost writes it: the display's symbol, two decimals from one unit up and three below it, where two
 * would round a real cost to nothing. The chat's tools and the panel beside the chat write it the same way, so what the chat says is
 * what the person sees. Null for no figure.
 */
export function moneyIn(display: CostDisplay): (usd: unknown) => string | null {
  return (usd) => {
    if (usd === null || usd === undefined || usd === '') return null;
    const n = Number(usd);
    if (!Number.isFinite(n)) return null;
    const shown = n * display.fromUsd;
    const digits = Math.abs(shown) >= 1 || shown === 0 ? 2 : 3;
    return `${display.symbol}${shown.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  };
}

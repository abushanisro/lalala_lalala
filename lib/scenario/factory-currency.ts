// The currency a part's cost is shown in and what the Scenario tab stages with it. A part is costed in its Digital Factory's own
// currency and may be shown in another: the rate from the one to the other is saved with the scenario, so the same scenario shows the
// same cost tomorrow. Pure helpers: the currency record an Apply saves, and the Ask Price, which is an amount in a currency and must
// never be silently re-read as another one when the currency changes.

/** How the rate from the factory's currency to the shown one was chosen: the live reference rate, the organization's budget rate, or one typed in. */
export type ScenarioRateType = 'reference' | 'budget' | 'custom';

/** A resolved rate from the factory's currency to the shown one. */
export interface ResolvedRate {
  rate: number;
  source: string | null;
  provider: string | null;
  rateDate: string | null;
  /** The provider could not be reached and an earlier rate is shown: only a live rate can be stale. */
  stale?: boolean;
}

/** The currency record an Apply saves (scenario_overrides.fxSnapshot): exactly which rate was applied, and where it came from. */
export interface ScenarioFxSnapshot extends ResolvedRate {
  factoryCurrency: string;
  scenarioCurrency: string;
  rateType: ScenarioRateType;
  retrievedAt: string;
  customReason?: string;
}

/** The rate when the cost is shown in the factory's own currency: no conversion. */
export const IDENTITY_RATE: ResolvedRate = { rate: 1, source: 'identity', provider: null, rateDate: null };

/** A rate typed in: used only when it is a positive number and says why; else null (nothing is saved under a made-up rate). */
export function customRate(rateText: string, reason: string): ResolvedRate | null {
  const rate = Number(rateText);
  const why = reason.trim();
  if (!rateText.trim() || !Number.isFinite(rate) || rate <= 0 || !why) return null;
  return { rate, source: `user-entered — ${why}`, provider: null, rateDate: null };
}

export function scenarioFxSnapshot(input: {
  factoryCurrency: string; scenarioCurrency: string; rate: ResolvedRate; rateType: ScenarioRateType; customReason?: string; at?: Date;
}): ScenarioFxSnapshot {
  const { factoryCurrency, scenarioCurrency, rate, rateType } = input;
  return {
    factoryCurrency, scenarioCurrency,
    provider: rate.provider, source: rate.source, rate: rate.rate, rateDate: rate.rateDate,
    rateType,
    retrievedAt: (input.at ?? new Date()).toISOString(),
    ...(rateType === 'custom' ? { customReason: (input.customReason ?? '').trim() } : {}),
  };
}

/**
 * The Ask Price typed while another currency was shown: it has to be converted or cleared before it can be saved in this one.
 * Null when there is no amount, or the amount is already in the shown currency.
 */
export function askPriceConversion(draft: string, draftCurrency: string | null | undefined, shownCurrency: string | null | undefined): { from: string; to: string } | null {
  if (!draft.trim() || !draftCurrency || !shownCurrency || draftCurrency === shownCurrency) return null;
  return { from: draftCurrency, to: shownCurrency };
}

/**
 * What an Apply writes for the Ask Price: the amount in the shown currency; null to clear it (the field was emptied); undefined to
 * leave the saved one as it is (a conversion is still pending, or the text is not a number).
 */
export function askPricePatch(draft: string, shownCurrency: string, pendingConversion: boolean): { amount: number; currency: string } | null | undefined {
  if (pendingConversion) return undefined;
  const text = draft.trim();
  if (text === '') return null;
  const amount = Number(text);
  return Number.isFinite(amount) && amount >= 0 ? { amount, currency: shownCurrency } : undefined;
}

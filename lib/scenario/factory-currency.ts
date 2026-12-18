export type ScenarioRateType = 'reference' | 'budget' | 'custom';

export interface ResolvedRate {
  rate: number;
  source: string | null;
  provider: string | null;
  rateDate: string | null;
  stale?: boolean;
}

export interface ScenarioFxSnapshot extends ResolvedRate {
  factoryCurrency: string;
  scenarioCurrency: string;
  rateType: ScenarioRateType;
  retrievedAt: string;
  customReason?: string;
}

export const IDENTITY_RATE: ResolvedRate = {
  rate: 1,
  source: 'identity',
  provider: null,
  rateDate: null,
};

export function customRate(rateText: string, reason: string): ResolvedRate | null {
  const rate = Number(rateText);
  const why = reason.trim();
  if (!rateText.trim() || !Number.isFinite(rate) || rate <= 0 || !why) return null;
  return { rate, source: `user-entered — ${why}`, provider: null, rateDate: null };
}

export function scenarioFxSnapshot(input: {
  factoryCurrency: string;
  scenarioCurrency: string;
  rate: ResolvedRate;
  rateType: ScenarioRateType;
  customReason?: string;
  at?: Date;
}): ScenarioFxSnapshot {
  const { factoryCurrency, scenarioCurrency, rate, rateType } = input;
  return {
    factoryCurrency,
    scenarioCurrency,
    provider: rate.provider,
    source: rate.source,
    rate: rate.rate,
    rateDate: rate.rateDate,
    rateType,
    retrievedAt: (input.at ?? new Date()).toISOString(),
    ...(rateType === 'custom' ? { customReason: (input.customReason ?? '').trim() } : {}),
  };
}

export function askPriceConversion(
  draft: string,
  draftCurrency: string | null | undefined,
  shownCurrency: string | null | undefined,
): { from: string; to: string } | null {
  if (
    !draft.trim() ||
    !draftCurrency ||
    !shownCurrency ||
    draftCurrency === shownCurrency
  )
    return null;
  return { from: draftCurrency, to: shownCurrency };
}

export function askPricePatch(
  draft: string,
  shownCurrency: string,
  pendingConversion: boolean,
): { amount: number; currency: string } | null | undefined {
  if (pendingConversion) return undefined;
  const text = draft.trim();
  if (text === '') return null;
  const amount = Number(text);
  return Number.isFinite(amount) && amount >= 0
    ? { amount, currency: shownCurrency }
    : undefined;
}

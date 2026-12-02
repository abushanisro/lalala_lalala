import { Injectable, UnprocessableEntityException } from '@nestjs/common';

import { FxService } from './fx.service';

/**
 * The scenario settings that show a part's cost in a currency: the currency, and the rate from the factory's own currency to it as
 * it was taken. The Currency & Ask Price widget of a part's page writes the same two keys with an Apply (see
 * modules/bom-items/costing/shared/physics/scenario-overrides.ts); every view of the cost reads them by one rule
 * (costing/shared/core/display-currency.ts).
 */
export interface ScenarioFxSettings {
  scenarioCurrency: string;
  fxSnapshot: {
    factoryCurrency: string; scenarioCurrency: string; provider: string | null; source: string | null;
    rate: number; rateDate: string | null; rateType: 'reference' | 'budget'; retrievedAt: string;
  };
}

export interface FxCaller { accessToken: string; organizationId: string | null }

/**
 * Takes the exchange rate a scenario is shown at, for what changes a scenario outside the part's own page (the chat beside a part).
 * The live reference rate is asked first; the organization's budget rate where the reference source has none for the pair. It only
 * says what to write: the caller writes it with the rest of its change.
 */
@Injectable()
export class ScenarioFxService {
  constructor(private readonly fx: FxService) {}

  /** The currency's code, when it is one the application converts (the exchange rate table, and the dollar). Null for any other word. */
  async known(currency: string, accessToken: string): Promise<string | null> {
    const code = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) return null;
    if (code === 'USD') return code;
    return (await this.fx.listCurrencies(accessToken)).some(c => c.code === code) ? code : null;
  }

  /** The currency of the Digital Factory a part is made in. */
  factoryCurrency(location: string): string {
    return this.fx.resolveFactoryCurrency(location).code;
  }

  /**
   * The settings that show the cost of a part made in `location` in `currency`, at a rate taken now. `prefer` is the kind of rate
   * asked first (a scenario that was on the budget rate stays on it). Refused when neither kind has a rate for the pair.
   */
  async settingsFor(location: string, currency: string, caller: FxCaller, prefer: 'reference' | 'budget' = 'reference'): Promise<ScenarioFxSettings> {
    const factoryCurrency = this.factoryCurrency(location);
    const kinds: ('reference' | 'budget')[] = prefer === 'budget' ? ['budget', 'reference'] : ['reference', 'budget'];
    for (const rateType of kinds) {
      // A budget rate is an organization's: without one there is none to ask for.
      if (rateType === 'budget' && !caller.organizationId) continue;
      try {
        const got = await this.fx.getRate({ base: factoryCurrency, quote: currency, rateType, accessToken: caller.accessToken, organizationId: caller.organizationId ?? '' });
        if (Number.isFinite(got.rate) && got.rate > 0) {
          return {
            scenarioCurrency: currency,
            fxSnapshot: { factoryCurrency, scenarioCurrency: currency, provider: got.provider, source: got.source, rate: got.rate, rateDate: got.rateDate, rateType, retrievedAt: got.retrievedAt },
          };
        }
      } catch {
        // This kind of rate has none for the pair (or its source did not answer): the other kind is asked.
      }
    }
    throw new UnprocessableEntityException({
      code: 'no_exchange_rate',
      message: `There is no exchange rate from ${factoryCurrency} to ${currency}: neither the reference rates nor the organization's budget rates have one.`,
    });
  }
}

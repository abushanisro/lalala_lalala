import { describe, expect, it } from 'vitest';

import {
  askPriceConversion,
  askPricePatch,
  customRate,
  IDENTITY_RATE,
  scenarioFxSnapshot,
} from '@/lib/scenario/factory-currency';

const at = new Date('2026-12-09T10:00:00.000Z');

describe('the currency a scenario is shown in', () => {
  it("shown in the factory's own currency, the saved record is a rate of one", () => {
    expect(
      scenarioFxSnapshot({
        factoryCurrency: 'INR',
        scenarioCurrency: 'INR',
        rate: IDENTITY_RATE,
        rateType: 'reference',
        at,
      }),
    ).toEqual({
      factoryCurrency: 'INR',
      scenarioCurrency: 'INR',
      provider: null,
      source: 'identity',
      rate: 1,
      rateDate: null,
      rateType: 'reference',
      retrievedAt: '2026-12-09T10:00:00.000Z',
    });
  });

  it('shown in another currency, the record keeps the rate applied and where it came from', () => {
    const live = {
      rate: 0.01081,
      source: 'ECB reference rates',
      provider: 'frankfurter',
      rateDate: '2026-12-09',
    };
    expect(
      scenarioFxSnapshot({
        factoryCurrency: 'INR',
        scenarioCurrency: 'USD',
        rate: live,
        rateType: 'reference',
        at,
      }),
    ).toEqual({
      factoryCurrency: 'INR',
      scenarioCurrency: 'USD',
      ...live,
      rateType: 'reference',
      retrievedAt: '2026-12-09T10:00:00.000Z',
    });
    expect(
      scenarioFxSnapshot({
        factoryCurrency: 'INR',
        scenarioCurrency: 'USD',
        rate: { ...live, provider: null },
        rateType: 'budget',
        at,
      }).rateType,
    ).toBe('budget');
  });

  it('a typed rate needs a positive number and a reason, and the reason is saved', () => {
    expect(customRate('0.0115', ' contract-locked ')).toEqual({
      rate: 0.0115,
      source: 'user-entered — contract-locked',
      provider: null,
      rateDate: null,
    });
    expect(customRate('0.0115', '  ')).toBeNull();
    expect(customRate('', 'why')).toBeNull();
    expect(customRate('-1', 'why')).toBeNull();
    expect(customRate('abc', 'why')).toBeNull();
    const rate = customRate('0.0115', 'contract-locked');
    expect(
      rate &&
        scenarioFxSnapshot({
          factoryCurrency: 'INR',
          scenarioCurrency: 'USD',
          rate,
          rateType: 'custom',
          customReason: ' contract-locked ',
          at,
        }).customReason,
    ).toBe('contract-locked');
  });
});

describe('the Ask Price is an amount in a currency', () => {
  it('one typed under another currency has to be converted or cleared', () => {
    expect(askPriceConversion('120', 'USD', 'INR')).toEqual({ from: 'USD', to: 'INR' });
    expect(askPriceConversion('120', 'INR', 'INR')).toBeNull();
    expect(askPriceConversion('  ', 'USD', 'INR')).toBeNull();
    expect(askPriceConversion('120', null, 'INR')).toBeNull();
    expect(askPriceConversion('120', 'USD', undefined)).toBeNull();
  });

  it('an Apply saves the amount in the shown currency, clears an emptied field, and leaves anything unsure alone', () => {
    expect(askPricePatch(' 1250.5 ', 'INR', false)).toEqual({
      amount: 1250.5,
      currency: 'INR',
    });
    expect(askPricePatch('', 'INR', false)).toBeNull();
    expect(askPricePatch('12a', 'INR', false)).toBeUndefined();
    expect(askPricePatch('-4', 'INR', false)).toBeUndefined();
    expect(askPricePatch('120', 'INR', true)).toBeUndefined();
  });
});

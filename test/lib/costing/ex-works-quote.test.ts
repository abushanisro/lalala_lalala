import { describe, expect, it } from 'vitest';

import {
  exWorksQuote,
  formatPct,
  readQuoteRates,
  sameQuoteRates,
  QUOTE_LINES,
  type QuoteRates,
} from '@/lib/costing/ex-works-quote';

const RATES: QuoteRates = {
  materialOverheadPct: 2,
  processOverheadPct: 3,
  rejectionPct: 2,
  sgaPct: 10,
  profitPct: 10,
  packingPct: 3,
};

describe('the ex-works quote', () => {
  it('adds each rate on its own base: overheads on the material and the process, the rest on the part cost', () => {
    const quote = exWorksQuote({ material: 40, process: 60, partCost: 100 }, RATES);
    expect(
      quote.lines.map((line) => [
        line.key,
        line.base,
        line.pct,
        line.baseAmount,
        line.amount,
      ]),
    ).toEqual([
      ['materialOverhead', 'material', 2, 40, 0.8],
      ['processOverhead', 'process', 3, 60, 1.8],
      ['rejection', 'partCost', 2, 100, 2],
      ['sga', 'partCost', 10, 100, 10],
      ['profit', 'partCost', 10, 100, 10],
      ['packing', 'partCost', 3, 100, 3],
    ]);
    expect(quote.partCost).toBe(100);
    expect(quote.additions).toBeCloseTo(27.6, 9);
    expect(quote.total).toBeCloseTo(127.6, 9);
  });

  it('takes the part cost as given: tooling, packaging records and procured parts are in it, and in no overhead base', () => {
    const quote = exWorksQuote({ material: 40, process: 50, partCost: 100 }, RATES);
    expect(quote.additions).toBeCloseTo(0.8 + 1.5 + 25, 9);
    expect(quote.total).toBeCloseTo(127.3, 9);
  });

  it('with every rate at zero the quote is the part cost', () => {
    const none: QuoteRates = {
      materialOverheadPct: 0,
      processOverheadPct: 0,
      rejectionPct: 0,
      sgaPct: 0,
      profitPct: 0,
      packingPct: 0,
    };
    expect(
      exWorksQuote({ material: 40, process: 60, partCost: 100 }, none),
    ).toMatchObject({ additions: 0, total: 100 });
  });

  it('lists the additions in the order a quote reads them', () => {
    expect(QUOTE_LINES.map((line) => line.label)).toEqual([
      'Material overhead',
      'Process overhead',
      'Rejection',
      'SG&A',
      'Profit',
      'Packing',
    ]);
  });
});

describe('the rates as typed and shown', () => {
  const typed = {
    materialOverheadPct: '2',
    processOverheadPct: '3',
    rejectionPct: ' 2.5 ',
    sgaPct: '10',
    profitPct: '12.5',
    packingPct: '0',
  };

  it('reads six typed percentages', () => {
    expect(readQuoteRates(typed)).toEqual({
      rates: {
        materialOverheadPct: 2,
        processOverheadPct: 3,
        rejectionPct: 2.5,
        sgaPct: 10,
        profitPct: 12.5,
        packingPct: 0,
      },
    });
  });

  it('refuses an empty field, a word, a negative and more than 100, naming the line: a blank is never a zero', () => {
    expect(readQuoteRates({ ...typed, profitPct: '' })).toEqual({
      error: 'Profit is a percentage from 0 to 100.',
    });
    expect(readQuoteRates({ ...typed, sgaPct: 'ten' })).toEqual({
      error: 'SG&A is a percentage from 0 to 100.',
    });
    expect(readQuoteRates({ ...typed, packingPct: '-1' })).toEqual({
      error: 'Packing is a percentage from 0 to 100.',
    });
    expect(readQuoteRates({ ...typed, materialOverheadPct: '140' })).toEqual({
      error: 'Material overhead is a percentage from 0 to 100.',
    });
  });

  it('writes a rate without trailing zeros', () => {
    expect([2, 12.5, 0.125, 10.0].map(formatPct)).toEqual([
      '2%',
      '12.5%',
      '0.125%',
      '10%',
    ]);
  });

  it('tells when two sets of rates are the same', () => {
    expect(sameQuoteRates(RATES, { ...RATES })).toBe(true);
    expect(sameQuoteRates(RATES, { ...RATES, profitPct: 12 })).toBe(false);
  });
});

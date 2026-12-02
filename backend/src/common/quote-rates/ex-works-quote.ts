/**
 * The ex-works quote of a part: its part cost and what a supplier adds to it to quote the part.
 *
 *   material overhead = rate x material cost
 *   process overhead  = rate x process cost
 *   rejection, SG&A, profit, packing = each its rate x part cost
 *   ex-works quote = part cost + material overhead + process overhead + rejection + SG&A + profit + packing
 *
 * Each rate is applied to its own base, never to another addition (nothing compounds). The rates are a factory's, on file per
 * company (factory_quote_rates, migration 1192). Pure: amounts in, amounts out, in whatever one currency the bases are in.
 * The page computes the same from the figures it shows (lib/costing/ex-works-quote.ts); the two are held together by one worked
 * example in both test suites.
 */

/** The six rates, in percent (2 = 2%). */
export interface QuoteRates {
  materialOverheadPct: number;
  processOverheadPct: number;
  rejectionPct: number;
  sgaPct: number;
  profitPct: number;
  packingPct: number;
}

/** What the rates are applied to, per part. `partCost` is the whole manufacturing cost; material and process are parts of it. */
export interface QuoteBases {
  material: number;
  process: number;
  partCost: number;
}

export type QuoteBase = keyof QuoteBases;
export type QuoteLineKey = 'materialOverhead' | 'processOverhead' | 'rejection' | 'sga' | 'profit' | 'packing';

/** The additions in the order a quote lists them: the line, the rate that prices it and the base that rate is a percentage of. */
export const QUOTE_LINES: readonly { key: QuoteLineKey; label: string; rate: keyof QuoteRates; base: QuoteBase }[] = [
  { key: 'materialOverhead', label: 'Material overhead', rate: 'materialOverheadPct', base: 'material' },
  { key: 'processOverhead', label: 'Process overhead', rate: 'processOverheadPct', base: 'process' },
  { key: 'rejection', label: 'Rejection', rate: 'rejectionPct', base: 'partCost' },
  { key: 'sga', label: 'SG&A', rate: 'sgaPct', base: 'partCost' },
  { key: 'profit', label: 'Profit', rate: 'profitPct', base: 'partCost' },
  { key: 'packing', label: 'Packing', rate: 'packingPct', base: 'partCost' },
];

export const QUOTE_BASE_LABELS: Readonly<Record<QuoteBase, string>> = { material: 'material cost', process: 'process cost', partCost: 'part cost' };

export interface QuoteLine {
  key: QuoteLineKey;
  label: string;
  /** The rate, in percent. */
  pct: number;
  base: QuoteBase;
  /** The amount the rate is a percentage of. */
  baseAmount: number;
  amount: number;
}

export interface ExWorksQuote {
  partCost: number;
  lines: QuoteLine[];
  /** The sum of the lines. */
  additions: number;
  /** partCost + additions. */
  total: number;
}

export function exWorksQuote(bases: QuoteBases, rates: QuoteRates): ExWorksQuote {
  const lines = QUOTE_LINES.map(({ key, label, rate, base }): QuoteLine => ({
    key, label, pct: rates[rate], base, baseAmount: bases[base], amount: (bases[base] * rates[rate]) / 100,
  }));
  const additions = lines.reduce((sum, line) => sum + line.amount, 0);
  return { partCost: bases.partCost, lines, additions, total: bases.partCost + additions };
}

/**
 * A quote as an AI tool result states it: every figure named, each addition with its rate and the amount that rate is a percentage
 * of, so the model quotes the lines and never works one out. `money` writes an amount the way the tool writes money.
 */
export function quoteForModel<M>(quote: ExWorksQuote & { location: string; source: 'organization' | 'default' }, money: (amount: number) => M) {
  return {
    factory: quote.location,
    ratesAre: quote.source === 'organization' ? "the organization's own rates for this factory" : 'the default rates for this factory',
    partCost: money(quote.partCost),
    additions: quote.lines.map((line) => ({ name: line.label, ratePct: line.pct, of: QUOTE_BASE_LABELS[line.base], ofAmount: money(line.baseAmount), amount: money(line.amount) })),
    exWorksQuote: money(quote.total),
    formula: 'part cost + material overhead + process overhead + rejection + SG&A + profit + packing',
  };
}

/** True when every rate is a finite percentage from 0 to 100. */
export function validQuoteRates(rates: QuoteRates): boolean {
  return QUOTE_LINES.every(({ rate }) => {
    const pct = rates[rate];
    return typeof pct === 'number' && Number.isFinite(pct) && pct >= 0 && pct <= 100;
  });
}

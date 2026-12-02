/**
 * The ex-works quote of a part, as the Cost tab shows it under the Total Manufacturing Cost:
 *
 *   material overhead = rate x material cost
 *   process overhead  = rate x process cost
 *   rejection, SG&A, profit, packing = each its rate x part cost
 *   ex-works quote = part cost + material overhead + process overhead + rejection + SG&A + profit + packing
 *
 * Each rate is applied to its own base, never to another addition (nothing compounds). The rates are the factory's, on file per
 * company (GET /quote-rates). The backend computes the same from the stored cost (backend common/quote-rates/ex-works-quote.ts,
 * mirrored here because the two are separate builds); one worked example in both test suites holds them together. The page
 * computes it from the figures it shows, so the quote's part cost is always the total printed above it.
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
export type QuoteLineKey = "materialOverhead" | "processOverhead" | "rejection" | "sga" | "profit" | "packing";

/** The additions in the order a quote lists them: the line, the rate that prices it and the base that rate is a percentage of. */
export const QUOTE_LINES: readonly { key: QuoteLineKey; label: string; rate: keyof QuoteRates; base: QuoteBase }[] = [
  { key: "materialOverhead", label: "Material overhead", rate: "materialOverheadPct", base: "material" },
  { key: "processOverhead", label: "Process overhead", rate: "processOverheadPct", base: "process" },
  { key: "rejection", label: "Rejection", rate: "rejectionPct", base: "partCost" },
  { key: "sga", label: "SG&A", rate: "sgaPct", base: "partCost" },
  { key: "profit", label: "Profit", rate: "profitPct", base: "partCost" },
  { key: "packing", label: "Packing", rate: "packingPct", base: "partCost" },
];

export const QUOTE_BASE_LABELS: Readonly<Record<QuoteBase, string>> = { material: "material cost", process: "process cost", partCost: "part cost" };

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

/** A rate as it is written beside its line: "2%", "12.5%". At most three decimals, the precision the rates are kept at. */
export function formatPct(pct: number): string {
  return `${Number(pct.toFixed(3))}%`;
}

/**
 * Six typed rates as the rates to save, or the first thing wrong with them. A field left empty is an error, never a zero: a blank
 * profit would quote the part at cost.
 */
export function readQuoteRates(drafts: Readonly<Record<keyof QuoteRates, string>>): { rates: QuoteRates } | { error: string } {
  const rates = {} as QuoteRates;
  for (const { label, rate } of QUOTE_LINES) {
    const typed = drafts[rate].trim();
    const pct = typed === "" ? Number.NaN : Number(typed);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return { error: `${label} is a percentage from 0 to 100.` };
    rates[rate] = pct;
  }
  return { rates };
}

/** True when two sets of rates are the same six numbers. */
export function sameQuoteRates(a: QuoteRates, b: QuoteRates): boolean {
  return QUOTE_LINES.every(({ rate }) => a[rate] === b[rate]);
}

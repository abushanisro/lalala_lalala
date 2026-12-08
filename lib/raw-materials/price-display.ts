// How the Raw Materials page shows a material's price at the chosen cost region. Every price raw_materials and
// material_stock_prices hold is USD per kg (backend material-location-price.ts); the region's own currency is shown first
// where the page can convert to it (India: rupees at the organization's budget rate), with the stored dollars beside it.

export type CostRegion = 'india' | 'usa' | 'china' | 'mexico' | 'france' | 'germany' | 'w_europe' | 'e_europe';

export const COST_REGION_LABELS: Record<CostRegion, string> = {
  india: 'India',
  usa: 'USA',
  china: 'China',
  mexico: 'Mexico',
  france: 'France',
  germany: 'Germany',
  w_europe: 'W. Europe',
  e_europe: 'E. Europe',
};

/** The locations stock-form prices are kept for (material_stock_prices); the other regions have none. */
export type StockLocation = 'USA' | 'India';

export function stockLocationOf(region: CostRegion): StockLocation | null {
  return region === 'india' ? 'India' : region === 'usa' ? 'USA' : null;
}

const usd = (value: number, digits: number) => `$${value.toFixed(digits)}`;
const inr = (value: number) => `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface ShownPrice {
  /** What is read first: the region's currency where it can be converted to, else the stored dollars. */
  primary: string;
  /** The stored dollars, when the primary is another currency. */
  secondary: string | null;
}

/**
 * A USD-per-kg price as the region shows it. India is rupees first (the stored dollars beside it); with no rupee rate on file
 * the dollars stand alone, never a guessed conversion. Null when there is no price.
 */
export function shownPrice(usdPerKg: number | null | undefined, region: CostRegion, inrPerUsd: number | null | undefined, usdDigits = 2): ShownPrice | null {
  if (usdPerKg == null || !(usdPerKg > 0)) return null;
  if (region === 'india' && inrPerUsd != null && inrPerUsd > 0) return { primary: inr(usdPerKg * inrPerUsd), secondary: usd(usdPerKg, usdDigits) };
  return { primary: usd(usdPerKg, usdDigits), secondary: null };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-01" as "Nov 2026": the month a price is as of. Null when the date is missing or not a date. */
export function monthOf(date: string | null | undefined): string | null {
  const [, year, monthNumber] = /^(\d{4})-(\d{2})-\d{2}/.exec(date ?? '') ?? [];
  const month = MONTHS[Number(monthNumber) - 1];
  return year && month ? `${month} ${year}` : null;
}

/** "2027-01-15" as "15 Jan 2027". */
export function dayOf(date: string | null | undefined): string | null {
  const [, year, monthNumber, day] = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? '') ?? [];
  const month = MONTHS[Number(monthNumber) - 1];
  return year && month && day ? `${Number(day)} ${month} ${year}` : null;
}

const KIND_LABELS: Record<string, string> = {
  market_benchmark: 'Market benchmark',
  estimated_regional: 'Estimated regional price',
  supplier_quote: 'Supplier quotation',
  customer_approved: 'Customer-approved price',
};

const CONFIDENCE_LABELS: Record<string, string> = {
  listed: 'from a dated Indian price',
  derived: 'worked out from related prices',
  estimate: 'no price found, judged against similar materials',
};

export interface PriceProvenance {
  /** One short line under the price: what kind of price it is and the month it is as of. */
  line: string;
  /** The whole story, for the hover text: kind, how it was found, where it comes from. */
  detail: string;
  /** Set when the price is the last known one: "Stale since 15 Jan 2027". */
  stale: string | null;
}

/** What the India price of a material says about itself (migration 1223). Null when nothing is recorded for it. */
export function indiaPriceProvenance(material: {
  costIndiaKind?: string | null;
  costIndiaConfidence?: string | null;
  costIndiaAsOf?: string | null;
  costIndiaSource?: string | null;
  costIndiaStaleSince?: string | null;
}): PriceProvenance | null {
  const kind = material.costIndiaKind ? KIND_LABELS[material.costIndiaKind] : undefined;
  if (!kind) return null;
  const asOf = monthOf(material.costIndiaAsOf);
  const confidence = material.costIndiaConfidence ? CONFIDENCE_LABELS[material.costIndiaConfidence] : undefined;
  const stale = dayOf(material.costIndiaStaleSince);
  return {
    line: asOf ? `${kind} · ${asOf}` : kind,
    detail: [kind + (confidence ? ` (${confidence})` : ''), material.costIndiaSource ?? null].filter(Boolean).join('. '),
    stale: stale ? `Stale since ${stale}` : null,
  };
}

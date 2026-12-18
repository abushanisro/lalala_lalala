export interface QuoteRates {
  materialOverheadPct: number;
  processOverheadPct: number;
  rejectionPct: number;
  sgaPct: number;
  profitPct: number;
  packingPct: number;
}

export interface QuoteBases {
  material: number;
  process: number;
  partCost: number;
}

export type QuoteBase = keyof QuoteBases;
export type QuoteLineKey =
  'materialOverhead' | 'processOverhead' | 'rejection' | 'sga' | 'profit' | 'packing';

export const QUOTE_LINES: readonly {
  key: QuoteLineKey;
  label: string;
  rate: keyof QuoteRates;
  base: QuoteBase;
}[] = [
  {
    key: 'materialOverhead',
    label: 'Material overhead',
    rate: 'materialOverheadPct',
    base: 'material',
  },
  {
    key: 'processOverhead',
    label: 'Process overhead',
    rate: 'processOverheadPct',
    base: 'process',
  },
  { key: 'rejection', label: 'Rejection', rate: 'rejectionPct', base: 'partCost' },
  { key: 'sga', label: 'SG&A', rate: 'sgaPct', base: 'partCost' },
  { key: 'profit', label: 'Profit', rate: 'profitPct', base: 'partCost' },
  { key: 'packing', label: 'Packing', rate: 'packingPct', base: 'partCost' },
];

export const QUOTE_BASE_LABELS: Readonly<Record<QuoteBase, string>> = {
  material: 'material cost',
  process: 'process cost',
  partCost: 'part cost',
};

export interface QuoteLine {
  key: QuoteLineKey;
  label: string;
  pct: number;
  base: QuoteBase;
  baseAmount: number;
  amount: number;
}

export interface ExWorksQuote {
  partCost: number;
  lines: QuoteLine[];
  additions: number;
  total: number;
}

export function exWorksQuote(bases: QuoteBases, rates: QuoteRates): ExWorksQuote {
  const lines = QUOTE_LINES.map(({ key, label, rate, base }): QuoteLine => ({
    key,
    label,
    pct: rates[rate],
    base,
    baseAmount: bases[base],
    amount: (bases[base] * rates[rate]) / 100,
  }));
  const additions = lines.reduce((sum, line) => sum + line.amount, 0);
  return {
    partCost: bases.partCost,
    lines,
    additions,
    total: bases.partCost + additions,
  };
}

export function formatPct(pct: number): string {
  return `${Number(pct.toFixed(3))}%`;
}

export function readQuoteRates(
  drafts: Readonly<Record<keyof QuoteRates, string>>,
): { rates: QuoteRates } | { error: string } {
  const rates = {} as QuoteRates;
  for (const { label, rate } of QUOTE_LINES) {
    const typed = drafts[rate].trim();
    const pct = typed === '' ? Number.NaN : Number(typed);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100)
      return { error: `${label} is a percentage from 0 to 100.` };
    rates[rate] = pct;
  }
  return { rates };
}

export function sameQuoteRates(a: QuoteRates, b: QuoteRates): boolean {
  return QUOTE_LINES.every(({ rate }) => a[rate] === b[rate]);
}

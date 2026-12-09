/**
 * What the HR Rates page shows for a machine: its hour rate, labour rate and price in the currency chosen on the page, taken from the
 * region's own figures where the machine is rated by region (India's states and Hosur), and from the stored dollar figures otherwise.
 * Pure: the page passes in the records, the region's rates and the day's exchange rate.
 */

/** A place inside a location whose machines have their own cost (GET /machine-rates/regions). */
export interface CostRegion {
  location: string;
  region: string;
  name: string;
  state: string;
  cluster: string;
  isDefault: boolean;
  currency: string | null;
  electricityPerKwh: number | null;
  rentPerM2Month: number | null;
  asOf: string | null;
}

/** One machine's rate in one region, in the region's currency (GET /machine-rates/region-rates). */
export interface MachineRegionRate {
  machineId: string;
  region: string;
  currency: string;
  machinePrice: number;
  directRate: number;
  indirectRate: number;
  machineRate: number;
  labourRate: number | null;
  components: Record<string, number>;
  /** Units of the region's currency in one US dollar, as used for the figures costing reads. */
  localPerUsd: number | null;
}

/** The record fields the figures come from. */
export interface RateRecord {
  id: string;
  /** The currency the row's stored figures are in; blank means US dollars. */
  currency?: string | undefined;
  mhrUsdPerHour?: number | undefined;
  manualMHRValue?: number | undefined;
  calculations: { totalMachineHourRate: number };
  directOverheadRate?: number | undefined;
  indirectOverheadRate?: number | undefined;
  usdLhrTotal?: number | undefined;
  machinePriceUsd?: number | undefined;
  calculatedMhrUsdHr?: number | undefined;
  operators?: number | undefined;
}

export type DisplayCurrency = 'local' | 'usd';

export interface ShownRates {
  direct: number | null;
  indirect: number | null;
  machine: number | null;
  labour: number | null;
  price: number | null;
  /** The bottom-up machine-economics estimate, shown beside the rate as a reference. */
  reference: number | null;
  /** The machine has no rate of its own: `machine` is the reference estimate. */
  machineIsReference: boolean;
  /** `region`: the region's own figures. `stored`: the stored figures, the same in every region. */
  basis: 'region' | 'stored';
  /** The parts of the direct rate, where the region gives them. */
  components: Record<string, number> | null;
}

export interface ShowOptions {
  display: DisplayCurrency;
  /** The location's currency code. */
  localCode: string;
  /** Units of the location's currency in one US dollar today; undefined while it loads or when there is none. */
  localPerUsd: number | undefined;
  /** The machine's rate in the chosen region, when it has one. */
  regionRate?: MachineRegionRate | undefined;
}

const scaled = (value: number | null | undefined, factor: number | null): number | null =>
  value == null || factor == null ? null : value * factor;

/** A machine's figures in the chosen currency. A figure that cannot be worked out is null, never a guess. */
export function shownRates(record: RateRecord, options: ShowOptions): ShownRates {
  const { display, localCode, regionRate } = options;
  const localIsUsd = localCode === 'USD';
  const live = localIsUsd ? 1 : options.localPerUsd;

  if (regionRate) {
    // The region's figures are in its currency; in dollars they are divided by the rate the stored figures were worked out at,
    // so the default region's dollars are the ones costing reads.
    const perUsd = regionRate.localPerUsd ?? live;
    const factor = display === 'local' ? 1 : perUsd ? 1 / perUsd : null;
    return {
      direct: scaled(regionRate.directRate, factor),
      indirect: scaled(regionRate.indirectRate, factor),
      machine: scaled(regionRate.machineRate, factor),
      labour: scaled(regionRate.labourRate, factor),
      price: scaled(regionRate.machinePrice, factor),
      reference: null,
      machineIsReference: false,
      basis: 'region',
      components: factor == null ? null : Object.fromEntries(Object.entries(regionRate.components).map(([part, value]) => [part, value * factor])),
    };
  }

  // The stored figures are dollars. A row with no dollar rate on file has only its stored total, which is in the row's own
  // currency: dollars for a row stored in dollars (the same rule machine costing follows), the local currency otherwise.
  const toShown = display === 'usd' || localIsUsd ? 1 : (live ?? null);
  const storedOnly = record.mhrUsdPerHour == null ? (record.manualMHRValue ?? record.calculations.totalMachineHourRate) || null : null;
  const storedIsUsd = !record.currency?.trim() || record.currency.trim().toUpperCase() === 'USD';
  let machine: number | null;
  if (record.mhrUsdPerHour != null) machine = scaled(record.mhrUsdPerHour, toShown);
  else if (storedOnly == null) machine = null;
  else if (storedIsUsd) machine = scaled(storedOnly, toShown);
  else machine = display === 'local' || localIsUsd ? storedOnly : live ? storedOnly / live : null;
  const reference = scaled(record.calculatedMhrUsdHr, toShown);
  const machineIsReference = storedOnly == null && record.mhrUsdPerHour == null && reference != null;
  return {
    direct: scaled(record.directOverheadRate, toShown),
    indirect: scaled(record.indirectOverheadRate, toShown),
    machine: machineIsReference ? reference : machine,
    labour: scaled(record.usdLhrTotal, toShown),
    price: scaled(record.machinePriceUsd, toShown),
    reference,
    machineIsReference,
    basis: 'stored',
    components: null,
  };
}

/** The middle of a list of numbers (the mean of the two middle ones for an even count); null for an empty list. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid];
  const lower = sorted[mid - 1];
  if (upper === undefined) return null;
  return sorted.length % 2 === 1 || lower === undefined ? upper : (lower + upper) / 2;
}

/**
 * The typical cost of an hour on a group of machines with the people at it: the middle machine's rate plus its labour for its
 * operators (one where the record names none). Only machines with both figures count; null when none has.
 */
export function typicalHourWithOperator(rows: readonly { record: RateRecord; shown: ShownRates }[]): number | null {
  const totals: number[] = [];
  for (const { record, shown } of rows) {
    if (shown.machine == null || shown.labour == null || shown.machineIsReference) continue;
    const operators = record.operators != null && record.operators > 0 ? record.operators : 1;
    totals.push(shown.machine + shown.labour * operators);
  }
  return median(totals);
}

const SYMBOLS: Record<string, string> = { INR: '₹', USD: '$', EUR: '€', GBP: '£', CNY: '¥', JPY: '¥', MXN: 'MX$' };

/** The symbol of a currency code; the code itself (with a space) where there is no common symbol. */
export function symbolOf(code: string, fallback?: string): string {
  return SYMBOLS[code] ?? fallback ?? `${code} `;
}

/** An hour rate: two decimals, grouped the Indian way for rupees. A missing figure is a dash. */
export function formatRate(value: number | null, code: string, symbol = symbolOf(code)): string {
  if (value == null || !Number.isFinite(value)) return '-';
  return `${symbol}${value.toLocaleString(code === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A machine price: whole units, grouped the Indian way for rupees. */
export function formatPrice(value: number | null, code: string, symbol = symbolOf(code)): string {
  if (value == null || !Number.isFinite(value)) return '-';
  return `${symbol}${Math.round(value).toLocaleString(code === 'INR' ? 'en-IN' : 'en-US')}`;
}

const PART_ORDER = ['depreciation', 'interest', 'maintenance', 'insurance', 'space', 'energy', 'consumables'];

/** The parts of a direct rate as one line ("Depreciation ₹97.76 · Interest ₹59.43 · ..."), in a fixed order. */
export function componentsLine(components: Record<string, number> | null, code: string, symbol = symbolOf(code)): string | null {
  if (!components) return null;
  const parts = Object.keys(components).sort((a, b) => {
    const ia = PART_ORDER.indexOf(a), ib = PART_ORDER.indexOf(b);
    return (ia === -1 ? PART_ORDER.length : ia) - (ib === -1 ? PART_ORDER.length : ib) || a.localeCompare(b);
  });
  if (parts.length === 0) return null;
  return parts.map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)} ${formatRate(components[part] ?? null, code, symbol)}`).join(' · ');
}

/**
 * Units of a currency in one US dollar that a machine's stored figures were worked out at, where the machine says so (one rated by
 * state keeps `rate_fx` and `rate_currency` in its specs). Null for any other machine, and for another currency than the one asked.
 */
export function storedLocalPerUsd(specs: Record<string, unknown> | null | undefined, code: string): number | null {
  // The API writes every key in camelCase, the keys inside specs too (rate_fx arrives as rateFx): both spellings are read, so the
  // figure is found whichever way the record came.
  const currency = specs?.rateCurrency ?? specs?.rate_currency;
  if (currency !== code) return null;
  const raw = specs?.rateFx ?? specs?.rate_fx;
  const rate = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * A stored dollar amount as the text of a field in the currency the page shows: times the currency's units in a dollar, to
 * `decimals` places; in dollars (perUsd 1) the stored figure as it is. Blank for no amount.
 */
export function shownAmount(usd: number | null | undefined, perUsd: number, decimals: number): string {
  if (usd == null || !Number.isFinite(usd)) return '';
  if (perUsd === 1) return String(usd);
  const scale = 10 ** decimals;
  return String(Math.round(usd * perUsd * scale) / scale);
}

/** The dollar amount a field's text stands for; undefined for a blank or unreadable text and for no usable exchange rate. */
export function usdFromAmount(text: string, perUsd: number): number | undefined {
  const typed = text.trim() === '' ? NaN : Number(text);
  return Number.isFinite(typed) && Number.isFinite(perUsd) && perUsd > 0 ? typed / perUsd : undefined;
}

/** The process group the page opens on: Machining where the workspace shows it (no scope shows every group), else the first group it shows. */
export function processGroupToOpenOn(scope: readonly string[]): string {
  return scope.length === 0 || scope.includes('Machining') ? 'Machining' : (scope[0] ?? 'Machining');
}

/** The region the page opens on: the one asked for when the location has it, else the location's default, else the first. */
export function regionToShow(regions: readonly CostRegion[], asked: string): CostRegion | null {
  return regions.find((r) => r.region === asked) ?? regions.find((r) => r.isDefault) ?? regions[0] ?? null;
}

/** "9 Dec 2026" from "2026-12-09"; null for a missing or unreadable date. */
export function dayLabel(date: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? '');
  if (!m) return null;
  const [, year = '', monthNumber, day] = m;
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(monthNumber) - 1];
  return month ? `${String(Number(day))} ${month} ${year}` : null;
}

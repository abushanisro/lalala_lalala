import { numberOrNull } from './region-rates';
import type {
  MachineRateBasisDto,
  RateBasisClassDto,
  RateBasisLabourDto,
  RateBasisMachineDto,
  RateBasisMarketDto,
  RateBasisParametersDto,
  RateBasisRateDto,
  RateBasisRegionDto,
} from './dto/rate-basis.dto';

type Row = Record<string, unknown>;
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const num = (value: unknown, fallback = 0): number => numberOrNull(value) ?? fallback;

/** The number a wage grade starts with ("5 - Metal" is 5); null for none. */
export function gradeOf(wageGrade: unknown): number | null {
  const match = typeof wageGrade === 'string' ? /^\d+/.exec(wageGrade.trim()) : null;
  return match ? Number(match[0]) : null;
}

/**
 * A machine's place among the machines of its class by reference price, as the rate function takes it (SQL percent_rank: the share of
 * machines priced below it; ties share the lower place). Null for one machine, all at one price, or a machine with no price: such a
 * machine is the typical one of its class.
 */
export function placeInClass(price: number | null, classPrices: readonly (number | null)[]): number | null {
  // percent_rank orders nulls last, so a machine with no price is not counted below any priced one.
  const priced = classPrices.filter((p): p is number => p != null);
  if (price == null || classPrices.length < 2) return null;
  if (priced.length > 0 && Math.min(...priced) === Math.max(...priced)) return null;
  return priced.filter((p) => p < price).length / (classPrices.length - 1);
}

export function toRateBasisMachine(row: Row): RateBasisMachineDto {
  const length = numberOrNull(row['machine_length_mm']);
  const width = numberOrNull(row['machine_width_mm']);
  const life = numberOrNull(row['machine_life_yr']);
  return {
    id: String(row['id']),
    name: String(row['machine_name'] ?? ''),
    machineClass: text(row['machine_class']),
    processGroup: text(row['process_group']) ?? text(row['commodity_code']),
    location: String(row['location'] ?? ''),
    wageGrade: text(row['wage_grade']),
    operators: numberOrNull(row['operators']),
    referencePriceUsd: numberOrNull(row['machine_price_usd']),
    lifeYears: life != null && life > 0 ? life : 10,
    footprintM2: length != null && width != null && length * width > 0 ? Math.round((length * width) / 10000) / 100 : null,
    ratedPowerKw: numberOrNull(row['machine_power_kw']),
  };
}

export function toRateBasisRegion(region: Row, inputs: Row): RateBasisRegionDto {
  return {
    region: String(region['region']), name: String(region['name']), cluster: String(region['cluster']), isDefault: region['is_default'] === true,
    currency: String(inputs['currency'] ?? '').trim(),
    electricityPerKwh: num(inputs['electricity_per_kwh']), electricityBasis: String(inputs['electricity_basis'] ?? ''), electricitySource: String(inputs['electricity_source'] ?? ''),
    rentPerM2Month: num(inputs['rent_per_m2_month']), rentBasis: String(inputs['rent_basis'] ?? ''), rentSource: String(inputs['rent_source'] ?? ''),
    basis: null, source: null, asOf: text(inputs['as_of']),
  };
}

export function toRateBasisParameters(parameters: Row, classRow: Row | null): RateBasisParametersDto {
  return {
    capitalRatePct: num(parameters['capital_rate_pct']), maintenancePct: num(parameters['maintenance_pct']), insurancePct: num(parameters['insurance_pct']),
    installationPct: num(parameters['installation_pct']), importLandedPct: num(parameters['import_landed_pct']), salvagePct: num(parameters['salvage_pct']),
    productiveHours: numberOrNull(classRow?.['productive_hours']) ?? num(parameters['productive_hours']),
    shopOverheadPct: num(parameters['shop_overhead_pct']), spaceAllowance: num(parameters['space_allowance']), baseFx: num(parameters['base_fx']),
    basis: null, source: text(parameters['source']), asOf: text(parameters['as_of']),
  };
}

/**
 * A machine's place in a class placed by price, as the rate function takes it: where its reference price lies between the cheapest and
 * the middle priced machine of the class (0 to 0.5) or the middle and the dearest (0.5 to 1), on a ratio scale. Null for a machine with
 * no price and a class all at one price: such a machine is the typical one of its class.
 */
export function placeByPrice(price: number | null, classPrices: readonly (number | null)[]): number | null {
  const priced = classPrices.filter((p): p is number => p != null && p > 0).sort((a, b) => a - b);
  if (price == null || price <= 0 || priced.length === 0) return null;
  const low = priced[0] as number, high = priced[priced.length - 1] as number;
  if (high === low) return null;
  // The middle as SQL's percentile_cont(0.5) gives it: the mean of the two middle prices for an even count.
  const at = (priced.length - 1) / 2;
  const mid = ((priced[Math.floor(at)] as number) + (priced[Math.ceil(at)] as number)) / 2;
  if (price <= mid) return mid === low ? 0.5 : (0.5 * Math.log(price / low)) / Math.log(mid / low);
  return 0.5 + (high === mid ? 0 : (0.5 * Math.log(price / mid)) / Math.log(high / mid));
}

export function toRateBasisClass(classRow: Row, machinePrice: number | null, classPrices: readonly (number | null)[]): RateBasisClassDto {
  // A column added by a later migration: absent on a database that has not run it, where every class is placed by rank.
  const placement = classRow['placement'] === 'price' ? 'price' : 'rank';
  return {
    machineClass: String(classRow['machine_class']), priceBasis: String(classRow['price_basis'] ?? ''),
    priceLow: numberOrNull(classRow['price_low']), priceTypical: numberOrNull(classRow['price_typical']), priceHigh: numberOrNull(classRow['price_high']),
    runningKwLow: numberOrNull(classRow['running_kw_low']), runningKwTypical: numberOrNull(classRow['running_kw_typical']), runningKwHigh: numberOrNull(classRow['running_kw_high']),
    loadFactor: num(classRow['load_factor']), consumablesPerHour: num(classRow['consumables_per_hour']),
    // Columns added by later migrations: absent on a database that has not run them.
    energyInRate: classRow['energy_in_rate'] !== false, footprintM2: numberOrNull(classRow['footprint_m2']), labourGrade: numberOrNull(classRow['labour_grade']),
    placement, machinesInClass: classPrices.length, placeInClass: placement === 'price' ? placeByPrice(machinePrice, classPrices) : placeInClass(machinePrice, classPrices),
    basis: text(classRow['basis']), source: text(classRow['source']), asOf: null,
  };
}

export function toRateBasisRate(rate: Row, localPerUsd: number | null): RateBasisRateDto {
  const components: Record<string, number> = {};
  for (const [part, value] of Object.entries((rate['components'] ?? {}) as Row)) {
    const n = numberOrNull(value);
    if (n != null) components[part] = n;
  }
  return {
    currency: String(rate['currency'] ?? '').trim(), machinePrice: num(rate['machine_price']), directRate: num(rate['direct_rate']), indirectRate: num(rate['indirect_rate']),
    machineRate: num(rate['machine_rate']), labourRate: numberOrNull(rate['labour_rate']), components, computedAt: text(rate['computed_at']),
    localPerUsd: localPerUsd != null && localPerUsd > 0 ? localPerUsd : null,
  };
}

export function toRateBasisLabour(row: Row): RateBasisLabourDto {
  return {
    wageGrade: num(row['wage_grade']), role: String(row['role'] ?? ''), grossPerMonth: num(row['gross_per_month']), burdenPct: num(row['burden_pct']),
    hoursPerYear: num(row['productive_hours']), ratePerHour: num(row['rate_per_hour']),
    basis: text(row['basis']), source: text(row['source']), asOf: text(row['as_of']),
  };
}

export function toRateBasisMarket(row: Row, marginPct: number): RateBasisMarketDto {
  return {
    rateLow: num(row['rate_low']), rateTypical: num(row['rate_typical']), rateHigh: num(row['rate_high']), marginPct,
    basis: text(row['basis']), source: text(row['source']), asOf: text(row['as_of']),
  };
}

/** A machine that is not rated by region: its own facts, and nothing to work a rate out from. */
export function unratedBasis(machine: RateBasisMachineDto): MachineRateBasisDto {
  return { rated: false, machine, region: null, parameters: null, classEconomics: null, rate: null, labour: null, market: null };
}

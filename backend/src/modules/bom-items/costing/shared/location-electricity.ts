import type { DbClient } from '../../../../common/db/postgrest-client';
import { currentCostRegion } from './region/cost-region';
import type { SourceRef } from '../../dto/cost-breakdown.dto';
import { electricityRef } from './served-reference-tables';

export interface LocationElectricity {
  pricePerKwh: number;
  currency: string;
  basis: string;
  location?: string;
}

export async function loadLocationElectricity(
  client: DbClient,
  location: string,
): Promise<LocationElectricity | null> {
  const region = currentCostRegion(location);
  if (region) {
    const own = await client
      .from('region_cost_inputs')
      .select('electricity_per_kwh, currency, electricity_source')
      .eq('location', region.location)
      .eq('region', region.region)
      .maybeSingle();
    const row = own.data as {
      electricity_per_kwh: number | string;
      currency: string;
      electricity_source: string;
    } | null;
    if (!own.error && row && Number(row.electricity_per_kwh) > 0) {
      return {
        pricePerKwh: Number(row.electricity_per_kwh),
        currency: row.currency.trim(),
        basis: `${region.region}: ${row.electricity_source}`,
        location,
      };
    }
  }
  const { data, error } = await client
    .from('location_electricity_prices')
    .select('price_per_kwh, currency, basis')
    .eq('location', location)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as { price_per_kwh: number | string; currency: string; basis: string };
  return {
    pricePerKwh: Number(row.price_per_kwh),
    currency: row.currency,
    basis: row.basis,
    location,
  };
}

const p4 = (n: number) => String(Math.round(n * 10000) / 10000);

export function electricityUsd(
  row: LocationElectricity | null | undefined,
  location: string | undefined,
  toUsd: (value: number, currency: string) => number | null,
): { usdPerKwh: number; source: string; ref?: SourceRef } | null {
  if (!row) return null;
  const usd =
    row.currency === 'USD' ? row.pricePerKwh : toUsd(row.pricePerKwh, row.currency);
  if (usd == null || !(usd > 0)) return null;
  const converted = row.currency === 'USD' ? '' : ` = ${p4(usd)} USD/kWh`;
  const source = `${location ?? 'location'} electricity price: ${p4(row.pricePerKwh)} ${row.currency}/kWh (${row.basis})${converted}`;
  const at = row.location ?? location;
  const tableRef = at ? electricityRef(at) : undefined;
  if (!tableRef) return { usdPerKwh: usd, source };
  if (row.currency === 'USD') return { usdPerKwh: usd, source, ref: tableRef };
  return {
    usdPerKwh: usd,
    source,
    ref: {
      kind: 'calculation',
      name: `${at} electricity price in USD`,
      evidence: null,
      steps: [
        {
          fieldName: 'Electricity price',
          displayLabel: `Electricity price (${row.currency}/kWh)`,
          kind: 'input',
          value: row.pricePerKwh,
          unit: `${row.currency}/kWh`,
          source: `location_electricity_prices: ${at} (${row.basis})`,
          ref: tableRef,
        },
        {
          fieldName: 'Exchange rate',
          displayLabel: `Exchange rate (USD per ${row.currency})`,
          kind: 'input',
          value: Math.round((usd / row.pricePerKwh) * 1e6) / 1e6,
          unit: null,
          source: `The exchange rate in use, ${row.currency} to USD`,
        },
        {
          fieldName: 'Electricity Price',
          displayLabel: 'Electricity Price (USD/kWh)',
          kind: 'calculated',
          value: Math.round(usd * 1e6) / 1e6,
          unit: 'USD/kWh',
          formula: '{Electricity price} * {Exchange rate}',
        },
      ],
    },
  };
}

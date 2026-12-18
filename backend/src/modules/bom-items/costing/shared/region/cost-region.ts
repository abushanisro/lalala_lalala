import { AsyncLocalStorage } from 'node:async_hooks';
import type { DbClient } from '../../../../../common/db/postgrest-client';
import { readAllRows, type RowPage } from '../../../../../common/database/read-all-rows';
import { cachedRead } from '../core/request-cache';

export interface CostRegion {
  location: string;
  region: string;
}

export const COST_REGION_KEY = 'costRegion';

const storage = new AsyncLocalStorage<CostRegion>();

export function runWithCostRegion<T>(region: CostRegion | null, fn: () => T): T {
  return region ? storage.run(region, fn) : fn();
}

const asked = new AsyncLocalStorage<{ region: string | null }>();

export function runAskingCostRegion<T>(region: string | null, fn: () => T): T {
  return asked.run({ region }, fn);
}

export function askedCostRegion(): { region: string | null } | undefined {
  return asked.getStore();
}

export function currentCostRegion(
  location: string | null | undefined,
): CostRegion | null {
  const held = storage.getStore();
  return held && location != null && held.location === location ? held : null;
}

export function namedCostRegion(scenarioOverrides: unknown): string | null {
  const value =
    scenarioOverrides != null && typeof scenarioOverrides === 'object'
      ? (scenarioOverrides as Record<string, unknown>)[COST_REGION_KEY]
      : null;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export interface CostRegionRow {
  region: string;
  is_default: boolean;
}

export function regionToCostIn(
  location: string | null | undefined,
  named: string | null,
  regions: readonly CostRegionRow[],
): CostRegion | null {
  if (!location || !named) return null;
  const row = regions.find((r) => r.region === named);
  return row && !row.is_default ? { location, region: row.region } : null;
}

export function loadCostRegions(
  client: DbClient,
  location: string,
): Promise<CostRegionRow[]> {
  return cachedRead(`cost-regions:${location}`, async () => {
    const { data, error } = await client
      .from('cost_regions')
      .select('region, is_default')
      .eq('location', location);
    return error || !data ? [] : (data as CostRegionRow[]);
  });
}

export interface RegionRate {
  machineRateUsd: number;
  labourRateUsd: number | null;
}

interface RegionRateRow {
  machine_id: string;
  machine_rate: number | string | null;
  labour_rate: number | string | null;
  machine:
    { rate_fx: number | string | null } | { rate_fx: number | string | null }[] | null;
}

const positive = (value: unknown): number | null => {
  const n = value == null || value === '' ? NaN : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function regionRatesByMachine(
  rows: readonly RegionRateRow[],
): Map<string, RegionRate> {
  const out = new Map<string, RegionRate>();
  for (const row of rows) {
    const machine = Array.isArray(row.machine) ? row.machine[0] : row.machine;
    const perUsd = positive(machine?.rate_fx);
    const rate = positive(row.machine_rate);
    if (perUsd == null || rate == null) continue;
    const labour = positive(row.labour_rate);
    out.set(row.machine_id, {
      machineRateUsd: rate / perUsd,
      labourRateUsd: labour == null ? null : labour / perUsd,
    });
  }
  return out;
}

export function regionRateOverlay(
  client: DbClient,
  location: string | null | undefined,
): Promise<Map<string, RegionRate> | null> {
  const held = currentCostRegion(location);
  if (!held) return Promise.resolve(null);
  return cachedRead(`region-rates:${held.location}:${held.region}`, async () => {
    const { data, error } = await readAllRows<RegionRateRow>(
      (from, to) =>
        client
          .from('machine_region_rates')
          .select(
            'machine_id, machine_rate, labour_rate, machine:mhr_records!inner(location, rate_fx:specs->>rate_fx)',
          )
          .eq('region', held.region)
          .eq('machine.location', held.location)
          .order('machine_id', { ascending: true })
          .range(from, to) as unknown as PromiseLike<RowPage<RegionRateRow>>,
    );
    if (error)
      throw new Error(
        `The machine rates of ${held.region} (${held.location}) could not be read: ${error.message}`,
      );
    return regionRatesByMachine(data);
  });
}

export function rowAtRegionRates<T extends Record<string, unknown>>(
  row: T,
  overlay: Map<string, RegionRate> | null,
): T {
  const rate = overlay?.get(String(row['id']));
  if (!rate) return row;
  const next: Record<string, unknown> = { ...row };
  for (const column of ['total_machine_hour_rate', 'mhr_usd_per_hour'])
    if (column in row) next[column] = rate.machineRateUsd;
  if ('manual_mhr_value' in row && row['manual_mhr_value'] != null)
    next['manual_mhr_value'] = rate.machineRateUsd;
  if (rate.labourRateUsd != null) {
    for (const column of ['usd_lhr_total', 'usd_labor_rate_per_hr'])
      if (column in row) next[column] = rate.labourRateUsd;
  }
  return next as T;
}

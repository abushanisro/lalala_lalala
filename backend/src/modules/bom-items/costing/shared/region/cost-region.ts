import { AsyncLocalStorage } from 'node:async_hooks';
import type { DbClient } from '../../../../../common/db/postgrest-client';
import { readAllRows, type RowPage } from '../../../../../common/database/read-all-rows';
import { cachedRead } from '../core/request-cache';

/**
 * The region a part is costed in.
 *
 * A location can be rated by region (India: its cities; cost_regions, migration 1225). mhr_records holds the DEFAULT region's machine and
 * labour rates, which is what every reader has always read. A part can name another region of its Digital Factory
 * (scenario_overrides.costRegion): the readers of machine rates then take that region's figures from machine_region_rates, laid over the
 * rows they read (regionRateOverlay), and nothing else about the machine changes.
 *
 * The region is held for the length of one costing call (runWithCostRegion), because a machine's rate is read in many places that only
 * know the location: the selector's pool, the casting and forging machine reads, the electricity price. No region in scope, the default
 * region, or a location that is not rated by region: the stored rates, as before.
 */
export interface CostRegion {
  location: string;
  region: string;
}

/** The scenario key a part's region is kept under. */
export const COST_REGION_KEY = 'costRegion';

const storage = new AsyncLocalStorage<CostRegion>();

export function runWithCostRegion<T>(region: CostRegion | null, fn: () => T): T {
  return region ? storage.run(region, fn) : fn();
}

const asked = new AsyncLocalStorage<{ region: string | null }>();

/**
 * Runs `fn` with every costing in it done in `region` of the part's location, in place of the region the part's scenario names
 * (null: the location's default region). A what-if: nothing is written, and the part's own region is read again outside it.
 */
export function runAskingCostRegion<T>(region: string | null, fn: () => T): T {
  return asked.run({ region }, fn);
}

/** The region a what-if in progress asks for (`region` null: the default region); undefined when no what-if is in progress. */
export function askedCostRegion(): { region: string | null } | undefined {
  return asked.getStore();
}

/** The region the current costing call is for, when it is one of `location`; null otherwise. */
export function currentCostRegion(location: string | null | undefined): CostRegion | null {
  const held = storage.getStore();
  return held && location != null && held.location === location ? held : null;
}

/** The region named in a part's scenario, as text; null when none is named. */
export function namedCostRegion(scenarioOverrides: unknown): string | null {
  const value = scenarioOverrides != null && typeof scenarioOverrides === 'object' ? (scenarioOverrides as Record<string, unknown>)[COST_REGION_KEY] : null;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export interface CostRegionRow { region: string; is_default: boolean }

/**
 * The region to cost a part in, from the one its scenario names and the regions of its location: the named region when it is a region of
 * the location other than the default. The default region and an unknown name are null: the stored rates are the default region's.
 */
export function regionToCostIn(location: string | null | undefined, named: string | null, regions: readonly CostRegionRow[]): CostRegion | null {
  if (!location || !named) return null;
  const row = regions.find((r) => r.region === named);
  return row && !row.is_default ? { location, region: row.region } : null;
}

/** The regions of a location (cost_regions); empty for a location not rated by region, and when they cannot be read. */
export function loadCostRegions(client: DbClient, location: string): Promise<CostRegionRow[]> {
  return cachedRead(`cost-regions:${location}`, async () => {
    const { data, error } = await client.from('cost_regions').select('region, is_default').eq('location', location);
    return error || !data ? [] : (data as CostRegionRow[]);
  });
}

/** One machine's rates in a region, in USD at the rate its stored figures were worked out at. */
export interface RegionRate {
  machineRateUsd: number;
  labourRateUsd: number | null;
}

interface RegionRateRow {
  machine_id: string;
  machine_rate: number | string | null;
  labour_rate: number | string | null;
  machine: { rate_fx: number | string | null } | { rate_fx: number | string | null }[] | null;
}

const positive = (value: unknown): number | null => {
  const n = value == null || value === '' ? NaN : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** The rates of machine_region_rates rows by machine, in USD. A row with no machine rate or no exchange rate on its machine is left out. */
export function regionRatesByMachine(rows: readonly RegionRateRow[]): Map<string, RegionRate> {
  const out = new Map<string, RegionRate>();
  for (const row of rows) {
    const machine = Array.isArray(row.machine) ? row.machine[0] : row.machine;
    const perUsd = positive(machine?.rate_fx);
    const rate = positive(row.machine_rate);
    if (perUsd == null || rate == null) continue;
    const labour = positive(row.labour_rate);
    out.set(row.machine_id, { machineRateUsd: rate / perUsd, labourRateUsd: labour == null ? null : labour / perUsd });
  }
  return out;
}

/**
 * The rates to lay over the machines of `location` for the costing call in progress: the region's, by machine id. Null when the call names
 * no region of the location (the stored rates stand). Read once per request.
 */
export function regionRateOverlay(client: DbClient, location: string | null | undefined): Promise<Map<string, RegionRate> | null> {
  const held = currentCostRegion(location);
  if (!held) return Promise.resolve(null);
  return cachedRead(`region-rates:${held.location}:${held.region}`, async () => {
    const { data, error } = await readAllRows<RegionRateRow>((from, to) => client
      .from('machine_region_rates')
      .select('machine_id, machine_rate, labour_rate, machine:mhr_records!inner(location, rate_fx:specs->>rate_fx)')
      .eq('region', held.region)
      .eq('machine.location', held.location)
      .order('machine_id', { ascending: true })
      .range(from, to) as unknown as PromiseLike<RowPage<RegionRateRow>>);
    // A region whose rates cannot be read is not costed at the default's in silence: the caller sees no overlay only when there is none.
    if (error) throw new Error(`The machine rates of ${held.region} (${held.location}) could not be read: ${error.message}`);
    return regionRatesByMachine(data);
  });
}

/** The mhr_records rate columns of a row, replaced by the region's where the machine is rated there; any other row is returned as it is. */
export function rowAtRegionRates<T extends Record<string, unknown>>(row: T, overlay: Map<string, RegionRate> | null): T {
  const rate = overlay?.get(String(row['id']));
  if (!rate) return row;
  const next: Record<string, unknown> = { ...row };
  for (const column of ['total_machine_hour_rate', 'mhr_usd_per_hour']) if (column in row) next[column] = rate.machineRateUsd;
  if ('manual_mhr_value' in row && row['manual_mhr_value'] != null) next['manual_mhr_value'] = rate.machineRateUsd;
  if (rate.labourRateUsd != null) {
    for (const column of ['usd_lhr_total', 'usd_labor_rate_per_hr']) if (column in row) next[column] = rate.labourRateUsd;
  }
  return next as T;
}

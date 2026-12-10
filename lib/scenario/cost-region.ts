/**
 * The region of its Digital Factory a part is costed in, as the part page stages and saves it.
 *
 * A factory rated by region (India) lists its regions; a part's scenario names one under `costRegion`, and none named means the factory's
 * default region. The default is saved as "none named", so a part follows the factory's default if that ever moves.
 */
import type { CostRegion } from '@/lib/mhr/hr-rates-display';

/** A region of a Digital Factory, as the part page names the type. */
export type FactoryRegion = CostRegion;

/** The scenario key the region is saved under (the backend's COST_REGION_KEY). */
export const COST_REGION_KEY = 'costRegion';

/** The region a part's saved scenario names; null when it names none. */
export function savedCostRegion(scenarioOverrides: unknown): string | null {
  const value = scenarioOverrides != null && typeof scenarioOverrides === 'object' ? (scenarioOverrides as Record<string, unknown>)[COST_REGION_KEY] : null;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The region shown for the staged factory: the one just picked, else the saved one, else the factory's default, else its first. A pick or
 * a saved name that is not a region of the factory falls through. Null for a factory not rated by region.
 */
export function regionInScenario(regions: readonly CostRegion[], picked: string | null, saved: string | null): CostRegion | null {
  const named = (name: string | null) => (name ? regions.find((r) => r.region === name) : undefined);
  return named(picked) ?? named(saved) ?? regions.find((r) => r.isDefault) ?? regions[0] ?? null;
}

/**
 * What an apply writes for the region: nothing (null) when the shown region is the one already saved; else the region's name, or null as
 * the value for the default region and for a factory with no regions (which clears a name saved for another factory).
 */
export function costRegionPatch(shown: CostRegion | null, saved: string | null): { costRegion: string | null } | null {
  const next = shown && !shown.isDefault ? shown.region : null;
  return next === saved ? null : { costRegion: next };
}

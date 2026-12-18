import type { CostRegion } from '@/lib/mhr/hr-rates-display';

export type FactoryRegion = CostRegion;

export const COST_REGION_KEY = 'costRegion';

export function savedCostRegion(scenarioOverrides: unknown): string | null {
  const value =
    scenarioOverrides != null && typeof scenarioOverrides === 'object'
      ? (scenarioOverrides as Record<string, unknown>)[COST_REGION_KEY]
      : null;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The region shown for the staged factory: the one just picked, else the saved one, else the factory's default, else its first. A pick or
 * a saved name that is not a region of the factory falls through. Null for a factory not rated by region.
 */
export function regionInScenario(
  regions: readonly CostRegion[],
  picked: string | null,
  saved: string | null,
): CostRegion | null {
  const named = (name: string | null) =>
    name ? regions.find((r) => r.region === name) : undefined;
  return (
    named(picked) ??
    named(saved) ??
    regions.find((r) => r.isDefault) ??
    regions[0] ??
    null
  );
}

export function costRegionPatch(
  shown: CostRegion | null,
  saved: string | null,
): { costRegion: string | null } | null {
  const next = shown && !shown.isDefault ? shown.region : null;
  return next === saved ? null : { costRegion: next };
}

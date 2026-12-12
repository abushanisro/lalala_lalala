/**
 * Where a new job on the New page is costed before the person says otherwise: a country, and the region of it whose machine, labour
 * and power rates the cost uses.
 *
 * It is India, in its default region (Pune, Maharashtra: cost_regions.is_default), in rupees, without being asked (the owner's
 * decisions of 2026-12-09: a new job is costed in the India scenario; "keep Pune and Maharashtra as default", replacing Hosur). A
 * deployment for someone else sets NEXT_PUBLIC_DEFAULT_FACTORY and NEXT_PUBLIC_DEFAULT_REGION; a factory the application does not have
 * ("ask") makes the place be asked each time, as it was before. What the person writes ("made in Germany") and what they choose always
 * rule over it.
 *
 * Pure: the lists are handed in.
 */
import type { FactoryRegion } from "@/lib/scenario/cost-region";

/** `region` is the region's key (cost_regions), "" for the country's default region; `regionName` is how it is shown. */
export interface StartIn { location: string; region: string; regionName: string; currency: string }
export const NOWHERE: StartIn = { location: "", region: "", regionName: "", currency: "" };

export const CONFIGURED_START = {
  location: (process.env.NEXT_PUBLIC_DEFAULT_FACTORY ?? "India").trim(),
  // None named: the country's own default region, as the database states it (Pune for India), never a second default held here.
  region: (process.env.NEXT_PUBLIC_DEFAULT_REGION ?? "").trim(),
};

const plain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The region a configured or saved name means: its key or its name as written (any case), else the one region whose name starts with it. */
export function regionMeant(regions: readonly FactoryRegion[], said: string): FactoryRegion | null {
  const asked = plain(said);
  if (asked === "") return null;
  const exact = regions.filter(r => plain(r.region) === asked || plain(r.name) === asked);
  if (exact.length === 1) return exact[0] ?? null;
  const starting = regions.filter(r => plain(r.name).startsWith(`${asked} `));
  return starting.length === 1 ? starting[0] ?? null : null;
}

/**
 * Where a new job starts: the configured country when the application has it, with the configured region when it is a region of that
 * country other than its default (the default region is "none named"). Nowhere when the country is not one of the application's.
 */
export function startIn(factories: readonly { location: string; code: string }[], regions: readonly FactoryRegion[], configured: { location: string; region: string } = CONFIGURED_START): StartIn {
  const factory = factories.find(f => f.location === configured.location);
  if (!factory) return NOWHERE;
  const region = regionMeant(regions, configured.region);
  return { location: factory.location, currency: factory.code, region: region && !region.isDefault ? region.region : "", regionName: (region ?? regions.find(r => r.isDefault))?.name ?? "" };
}

/**
 * The region a plan is costed in, among the regions of the country it is made in: the one it names when that is a region of the
 * country, else the country's default. Null for a country with no regions.
 */
export function regionOfPlan(plan: { region?: string }, regions: readonly FactoryRegion[]): FactoryRegion | null {
  return (plan.region ? regions.find(r => r.region === plan.region) : undefined) ?? regions.find(r => r.isDefault) ?? null;
}

/** What a costing is sent for the plan's region: its key, or nothing for the country's default region and a country with none. */
export function costRegionOfPlan(plan: { region?: string }, regions: readonly FactoryRegion[]): string | null {
  const region = regionOfPlan(plan, regions);
  return region && !region.isDefault ? region.region : null;
}

/** A place as the chat says it: "India, Hosur (Tamil Nadu)"; the country alone when it has no regions. */
export const placeSaid = (location: string, regionName: string | null | undefined): string => (regionName ? `${location}, ${regionName}` : location);

/** A plan put in a country and a region of it: the default region, and a country with none, leave the plan naming no region. */
export function planAt<T extends { location: string; region?: string; regionName?: string }>(plan: T, location: string, region: FactoryRegion | null): T {
  const { region: _region, regionName: _regionName, ...rest } = plan;
  return { ...rest, location, ...(region && !region.isDefault ? { region: region.region, regionName: region.name } : {}) } as T;
}

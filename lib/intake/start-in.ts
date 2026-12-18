import type { FactoryRegion } from '@/lib/scenario/cost-region';

export interface StartIn {
  location: string;
  region: string;
  regionName: string;
  currency: string;
}
export const NOWHERE: StartIn = {
  location: '',
  region: '',
  regionName: '',
  currency: '',
};

export const CONFIGURED_START = {
  location: (process.env.NEXT_PUBLIC_DEFAULT_FACTORY ?? 'India').trim(),
  region: (process.env.NEXT_PUBLIC_DEFAULT_REGION ?? '').trim(),
};

const plain = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export function regionMeant(
  regions: readonly FactoryRegion[],
  said: string,
): FactoryRegion | null {
  const asked = plain(said);
  if (asked === '') return null;
  const exact = regions.filter(
    (r) => plain(r.region) === asked || plain(r.name) === asked,
  );
  if (exact.length === 1) return exact[0] ?? null;
  const starting = regions.filter((r) => plain(r.name).startsWith(`${asked} `));
  return starting.length === 1 ? (starting[0] ?? null) : null;
}

export function startIn(
  factories: readonly { location: string; code: string }[],
  regions: readonly FactoryRegion[],
  configured: { location: string; region: string } = CONFIGURED_START,
): StartIn {
  const factory = factories.find((f) => f.location === configured.location);
  if (!factory) return NOWHERE;
  const region = regionMeant(regions, configured.region);
  return {
    location: factory.location,
    currency: factory.code,
    region: region && !region.isDefault ? region.region : '',
    regionName: (region ?? regions.find((r) => r.isDefault))?.name ?? '',
  };
}

export function regionOfPlan(
  plan: { region?: string },
  regions: readonly FactoryRegion[],
): FactoryRegion | null {
  return (
    (plan.region ? regions.find((r) => r.region === plan.region) : undefined) ??
    regions.find((r) => r.isDefault) ??
    null
  );
}

export function costRegionOfPlan(
  plan: { region?: string },
  regions: readonly FactoryRegion[],
): string | null {
  const region = regionOfPlan(plan, regions);
  return region && !region.isDefault ? region.region : null;
}

export const placeSaid = (
  location: string,
  regionName: string | null | undefined,
): string => (regionName ? `${location}, ${regionName}` : location);

export function planAt<
  T extends { location: string; region?: string; regionName?: string },
>(plan: T, location: string, region: FactoryRegion | null): T {
  const { region: _region, regionName: _regionName, ...rest } = plan;
  return {
    ...rest,
    location,
    ...(region && !region.isDefault
      ? { region: region.region, regionName: region.name }
      : {}),
  } as T;
}

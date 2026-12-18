import type { CostSummaryDto } from '@/lib/api/hooks/useBOMItems';

export type RotoBlowSummary = NonNullable<CostSummaryDto['rotoBlow']>;

export const ROTO_BLOW_SCENARIO_KEYS = {
  route: 'rotoBlowRoute',
  colored: 'rotoBlowColored',
  labels: 'rotoBlowLabels',
  inserts: 'rotoBlowInserts',
  ovenTime: 'rotoOvenTimeS',
} as const;

export const ROTO_BLOW_ROUTE_OPTIONS = [
  { key: 'blow', label: 'Extrusion blow molding' },
  { key: 'roto', label: 'Rotational molding' },
] as const;

export function rotoBlowRouteOf(
  overrides: Record<string, unknown> | null | undefined,
): string | null {
  const v = overrides?.[ROTO_BLOW_SCENARIO_KEYS.route];
  return typeof v === 'string' && ROTO_BLOW_ROUTE_OPTIONS.some((o) => o.key === v)
    ? v
    : null;
}

export function countOf(
  overrides: Record<string, unknown> | null | undefined,
  key: string,
): number | null {
  const v = Number(overrides?.[key]);
  return overrides?.[key] != null && overrides[key] !== '' && Number.isFinite(v) && v >= 0
    ? Math.floor(v)
    : null;
}

export function volumeLabel(mm3: number): string {
  return mm3 >= 1e6
    ? `${(Math.round(mm3 / 1e4) / 100).toLocaleString('en-US')} L`
    : `${Math.round(mm3 / 1000).toLocaleString('en-US')} cm³`;
}

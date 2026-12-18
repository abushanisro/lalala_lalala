import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';

export type HydroformingSummary = NonNullable<CostSummaryDto['hydroforming']>;
export type HydroformingTooling = NonNullable<CostSummaryDto['hydroformingTooling']>;

export const HYDROFORMING_PROCESS_GROUP = 'Sheet Metal - Hydroforming';

export function isHydroformingItem(
  item: Pick<BOMItem, 'scenarioOverrides'> | null | undefined,
): boolean {
  return item?.scenarioOverrides?.processGroup === HYDROFORMING_PROCESS_GROUP;
}

export const HYDROFORMING_SCENARIO_KEYS = {
  route: 'hydroformRoute',
  partsPerTray: 'hydroformPartsPerTray',
  intensifier: 'hydroformIntensifier',
} as const;

export const HYDROFORMING_ROUTE_OPTIONS = [
  { key: 'deep-draw', label: 'Hydroform Deep Draw' },
  { key: 'fluid-cell', label: 'Hydroform Fluid Cell' },
] as const;

export function hydroformRouteOf(
  overrides: Record<string, unknown> | null | undefined,
): string | null {
  const v = overrides?.[HYDROFORMING_SCENARIO_KEYS.route];
  return typeof v === 'string' && HYDROFORMING_ROUTE_OPTIONS.some((o) => o.key === v)
    ? v
    : null;
}

export function partsPerTrayOf(
  overrides: Record<string, unknown> | null | undefined,
): number | null {
  const raw = overrides?.[HYDROFORMING_SCENARIO_KEYS.partsPerTray];
  const v = Number(raw);
  return raw != null && raw !== '' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : null;
}

export function intensifierOf(
  overrides: Record<string, unknown> | null | undefined,
): boolean {
  const v = overrides?.[HYDROFORMING_SCENARIO_KEYS.intensifier];
  return v === true || v === 'true';
}

export function ruleLine(rule: HydroformingSummary['rule']): string {
  const label =
    HYDROFORMING_ROUTE_OPTIONS.find((o) => o.key === rule.route)?.label ?? rule.route;
  const n = (v: number) => (Math.round(v * 10) / 10).toLocaleString('en-US');
  return `depth / width ${n(rule.depthMm)} / ${n(rule.widthMm)} = ${rule.ratio.toFixed(2)} ${rule.ratio >= rule.threshold ? '≥' : '<'} ${rule.threshold} → ${label}`;
}

export function trayLine(tray: NonNullable<HydroformingSummary['partsPerTray']>): string {
  const source =
    tray.requested != null
      ? tray.requested > tray.value
        ? `${tray.requested} asked, ${tray.value} fit the tray`
        : 'set in the Cost Guide'
      : "the data's default";
  return `${tray.value} per cycle (${source}${tray.max != null ? `; the tray holds ${tray.max}` : ''})`;
}

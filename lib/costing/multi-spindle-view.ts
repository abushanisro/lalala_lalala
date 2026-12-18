import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';

export type MultiSpindleSummary = NonNullable<CostSummaryDto['multiSpindle']>;

export const MULTI_SPINDLE_PROCESS_GROUP = 'Multi-Spindle Machining';

export function isMultiSpindleItem(
  item: Pick<BOMItem, 'scenarioOverrides'> | null | undefined,
): boolean {
  return item?.scenarioOverrides?.processGroup === MULTI_SPINDLE_PROCESS_GROUP;
}

export const MULTI_SPINDLE_SCENARIO_KEYS = { route: 'multiSpindleRoute' } as const;

export function multiSpindleRouteOf(
  overrides: Record<string, unknown> | null | undefined,
): string | null {
  const v = overrides?.[MULTI_SPINDLE_SCENARIO_KEYS.route];
  return typeof v === 'string' && v ? v : null;
}

const mm = (n: number) => `${Number.isInteger(n) ? String(n) : n.toFixed(2)} mm`;

export function barLine(bar: MultiSpindleSummary['bar']): string {
  return `${bar.sizeLabel} · needs ${mm(bar.requiredMm)}${bar.snapped ? '' : ' (as supplied)'}`;
}

export function lengthPerPartLine(bar: MultiSpindleSummary['bar']): string {
  return `${mm(bar.lengthPerPartMm)} (parting ${mm(bar.partingWidthMm)}, facing ${mm(bar.facingStockMm)})`;
}

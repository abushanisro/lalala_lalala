import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';

export type MultiShotSummary = NonNullable<CostSummaryDto['multiShot']>;

export const MULTI_SHOT_PROCESS_GROUP = 'Assembly Plastic Molding';

export const MULTI_SHOT_SCENARIO_KEYS = {
  route: 'multiShotRoute',
  shots: 'multiShotShots',
} as const;

export interface ShotEntry {
  grade: string;
  volumePct: number;
}

export function isMultiShotItem(
  item: Pick<BOMItem, 'scenarioOverrides'> | null | undefined,
): boolean {
  return item?.scenarioOverrides?.processGroup === MULTI_SHOT_PROCESS_GROUP;
}

export function shotEntriesOf(
  overrides: Record<string, unknown> | null | undefined,
): ShotEntry[] {
  const raw = overrides?.[MULTI_SHOT_SCENARIO_KEYS.shots];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e: unknown) => {
    const r = (e ?? {}) as Record<string, unknown>;
    const pct = typeof r.volumePct === 'number' ? r.volumePct : Number.NaN;
    return typeof r.grade === 'string' && r.grade.trim() && pct > 0 && pct < 100
      ? [{ grade: r.grade.trim(), volumePct: pct }]
      : [];
  });
}

export function shotEntriesPatch(entries: readonly ShotEntry[]): Record<string, unknown> {
  return {
    [MULTI_SHOT_SCENARIO_KEYS.shots]:
      entries.length > 0
        ? entries.map((e) => ({ grade: e.grade, volumePct: e.volumePct }))
        : null,
  };
}

export function shotEntriesProblem(entries: readonly ShotEntry[]): string | null {
  if (entries.some((e) => !e.grade.trim())) return 'Pick a material for every shot.';
  if (entries.some((e) => !(e.volumePct > 0 && e.volumePct < 100)))
    return 'Each shot is a share of the part between 0 and 100 %.';
  const total = entries.reduce((t, e) => t + e.volumePct, 0);
  if (total >= 100)
    return `The extra shots take ${total} % of the part: the first shot needs some of it.`;
  return null;
}

export const MULTI_SHOT_CYCLE_RULE = 'longest shot + index';

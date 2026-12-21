import type { CostSummaryDto } from '@/lib/api/hooks/useBOMItems';
import { formatEstCycleTime } from '@/lib/features/display-format';
import { fmtMoney } from '@/lib/routing/route-format';

export type CompositesSummary = NonNullable<CostSummaryDto['composites']>;

export function routeOptionText(
  o: CompositesSummary['options'][number],
  currencySymbol: string,
): string {
  return [
    o.label,
    o.plies != null ? `${o.plies} plies` : null,
    o.layupMin != null
      ? `layup ${formatEstCycleTime(o.layupMin * 60)}${o.layupMachine ? ` on ${o.layupMachine}` : ''}`
      : null,
    o.materialCost != null ? `material ${fmtMoney(o.materialCost, currencySymbol)}` : null,
    o.totalCost != null ? fmtMoney(o.totalCost, currencySymbol) : o.reason,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ');
}

export const COMPOSITES_SCENARIO_KEYS = {
  route: 'compositesRoute',
  plyCount: 'compositesPlyCount',
  core: 'compositesCore',
} as const;

export function compositesOverrideCount(
  overrides: Record<string, unknown> | null | undefined,
): number {
  return [COMPOSITES_SCENARIO_KEYS.plyCount, COMPOSITES_SCENARIO_KEYS.core].filter(
    (k) => overrides?.[k] != null,
  ).length;
}

export function parsePlyCount(text: string): number | null | 'invalid' {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isInteger(n) && n > 0 ? n : 'invalid';
}

export function plyGroups(
  plies: CompositesSummary['plies'],
): Array<{ level: number; count: number; areaMm2: number }> {
  const byLevel = new Map<number, { level: number; count: number; areaMm2: number }>();
  for (const p of plies) {
    const g = byLevel.get(p.level) ?? { level: p.level, count: 0, areaMm2: p.areaMm2 };
    g.count += 1;
    byLevel.set(p.level, g);
  }
  return [...byLevel.values()].sort((a, b) => a.level - b.level);
}

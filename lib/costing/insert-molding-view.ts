import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';

export type InsertMoldingSummary = NonNullable<CostSummaryDto['insertMolding']>;

export const INSERT_MOLDING_PROCESS_GROUP = 'Assembly Molding';

export const INSERT_MOLDING_SCENARIO_KEYS = {
  route: 'insertMoldingRoute',
  inserts: 'insertMoldingInserts',
} as const;

export interface InsertEntry {
  count: number | null;
  weightKg: number | null;
  name: string;
}

export function isInsertMoldingItem(
  item: Pick<BOMItem, 'scenarioOverrides'> | null | undefined,
): boolean {
  return item?.scenarioOverrides?.processGroup === INSERT_MOLDING_PROCESS_GROUP;
}

export function insertEntryOf(
  overrides: Record<string, unknown> | null | undefined,
): InsertEntry {
  const raw = overrides?.[INSERT_MOLDING_SCENARIO_KEYS.inserts];
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const num = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
  return {
    count: num(r.count),
    weightKg: num(r.weightKg),
    name: typeof r.name === 'string' ? r.name : '',
  };
}

export function insertEntryPatch(entry: InsertEntry): Record<string, unknown> {
  if (entry.count == null) return { [INSERT_MOLDING_SCENARIO_KEYS.inserts]: null };
  return {
    [INSERT_MOLDING_SCENARIO_KEYS.inserts]: {
      count: Math.round(entry.count),
      ...(entry.weightKg != null ? { weightKg: entry.weightKg } : {}),
      ...(entry.name.trim() ? { name: entry.name.trim() } : {}),
    },
  };
}

export function shotCycleOf(im: Pick<InsertMoldingSummary, 'press'>): {
  rule: string;
  explanation: string;
} {
  return im.press.tablePress
    ? {
        rule: 'longer of loading and molding',
        explanation:
          'The table loads the next lower mold half while the other is molded, so the shot is the longer of the two.',
      }
    : {
        rule: 'loading + molding',
        explanation:
          'No table: the inserts are loaded with the mold open, so loading and molding add.',
      };
}

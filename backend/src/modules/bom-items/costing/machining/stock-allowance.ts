export const STOCK_MACHINING_SOURCE_VERSION = '2026-Stock-Machining';
export const STOCK_ALLOWANCE_VARIABLE_KEYS = [
  'percentStockAllowance',
  'minStockAllowance',
  'maxStockAllowance',
] as const;

export interface StockAllowanceRule {
  percentOfMaxCrossSection: number;
  minMm: number;
  maxMm: number;
}

export function resolveStockAllowanceRule(
  rows: ReadonlyArray<{ key: string; value: string | number | null }> | null | undefined,
): { rule: StockAllowanceRule | null; missing: string[] } {
  const byKey = new Map((rows ?? []).map((r) => [r.key, Number(r.value)]));
  const missing = STOCK_ALLOWANCE_VARIABLE_KEYS.filter(
    (k) => !Number.isFinite(byKey.get(k)),
  );
  if (missing.length > 0) return { rule: null, missing: [...missing] };
  return {
    rule: {
      percentOfMaxCrossSection: byKey.get('percentStockAllowance')!,
      minMm: byKey.get('minStockAllowance')!,
      maxMm: byKey.get('maxStockAllowance')!,
    },
    missing: [],
  };
}

export function stockAllowancePerSideMm(
  rule: StockAllowanceRule,
  dims: { length: number; width: number; height: number },
): number {
  const [, maxCrossSection] = [dims.length, dims.width, dims.height].sort(
    (a, b) => b - a,
  );
  const raw = (rule.percentOfMaxCrossSection / 100) * (maxCrossSection ?? 0);
  return Math.min(rule.maxMm, Math.max(rule.minMm, raw));
}

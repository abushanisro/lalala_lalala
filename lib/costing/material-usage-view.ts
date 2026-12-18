import type { MaterialUsageSource } from '@/lib/api/hooks/useMaterialUsage';

export const USAGE_SOURCE_LABEL: Record<MaterialUsageSource, string> = {
  sheet_nesting: 'Sheet nesting',
  stock_blank: 'Machining stock',
  casting_charge: 'Casting metal',
  molding_allowance: 'Molding shot',
  scrap_allowance_fallback: 'Estimate: no stock, nest or charge yet',
  none: 'Not derived',
};

export function formatKg(kg: number): string {
  return String(parseFloat(kg.toFixed(kg < 1 ? 4 : 3)));
}

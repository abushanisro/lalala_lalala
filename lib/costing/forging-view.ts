import type { CostSummaryDto } from '@/lib/api/hooks/useBOMItems';

export type ForgingSummary = NonNullable<CostSummaryDto['forging']>;

export function formatForming(forming: ForgingSummary['forming']): string {
  if (forming.quantity === 'force_kn')
    return `${Math.round(forming.value).toLocaleString('en-US')} kN`;
  return forming.value < 1000
    ? `${Math.round(forming.value)} J`
    : `${(forming.value / 1000).toFixed(1)} kJ`;
}

export const FORGING_SCENARIO_KEYS = {
  complexity: 'forgingComplexity',
  barDiameterMm: 'forgingBarDiameterMm',
  heating: 'forgingHeating',
  hits: 'forgingHits',
  flashThicknessMm: 'forgingFlashThicknessMm',
  flashWidthMm: 'forgingFlashWidthMm',
} as const;

export function forgingOverrideCount(
  overrides: Record<string, unknown> | null | undefined,
): number {
  return Object.values(FORGING_SCENARIO_KEYS).filter((k) => overrides?.[k] != null)
    .length;
}

export function parseBlows(text: string): number | null | 'invalid' {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isInteger(n) && n > 0 ? n : 'invalid';
}

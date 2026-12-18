import { useQuery } from '@tanstack/react-query';

import { apiClient } from '../client';

import { useAuthEnabledWith } from './useAuthEnabled';
import type { CalculationTraceStep } from './useBOMItems';

export interface UsageJustification {
  title: string;
  calculatorId: string | null;
  calculatorVersion: number | null;
  trace: CalculationTraceStep[];
  estimate: boolean;
}

export type MaterialUsageSource =
  | 'sheet_nesting'
  | 'stock_blank'
  | 'casting_charge'
  | 'molding_allowance'
  | 'scrap_allowance_fallback'
  | 'none';

export interface MaterialUsageExplanation {
  netUsage: number;
  grossUsage: number;
  scrapPct: number;
  source: MaterialUsageSource;
  net: UsageJustification;
  gross: UsageJustification;
  scrap: UsageJustification;
}

export function materialUsageQueryKey(
  itemId: string | undefined,
  batchSize: number | undefined,
  location: string,
) {
  return [
    'bom-items',
    itemId,
    'cost-summary',
    'material-usage',
    batchSize,
    location,
  ] as const;
}

export function materialUsageUrl(
  itemId: string,
  batchSize: number | undefined,
  location: string,
): string {
  const params = new URLSearchParams({ location });
  if (batchSize !== undefined) params.set('batchSize', String(batchSize));
  return `/bom-items/${itemId}/material-usage?${params.toString()}`;
}

export function useMaterialUsage(
  itemId: string | undefined,
  batchSize: number | undefined,
  location: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: materialUsageQueryKey(itemId, batchSize, location ?? ''),
    queryFn: () =>
      apiClient.get<MaterialUsageExplanation>(
        materialUsageUrl(itemId ?? '', batchSize, location ?? ''),
        { timeout: 180000 },
      ),
    enabled: useAuthEnabledWith(enabled && !!itemId && !!location),
    staleTime: 1000 * 60 * 5,
    retry: false,
  });
}

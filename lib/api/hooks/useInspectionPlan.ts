import { useQuery } from '@tanstack/react-query';

import type { InspectionPlan } from '@/lib/costing/inspection-plan-view';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

/**
 * The part's inspection plan (GET /bom-items/:id/inspection-plan): the measuring instrument for every tolerance of its features.
 * The key sits under 'bom-items', so a changed tolerance or a re-analysis reads it again. Asked for only while its panel is open.
 */
export function useInspectionPlan(itemId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['bom-items', itemId, 'inspection-plan'] as const,
    queryFn: () => apiClient.get<InspectionPlan>(`/bom-items/${itemId ?? ''}/inspection-plan`),
    enabled: useAuthEnabledWith(!!itemId && enabled),
    staleTime: 60 * 1000,
  });
}

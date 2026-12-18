import { useQuery } from '@tanstack/react-query';

import type { InspectionPlan } from '@/lib/costing/inspection-plan-view';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

export function useInspectionPlan(itemId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['bom-items', itemId, 'inspection-plan'] as const,
    queryFn: () =>
      apiClient.get<InspectionPlan>(`/bom-items/${itemId ?? ''}/inspection-plan`),
    enabled: useAuthEnabledWith(!!itemId && enabled),
    staleTime: 60 * 1000,
  });
}

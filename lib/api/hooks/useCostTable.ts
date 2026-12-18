import { useQuery } from '@tanstack/react-query';

import type { CostTable } from '@/lib/costing/cost-table';

import { apiClient } from '../client';

export function useCostTable(bomItemId: string | undefined, refreshKey: number) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'cost-table', refreshKey],
    queryFn: () => {
      if (!bomItemId) throw new Error('The cost table needs a BOM item id');
      return apiClient.get<CostTable>(`/bom-items/${bomItemId}/cost-table`);
    },
    enabled: !!bomItemId,
    refetchOnWindowFocus: false,
  });
}

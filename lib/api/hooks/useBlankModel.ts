import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  blankModelView,
  type BlankCostComparison,
  type BlankModelView,
} from '@/lib/costing/near-net-blank-view';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

const blankModelKey = (itemId: string | undefined) =>
  ['bom-items', itemId, 'blank-model'] as const;

export function useBlankModel(itemId: string | undefined) {
  return useQuery({
    queryKey: blankModelKey(itemId),
    queryFn: async () =>
      blankModelView(
        await apiClient.get<BlankModelView>(`/bom-items/${itemId ?? ''}/blank-model`),
      ),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 5 * 60 * 1000,
  });
}

export function useBlankCostComparison(
  itemId: string | undefined,
  batchSize: number | undefined,
  location: string,
  enabled: boolean,
) {
  const params = new URLSearchParams({ location });
  if (batchSize !== undefined) params.set('batchSize', String(batchSize));
  return useQuery({
    queryKey: [...blankModelKey(itemId), 'cost-comparison', batchSize, location] as const,
    queryFn: () =>
      apiClient.get<BlankCostComparison>(
        `/bom-items/${itemId ?? ''}/blank-model/cost-comparison?${params.toString()}`,
        { timeout: 180_000 },
      ),
    enabled: useAuthEnabledWith(!!itemId && enabled),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

export function useAttachBlankModel(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return apiClient
        .putFiles<BlankModelView>(`/bom-items/${itemId}/blank-model`, form, {
          timeout: 180_000,
        })
        .then(blankModelView);
    },
    onSuccess: (view) => {
      queryClient.setQueryData(blankModelKey(itemId), view);
      void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
    },
  });
}

export function useRemoveBlankModel(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.delete<null>(`/bom-items/${itemId}/blank-model`),
    onSuccess: () => {
      queryClient.setQueryData<BlankModelView>(blankModelKey(itemId), {
        fileName: null,
        comparedAt: null,
        comparison: null,
        faces: null,
      });
      void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
    },
  });
}

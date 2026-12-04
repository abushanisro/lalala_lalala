import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { blankModelView, type BlankCostComparison, type BlankModelView } from '@/lib/costing/near-net-blank-view';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

// A machined part's near-net blank: the STEP model of the forging or casting it is machined from, kept beside the part's own model
// (GET/PUT/DELETE /bom-items/:id/blank-model), and the part costed from it beside the same part from stock
// (GET /bom-items/:id/blank-model/cost-comparison). The keys sit under 'bom-items', so whatever re-costs a part refreshes them too.

const blankModelKey = (itemId: string | undefined) => ['bom-items', itemId, 'blank-model'] as const;

/** The part's blank and the CAD engine's comparison of it with the part's own model; every field null when the part has none. */
export function useBlankModel(itemId: string | undefined) {
  return useQuery({
    queryKey: blankModelKey(itemId),
    queryFn: async () => blankModelView(await apiClient.get<BlankModelView>(`/bom-items/${itemId ?? ''}/blank-model`)),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 5 * 60 * 1000, // changed only by an upload or a removal here, which sets it
  });
}

/**
 * The part machined from its blank beside the same part machined from stock, at the batch and factory the page costs with. Asked for
 * only when the part has a usable blank (`enabled`): the server makes two full quotes for it.
 */
export function useBlankCostComparison(itemId: string | undefined, batchSize: number | undefined, location: string, enabled: boolean) {
  const params = new URLSearchParams({ location });
  if (batchSize !== undefined) params.set('batchSize', String(batchSize));
  return useQuery({
    queryKey: [...blankModelKey(itemId), 'cost-comparison', batchSize, location] as const,
    queryFn: () => apiClient.get<BlankCostComparison>(`/bom-items/${itemId ?? ''}/blank-model/cost-comparison?${params.toString()}`, { timeout: 180_000 }),
    enabled: useAuthEnabledWith(!!itemId && enabled),
    staleTime: 5 * 60 * 1000,
    // A retry would start two more full quotes behind the first two.
    retry: false,
  });
}

/**
 * Keeps a STEP file as the part's blank and compares it with the part's own model. The answer is the blank as kept, so the page shows
 * it at once; every cost of the part is read again, because the part is now machined from the blank.
 */
export function useAttachBlankModel(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      // Two solids are read and cut against each other before the answer: not shorter than the server's own time for a large pair.
      return apiClient.putFiles<BlankModelView>(`/bom-items/${itemId}/blank-model`, form, { timeout: 180_000 }).then(blankModelView);
    },
    onSuccess: (view) => {
      queryClient.setQueryData(blankModelKey(itemId), view);
      void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
    },
  });
}

/** Takes the part's blank away, with its comparison and its file: the part is costed from stock again. */
export function useRemoveBlankModel(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.delete<null>(`/bom-items/${itemId}/blank-model`),
    onSuccess: () => {
      queryClient.setQueryData<BlankModelView>(blankModelKey(itemId), { fileName: null, comparedAt: null, comparison: null, faces: null });
      void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
    },
  });
}

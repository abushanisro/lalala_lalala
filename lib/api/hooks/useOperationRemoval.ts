import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { costStudioApi } from '@/lib/api/cost-studio';
import { removalReason } from '@/lib/costing/removed-operations';

/** Everything an Apply changes, read again after one (as the part details sheet does after a cell is set). */
const AFTER_APPLY = (itemId: string) => [['bom-items', 'detail', itemId], ['bom-items', itemId], ['process-costs'], ['raw-material-costs'], ['tooling-costs'], ['bom-item-cost']];

/**
 * Removes an operation from a part's cost, or puts it back. It is a change of the part's cost inputs (POST /cost-studio-changes), the
 * same one the chat beside the part makes: the cost is applied again without the operation, the removal is kept with the part so no
 * later costing brings it back, and it can be undone.
 */
export function useOperationRemoval(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ operation, excluded }: { operation: string; excluded: boolean }) =>
      costStudioApi.change({ bomItemId: itemId, reason: removalReason(operation, excluded), operations: [{ operation, excluded }] }),
    onSuccess: (_result, { operation, excluded }) => { toast.success(excluded ? `${operation} removed from the cost` : `${operation} is back in the cost`); },
    onError: (error: unknown) => { toast.error(error instanceof Error ? error.message : 'The change could not be made.'); },
    onSettled: () => { for (const queryKey of AFTER_APPLY(itemId)) void queryClient.invalidateQueries({ queryKey }); },
  });
}

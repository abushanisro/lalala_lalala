import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { costStudioApi } from '@/lib/api/cost-studio';
import { removalReason } from '@/lib/costing/removed-operations';

const AFTER_APPLY = (itemId: string) => [
  ['bom-items', 'detail', itemId],
  ['bom-items', itemId],
  ['process-costs'],
  ['raw-material-costs'],
  ['tooling-costs'],
  ['bom-item-cost'],
];

export function useOperationRemoval(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ operation, excluded }: { operation: string; excluded: boolean }) =>
      costStudioApi.change({
        bomItemId: itemId,
        reason: removalReason(operation, excluded),
        operations: [{ operation, excluded }],
      }),
    onSuccess: (_result, { operation, excluded }) => {
      toast.success(
        excluded
          ? `${operation} removed from the cost`
          : `${operation} is back in the cost`,
      );
    },
    onError: (error: unknown) => {
      toast.error(
        error instanceof Error ? error.message : 'The change could not be made.',
      );
    },
    onSettled: () => {
      for (const queryKey of AFTER_APPLY(itemId))
        void queryClient.invalidateQueries({ queryKey });
    },
  });
}

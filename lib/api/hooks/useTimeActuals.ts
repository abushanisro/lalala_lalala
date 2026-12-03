import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ItemTimeActuals, RecordTimeActual, TimeAccuracyReport } from '@/lib/costing/time-actuals-view';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

// Measured cycle times of a part's operations beside their estimates (GET/POST/DELETE /bom-items/:id/time-actuals), and how close
// the estimates are over every measurement the person's company holds (GET /time-actuals/accuracy). The part's key sits under 'bom-items',
// so whatever re-costs the part reads its lines again.

const itemKey = (itemId: string | undefined) => ['bom-items', itemId, 'time-actuals'] as const;
const STUDY_KEY = ['time-actuals', 'accuracy'] as const;

/** The part's applied cost lines with their latest measured time, every measurement of the part, and how close its estimates were. */
export function useItemTimeActuals(itemId: string | undefined) {
  return useQuery({
    queryKey: itemKey(itemId),
    queryFn: () => apiClient.get<ItemTimeActuals>(`/bom-items/${itemId ?? ''}/time-actuals`),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 60 * 1000,
  });
}

/** Estimated against measured times over the company's measurements; asked for only when the panel that shows it is open. */
export function useTimeAccuracy(enabled: boolean) {
  return useQuery({
    queryKey: STUDY_KEY,
    queryFn: () => apiClient.get<TimeAccuracyReport>('/time-actuals/accuracy'),
    enabled: useAuthEnabledWith(enabled),
    staleTime: 60 * 1000,
  });
}

/** Records one measured time against an applied line of the part. The answer is the part's times as they now stand. */
export function useRecordTimeActual(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (measured: RecordTimeActual) => apiClient.post<ItemTimeActuals>(`/bom-items/${itemId}/time-actuals`, measured),
    onSuccess: (times) => {
      queryClient.setQueryData(itemKey(itemId), times);
      void queryClient.invalidateQueries({ queryKey: STUDY_KEY });
    },
  });
}

/** Removes one measured time of the part. */
export function useRemoveTimeActual(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (actualId: string) => apiClient.delete<null>(`/bom-items/${itemId}/time-actuals/${actualId}`),
    onSuccess: (_gone, actualId) => {
      // Off the list at once; the lines and the accuracy that rested on it are read again from the server.
      queryClient.setQueryData<ItemTimeActuals>(itemKey(itemId), (old) => (old ? { ...old, measurements: old.measurements.filter((m) => m.id !== actualId) } : old));
      void queryClient.invalidateQueries({ queryKey: itemKey(itemId) });
      void queryClient.invalidateQueries({ queryKey: STUDY_KEY });
    },
  });
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  ItemTimeActuals,
  RecordTimeActual,
  TimeAccuracyReport,
} from '@/lib/costing/time-actuals-view';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

const itemKey = (itemId: string | undefined) =>
  ['bom-items', itemId, 'time-actuals'] as const;
const STUDY_KEY = ['time-actuals', 'accuracy'] as const;

export function useItemTimeActuals(itemId: string | undefined) {
  return useQuery({
    queryKey: itemKey(itemId),
    queryFn: () =>
      apiClient.get<ItemTimeActuals>(`/bom-items/${itemId ?? ''}/time-actuals`),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 60 * 1000,
  });
}

export function useTimeAccuracy(enabled: boolean) {
  return useQuery({
    queryKey: STUDY_KEY,
    queryFn: () => apiClient.get<TimeAccuracyReport>('/time-actuals/accuracy'),
    enabled: useAuthEnabledWith(enabled),
    staleTime: 60 * 1000,
  });
}

export function useRecordTimeActual(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (measured: RecordTimeActual) =>
      apiClient.post<ItemTimeActuals>(`/bom-items/${itemId}/time-actuals`, measured),
    onSuccess: (times) => {
      queryClient.setQueryData(itemKey(itemId), times);
      void queryClient.invalidateQueries({ queryKey: STUDY_KEY });
    },
  });
}

export function useRemoveTimeActual(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (actualId: string) =>
      apiClient.delete<null>(`/bom-items/${itemId}/time-actuals/${actualId}`),
    onSuccess: (_gone, actualId) => {
      queryClient.setQueryData<ItemTimeActuals>(itemKey(itemId), (old) =>
        old
          ? { ...old, measurements: old.measurements.filter((m) => m.id !== actualId) }
          : old,
      );
      void queryClient.invalidateQueries({ queryKey: itemKey(itemId) });
      void queryClient.invalidateQueries({ queryKey: STUDY_KEY });
    },
  });
}

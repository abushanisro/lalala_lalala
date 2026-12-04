import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { NcProgram, Toolpath } from '@/lib/cam/nc-programs';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

// A part's NC programs, each timed on the machine that cuts it (GET/POST/DELETE /bom-items/:id/nc-programs), and a program's toolpath
// for the 3D viewer (GET /nc-programs/:programId/toolpath). Nothing here changes a cost.

const programsKey = (itemId: string | undefined) => ['bom-items', itemId, 'nc-programs'] as const;

export function useNcPrograms(itemId: string | undefined) {
  return useQuery({
    queryKey: programsKey(itemId),
    queryFn: async () => (await apiClient.get<{ programs: NcProgram[] }>(`/bom-items/${itemId ?? ''}/nc-programs`)).programs,
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 5 * 60 * 1000, // changed only by an upload or a removal here
  });
}

/** Uploads an NC program to the part; the server times it before it answers. */
export function useAddNcProgram(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      // A long program is read and timed before the answer: up to the engine's own minute and a half.
      return apiClient.uploadFiles<NcProgram>(`/bom-items/${itemId}/nc-programs`, form, { timeout: 200_000 });
    },
    onSuccess: (program) => {
      queryClient.setQueryData<NcProgram[]>(programsKey(itemId), (list) => [program, ...(list ?? [])]);
    },
  });
}

export function useRemoveNcProgram(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (programId: string) => apiClient.delete<null>(`/bom-items/${itemId}/nc-programs/${programId}`),
    onSuccess: (_, programId) => {
      queryClient.setQueryData<NcProgram[]>(programsKey(itemId), (list) => (list ?? []).filter((p) => p.id !== programId));
    },
  });
}

/** A kept program's toolpath; asked for only when it is shown on the model. */
export function useNcToolpath(itemId: string | undefined, programId: string | null) {
  return useQuery({
    queryKey: [...programsKey(itemId), programId, 'toolpath'] as const,
    queryFn: () => apiClient.get<Toolpath>(`/nc-programs/${programId ?? ''}/toolpath`, { timeout: 200_000 }),
    enabled: useAuthEnabledWith(!!itemId && !!programId),
    staleTime: Infinity, // a kept program does not change
    retry: false,
  });
}

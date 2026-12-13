import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';

import { isGeneratedProgram, type NcProgram, type Toolpath } from '@/lib/cam/nc-programs';

import { apiClient } from '../client';
import { analysisStatusKey } from './useAnalysisStatus';
import { useAuthEnabledWith } from './useAuthEnabled';

// A part's NC programs, each timed on the machine that cuts it (GET/POST/DELETE /bom-items/:id/nc-programs; generated from the 3D model:
// POST /bom-items/:id/generated-nc-programs), and a program's toolpath
// for the 3D viewer (GET /nc-programs/:programId/toolpath). A milled part's programs set its machining time (cam-time.ts on the server):
// a change to them is a change to the part's cost and routes.

const programsKey = (itemId: string | undefined) => ['bom-items', itemId, 'nc-programs'] as const;

/**
 * The part's cost and routes are timed by its programs: asked again after any change to them. So is its analysis status: the saved cost is
 * then of other programs, and the page's analysis run (useAutoAnalysis) applies the saved scenario again on the new ones.
 */
function costsChanged(queryClient: ReturnType<typeof useQueryClient>, itemId: string): void {
  void queryClient.invalidateQueries({ queryKey: ['bom-items', itemId, 'cost-summary'] });
  void queryClient.invalidateQueries({ queryKey: ['bom-items', itemId, 'route-comparison'] });
  void queryClient.invalidateQueries({ queryKey: analysisStatusKey(itemId) });
}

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
      costsChanged(queryClient, itemId);
    },
  });
}

/** Generates the part's NC programs from its 3D model (or, with none, from its 2D drawing), one per setup, timed on its machine; they replace earlier generated ones. */
export function useGenerateNcPrograms(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // Planning every setup of a large part, then timing each: up to the server's own five minutes.
    mutationFn: async () => (await apiClient.post<{ programs: NcProgram[] }>(`/bom-items/${itemId}/generated-nc-programs`, {}, { timeout: 330_000 })).programs,
    onSuccess: (generated) => {
      queryClient.setQueryData<NcProgram[]>(programsKey(itemId), (list) => [
        ...generated, ...(list ?? []).filter((p) => !isGeneratedProgram(p.fileName)),
      ]);
      costsChanged(queryClient, itemId);
    },
  });
}

export function useRemoveNcProgram(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (programId: string) => apiClient.delete<null>(`/bom-items/${itemId}/nc-programs/${programId}`),
    onSuccess: (_, programId) => {
      queryClient.setQueryData<NcProgram[]>(programsKey(itemId), (list) => (list ?? []).filter((p) => p.id !== programId));
      costsChanged(queryClient, itemId);
    },
  });
}

/** The toolpaths of several programs at once (all of a part's setups, played together): each read and kept as useNcToolpath keeps it. */
export function useNcToolpaths(itemId: string | undefined, programIds: readonly string[]) {
  const enabled = useAuthEnabledWith(!!itemId && programIds.length > 0);
  return useQueries({
    queries: programIds.map((programId) => ({
      queryKey: [...programsKey(itemId), programId, 'toolpath'] as const,
      queryFn: () => apiClient.get<Toolpath>(`/nc-programs/${programId}/toolpath`, { timeout: 200_000 }),
      enabled,
      staleTime: Infinity,
      retry: false,
    })),
    combine: joinedResults,
  });
}

/** Every toolpath once all are read (in the order asked), whether any is still being read, and the first error. */
function joinedResults(results: readonly { data?: Toolpath | undefined; isLoading: boolean; error: unknown }[]) {
  const read = results.flatMap((r) => (r.data ? [r.data] : []));
  const data = read.length === results.length ? read : undefined;
  return { data, isLoading: results.some((r) => r.isLoading), error: results.find((r) => r.error)?.error ?? null };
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

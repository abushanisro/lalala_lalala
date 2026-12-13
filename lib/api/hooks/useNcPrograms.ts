import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { isGeneratedProgram, type NcProgram, type Toolpath } from '@/lib/cam/nc-programs';

import { ApiError, apiClient } from '../client';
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

/**
 * The engine is busy (it answers a few calls a minute in all, and says 503 when it refused one): asked again twice, after 15 s and 45 s,
 * so a playback is not left unread for a moment's load. Anything else is not asked again.
 */
const busyRetry = (count: number, error: unknown): boolean => count < 2 && error instanceof ApiError && (error.status === 503 || error.status === 429);
const busyDelay = (attempt: number): number => (attempt === 0 ? 15_000 : 45_000);

/**
 * The toolpaths of all the part's generated setups (played together), in the order of `programIds`: read in one call for every setup
 * (GET bom-items/:id/nc-toolpaths, one engine call), and kept as each program's own toolpath too, so a setup shown alone is not read
 * again. `data` is set once every program asked for is answered; a program the answer misses is an error, not a short playback.
 */
export function useNcToolpaths(itemId: string | undefined, programIds: readonly string[]) {
  const queryClient = useQueryClient();
  const enabled = useAuthEnabledWith(!!itemId && programIds.length > 0);
  const query = useQuery({
    // The ids are in the key: a new generation (new programs) is read anew.
    queryKey: [...programsKey(itemId), 'toolpaths', programIds.join(',')] as const,
    queryFn: async () => {
      const { toolpaths } = await apiClient.get<{ toolpaths: { programId: string; toolpath: Toolpath }[] }>(`/bom-items/${itemId ?? ''}/nc-toolpaths`, { timeout: 300_000 });
      for (const t of toolpaths) queryClient.setQueryData([...programsKey(itemId), t.programId, 'toolpath'], t.toolpath);
      const byId = new Map(toolpaths.map((t) => [t.programId, t.toolpath]));
      const ordered = programIds.flatMap((id) => { const tp = byId.get(id); return tp ? [tp] : []; });
      if (ordered.length !== programIds.length) throw new Error("The setups' toolpaths changed while they were read: read them again.");
      return ordered;
    },
    enabled,
    staleTime: Infinity, // kept programs do not change; a new generation has new ids
    retry: busyRetry,
    retryDelay: busyDelay,
  });
  return { data: query.data, isLoading: query.isLoading, error: query.error, refetch: query.refetch, isFetching: query.isFetching };
}

/** A kept program's toolpath; asked for only when it is shown on the model. */
export function useNcToolpath(itemId: string | undefined, programId: string | null) {
  return useQuery({
    queryKey: [...programsKey(itemId), programId, 'toolpath'] as const,
    queryFn: () => apiClient.get<Toolpath>(`/nc-programs/${programId ?? ''}/toolpath`, { timeout: 200_000 }),
    enabled: useAuthEnabledWith(!!itemId && !!programId),
    staleTime: Infinity, // a kept program does not change
    retry: busyRetry,
    retryDelay: busyDelay,
  });
}

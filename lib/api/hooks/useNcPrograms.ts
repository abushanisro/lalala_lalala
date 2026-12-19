import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import posthog from 'posthog-js';

import {
  isGeneratedProgram,
  type NcProgram,
  type NcSetup,
  type Toolpath,
} from '@/lib/cam/nc-programs';

import { ApiError, apiClient } from '../client';
import { analysisStatusKey } from './useAnalysisStatus';
import { useAuthEnabledWith } from './useAuthEnabled';

const programsKey = (itemId: string | undefined) =>
  ['bom-items', itemId, 'nc-programs'] as const;

function costsChanged(
  queryClient: ReturnType<typeof useQueryClient>,
  itemId: string,
): void {
  void queryClient.invalidateQueries({ queryKey: ['bom-items', itemId, 'cost-summary'] });
  void queryClient.invalidateQueries({
    queryKey: ['bom-items', itemId, 'route-comparison'],
  });
  void queryClient.invalidateQueries({ queryKey: analysisStatusKey(itemId) });
}

export function useNcPrograms(itemId: string | undefined) {
  return useQuery({
    queryKey: programsKey(itemId),
    queryFn: async () =>
      (
        await apiClient.get<{ programs: NcProgram[] }>(
          `/bom-items/${itemId ?? ''}/nc-programs`,
        )
      ).programs,
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 5 * 60 * 1000,
  });
}

export function useAddNcProgram(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return apiClient.uploadFiles<NcProgram>(`/bom-items/${itemId}/nc-programs`, form, {
        timeout: 200_000,
      });
    },
    onSuccess: (program) => {
      queryClient.setQueryData<NcProgram[]>(programsKey(itemId), (list) => [
        program,
        ...(list ?? []),
      ]);
      costsChanged(queryClient, itemId);
    },
  });
}

export function useGenerateNcPrograms(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      (
        await apiClient.post<{ programs: NcProgram[] }>(
          `/bom-items/${itemId}/generated-nc-programs`,
          {},
          { timeout: 330_000 },
        )
      ).programs,
    onSuccess: (generated) => {
      posthog.capture('nc_programs_generated', { program_count: generated.length });
      queryClient.setQueryData<NcProgram[]>(programsKey(itemId), (list) => [
        ...generated,
        ...(list ?? []).filter((p) => !isGeneratedProgram(p.fileName)),
      ]);
      costsChanged(queryClient, itemId);
    },
  });
}

export function useRemoveNcProgram(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (programId: string) =>
      apiClient.delete<null>(`/bom-items/${itemId}/nc-programs/${programId}`),
    onSuccess: (_, programId) => {
      queryClient.setQueryData<NcProgram[]>(programsKey(itemId), (list) =>
        (list ?? []).filter((p) => p.id !== programId),
      );
      costsChanged(queryClient, itemId);
    },
  });
}

const busyRetry = (count: number, error: unknown): boolean =>
  count < 2 &&
  error instanceof ApiError &&
  (error.status === 503 || error.status === 429);
const busyDelay = (attempt: number): number => (attempt === 0 ? 15_000 : 45_000);

export function useNcToolpaths(
  itemId: string | undefined,
  programIds: readonly string[],
) {
  const queryClient = useQueryClient();
  const enabled = useAuthEnabledWith(!!itemId && programIds.length > 0);
  const query = useQuery({
    queryKey: [...programsKey(itemId), 'toolpaths', programIds.join(',')] as const,
    queryFn: async () => {
      const { toolpaths } = await apiClient.get<{
        toolpaths: { programId: string; toolpath: Toolpath }[];
      }>(`/bom-items/${itemId ?? ''}/nc-toolpaths`, { timeout: 300_000 });
      for (const t of toolpaths)
        queryClient.setQueryData(
          [...programsKey(itemId), t.programId, 'toolpath'],
          t.toolpath,
        );
      const byId = new Map(toolpaths.map((t) => [t.programId, t.toolpath]));
      const ordered = programIds.flatMap((id) => {
        const tp = byId.get(id);
        return tp ? [tp] : [];
      });
      if (ordered.length !== programIds.length)
        throw new Error(
          "The setups' toolpaths changed while they were read: read them again.",
        );
      return ordered;
    },
    enabled,
    staleTime: Infinity,
    retry: busyRetry,
    retryDelay: busyDelay,
  });
  return {
    data: query.data,
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch,
    isFetching: query.isFetching,
  };
}

const setupsKey = (itemId: string | undefined, of: string) =>
  [...programsKey(itemId), 'setups', of] as const;

export function useNcSetups(itemId: string | undefined, of: string, enabled = true) {
  return useQuery({
    queryKey: setupsKey(itemId, of),
    queryFn: () =>
      apiClient.get<{
        machine: { id: string; name: string; machineClass: string } | null;
        setups: NcSetup[];
      }>(`/bom-items/${itemId ?? ''}/nc-setups`, { timeout: 200_000 }),
    enabled: useAuthEnabledWith(!!itemId && enabled),
    staleTime: 5 * 60 * 1000,
    retry: busyRetry,
    retryDelay: busyDelay,
  });
}

export function useNcSetupToolpaths(
  itemId: string | undefined,
  setupIds: readonly string[],
  of: string,
) {
  const query = useQuery({
    queryKey: [...setupsKey(itemId, of), 'toolpaths', setupIds.join(',')] as const,
    queryFn: async () => {
      const { toolpaths } = await apiClient.get<{
        toolpaths: { programId: string; toolpath: Toolpath }[];
      }>(`/bom-items/${itemId ?? ''}/nc-setups/toolpaths`, { timeout: 300_000 });
      const byId = new Map(toolpaths.map((t) => [t.programId, t.toolpath]));
      const ordered = setupIds.flatMap((id) => {
        const tp = byId.get(id);
        return tp ? [tp] : [];
      });
      if (ordered.length !== setupIds.length)
        throw new Error(
          "The setups' toolpaths changed while they were read: read them again.",
        );
      return ordered;
    },
    enabled: useAuthEnabledWith(!!itemId && setupIds.length > 0),
    staleTime: Infinity,
    retry: busyRetry,
    retryDelay: busyDelay,
  });
  return {
    data: query.data,
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch,
    isFetching: query.isFetching,
  };
}

export function fetchSetupProgram(
  itemId: string,
  number: number,
): Promise<{ fileName: string; gcode: string }> {
  return apiClient.get<{ fileName: string; gcode: string }>(
    `/bom-items/${itemId}/nc-setups/${number.toString()}`,
    { timeout: 200_000 },
  );
}

export function useNcToolpath(itemId: string | undefined, programId: string | null) {
  return useQuery({
    queryKey: [...programsKey(itemId), programId, 'toolpath'] as const,
    queryFn: () =>
      apiClient.get<Toolpath>(`/nc-programs/${programId ?? ''}/toolpath`, {
        timeout: 200_000,
      }),
    enabled: useAuthEnabledWith(!!itemId && !!programId),
    staleTime: Infinity,
    retry: busyRetry,
    retryDelay: busyDelay,
  });
}

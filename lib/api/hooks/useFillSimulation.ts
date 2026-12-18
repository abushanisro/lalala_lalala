import { useMutation, useQuery } from '@tanstack/react-query';

import { fillSimulationApi, type FillSimulationRequest } from '@/lib/api/fill-simulation';

function required(id: string | undefined): string {
  if (!id) throw new Error('This needs a BOM item id');
  return id;
}

export function useFillMesh(bomItemId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'fill-mesh'],
    queryFn: () => fillSimulationApi.run(required(bomItemId), {}),
    enabled: enabled && !!bomItemId,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useFillSimulationInputs(bomItemId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'fill-simulation-inputs'],
    queryFn: () => fillSimulationApi.inputs(required(bomItemId)),
    enabled: enabled && !!bomItemId,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
}

export function useRunFillSimulation(bomItemId: string | undefined) {
  return useMutation({
    mutationFn: (body: FillSimulationRequest) =>
      fillSimulationApi.run(required(bomItemId), body),
  });
}

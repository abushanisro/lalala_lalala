import { useMutation, useQuery } from '@tanstack/react-query';

import { fillSimulationApi, type FillSimulationRequest } from '@/lib/api/fill-simulation';
import { useBOMItem } from '@/lib/api/hooks/useBOMItems';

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

export function fillSimulationInputsKey(
  bomItemId: string | undefined,
  item:
    | {
        materialGrade?: string | null | undefined;
        material?: string | null | undefined;
        scenarioOverrides?: Record<string, unknown> | null | undefined;
      }
    | undefined,
) {
  const processGroup = item?.scenarioOverrides?.processGroup;
  return [
    'bom-items',
    bomItemId,
    'fill-simulation-inputs',
    item?.materialGrade ?? item?.material ?? null,
    typeof processGroup === 'string' ? processGroup : null,
  ] as const;
}

export function useFillSimulationInputs(bomItemId: string | undefined, enabled: boolean) {
  const item = useBOMItem(bomItemId).data;
  return useQuery({
    queryKey: fillSimulationInputsKey(bomItemId, item),
    queryFn: () => fillSimulationApi.inputs(required(bomItemId)),
    enabled: enabled && !!bomItemId && !!item,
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

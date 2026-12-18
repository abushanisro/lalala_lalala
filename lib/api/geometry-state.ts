import { useQuery } from '@tanstack/react-query';

import { apiClient } from './client';
import { useAuthEnabledWith } from './hooks/useAuthEnabled';

export interface GeometryState {
  state: 'native' | 'drawing_only' | 'none' | 'reconstructed';
  says: string;
  modelAgainstDrawing?: {
    agrees: boolean;
    drawingMm: number[];
    modelMm: number[];
    says: string;
  } | null;
}

export const geometryStateKey = (itemId: string | undefined) =>
  ['bom-items', itemId, 'geometry'] as const;

export function useGeometryState(itemId: string | undefined) {
  return useQuery({
    queryKey: geometryStateKey(itemId),
    queryFn: () =>
      itemId
        ? apiClient.get<GeometryState>(`/drawing-readings/parts/${itemId}/geometry`)
        : Promise.reject(new Error('No part to ask about.')),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 30_000,
  });
}

export function geometryChip(
  geometry: GeometryState | null | undefined,
): { label: string; detail: string } | null {
  if (!geometry || geometry.state === 'none') return null;
  if (geometry.state === 'native') return { label: 'CAD model', detail: geometry.says };
  if (geometry.state === 'drawing_only')
    return { label: 'Drawing only', detail: geometry.says };
  return { label: 'Model from drawing', detail: geometry.says };
}

export function costGeometryText(
  geometry: GeometryState | null | undefined,
): { text: string; detail: string } | null {
  if (!geometry || geometry.state === 'none') return null;
  const text =
    geometry.state === 'native'
      ? 'Costed from the CAD model'
      : geometry.state === 'drawing_only'
        ? 'Costed from the drawing (no 3D model)'
        : 'Costed from a model built from the drawing';
  return { text, detail: geometry.says };
}

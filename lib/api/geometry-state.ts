import { useQuery } from '@tanstack/react-query';

import { apiClient } from './client';
import { useAuthEnabledWith } from './hooks/useAuthEnabled';

/**
 * Where a part's geometry comes from (backend modules/drawing-readings/geometry-state.ts). It is not stored: it follows from the part's
 * own files, so it is always what they say.
 *   native        the customer's own CAD model (or board files);
 *   drawing_only  no 3D model: the part is read and costed from its drawing;
 *   none          neither a model nor a drawing.
 * No solid is built from a drawing or a picture, and no part is ever "estimated".
 *
 * `reconstructed` is a state the server no longer gives. A cost applied while solids were built from drawings carries it with what
 * it was made from, and still says so (costGeometryText).
 */
export interface GeometryState {
  state: 'native' | 'drawing_only' | 'none' | 'reconstructed';
  /** One sentence, as the server words it. */
  says: string;
  /**
   * Whether the part's 3D model is of the part its drawing draws, by size (the server's rule: a model with its pins and inserts
   * fitted is still the drawing's part; another part's is not), each overall size smallest first. Null or absent: nothing to compare
   * (no model, no drawing, or a size not known yet), or a cost's saved state.
   */
  modelAgainstDrawing?: { agrees: boolean; drawingMm: number[]; modelMm: number[]; says: string } | null;
}

/** Under ['bom-items']: a new file refreshes it with the part. */
export const geometryStateKey = (itemId: string | undefined) => ['bom-items', itemId, 'geometry'] as const;

export function useGeometryState(itemId: string | undefined) {
  return useQuery({
    queryKey: geometryStateKey(itemId),
    queryFn: () => (itemId ? apiClient.get<GeometryState>(`/drawing-readings/parts/${itemId}/geometry`) : Promise.reject(new Error('No part to ask about.'))),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 30_000,
  });
}

/** The few words a part's page shows for its geometry, and the sentence behind them. Null: nothing to show. */
export function geometryChip(geometry: GeometryState | null | undefined): { label: string; detail: string } | null {
  if (!geometry || geometry.state === 'none') return null;
  if (geometry.state === 'native') return { label: 'CAD model', detail: geometry.says };
  if (geometry.state === 'drawing_only') return { label: 'Drawing only', detail: geometry.says };
  return { label: 'Model from drawing', detail: geometry.says };
}

/**
 * What a saved cost says of the geometry it was made from (the state kept with the applied scenario, not the part's state now), and
 * the sentence behind it. Null for a cost applied before the state was recorded, or for a part with neither a model nor a drawing.
 */
export function costGeometryText(geometry: GeometryState | null | undefined): { text: string; detail: string } | null {
  if (!geometry || geometry.state === 'none') return null;
  const text = geometry.state === 'native' ? 'Costed from the CAD model'
    : geometry.state === 'drawing_only' ? 'Costed from the drawing (no 3D model)'
      : 'Costed from a model built from the drawing';
  return { text, detail: geometry.says };
}

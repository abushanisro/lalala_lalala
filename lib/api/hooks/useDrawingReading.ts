import { useQuery } from '@tanstack/react-query';

import type { DrawingHole, DrawingTolerance } from '@/lib/api/drawing-readings';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

/**
 * What the AI reading of a part's drawing states (GET /bom-items/:id/drawing-reading, backend feature-tolerance.service.ts): kept with
 * the part when the New page made it ('part'), or with a pack's drawing paired with it ('drawing'). `unsure` is every value the reader
 * could not read clearly or had to interpret. A reading kept before holes were kept states none.
 */
export interface DrawingReadingView {
  source: 'part' | 'drawing';
  tolerances: DrawingTolerance[];
  generalTolerance: string | null;
  holes: DrawingHole[];
  unsure: string[];
  notes: string[];
  material: string | null;
  finish: string | null;
  readAt: string | null;
}

/** The part's drawing reading; null when the part has no read drawing. The key sits under 'bom-items', so a refreshed part refreshes it. */
export function useDrawingReading(itemId: string | undefined) {
  return useQuery({
    queryKey: ['bom-items', itemId, 'drawing-reading'] as const,
    queryFn: async () => (await apiClient.get<{ reading: DrawingReadingView | null }>(`/bom-items/${itemId ?? ''}/drawing-reading`)).reading,
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 5 * 60 * 1000, // written only when a part is made from the New page or a pack's drawing is read
  });
}

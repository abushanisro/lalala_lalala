import { useQuery } from '@tanstack/react-query';

import type { DrawingHole, DrawingTolerance } from '@/lib/api/drawing-readings';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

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

export function useDrawingReading(itemId: string | undefined) {
  return useQuery({
    queryKey: ['bom-items', itemId, 'drawing-reading'] as const,
    queryFn: async () =>
      (
        await apiClient.get<{ reading: DrawingReadingView | null }>(
          `/bom-items/${itemId ?? ''}/drawing-reading`,
        )
      ).reading,
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 5 * 60 * 1000,
  });
}

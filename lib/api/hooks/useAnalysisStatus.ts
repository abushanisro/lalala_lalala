import { useQuery } from '@tanstack/react-query';

import { analysisPhase, type AnalysisStatus } from '@/lib/analysis/analysis-status';

import { apiClient } from '../client';

const POLL_MS = 1500;

export const analysisStatusKey = (bomItemId: string | undefined) => ['bom-items', bomItemId, 'analysis-status'] as const;

/**
 * Whether the part's required analyses are finished and current, whether a run is in progress, and why the last one failed. Read fresh each
 * time the part is opened (an analysis is started from it), and polled only while something runs, so the page follows a run to its end.
 */
export function useAnalysisStatus(bomItemId: string | undefined) {
  return useQuery({
    queryKey: analysisStatusKey(bomItemId),
    queryFn: () => {
      if (!bomItemId) throw new Error('The analysis status needs a BOM item id');
      return apiClient.get<AnalysisStatus>(`/bom-items/${bomItemId}/analysis-status`);
    },
    enabled: !!bomItemId,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: (q) => (analysisPhase(q.state.data) === 'running' ? POLL_MS : false),
    refetchOnWindowFocus: false,
  });
}

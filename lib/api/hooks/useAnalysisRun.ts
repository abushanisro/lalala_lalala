import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { AnalysisRunResult } from '@/lib/analysis/analysis-status';

import { apiClient } from '../client';
import { analysisStatusKey } from './useAnalysisStatus';

/**
 * Starts making the part's analysis current: the backend runs what its analysis status says is missing (CAD features, the drawing, the casting
 * analysis) and nothing else, and answers at once (wait=false). The run goes on at the server; the status says it is running, then how it ended.
 * Called by useAutoAnalysis only: nothing else starts an analysis from a page.
 */
export function useAnalysisRun(bomItemId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (): Promise<AnalysisRunResult> => {
      if (!bomItemId) throw new Error('The analysis run needs a BOM item id');
      // retry: false - a second start joins the run the first one began, so repeating a failed request gains nothing.
      return apiClient.post<AnalysisRunResult>(`/bom-items/${bomItemId}/analysis-runs?wait=false`, {}, { retry: false });
    },
    onSuccess: (result) => { queryClient.setQueryData(analysisStatusKey(bomItemId), result.status); },
  });
}

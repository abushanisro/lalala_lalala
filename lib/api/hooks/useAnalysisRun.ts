import { useMutation, useQueryClient } from '@tanstack/react-query';
import posthog from 'posthog-js';

import type { AnalysisRunResult } from '@/lib/analysis/analysis-status';

import { apiClient } from '../client';
import { analysisStatusKey } from './useAnalysisStatus';

export function useAnalysisRun(bomItemId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (): Promise<AnalysisRunResult> => {
      if (!bomItemId) throw new Error('The analysis run needs a BOM item id');
      return apiClient.post<AnalysisRunResult>(
        `/bom-items/${bomItemId}/analysis-runs?wait=false`,
        {},
        { retry: false },
      );
    },
    onSuccess: (result) => {
      posthog.capture('analysis_run_started');
      queryClient.setQueryData(analysisStatusKey(bomItemId), result.status);
    },
  });
}

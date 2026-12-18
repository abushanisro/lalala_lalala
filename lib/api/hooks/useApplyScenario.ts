import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { ApplyScenarioRequest } from '@/lib/scenario/build-apply-request';

import { apiClient } from '../client';
import { analysisStatusKey } from './useAnalysisStatus';
import type { GeometryState } from '@/lib/api/geometry-state';

export interface AppliedScenarioState {
  revision: number;
  status: 'applying' | 'applied' | 'failed';
  startedAt?: string;
  appliedAt?: string;
  failedAt?: string;
  error?: string;
  geometry?: GeometryState;
}

export interface ScenarioApplicationResult {
  scenario: AppliedScenarioState;
  analysis: { ran: string[] };
  material: {
    grade: string;
    action: 'kept' | 'replaced';
    recordId: string | null;
  } | null;
  tooling: { action: 'kept' | 'replaced' | 'none'; items: string[] };
  route: {
    mode: string;
    routeId: string | null;
    routeLabel: string;
    created: number;
    operations: string[];
  };
  machineOverrides: { saved: number; failed: { processKey: string; message: string }[] };
  quote: {
    location: string;
    source: 'organization' | 'default';
    partCost: number;
    additions: number;
    total: number;
  } | null;
  warnings: string[];
}

export function appliedCostQueryKeys(
  bomItemId: string | undefined,
): readonly (readonly unknown[])[] {
  return [
    ['bom-items', 'detail', bomItemId],
    ['bom-items', bomItemId],
    ['process-costs'],
    ['raw-material-costs'],
    ['tooling-costs'],
    ['bom-item-cost'],
    ['quote-rates'],
    analysisStatusKey(bomItemId),
  ];
}

export function useApplyScenario(bomItemId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: ApplyScenarioRequest): Promise<ScenarioApplicationResult> => {
      if (!bomItemId) throw new Error('Apply needs a BOM item id');
      return apiClient.post<ScenarioApplicationResult>(
        `/bom-items/${bomItemId}/scenario-applications`,
        request,
        { timeout: 240_000, retry: false },
      );
    },
    onSettled: () => {
      for (const key of appliedCostQueryKeys(bomItemId))
        void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

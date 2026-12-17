import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { ApplyScenarioRequest } from '@/lib/scenario/build-apply-request';

import { apiClient } from '../client';
import { analysisStatusKey } from './useAnalysisStatus';
import type { GeometryState } from '@/lib/api/geometry-state';

/** The state the backend stores on the item and returns from an apply (backend AppliedScenarioState). */
export interface AppliedScenarioState {
  revision: number;
  status: 'applying' | 'applied' | 'failed';
  startedAt?: string;
  appliedAt?: string;
  failedAt?: string;
  error?: string;
  /** Where the part's geometry came from when this cost was made; absent on a cost applied before this was recorded. */
  geometry?: GeometryState;
}

/** What one apply did (backend ScenarioApplicationResult). */
export interface ScenarioApplicationResult {
  scenario: AppliedScenarioState;
  analysis: { ran: string[] };
  material: { grade: string; action: 'kept' | 'replaced'; recordId: string | null } | null;
  tooling: { action: 'kept' | 'replaced' | 'none'; items: string[] };
  route: { mode: string; routeId: string | null; routeLabel: string; created: number; operations: string[] };
  machineOverrides: { saved: number; failed: { processKey: string; message: string }[] };
  /**
   * The part's ex-works quote after this apply, in USD as the cost is stored: the applied cost plus what the scenario's factory adds to it at its
   * quote rates. Null when that factory has no quote rates on file.
   */
  quote: { location: string; source: 'organization' | 'default'; partCost: number; additions: number; total: number } | null;
  warnings: string[];
}

/** What an apply writes, read again after one: the item, its cost records and quote, and its analysis status (it records what it costed from). */
export function appliedCostQueryKeys(bomItemId: string | undefined): readonly (readonly unknown[])[] {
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

/**
 * Apply Scenario as one request: the backend makes the analysis current, writes the scenario, the material cost record and the route, and stores the
 * outcome on the item. The page no longer runs that sequence step by step. A refusal arrives as an ApiError with a code the caller can act on:
 * analysis_not_ready, scenario_revision_conflict (another apply moved the scenario since the page read it) or scenario_apply_in_progress.
 */
export function useApplyScenario(bomItemId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: ApplyScenarioRequest): Promise<ScenarioApplicationResult> => {
      if (!bomItemId) throw new Error('Apply needs a BOM item id');
      // retry: false - an apply writes; repeating it after a timeout is the caller's choice (it is idempotent, and the revision check refuses a stale one).
      return apiClient.post<ScenarioApplicationResult>(`/bom-items/${bomItemId}/scenario-applications`, request, { timeout: 240_000, retry: false });
    },
    // Success or refusal, the server may have moved on (the analysis ran, earlier writes stay on a failure): read it again.
    onSettled: () => {
      for (const key of appliedCostQueryKeys(bomItemId)) void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

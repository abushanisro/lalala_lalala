import { apiClient } from './client';

export interface CostTotals {
  total: number | null;
  material: number | null;
  process: number | null;
  setup: number | null;
  tooling: number | null;
  quote?: number | null;
}

export interface CostChangeResult {
  checkpointId: string;
  bomItemId: string;
  revision: number;
  before: CostTotals;
  after: CostTotals;
  display?: {
    before: { symbol: string; fromUsd: number };
    after: { symbol: string; fromUsd: number };
  };
  rows?: {
    id: string;
    name: string;
    kind: string;
    before: number | null;
    after: number | null;
  }[];
  warnings: string[];
}

export interface CostChangeRequest {
  bomItemId: string;
  reason: string;
  scenario?: { annualVolume?: number; batchSize?: number | null };
  calculatorInputs?: { calculator: string; field: string; value: number | null }[];
  operations?: { operation: string; excluded: boolean }[];
  tolerances?: { featureKey: string; category: string; value: number | null }[];
  recalculate?: boolean;
}

export const costStudioApi = {
  change: (request: CostChangeRequest) =>
    apiClient.post<CostChangeResult>('/cost-studio-changes', request, {
      timeout: 240_000,
      retry: false,
    }),
};

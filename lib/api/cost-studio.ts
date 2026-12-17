import { apiClient } from "./client";

/** The cost totals a change reports, in USD as the cost is stored (backend cost-studio/cost-change.ts CostTotals). */
export interface CostTotals { total: number | null; material: number | null; process: number | null; setup: number | null; tooling: number | null; /** The ex-works quote on that total; null when the part's factory has no quote rates on file. */ quote?: number | null }

/** What a cost change did (backend CostChangeResult): its undo checkpoint, the applied revision and the cost before and after. */
export interface CostChangeResult {
  checkpointId: string;
  bomItemId: string;
  revision: number;
  before: CostTotals;
  after: CostTotals;
  /** How the part's scenario shows its cost, before and after: the currency's symbol and what a dollar is in it. */
  display?: { before: { symbol: string; fromUsd: number }; after: { symbol: string; fromUsd: number } };
  /** The cost objects whose cost per part changed (an operation added, removed or re-timed), in USD; null where there was none. */
  rows?: { id: string; name: string; kind: string; before: number | null; after: number | null }[];
  warnings: string[];
}

export interface CostChangeRequest {
  bomItemId: string;
  reason: string;
  scenario?: { annualVolume?: number; batchSize?: number | null };
  calculatorInputs?: { calculator: string; field: string; value: number | null }[];
  /** Operations to remove from the part's cost (excluded: true) or to put back, by the name each has in the cost. */
  operations?: { operation: string; excluded: boolean }[];
  /** What is required of the part's features, as the Tolerance Editor enters it; null returns one to Auto. */
  tolerances?: { featureKey: string; category: string; value: number | null }[];
  /** Cost the part again with its inputs as they are, on the route applied. */
  recalculate?: boolean;
}

/**
 * POST /cost-studio-changes: writes inputs of a part's cost and runs one Apply, so the cost engines compute the cost again. Not retried: it writes,
 * and an Apply can take minutes.
 */
export const costStudioApi = {
  change: (request: CostChangeRequest) => apiClient.post<CostChangeResult>("/cost-studio-changes", request, { timeout: 240_000, retry: false }),
};

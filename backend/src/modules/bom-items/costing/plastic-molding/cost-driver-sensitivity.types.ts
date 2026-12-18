export interface EngineResultLike {
  materialCost?: number;
  processLines?: Array<{ operation?: string; process?: string; totalCost?: number }>;
  tooling?: { moldCostPerPartUsd?: number } | null;
}

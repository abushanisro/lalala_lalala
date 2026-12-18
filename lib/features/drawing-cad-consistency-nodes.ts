import type { FactMismatch } from '@/lib/api/hooks/useBOMItems';

export interface DrawingCadConsistencyNode {
  id: string;
  fact: string;
  label: string;
  drawingValue: string;
  cadValue: string;
  status: FactMismatch['status'];
  severity: FactMismatch['severity'];
  message: string;
  v2FeatureIds?: string[];
}

export function drawingCadConsistencyNodes(
  mismatches: readonly FactMismatch[],
): DrawingCadConsistencyNode[] {
  return mismatches.map((m, i) => ({
    id: `dcc_${m.fact}_${i}`,
    fact: m.fact,
    label: m.label,
    drawingValue: m.drawingValue,
    cadValue: m.cadValue,
    status: m.status,
    severity: m.severity,
    message: m.message,
    ...(m.v2FeatureIds?.length ? { v2FeatureIds: m.v2FeatureIds } : {}),
  }));
}

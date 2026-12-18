export interface DraftSummary {
  undercutFaceCount?: unknown;
  partingComplexity?: unknown;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function undercutCountFromDraftSummary(
  summary: DraftSummary | null | undefined,
): number | null {
  if (!summary || !finite(summary.partingComplexity)) return null;
  return finite(summary.undercutFaceCount) && summary.undercutFaceCount > 0
    ? summary.undercutFaceCount
    : 0;
}

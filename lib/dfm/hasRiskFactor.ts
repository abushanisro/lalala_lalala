import type { DFMScoresResponse } from '@/lib/types/manufacturing';

export function hasDfmRiskFactor(
  dfmScores: DFMScoresResponse | undefined,
  featureType: string,
  code: string,
): boolean {
  return (dfmScores?.features ?? []).some(
    (f) => f.featureType === featureType && f.occurrences.some(
      (occ) => occ.riskFactors.some((rf) => rf.code === code),
    ),
  );
}

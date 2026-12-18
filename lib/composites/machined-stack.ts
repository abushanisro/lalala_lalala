import type { FeatureGraphSummary } from '@/lib/types/manufacturing';

export function isMachinedFlatStack(
  summary: Pick<FeatureGraphSummary, 'compositeLaminate'> | null | undefined,
): boolean {
  const laminate = summary?.compositeLaminate;
  return laminate?.form === 'flat_stack' && Number(laminate.stack?.removedVolumeMm3) > 0;
}

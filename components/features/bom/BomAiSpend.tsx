'use client';

import { madeBeforeCount, spendDetail, spendWords } from '@/lib/ai/usage';
import { useProjectAiSpend } from '@/lib/api/hooks/useAiUsage';

export function BomAiSpend({
  projectId,
  bomId,
  bomCreatedAt,
}: {
  projectId: string;
  bomId: string;
  bomCreatedAt: string;
}) {
  const { data } = useProjectAiSpend(projectId);
  if (!data) return null;
  const bom = data.boms.find((b) => b.bomId === bomId) ?? null;
  const partly = madeBeforeCount(bomCreatedAt, data.countedSince);
  const since =
    partly && data.countedSince
      ? ` since ${new Date(data.countedSince).toLocaleDateString()}`
      : '';
  const title = [
    spendDetail('This BOM', bom),
    spendDetail('The whole project', data.project),
    "Each AI call is priced as it is made, at its model's published prices. Working out a cost uses no AI.",
    ...(partly && data.countedSince
      ? [
          `Counted from ${new Date(data.countedSince).toLocaleDateString()}: AI spent before then is not in these figures.`,
        ]
      : []),
  ].join('\n');
  return (
    <>
      <span aria-hidden="true">·</span>
      <span title={title} data-testid="bom-ai-spend">
        AI on this BOM{' '}
        <span className="font-medium text-foreground">
          {spendWords(bom)}
          {since}
        </span>
      </span>
      <span aria-hidden="true">·</span>
      <span title={title} data-testid="project-ai-spend">
        on the project{' '}
        <span className="font-medium text-foreground">{spendWords(data.project)}</span>
      </span>
    </>
  );
}

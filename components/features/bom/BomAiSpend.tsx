"use client";

import { madeBeforeCount, spendDetail, spendWords } from "@/lib/ai/usage";
import { useProjectAiSpend } from "@/lib/api/hooks/useAiUsage";

/**
 * What a BOM, and the project it is in, have cost in AI: the price and the tokens of every model call made for them (the New page's
 * chat that made the BOM, Copilot, the chat beside a part). Working out a cost is not AI, so a BOM costed without a chat shows none.
 *
 * It is a part of the BOM header's line of facts, so it draws the dot before each of its two figures itself, and nothing at all
 * until the figures are known (or when they cannot be read: the header is complete without them).
 */
export function BomAiSpend({ projectId, bomId, bomCreatedAt }: { projectId: string; bomId: string; bomCreatedAt: string }) {
  const { data } = useProjectAiSpend(projectId);
  if (!data) return null;
  const bom = data.boms.find(b => b.bomId === bomId) ?? null;
  // Calls were not kept one by one before the count began: a BOM older than that may have cost AI that is not in these figures.
  const partly = madeBeforeCount(bomCreatedAt, data.countedSince);
  const since = partly && data.countedSince ? ` since ${new Date(data.countedSince).toLocaleDateString()}` : "";
  const title = [
    spendDetail("This BOM", bom),
    spendDetail("The whole project", data.project),
    "Each AI call is priced as it is made, at its model's published prices. Working out a cost uses no AI.",
    ...(partly && data.countedSince ? [`Counted from ${new Date(data.countedSince).toLocaleDateString()}: AI spent before then is not in these figures.`] : []),
  ].join("\n");
  return (
    <>
      <span aria-hidden="true">·</span>
      <span title={title} data-testid="bom-ai-spend">AI on this BOM <span className="font-medium text-foreground">{spendWords(bom)}{since}</span></span>
      <span aria-hidden="true">·</span>
      <span title={title} data-testid="project-ai-spend">on the project <span className="font-medium text-foreground">{spendWords(data.project)}</span></span>
    </>
  );
}

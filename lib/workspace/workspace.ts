import type { Entry } from '@/lib/intake/conversation';
import { bomPath } from '@/lib/intake/run';

export interface WorkspacePart {
  itemId: string;
  projectId: string;
  bomId: string;
  file: string;
  costed: boolean;
  detail: string;
}

export function workspaceParts(thread: readonly Entry[]): WorkspacePart[] {
  const seen = new Set<string>();
  const parts: WorkspacePart[] = [];
  for (const entry of [...thread].reverse()) {
    if (entry.kind === 'model' && !seen.has(entry.itemId)) {
      seen.add(entry.itemId);
      parts.push({
        itemId: entry.itemId,
        projectId: entry.projectId,
        bomId: entry.bomId,
        file: entry.file,
        costed: false,
        detail: '',
      });
    }
    if (entry.kind !== 'result') continue;
    const { projectId, bomId } = entry.result;
    const made = entry.result.parts.flatMap((p) =>
      p.itemId
        ? [
            {
              itemId: p.itemId,
              projectId,
              bomId,
              file: p.file,
              costed: p.costed,
              detail: p.detail,
            },
          ]
        : [],
    );
    for (const part of [
      ...made.filter((p) => p.costed),
      ...made.filter((p) => !p.costed),
    ]) {
      if (seen.has(part.itemId)) continue;
      seen.add(part.itemId);
      parts.push(part);
    }
  }
  return parts;
}

export function shownPart(
  parts: readonly WorkspacePart[],
  chosen: string | null,
): WorkspacePart | null {
  return parts.find((p) => p.itemId === chosen) ?? parts[0] ?? null;
}

export const partPagePath = (
  part: Pick<WorkspacePart, 'projectId' | 'bomId' | 'itemId'>,
): string => `${bomPath(part)}/items/${part.itemId}/manufacturing-intelligence`;

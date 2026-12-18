import type { Entry } from '@/lib/intake/conversation';

interface Bom {
  projectId: string;
  bomId: string;
}

export function partsCardBom(
  entries: readonly Entry[],
  importing: Bom | null,
): Bom | null {
  if (importing) return { projectId: importing.projectId, bomId: importing.bomId };
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.kind !== 'result') continue;
    const { result } = entry;
    if (result.cadImported > 0 || result.parts.some((part) => part.itemId))
      return { projectId: result.projectId, bomId: result.bomId };
  }
  return null;
}

const PARTS_STEP = /(^|:)(cad|part):/;

export function partsCardStep(thread: readonly Entry[]): number {
  return thread.reduce(
    (found, entry) =>
      entry.kind === 'step' && PARTS_STEP.test(entry.key) ? entry.id : found,
    -1,
  );
}

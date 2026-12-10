import type { Entry } from "@/lib/intake/conversation";

/**
 * The parts card of the New page's chat: a box per part with its picture and cost, then every part with its quantity and cost
 * (components/features/intake/ImportedPartsCard.tsx). It stood only under a CAD file's import; a part costed from its 2D drawing got a
 * line of text and no cost in the chat (user ask 2026-12-08: "i want for 2d also"). It now stands under the parts of any build that made
 * one, from a CAD file or from a drawing.
 */

interface Bom { projectId: string; bomId: string }

/** The BOM the card shows: a build importing a CAD file now, else the latest build that put a part in a BOM. */
export function partsCardBom(entries: readonly Entry[], importing: Bom | null): Bom | null {
  if (importing) return { projectId: importing.projectId, bomId: importing.bomId };
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.kind !== "result") continue;
    const { result } = entry;
    if (result.cadImported > 0 || result.parts.some(part => part.itemId)) return { projectId: result.projectId, bomId: result.bomId };
  }
  return null;
}

/** A build's step of a CAD file's import or of one part made from a drawing: run.ts's `cad:<file>` and `part:<file>`, as build.ts keys them (`make:<run>:...`). */
const PARTS_STEP = /(^|:)(cad|part):/;

/** The step the card stands under: the last one of a CAD file's import or of a part made from a drawing. -1: none. */
export function partsCardStep(thread: readonly Entry[]): number {
  return thread.reduce((found, entry) => (entry.kind === "step" && PARTS_STEP.test(entry.key) ? entry.id : found), -1);
}

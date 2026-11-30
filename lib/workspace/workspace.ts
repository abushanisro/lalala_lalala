// The workspace of a chat on the New page: the parts the conversation made, shown beside it as it goes on. Pure: it is read from the
// conversation's own result entries, so opening a chat again opens its workspace again.
import type { Entry } from "@/lib/intake/conversation";
import { bomPath } from "@/lib/intake/run";

export interface WorkspacePart {
  itemId: string;
  projectId: string;
  bomId: string;
  /** The drawing or picture the part was made from. */
  file: string;
  costed: boolean;
  /** What became of it, in words ("Costed from your 3D model (cover.step), with cover.pdf kept as its drawing."). */
  detail: string;
}

/**
 * The parts the conversation made, each once: the newest build's first, and within a build the costed ones first. Empty when it has
 * made none (nothing built yet, or CAD files only: their parts appear in the BOM as the import finishes).
 */
export function workspaceParts(thread: readonly Entry[]): WorkspacePart[] {
  const seen = new Set<string>();
  const parts: WorkspacePart[] = [];
  for (const entry of [...thread].reverse()) {
    // Kept from an earlier version only: a part that was created first so a 3D model could be generated from its picture. It still
    // stands beside its chat; where it was costed since, its result (later in the conversation, so met first here) is what is told.
    if (entry.kind === "model" && !seen.has(entry.itemId)) {
      seen.add(entry.itemId);
      parts.push({ itemId: entry.itemId, projectId: entry.projectId, bomId: entry.bomId, file: entry.file, costed: false, detail: "" });
    }
    if (entry.kind !== "result") continue;
    const { projectId, bomId } = entry.result;
    const made = entry.result.parts.flatMap(p => (p.itemId ? [{ itemId: p.itemId, projectId, bomId, file: p.file, costed: p.costed, detail: p.detail }] : []));
    for (const part of [...made.filter(p => p.costed), ...made.filter(p => !p.costed)]) {
      if (seen.has(part.itemId)) continue;
      seen.add(part.itemId);
      parts.push(part);
    }
  }
  return parts;
}

/** The part to show: the chosen one while the conversation still has it, else the first. Null when there is none. */
export function shownPart(parts: readonly WorkspacePart[], chosen: string | null): WorkspacePart | null {
  return parts.find(p => p.itemId === chosen) ?? parts[0] ?? null;
}

/** The part's full Manufacturing Intelligence page. */
export const partPagePath = (part: Pick<WorkspacePart, "projectId" | "bomId" | "itemId">): string => `${bomPath(part)}/items/${part.itemId}/manufacturing-intelligence`;

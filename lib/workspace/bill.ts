// The bill of material beside a chat on the New page: the parts the conversation made in one BOM, as the rows the preview lists
// under the 3D model and above the cost. Pure: the rows are read from the conversation's parts and from the BOM's own records.
import type { WorkspacePart } from "./workspace";

/** What a row reads of a part's record. */
export interface BillItem { id: string; name: string; partNumber?: string; quantity?: number; material?: string; materialGrade?: string; thumbnailUrl?: string }

export interface BillRow {
  itemId: string;
  /** The part's name; the file it was made from until its record is read. */
  name: string;
  /** Its part number, how many go into one assembly, and its material, as far as each is on record. */
  about: string;
  costed: boolean;
  /** A small picture of the part, when its record has one. */
  picture: string | null;
}

export interface Bill {
  rows: BillRow[];
  /** How many more items the BOM holds that this conversation did not make (parts imported from CAD files, or added on the BOM's page). */
  more: number;
}

/**
 * The bill of the BOM the shown part is in: this conversation's parts of that BOM, in the conversation's order, and how many more
 * items the BOM holds. `items` is the BOM's records, absent while they are read: the rows then name the files.
 */
/** The first of the given that states something. */
const stated = (...given: (string | undefined)[]): string => given.map(one => one?.trim() ?? "").find(one => one !== "") ?? "";

export function billOf(parts: readonly WorkspacePart[], bomId: string, items: readonly BillItem[] | undefined): Bill {
  const mine = parts.filter(part => part.bomId === bomId);
  const byId = new Map((items ?? []).map(item => [item.id, item]));
  const rows = mine.map((part): BillRow => {
    const item = byId.get(part.itemId);
    const about = [stated(item?.partNumber), item?.quantity !== undefined && item.quantity > 0 ? `Qty ${item.quantity.toLocaleString("en-US")}` : "", stated(item?.materialGrade, item?.material)]
      .filter(Boolean).join(" · ");
    return { itemId: part.itemId, name: stated(item?.name, part.file), about, costed: part.costed, picture: item?.thumbnailUrl ?? null };
  });
  const made = new Set(mine.map(part => part.itemId));
  return { rows, more: (items ?? []).filter(item => !made.has(item.id)).length };
}

import type { WorkspacePart } from './workspace';

export interface BillItem {
  id: string;
  name: string;
  partNumber?: string;
  quantity?: number;
  material?: string;
  materialGrade?: string;
  thumbnailUrl?: string;
}

export interface BillRow {
  itemId: string;
  name: string;
  about: string;
  costed: boolean;
  picture: string | null;
}

export interface Bill {
  rows: BillRow[];
  more: number;
}

const stated = (...given: (string | undefined)[]): string =>
  given.map((one) => one?.trim() ?? '').find((one) => one !== '') ?? '';

export function billOf(
  parts: readonly WorkspacePart[],
  bomId: string,
  items: readonly BillItem[] | undefined,
): Bill {
  const mine = parts.filter((part) => part.bomId === bomId);
  const byId = new Map((items ?? []).map((item) => [item.id, item]));
  const rows = mine.map((part): BillRow => {
    const item = byId.get(part.itemId);
    const about = [
      stated(item?.partNumber),
      item?.quantity !== undefined && item.quantity > 0
        ? `Qty ${item.quantity.toLocaleString('en-US')}`
        : '',
      stated(item?.materialGrade, item?.material),
    ]
      .filter(Boolean)
      .join(' · ');
    return {
      itemId: part.itemId,
      name: stated(item?.name, part.file),
      about,
      costed: part.costed,
      picture: item?.thumbnailUrl ?? null,
    };
  });
  const made = new Set(mine.map((part) => part.itemId));
  return { rows, more: (items ?? []).filter((item) => !made.has(item.id)).length };
}

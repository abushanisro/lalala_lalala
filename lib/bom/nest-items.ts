// The items of a BOM as a tree: each item with the items under it. The API returns them flat, each naming its parent. Pure.

export interface FlatItem { id: string; parentItemId?: string | null | undefined; sortOrder?: number | undefined }

export type Nested<T> = T & { children: Nested<T>[] };

/**
 * The items nested under their parents, in their own order (sortOrder, then as given). An item whose parent is not among them (it
 * was removed, or the list is a part of a BOM) stands at the top, so nothing is ever left out.
 */
export function nestItems<T extends FlatItem>(items: readonly T[]): Nested<T>[] {
  const byId = new Map<string, Nested<T>>(items.map(item => [item.id, { ...item, children: [] }]));
  const roots: Nested<T>[] = [];
  for (const item of items) {
    const node = byId.get(item.id);
    if (!node) continue;
    const parent = item.parentItemId ? byId.get(item.parentItemId) : undefined;
    // an item cannot sit under itself: such a row is shown at the top instead of vanishing
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  const inOrder = (nodes: Nested<T>[]): void => {
    nodes.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    nodes.forEach(node => { inOrder(node.children); });
  };
  inOrder(roots);
  return roots;
}

export interface FlatItem {
  id: string;
  parentItemId?: string | null | undefined;
  sortOrder?: number | undefined;
}

export type Nested<T> = T & { children: Nested<T>[] };

export function nestItems<T extends FlatItem>(items: readonly T[]): Nested<T>[] {
  const byId = new Map<string, Nested<T>>(
    items.map((item) => [item.id, { ...item, children: [] }]),
  );
  const roots: Nested<T>[] = [];
  for (const item of items) {
    const node = byId.get(item.id);
    if (!node) continue;
    const parent = item.parentItemId ? byId.get(item.parentItemId) : undefined;
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  const inOrder = (nodes: Nested<T>[]): void => {
    nodes.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    nodes.forEach((node) => {
      inOrder(node.children);
    });
  };
  inOrder(roots);
  return roots;
}

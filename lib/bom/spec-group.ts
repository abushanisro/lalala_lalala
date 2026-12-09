// An assembly's specifications (documents a CAD assembly lists with no 3D body: an anodizing spec, a cleaning procedure) belong to the
// assembly, not beside its parts (user decision 2026-12-09): the BOM list shows them inside the assembly as one folded line,
// "Specifications · N", after its parts. Pure: the table renders the tree this returns.

/** The item type of the folded line that holds an assembly's specifications. Never stored: it exists only in the list's tree. */
export const SPEC_GROUP = 'specification_group';

/** The folded line's id: one per parent, so its open or closed state is kept like any row's. */
export const specGroupId = (parentId: string): string => `specs:${parentId}`;

export const isSpecGroupId = (id: string): boolean => id.startsWith('specs:');

interface TreeLike<T> { id: string; itemType: string; children: T[] }

/**
 * The tree with every parent's specification children moved into one folded line after its other children. A specification with no
 * parent (a file that was nothing but a specification) stays where it is. `group` makes the folded line from its parent and its specs.
 */
export function foldSpecifications<T extends TreeLike<T>>(nodes: readonly T[], group: (parent: T, specs: T[]) => T): T[] {
  return nodes.map((node) => {
    const children = foldSpecifications(node.children, group);
    const specs = children.filter((c) => c.itemType === 'specification');
    if (specs.length === 0) return { ...node, children };
    return { ...node, children: [...children.filter((c) => c.itemType !== 'specification'), group(node, specs)] };
  });
}

/**
 * The tree drawn as cards: an assembly's specifications are not cards of their own but a count on the assembly's card (`specCount`).
 * A specification with no parent stays a card.
 */
export function withSpecificationsCounted<T extends { itemType: string; children?: T[] | undefined }>(nodes: readonly T[]): (T & { specCount?: number })[] {
  return nodes.map((node) => {
    if (!node.children?.length) return node;
    const specCount = node.children.filter((c) => c.itemType === 'specification').length;
    const children = withSpecificationsCounted(node.children.filter((c) => c.itemType !== 'specification'));
    return specCount > 0 ? { ...node, children, specCount } : { ...node, children };
  });
}

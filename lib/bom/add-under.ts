// What a person can add under a BOM item, decided once for the list's row menu, the tree's card menu and the item dialog. Pure.
// The rules are the BOM's own (lib/bom/drop-intent.ts): a sub-assembly goes into an assembly, a child part or a specification into
// an assembly or a sub-assembly, and nothing goes under a child part or a specification.
import { BOMItemType } from '@/lib/types/bom.types';

/** The item types that can be added under an item of `parentType`, in the order the menu lists them. Empty: nothing goes under it. */
export function addableUnder(parentType: string): BOMItemType[] {
  switch (parentType) {
    case 'assembly': return [BOMItemType.SUB_ASSEMBLY, BOMItemType.CHILD_PART, BOMItemType.SPECIFICATION];
    case 'sub_assembly': return [BOMItemType.CHILD_PART, BOMItemType.SPECIFICATION];
    default: return [];
  }
}

/** The menu's words for adding one item of a type. */
export const ADD_LABEL: Readonly<Record<BOMItemType, string>> = {
  [BOMItemType.ASSEMBLY]: 'Add assembly',
  [BOMItemType.SUB_ASSEMBLY]: 'Add sub-assembly',
  [BOMItemType.CHILD_PART]: 'Add child part',
  [BOMItemType.SPECIFICATION]: 'Add specification',
};

/** A specification is a document listed in an assembly, not a part: it has no part number to require and no volume to make. */
export const isSpecification = (itemType: string | null | undefined): boolean => itemType === BOMItemType.SPECIFICATION;

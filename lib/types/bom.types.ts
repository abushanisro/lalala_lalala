/**
 * Shared BOM types and enums
 * Single source of truth for BOM-related type definitions
 */

export enum BOMItemType {
  ASSEMBLY = 'assembly',
  SUB_ASSEMBLY = 'sub_assembly',
  CHILD_PART = 'child_part',
  /** A line listed in an assembly with no 3D body (an anodizing spec, a coating requirement): not a part, never modelled or costed. */
  SPECIFICATION = 'specification',
}

export const ITEM_TYPE_LABELS: Record<BOMItemType, string> = {
  [BOMItemType.ASSEMBLY]: 'L0 — Assembly',
  [BOMItemType.SUB_ASSEMBLY]: 'L1 — Sub-Assembly',
  [BOMItemType.CHILD_PART]: 'L2 — Component / Child Part',
  [BOMItemType.SPECIFICATION]: 'Specification',
};

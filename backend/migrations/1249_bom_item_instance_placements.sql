-- ============================================================================
-- Migration 1249: a part keeps where each of its instances sits in its parent
-- ============================================================================
-- Before: a STEP assembly that uses one part many times (eight inserts, sixteen screws) became ONE BOM line with a quantity. The
-- position of each instance, which the STEP file holds, was dropped, so the 3D view could draw the part once, at the origin.
--
-- Now the CAD engine returns the placement of every instance (POST /analyze/assembly, nodes[].placements) and the upload keeps it:
--
--   instance_placements   jsonb array, one entry per instance, in the PARENT item's frame: 12 numbers, the rotation row by row
--                         (r11 r12 r13 r21 r22 r23 r31 r32 r33) then the translation (tx ty tz) in mm. Null: not known (an item
--                         uploaded before this migration, or one whose file holds no placement).
--
-- The column is the part's own: the row-level rules of bom_items already cover it. Nothing reads it for a cost; the assembly view draws
-- one copy of the part per entry. Idempotent.
-- ============================================================================

ALTER TABLE public.bom_items
  ADD COLUMN IF NOT EXISTS instance_placements jsonb;

COMMENT ON COLUMN public.bom_items.instance_placements IS 'Where each instance of this part sits in its parent item''s frame (cad-engine assembly report, nodes[].placements): an array of 12 numbers per instance, the rotation row by row then the translation in mm. Null: not known.';

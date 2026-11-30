-- ============================================================================
-- Migration 1173: drop the table of a part's "look" (a 3D mesh generated from its picture)
-- ============================================================================
-- No 3D model is made from a picture or a 2D drawing any more (user decision 2026-11-30): a part is shown and costed from its own
-- CAD file (STEP, Parasolid) only. The image-to-3D generator, its module (modules/look-models) and its worker (look-engine/) are
-- removed, so nothing reads or writes bom_item_look_models (migration 1169).
--
-- The rows are deleted with the table, permanently. They hold no part and no cost: one row per mesh that was asked for (who asked,
-- which generator, the path of the stored mesh). A look was never measured and never costed, so no part's cost changes. Nothing
-- else references the table (no foreign key from another table, no function, no view); its indexes and policies go with it.
--
-- The meshes themselves are files in the object store, under each part's own folder (.../bom-items/<part id>/look/*.glb), which a
-- migration cannot reach. No page links to them any more; they are small and can be removed from the store at any time.
--
-- Idempotent: DROP ... IF EXISTS. Verify:
--   SELECT to_regclass('public.bom_item_look_models');   -- NULL
-- ============================================================================

DROP TABLE IF EXISTS public.bom_item_look_models;

NOTIFY pgrst, 'reload schema';

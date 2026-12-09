-- ════════════════════════════════════════════════════════════════════════════════
-- Migration 1242: a BOM line can be a specification
--
-- CAD systems list specification and requirement items in an assembly's product tree as a
-- name only: NX writes an anodizing spec, a coating requirement or a "requirements for
-- components" document as a product whose shape representation holds a placement and
-- nothing else. The STEP import made each of them a child part with an empty STEP file of
-- its own: a line with no shape that the app then tried to show, analyse and cost.
--
-- Such a line is now item_type 'specification' (user decision 2026-12-09): it stays in the
-- bill of materials under the assembly that lists it, with no 3D model, no analysis and no
-- cost, and is not counted as a part. The CAD engine reports it as kind 'specification'
-- (cad-engine/shared/assembly.py) and the import plans it as one (plan-items.ts).
--
-- Lines imported before this are found by their stored file, which only the backend can read:
-- the model preview runner downloads every stored model, and a STEP holding no solid, shell or
-- face (step-shape.ts) is not sent to the CAD engine. The runner calls
-- mark_shapeless_bom_lines for that file: the lines showing it under an assembly become
-- specification lines, and lose the empty file as their 3D model. So that lines imported
-- before this are looked at again, STEP previews that already failed are queued once more
-- (a file the engine could not read is tried once again; one with no shape never reaches it).
--
-- Running it again changes nothing it has not changed already, save queuing again previews that
-- failed since.
-- ════════════════════════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE public.bom_items DROP CONSTRAINT IF EXISTS bom_items_item_type_check;
ALTER TABLE public.bom_items ADD CONSTRAINT bom_items_item_type_check
  CHECK (item_type IN ('assembly', 'sub_assembly', 'child_part', 'specification'));

COMMENT ON COLUMN public.bom_items.item_type IS
  'assembly (the BOM''s top line), sub_assembly, child_part, or specification: a line listed in an assembly with no 3D body (a specification or requirement document), with no model, analysis or cost (migration 1242).';

-- The lines that show a file with no shape (p_source_path, as model_previews names it) under an assembly become specification
-- lines with no 3D model. A line with no parent (a part on its own, a BOM's top line) is left as it is: the person uploaded
-- that file as a part, and is told the file holds no shape. Returns how many lines changed.
CREATE OR REPLACE FUNCTION public.mark_shapeless_bom_lines(p_source_path text)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH changed AS (
    UPDATE bom_items
       SET item_type = 'specification', file_3d_path = NULL, thumbnail_url = NULL, updated_at = now()
     WHERE file_3d_path = p_source_path AND item_type = 'child_part' AND parent_item_id IS NOT NULL
    RETURNING 1
  )
  SELECT count(*)::integer FROM changed;
$$;
REVOKE ALL ON FUNCTION public.mark_shapeless_bom_lines(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_shapeless_bom_lines(text) TO service_role;

-- STEP files that already failed to preview are looked at again by the runner (see above).
UPDATE public.model_previews
   SET status = 'queued', attempts = 0, run_after = now(), started_at = NULL, finished_at = NULL, error_code = NULL, error_detail = NULL
 WHERE status = 'failed' AND kind = 'cad' AND error_code IN ('engine_rejected', 'no_geometry')
   AND (source_path ILIKE '%.step' OR source_path ILIKE '%.stp');

COMMIT;

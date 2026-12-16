-- ============================================================================
-- Migration 1251: reorder_bom_items(), the function a BOM's drag and drop saves its order with
-- ============================================================================
-- PATCH /bom-items/reorder called a database function, batch_update_sort_order(case_statements, item_ids), that no migration ever
-- created: every reorder failed in the database, the failure was swallowed, and the answer was 200 "updated: 0". The page said
-- "Reordered" and the order was gone on the next load. That function also took SQL text built from the request ("WHEN id = '...'
-- THEN ..."), which is how an injection is made; it is not created here.
--
-- reorder_bom_items(p_items) takes the list as data: [{"id": uuid, "sort_order": integer}, ...].
--   - It runs as the caller (SECURITY INVOKER): row level security decides which items they may write.
--   - Every item gets its place, or none does: an item that is not there, or not the caller's to write, raises P0002 and the
--     statement is rolled back.
--   - A list that is not an array, is empty, names an item twice or holds a place that is not a whole number from 0 raises 22023.
-- It returns how many items were placed.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reorder_bom_items(p_items jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  wanted integer;
  placed integer;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'reorder_bom_items: a list of items is required' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) e
    WHERE jsonb_typeof(e) <> 'object'
       OR jsonb_typeof(e->'id') IS DISTINCT FROM 'string'
       OR (e->>'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR jsonb_typeof(e->'sort_order') IS DISTINCT FROM 'number'
       OR (e->>'sort_order') !~ '^[0-9]{1,9}$'
  ) THEN
    RAISE EXCEPTION 'reorder_bom_items: every item needs an id and a place that is a whole number from 0' USING ERRCODE = '22023';
  END IF;
  SELECT count(*), count(DISTINCT e->>'id') INTO wanted, placed FROM jsonb_array_elements(p_items) e;
  IF placed <> wanted THEN
    RAISE EXCEPTION 'reorder_bom_items: an item is listed twice' USING ERRCODE = '22023';
  END IF;

  UPDATE public.bom_items b
     SET sort_order = (e->>'sort_order')::integer
    FROM jsonb_array_elements(p_items) e
   WHERE b.id = (e->>'id')::uuid;
  GET DIAGNOSTICS placed = ROW_COUNT;

  IF placed <> wanted THEN
    RAISE EXCEPTION 'reorder_bom_items: % of % items were not found', wanted - placed, wanted USING ERRCODE = 'P0002';
  END IF;
  RETURN placed;
END
$$;

REVOKE ALL ON FUNCTION public.reorder_bom_items(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reorder_bom_items(jsonb) TO authenticated;

COMMENT ON FUNCTION public.reorder_bom_items(jsonb) IS
  'Places BOM items in their BOM, as the caller: all of [{id, sort_order}] or none (P0002 when one is not found, 22023 for a bad list). PATCH /bom-items/reorder.';

NOTIFY pgrst, 'reload schema';

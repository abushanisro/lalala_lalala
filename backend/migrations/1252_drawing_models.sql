-- ============================================================================
-- Migration 1252: the solids built from a part's vector PDF drawing
-- ============================================================================
-- A part that has only a drawing can have its solid built from the drawing's own printed sizes (cad-engine drawing3d: the sheet read
-- into numbered pieces, Claude saying what they are by their ids only, the body solved and built, then measured against the sheet).
-- One row per build, never updated after it finishes except to record an engineer's approval and the moment it became the part's model:
--   status                  building, then verified | needs_review | not_built | not_vector | failed
--   reason                  why it is not verified (the verifier's, the builder's or the reader's own sentence)
--   drawing_path            the part's drawing it was built from (bom_items.file_2d_path at the time)
--   sheet_version, interpreter, interpretation_model, builder_version, verifier_version
--                           which reader, interpretation (and model), builder and verifier made it: a newer one builds again
--   interpretation          the checked interpretation (ids of the sheet only; its review list is what an engineer must look at)
--   verification            the verifier's whole answer: each view's lines, each printed size measured, every mismatch
--   evidence                every coordinate of the solid with the printed tokens it was solved from (fromScale when none)
--   flags, measured         the builder's flags and the sizes it measured on its own solid
--   step_path               the solid as STEP in the file store (none when nothing was built)
--   approved_by/at          an engineer's approval of a needs_review solid (also in the audit trail)
--   adopted_at              when the solid became the part's 3D model (verified, or approved)
-- A solid becomes the part's model only when verified or approved: until then the part keeps its drawing-measured cost.
-- Writes are made by the backend (service role) after it has checked, as the user, that the BOM item is theirs; users read their
-- organization's rows. Same pattern as bom_item_nc_programs (migration 1217). Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.drawing_models (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_item_id           uuid NOT NULL REFERENCES public.bom_items(id) ON DELETE CASCADE,
  organization_id       uuid NOT NULL,
  status                text NOT NULL CHECK (status IN ('building', 'verified', 'needs_review', 'not_built', 'not_vector', 'failed')),
  reason                text,
  drawing_path          text NOT NULL,
  sheet_version         text,
  interpreter           text,
  interpretation_model  text,
  builder_version       text,
  verifier_version      text,
  interpretation        jsonb,
  verification          jsonb,
  evidence              jsonb,
  flags                 jsonb,
  measured              jsonb,
  step_path             text,
  approved_by           uuid,
  approved_at           timestamptz,
  adopted_at            timestamptz,
  created_by            uuid NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  finished_at           timestamptz,
  CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  CHECK (approved_at IS NULL OR status = 'needs_review'),
  CHECK (adopted_at IS NULL OR (step_path IS NOT NULL AND (status = 'verified' OR approved_at IS NOT NULL)))
);

CREATE INDEX IF NOT EXISTS drawing_models_item_idx ON public.drawing_models (bom_item_id, created_at DESC);

COMMENT ON TABLE public.drawing_models IS 'Solids built from a part''s vector PDF drawing (cad-engine drawing3d), one row per build: the part''s 3D model only when verified or approved by an engineer.';

ALTER TABLE public.drawing_models ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_select_drawing_models ON public.drawing_models;
CREATE POLICY org_select_drawing_models ON public.drawing_models FOR SELECT
  USING (organization_id IN (SELECT current_user_org_ids()));

-- A solid waiting for an engineer is in no column of bom_items: the file store's clean-up (file_paths_in_use, migration 918) must
-- keep it all the same. The function as in 918, with drawing_models.step_path added.
CREATE OR REPLACE FUNCTION public.file_paths_in_use(p_paths text[])
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  col text;
  found text[];
  in_use text[] := '{}';
BEGIN
  FOR col IN
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'bom_items' AND column_name ~ '^file_.*_path$'
  LOOP
    EXECUTE format('SELECT coalesce(array_agg(DISTINCT %I), ''{}'') FROM public.bom_items WHERE %I = ANY($1)', col, col)
      INTO found USING p_paths;
    in_use := in_use || found;
  END LOOP;

  -- an upload whose original has not been removed still needs it (a retry reads it)
  SELECT coalesce(array_agg(DISTINCT storage_path), '{}') INTO found
  FROM public.cad_uploads WHERE storage_path = ANY(p_paths) AND source_deleted_at IS NULL;
  in_use := in_use || found;

  -- a solid built from a part's drawing, kept for its engineer's review and as the record of what was built
  SELECT coalesce(array_agg(DISTINCT step_path), '{}') INTO found
  FROM public.drawing_models WHERE step_path = ANY(p_paths);
  RETURN in_use || found;
END;
$$;

REVOKE ALL ON FUNCTION public.file_paths_in_use(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.file_paths_in_use(text[]) TO service_role;

NOTIFY pgrst, 'reload schema';

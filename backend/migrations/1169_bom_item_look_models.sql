-- ============================================================================
-- Migration 1169: a part's "look" model, made by an image-to-3D generator from the part's picture
-- ============================================================================
-- A part made from a picture is costed from a solid our own CAD engine builds at the stated size. That solid is plain (a block, a
-- plate with bosses). A look is a triangle mesh an outside generator makes from the same picture, shown beside the cost so the person
-- sees the part they photographed. It is never measured and never costed: it has no real size, its hidden side is invented, and no
-- cost engine reads it. This table keeps one row per look asked for:
--   bom_item_look_models  the part, who asked and when, the generator and its own id of the request (so a restart of the backend
--                         loses nothing: the next read asks the generator again), the picture it was made from (path and SHA-256, so
--                         the same picture is not paid for twice), and the stored mesh once it is ready.
-- Why a table and not the part's scenario settings: an Undo in the chat restores every scenario key (migration 1167), which would roll a
-- look back, and that JSON takes any key a browser sends, so a file path kept there could be forged.
-- The rows are read and written as the caller, under row-level security (the pattern of migration 1168): a look is asked for by a member,
-- for a part they can see, in their own organization. Nobody deletes a row: the looks an organization started in a day are counted from
-- them (LOOK_MODELS_PER_DAY), so a row outlives its part (ON DELETE SET NULL) and the stored mesh of a deleted part is removed by the
-- backend the next time a look is asked for in that organization. Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.bom_item_look_models (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_item_id     uuid REFERENCES public.bom_items(id) ON DELETE SET NULL,
  organization_id uuid NOT NULL,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- generating: asked of the generator; ready: its mesh is stored; failed: no mesh came of it; removed: its mesh was deleted (a newer
  -- look replaced it, or its part is gone)
  status          text NOT NULL DEFAULT 'generating' CHECK (status IN ('generating', 'ready', 'failed', 'removed')),
  provider        text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 40),
  model           text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 120),
  request_id      text CHECK (request_id IS NULL OR char_length(request_id) BETWEEN 1 AND 200),
  picture_path    text NOT NULL CHECK (char_length(picture_path) BETWEEN 1 AND 1000),
  picture_sha256  text NOT NULL CHECK (picture_sha256 ~ '^[0-9a-f]{64}$'),
  file_path       text CHECK (file_path IS NULL OR char_length(file_path) BETWEEN 1 AND 1000),
  file_bytes      integer CHECK (file_bytes IS NULL OR file_bytes > 0),
  failure         text CHECK (failure IS NULL OR char_length(failure) BETWEEN 1 AND 300),
  finished_at     timestamptz,
  -- a ready look has a stored mesh, and only a ready look has one
  CONSTRAINT bom_item_look_models_file_when_ready CHECK ((status = 'ready') = (file_path IS NOT NULL)),
  -- the mesh is the part's own: it lies in that part's look folder, so a row can never point a download link at another file
  CONSTRAINT bom_item_look_models_file_of_the_part CHECK (
    file_path IS NULL OR bom_item_id IS NULL OR position('/bom-items/' || bom_item_id::text || '/look/' IN file_path) > 0
  )
);

CREATE INDEX IF NOT EXISTS bom_item_look_models_item_idx ON public.bom_item_look_models (bom_item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bom_item_look_models_org_day_idx ON public.bom_item_look_models (organization_id, created_at DESC);
-- one look is being made for a part at a time: a double click or a retry is not paid for twice
CREATE UNIQUE INDEX IF NOT EXISTS bom_item_look_models_one_generating ON public.bom_item_look_models (bom_item_id) WHERE status = 'generating';

COMMENT ON TABLE public.bom_item_look_models IS 'A part''s look: a mesh an image-to-3D generator made from the part''s picture. Shown, never measured, never costed.';

ALTER TABLE public.bom_item_look_models ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_select_bom_item_look_models ON public.bom_item_look_models;
CREATE POLICY org_select_bom_item_look_models ON public.bom_item_look_models FOR SELECT
  USING (organization_id IN (SELECT current_user_org_ids()));

-- A look is asked for by the caller, in one of the caller's organizations, for a part the caller can see (bom_items has its own
-- row-level security, so the EXISTS is true only for the caller's own parts), and it starts with no mesh.
DROP POLICY IF EXISTS org_insert_bom_item_look_models ON public.bom_item_look_models;
CREATE POLICY org_insert_bom_item_look_models ON public.bom_item_look_models FOR INSERT TO authenticated
  WITH CHECK (
    created_by = (SELECT auth.uid())
    AND organization_id IN (SELECT current_user_org_ids())
    AND status = 'generating'
    AND file_path IS NULL
    AND EXISTS (SELECT 1 FROM public.bom_items i WHERE i.id = bom_item_look_models.bom_item_id)
  );

-- A look is finished (or its mesh removed) by anyone of its organization who can see its part; the row of a part that is gone can
-- only be closed (its mesh removed).
DROP POLICY IF EXISTS org_update_bom_item_look_models ON public.bom_item_look_models;
CREATE POLICY org_update_bom_item_look_models ON public.bom_item_look_models FOR UPDATE TO authenticated
  USING (
    organization_id IN (SELECT current_user_org_ids())
    AND (bom_item_id IS NULL OR EXISTS (SELECT 1 FROM public.bom_items i WHERE i.id = bom_item_look_models.bom_item_id))
  )
  WITH CHECK (
    organization_id IN (SELECT current_user_org_ids())
    AND (
      (bom_item_id IS NULL AND status IN ('failed', 'removed'))
      OR EXISTS (SELECT 1 FROM public.bom_items i WHERE i.id = bom_item_look_models.bom_item_id)
    )
  );

-- Signed-in users read, ask for a look and finish one; they never delete a row, and the part, organization, asker, generator and
-- picture of a look never change after it is asked for. Anonymous callers have nothing.
REVOKE ALL ON public.bom_item_look_models FROM PUBLIC, anon;
REVOKE UPDATE, DELETE, TRUNCATE ON public.bom_item_look_models FROM authenticated;
GRANT SELECT, INSERT ON public.bom_item_look_models TO authenticated;
GRANT UPDATE (status, request_id, file_path, file_bytes, failure, finished_at) ON public.bom_item_look_models TO authenticated;
GRANT ALL ON public.bom_item_look_models TO service_role;

NOTIFY pgrst, 'reload schema';

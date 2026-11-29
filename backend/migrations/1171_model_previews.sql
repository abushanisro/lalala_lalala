-- ============================================================================
-- Migration 1171: model_previews, the durable queue that makes every part's 3D model viewable by itself
-- ============================================================================
-- A browser cannot draw a STEP or IGES file. It draws a triangle mesh (STL) the CAD engine makes from it, and the lists show a small
-- picture of that mesh. Until now the mesh was made in one place only (a single file uploaded to one part), once, inside that request,
-- and a failure was dropped: a part created any other way (a CAD pack, an assembly, a model the application built) kept its STEP as
-- the file to show, and the person was handed a "Convert to 3D" button. The picture was drawn by whichever browser listed the part
-- first, after downloading the whole mesh.
--
-- This makes the mesh and the picture a property of the stored file instead of a step some upload path has to remember:
--   model_previews            one row per stored model file. The row IS the job (status, attempts, error) and, once ready, the record
--                             of what was made from the file: the mesh the browser shows, a large picture shown while that mesh
--                             downloads (the poster), and the small picture the lists show. Keyed by the file, not the part, because
--                             the parts of an assembly can share one stored file: it is prepared once.
--   sync_model_previews()     derives the work from the data: every part whose shown file has no preview gets one queued; every part
--                             showing a file whose mesh is ready is pointed at the mesh (its file stays what the analysis reads); every
--                             part with a prepared model and no picture gets the picture. Idempotent, and driven by two partial indexes
--                             that hold only the parts still waiting, so it costs nothing when there is nothing to do. No upload path
--                             calls it "for" a part: a part created by an import, a restore or a path written next year is covered.
--   claim_next_model_preview() one runner takes one row (FOR UPDATE SKIP LOCKED): first what a person is looking at now, then the
--                             organization served least recently, so one tenant's large upload never starves another's.
--   finish / fail / request   the three ways a row changes afterwards.
-- Written by the backend (service role) only; a signed-in user reads the rows of their own organization.
-- Idempotent.
-- ============================================================================

-- What a stored model file is, by its extension: 'cad' needs a mesh made from it, 'mesh' is drawn as it is. NULL: not previewed.
CREATE OR REPLACE FUNCTION public.model_preview_kind(p_path text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE lower(substring(p_path from '\.([A-Za-z0-9]+)$'))
    WHEN 'step' THEN 'cad' WHEN 'stp' THEN 'cad' WHEN 'iges' THEN 'cad' WHEN 'igs' THEN 'cad'
    WHEN 'stl' THEN 'mesh' WHEN 'obj' THEN 'mesh'
  END
$$;

CREATE TABLE IF NOT EXISTS public.model_previews (
  source_path     text PRIMARY KEY CHECK (char_length(source_path) BETWEEN 1 AND 1000),
  organization_id uuid,
  kind            text NOT NULL CHECK (kind IN ('cad', 'mesh')),
  -- queued: waiting for a runner (not before run_after); running: a runner has it; ready: the mesh is stored; failed: given up
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  run_after       timestamptz NOT NULL DEFAULT now(),
  -- when a person last opened a part with this model: such a model is prepared before the backlog
  requested_at    timestamptz,
  mesh_path       text CHECK (mesh_path IS NULL OR char_length(mesh_path) BETWEEN 1 AND 1000),
  poster_path     text CHECK (poster_path IS NULL OR char_length(poster_path) BETWEEN 1 AND 1000),
  -- the small picture the lists show, as bom_items.thumbnail_url holds it (a PNG data URL)
  thumbnail       text CHECK (thumbnail IS NULL OR thumbnail LIKE 'data:image/png;base64,%'),
  triangles       integer CHECK (triangles IS NULL OR triangles >= 0),
  error_code      text CHECK (error_code IS NULL OR char_length(error_code) BETWEEN 1 AND 60),
  error_detail    text CHECK (error_detail IS NULL OR char_length(error_detail) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  CONSTRAINT model_previews_ready_has_mesh CHECK (status <> 'ready' OR mesh_path IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS model_previews_queue ON public.model_previews (created_at) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS model_previews_mesh ON public.model_previews (mesh_path) WHERE mesh_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS model_previews_org_served ON public.model_previews (organization_id, started_at DESC);

COMMENT ON TABLE public.model_previews IS 'One row per stored 3D model file: the job that prepares it for viewing and, once ready, the mesh, poster and thumbnail made from it.';

-- The parts still waiting, and nothing else: both indexes are empty when every model is prepared.
CREATE INDEX IF NOT EXISTS bom_items_model_awaiting_mesh_idx ON public.bom_items (file_3d_path)
  WHERE public.model_preview_kind(file_3d_path) = 'cad';
CREATE INDEX IF NOT EXISTS bom_items_model_without_picture_idx ON public.bom_items (file_3d_path)
  WHERE thumbnail_url IS NULL AND file_3d_path IS NOT NULL;

ALTER TABLE public.model_previews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_select_model_previews ON public.model_previews;
CREATE POLICY org_select_model_previews ON public.model_previews FOR SELECT
  USING (organization_id IN (SELECT current_user_org_ids()));

REVOKE ALL ON public.model_previews FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.model_previews TO authenticated;
GRANT ALL ON public.model_previews TO service_role;

-- ----------------------------------------------------------------------------
-- The work, derived from the data. Returns how many previews it queued.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_model_previews()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  queued integer;
BEGIN
  -- 1. A shown file no preview is known for is queued, once per stored file. A CAD file always; a mesh when its part has no picture.
  INSERT INTO model_previews (source_path, organization_id, kind)
  SELECT DISTINCT ON (waiting.file_3d_path) waiting.file_3d_path, waiting.organization_id, model_preview_kind(waiting.file_3d_path)
    FROM (
      SELECT i.file_3d_path, i.organization_id FROM bom_items i
       WHERE model_preview_kind(i.file_3d_path) = 'cad'
      UNION ALL
      SELECT i.file_3d_path, i.organization_id FROM bom_items i
       WHERE i.thumbnail_url IS NULL AND i.file_3d_path IS NOT NULL AND model_preview_kind(i.file_3d_path) = 'mesh'
    ) waiting
   WHERE NOT EXISTS (SELECT 1 FROM model_previews p WHERE p.source_path = waiting.file_3d_path)
     AND NOT EXISTS (SELECT 1 FROM model_previews p WHERE p.mesh_path = waiting.file_3d_path)
   ORDER BY waiting.file_3d_path
  ON CONFLICT (source_path) DO NOTHING;
  GET DIAGNOSTICS queued = ROW_COUNT;

  -- 2. A part showing a CAD file whose mesh is ready shows the mesh. The file itself becomes what the analysis reads: it is the
  --    part's model, whatever an earlier model left in that column.
  UPDATE bom_items i
     SET file_3d_path = p.mesh_path,
         file_step_path = p.source_path,
         thumbnail_url = coalesce(p.thumbnail, i.thumbnail_url)
    FROM model_previews p
   WHERE model_preview_kind(i.file_3d_path) = 'cad'
     AND p.source_path = i.file_3d_path
     AND p.status = 'ready'
     AND p.mesh_path <> p.source_path;

  -- 3. A part with a prepared model and no picture gets the picture.
  UPDATE bom_items i
     SET thumbnail_url = p.thumbnail
    FROM model_previews p
   WHERE i.thumbnail_url IS NULL
     AND i.file_3d_path IS NOT NULL
     AND p.mesh_path = i.file_3d_path
     AND p.status = 'ready'
     AND p.thumbnail IS NOT NULL;

  -- 4. A preview given up on because the service was unavailable (never because of the file) is tried again after six hours, so an
  --    outage heals by itself.
  UPDATE model_previews
     SET status = 'queued', attempts = 0, run_after = now(), error_code = NULL, error_detail = NULL, finished_at = NULL
   WHERE status = 'failed'
     AND error_code = 'service_unavailable'
     AND finished_at < now() - interval '6 hours';

  RETURN queued;
END;
$$;

-- ----------------------------------------------------------------------------
-- One runner takes one row. A row left 'running' by a runner that died (older than p_stale_seconds) is taken again; one that has
-- already been tried p_max_attempts times that way is closed instead (a file that ends its runner every time must stop).
-- Order: what a person opened most recently, then the organization served least recently, then the oldest.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_next_model_preview(p_stale_seconds integer DEFAULT 900, p_max_attempts integer DEFAULT 3)
RETURNS SETOF public.model_previews
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  claimed public.model_previews;
BEGIN
  UPDATE model_previews
     SET status = 'failed', error_code = 'worker_crashed', finished_at = now(),
         error_detail = 'Preparing this model stopped before it finished, more than once.'
   WHERE status = 'running'
     AND started_at < now() - make_interval(secs => p_stale_seconds)
     AND attempts >= p_max_attempts;

  SELECT q.* INTO claimed
    FROM model_previews q
   WHERE (q.status = 'queued' AND q.run_after <= now())
      OR (q.status = 'running' AND q.started_at < now() - make_interval(secs => p_stale_seconds))
   ORDER BY q.requested_at DESC NULLS LAST,
            (SELECT max(served.started_at) FROM model_previews served WHERE served.organization_id IS NOT DISTINCT FROM q.organization_id) ASC NULLS FIRST,
            q.created_at
   LIMIT 1
   FOR UPDATE OF q SKIP LOCKED;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE model_previews
     SET status = 'running', attempts = attempts + 1, started_at = now(), error_code = NULL, error_detail = NULL
   WHERE source_path = claimed.source_path
  RETURNING * INTO claimed;
  RETURN NEXT claimed;
END;
$$;

-- The mesh is stored: the row is ready and the parts showing its file are brought up to date in the same transaction.
-- Returns false when the row was no longer this runner's (taken again after it went stale): nothing is changed then.
CREATE OR REPLACE FUNCTION public.finish_model_preview(
  p_source_path text, p_mesh_path text, p_poster_path text DEFAULT NULL, p_thumbnail text DEFAULT NULL, p_triangles integer DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE model_previews
     SET status = 'ready', mesh_path = p_mesh_path, poster_path = p_poster_path, thumbnail = p_thumbnail, triangles = p_triangles,
         finished_at = now(), error_code = NULL, error_detail = NULL
   WHERE source_path = p_source_path AND status = 'running';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM sync_model_previews();
  RETURN true;
END;
$$;

-- An attempt did not produce the mesh. p_retry_in_seconds NULL: given up (the file cannot be prepared, or too many attempts);
-- otherwise the row waits that long and is tried again.
CREATE OR REPLACE FUNCTION public.fail_model_preview(p_source_path text, p_code text, p_detail text, p_retry_in_seconds integer DEFAULT NULL)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE model_previews
     SET status = CASE WHEN p_retry_in_seconds IS NULL THEN 'failed' ELSE 'queued' END,
         run_after = CASE WHEN p_retry_in_seconds IS NULL THEN run_after ELSE now() + make_interval(secs => p_retry_in_seconds) END,
         finished_at = CASE WHEN p_retry_in_seconds IS NULL THEN now() END,
         error_code = left(p_code, 60),
         error_detail = left(p_detail, 500)
   WHERE source_path = p_source_path AND status = 'running';
$$;

-- A person is looking at a part whose shown file is p_path. Its preview is made sure of and moved to the front:
--   no row yet (a model stored a moment ago, or a mesh that never had a poster): queued;
--   waiting: moved ahead of the backlog;
--   given up on: tried again when p_retry is true (the person asked), or when it was the service's fault and five minutes have passed.
-- Returns the row that covers the file (as its source or as its mesh), or nothing when the file is not one that is previewed.
CREATE OR REPLACE FUNCTION public.request_model_preview(p_path text, p_organization_id uuid, p_retry boolean DEFAULT false)
RETURNS SETOF public.model_previews
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  found_row public.model_previews;
BEGIN
  SELECT * INTO found_row FROM model_previews WHERE source_path = p_path FOR UPDATE;
  IF NOT FOUND THEN
    SELECT * INTO found_row FROM model_previews WHERE mesh_path = p_path ORDER BY created_at LIMIT 1 FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    IF model_preview_kind(p_path) IS NULL THEN
      RETURN;
    END IF;
    INSERT INTO model_previews (source_path, organization_id, kind, requested_at)
    VALUES (p_path, p_organization_id, model_preview_kind(p_path), now())
    ON CONFLICT (source_path) DO UPDATE SET requested_at = now()
    RETURNING * INTO found_row;
    RETURN NEXT found_row;
    RETURN;
  END IF;

  IF found_row.status = 'queued' THEN
    UPDATE model_previews SET requested_at = now(), run_after = least(run_after, now() + interval '5 seconds')
     WHERE source_path = found_row.source_path RETURNING * INTO found_row;
  ELSIF found_row.status = 'failed'
    AND (p_retry OR (found_row.error_code = 'service_unavailable' AND found_row.finished_at < now() - interval '5 minutes')) THEN
    UPDATE model_previews
       SET status = 'queued', attempts = 0, run_after = now(), requested_at = now(), error_code = NULL, error_detail = NULL, finished_at = NULL
     WHERE source_path = found_row.source_path RETURNING * INTO found_row;
  END IF;
  RETURN NEXT found_row;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_model_previews() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_next_model_preview(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_model_preview(text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_model_preview(text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_model_preview(text, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_model_previews() TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_next_model_preview(integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_model_preview(text, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_model_preview(text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.request_model_preview(text, uuid, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';

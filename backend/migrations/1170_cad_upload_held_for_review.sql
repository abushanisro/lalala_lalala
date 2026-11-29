-- ============================================================================
-- Migration 1170: a CAD upload can be read before it is put in a BOM
-- ============================================================================
-- A zip or STEP file dropped in the New page's chat is read before anything is created: the chat's AI reasons over the parts it
-- holds (their tree, quantities and sizes) and asks what it must, and only the person's "Create project" makes the project, the
-- BOM and the parts. Such an upload is `held`: it has no BOM yet, is analysed as any other (the analysis runner stores one STEP file
-- per distinct part, as the Rust core does) and waits at `analysed` until it is approved. Approval names the BOM and sets
-- `approved_at`; only then does the materializer create its BOM items, from what was stored, with no second analysis.
--   held:     queued -> running -> analysed --(approved)--> materializing -> done          (failed from any step)
--   not held: unchanged.
-- A held upload nobody approves is swept by the runner. Idempotent.
-- ============================================================================

ALTER TABLE public.cad_uploads ADD COLUMN IF NOT EXISTS held boolean NOT NULL DEFAULT false;
ALTER TABLE public.cad_uploads ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE public.cad_uploads ALTER COLUMN bom_id DROP NOT NULL;

-- Only a held upload may be without its BOM, and only until it is approved: approval names the BOM in the same write.
ALTER TABLE public.cad_uploads DROP CONSTRAINT IF EXISTS cad_uploads_bom_unless_held;
ALTER TABLE public.cad_uploads ADD CONSTRAINT cad_uploads_bom_unless_held
  CHECK (bom_id IS NOT NULL OR (held AND approved_at IS NULL));

-- The held uploads a person dropped and has not approved: found again when the same bytes are dropped (one reading, not two) and
-- swept when they are left too long.
CREATE INDEX IF NOT EXISTS cad_uploads_held_waiting ON public.cad_uploads (created_by, sha256) WHERE held AND approved_at IS NULL;

-- 923's claim, with one more rule: an analysed upload that is held is not materialized before it is approved.
CREATE OR REPLACE FUNCTION public.claim_next_analysed_upload(p_stale_seconds integer DEFAULT 900, p_max_attempts integer DEFAULT 3)
RETURNS SETOF public.cad_uploads
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  claimed public.cad_uploads;
BEGIN
  UPDATE public.cad_uploads
     SET status = 'failed', error_code = 'materialize_crashed', finished_at = now()
   WHERE status = 'materializing'
     AND started_at < now() - make_interval(secs => p_stale_seconds)
     AND materialize_attempts >= p_max_attempts;

  SELECT * INTO claimed
    FROM public.cad_uploads
   WHERE (status = 'analysed' AND (NOT held OR approved_at IS NOT NULL))
      OR (status = 'materializing' AND started_at < now() - make_interval(secs => p_stale_seconds))
   ORDER BY created_at
   LIMIT 1
   FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.cad_uploads
     SET status = 'materializing', materialize_attempts = materialize_attempts + 1, started_at = now(), error_code = NULL, error_detail = NULL
   WHERE id = claimed.id
  RETURNING * INTO claimed;
  RETURN NEXT claimed;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_next_analysed_upload(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_analysed_upload(integer, integer) TO service_role;

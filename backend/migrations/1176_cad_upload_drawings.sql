-- ============================================================================
-- Migration 1176: cad_upload_drawings, the drawings found in an uploaded CAD pack
-- ============================================================================
-- A pack sent for a quote holds each part's 3D model and, beside it, the part's drawing (a PDF, sometimes a picture). The import
-- read the models and listed every drawing as "not a STEP file", so what the drawing states (material, finish, weight) never
-- reached the part: a pack of two polycarbonate covers named "Vacuum Casting" was costed as an aluminium casting.
--
-- One row a drawing of an upload: where it lies in the pack, which part it was paired with and by which rule, or why it was given
-- to none, and where its bytes are kept. While a held upload waits for its approval the bytes are kept beside the upload's other
-- work files; once the parts are created they are the 2D file of the part, and the row names that part.
--
-- Its own table and not a key of cad_uploads.result: the result is rewritten whole when the parts are created, and a later
-- migration keeps each drawing's reading on its row (found again for the same file by organization and sha256).
--
-- Written by the backend's upload runner (service role), as cad_uploads is; members of the organization only read.
-- Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.cad_upload_drawings (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  upload_id         uuid NOT NULL REFERENCES public.cad_uploads(id) ON DELETE CASCADE,
  organization_id   uuid NOT NULL,
  -- where it lies in the pack, as the pack stores it
  path              text NOT NULL CHECK (char_length(path) BETWEEN 1 AND 1000),
  -- of its bytes; null for a drawing that was never unpacked (encrypted, too large)
  sha256            text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes        bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  -- where its bytes are kept: a work file of a held upload, then the 2D file of its part; null when they are not kept
  storage_path      text,
  -- the rule that paired it (pair-drawings.ts), and what with: a model file of the pack, a part by its id in the reading, and
  -- the name of that line, to say it by
  paired_by         text CHECK (paired_by IS NULL OR paired_by IN ('same_name', 'name_words', 'only_model')),
  paired_file       text,
  paired_definition text,
  paired_name       text,
  -- why it is with no part: not unpacked, paired with none, or its copy could not be kept
  reason            text CHECK (reason IS NULL OR char_length(reason) BETWEEN 1 AND 1000),
  -- the part it is the 2D file of (the first, when the part is used on several lines), once the parts are created
  bom_item_id       uuid REFERENCES public.bom_items(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (upload_id, path),
  -- bytes are kept only for a drawing that is paired, and a drawing with no part says why
  CONSTRAINT cad_upload_drawings_kept_when_paired CHECK (storage_path IS NULL OR paired_by IS NOT NULL),
  CONSTRAINT cad_upload_drawings_paired_or_reason CHECK (paired_by IS NOT NULL OR reason IS NOT NULL)
);

-- the same file sent again by the same organization: one lookup
CREATE INDEX IF NOT EXISTS cad_upload_drawings_same_file ON public.cad_upload_drawings (organization_id, sha256) WHERE sha256 IS NOT NULL;

COMMENT ON TABLE public.cad_upload_drawings IS 'The drawings found in an uploaded CAD pack: one row a drawing, with the part it was paired with (and by which rule) or why it was given to none.';

ALTER TABLE public.cad_upload_drawings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_select_cad_upload_drawings ON public.cad_upload_drawings;
CREATE POLICY org_select_cad_upload_drawings ON public.cad_upload_drawings FOR SELECT TO authenticated
  USING (organization_id IN (SELECT current_user_org_ids()));

REVOKE ALL ON public.cad_upload_drawings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.cad_upload_drawings TO authenticated;
GRANT ALL ON public.cad_upload_drawings TO service_role;

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- Migration 1180: what each drawing of an uploaded CAD pack states, kept with it
-- ============================================================================
-- Migration 1176 keeps the drawings found in a pack, each with the part it was paired with. A drawing is where a part's material,
-- finish and weight are stated, and the planner on the New page planned a pack without ever being told them: it took a
-- polycarbonate cover for a metal casting because the pack's name said "casting".
--
-- A paired drawing is now read (the drawing reader, as a drawing sent by hand is read) when the person who dropped the pack asks
-- for its plan, and the reading is kept on the drawing's row:
--   reading      what the reader read off it (drawing-reading.ts DrawingReading), as JSON
--   reader       which reader made it: its model and the version of its answer form. A reading is taken again only when the
--                reader has changed; the same file read before by the same organization (sha256) is not read twice
--   read_at, read_by   when, and for whom (the AI budget it was spent from)
--   read_error   why it has no reading, when the reading failed: said to the person, and it never fails the pack's import
--
-- Written by the backend only, as the rest of the row is; members of the organization read it with the row.
-- Idempotent.
-- ============================================================================

ALTER TABLE public.cad_upload_drawings
  ADD COLUMN IF NOT EXISTS reading    jsonb,
  ADD COLUMN IF NOT EXISTS reader     text,
  ADD COLUMN IF NOT EXISTS read_at    timestamptz,
  ADD COLUMN IF NOT EXISTS read_by    uuid,
  ADD COLUMN IF NOT EXISTS read_error text;

ALTER TABLE public.cad_upload_drawings DROP CONSTRAINT IF EXISTS cad_upload_drawings_reading_is_whole;
ALTER TABLE public.cad_upload_drawings ADD CONSTRAINT cad_upload_drawings_reading_is_whole CHECK (
  -- a reading is an object and names its reader; a row holds a reading or the reason it has none, never both
  (reading IS NULL OR (jsonb_typeof(reading) = 'object' AND reader IS NOT NULL AND read_at IS NOT NULL))
  AND (read_error IS NULL OR (reading IS NULL AND char_length(read_error) BETWEEN 1 AND 500))
);

-- the same file read before by the same organization, by this reader: one lookup
CREATE INDEX IF NOT EXISTS cad_upload_drawings_read_before ON public.cad_upload_drawings (organization_id, sha256, reader) WHERE reading IS NOT NULL;

NOTIFY pgrst, 'reload schema';

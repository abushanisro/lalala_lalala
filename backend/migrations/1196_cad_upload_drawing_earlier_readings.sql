-- ============================================================================
-- Migration 1196: a drawing read again keeps what was read off it before
-- ============================================================================
-- A pack's drawing is read once by each drawing reader (migration 1180: reading, reader). Reader 3 reads the tolerances a drawing
-- states, so every drawing read by reader 2 is read again, once, and the new reading took the old one's place on the row: what an
-- earlier reader had read was lost.
--
-- It is kept now (the project owner's decision of 2026-12-03: "preserve old extraction results"):
--   earlier_readings   the readings this row held before its current one, oldest first, each as it was kept:
--                      { "reading": {...}, "reader": "...", "read_at": "...", "read_by": "..." }
-- The current reading stays where it is (reading, reader); the same file read before by the same organization by the same reader
-- is still not read twice (the index of migration 1180 on organization, file hash and reader).
--
-- Written by the backend only, as the rest of the row is; members of the organization read it with the row.
-- Idempotent.
-- ============================================================================

ALTER TABLE public.cad_upload_drawings
  ADD COLUMN IF NOT EXISTS earlier_readings jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.cad_upload_drawings DROP CONSTRAINT IF EXISTS cad_upload_drawings_earlier_readings_is_a_list;
ALTER TABLE public.cad_upload_drawings ADD CONSTRAINT cad_upload_drawings_earlier_readings_is_a_list CHECK (jsonb_typeof(earlier_readings) = 'array');

NOTIFY pgrst, 'reload schema';

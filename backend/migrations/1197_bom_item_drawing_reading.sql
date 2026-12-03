-- ============================================================================
-- Migration 1197: what the reading of a part's drawing states of its tolerances, kept with the part
-- ============================================================================
-- The drawing reader reads every tolerance a drawing states (reader 3). A pack's drawings keep their reading on their own rows
-- (cad_upload_drawings, migrations 1180 and 1196). A part made on the New page from loose files (a drawing and its 3D model) had
-- nowhere to keep it: the reading was shown in the chat and gone, so nothing could act on what the drawing asks of the part.
--
--   drawing_reading   what the reading states of the part's tolerances, as an object:
--                     { "reader": "<reader version>", "tolerances": [...], "generalTolerance": "..." | null, "keptAt": "..." }
--                     Each tolerance is a DrawingTolerance (drawing-readings/drawing-reading.ts), checked by the backend before it is
--                     kept. Null: no reading was kept with the part (it has none, or its drawing came in a pack).
--
-- Written by the backend only, for the person who made the part; read with the part's row, by the members of its organization.
-- Idempotent.
-- ============================================================================

ALTER TABLE public.bom_items
  ADD COLUMN IF NOT EXISTS drawing_reading jsonb;

ALTER TABLE public.bom_items DROP CONSTRAINT IF EXISTS bom_items_drawing_reading_is_an_object;
ALTER TABLE public.bom_items ADD CONSTRAINT bom_items_drawing_reading_is_an_object CHECK (drawing_reading IS NULL OR jsonb_typeof(drawing_reading) = 'object');

NOTIFY pgrst, 'reload schema';

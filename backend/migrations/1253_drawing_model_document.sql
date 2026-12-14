-- ============================================================================
-- Migration 1253: the drawing as a document, kept with each solid built from it
-- ============================================================================
-- A PDF drawing is often several sheets, and they are not all the same thing: CAD lines, a scan, a page of notes. The cad-engine
-- classes every page of the file (drawing3d/document.py, doc_v1) and says from which counts: strokes, text lines, the pictures of the
-- page, the share of the page they cover and their pixels per millimetre of paper. That record is kept with the build it was made for:
--   document   { version, sha256, pageCount, classed, pages: [{ page, class, readable, widthMm, heightMm, sheet, why, pictures }] }
--              class: vector | mixed | bitmap | outlined | text_only | blank
-- It is derived data: made again from the file by any later build (about 7 ms a page). Null: a build from before this column, a drawing
-- that is no PDF, or an engine that could not class it.
-- A solid is built from one sheet. When the file has other sheets that are not blank, the build says so and is held for an engineer
-- (drawing-model.ts builtStatus): this column is what that rule and the pages read. Idempotent.
-- ============================================================================

ALTER TABLE public.drawing_models ADD COLUMN IF NOT EXISTS document jsonb;

COMMENT ON COLUMN public.drawing_models.document IS 'The drawing file as a document (cad-engine drawing3d/document.py): every page classed (vector, mixed, bitmap, outlined, text_only, blank) with the counts it was decided from, and the file''s SHA-256. Derived data.';

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- Migration 1202: a part can carry the model of the blank it is machined from
-- ============================================================================
-- Before: a machined part was costed from a block, a bar or a blank derived from the finished part itself. A part that arrives as
-- a near-net forging or casting could not say so: its forging's own model had nowhere to go, so the allowance on each surface, the
-- surfaces left as forged and the metal really removed could not be read.
--
-- Now a part can keep the STEP model of its blank beside its own, and the comparison of the two as the CAD engine measured it
-- (POST /analyze/near-net, cad-engine/near_net/compare.py): whether the models are in one frame, the volume machined off, and every
-- face of the finished part as left as supplied, carrying stock (with the allowance on it) or cut from solid metal.
--
--   blank_model_path    where the blank's model is in the file store (bucket bom-files), like file_step_path
--   blank_model_name    the file's name as the person uploaded it
--   blank_comparison    the engine's comparison (jsonb), null until the two models were compared
--   blank_compared_at   when it was compared
--
-- The columns are the part's own: the row-level rules of bom_items already cover them. Nothing reads them for a cost yet.
-- Idempotent.
-- ============================================================================

ALTER TABLE public.bom_items
  ADD COLUMN IF NOT EXISTS blank_model_path text,
  ADD COLUMN IF NOT EXISTS blank_model_name text,
  ADD COLUMN IF NOT EXISTS blank_comparison jsonb,
  ADD COLUMN IF NOT EXISTS blank_compared_at timestamptz;

COMMENT ON COLUMN public.bom_items.blank_model_path IS 'The STEP model of the blank this part is machined from (a near-net forging or casting), in the file store. Null: no blank model.';
COMMENT ON COLUMN public.bom_items.blank_model_name IS 'The blank model''s file name as uploaded.';
COMMENT ON COLUMN public.bom_items.blank_comparison IS 'The CAD engine''s comparison of the finished part with its blank (near_net/compare.py): alignment, removed volume, every face as supplied / with allowance / cut from solid.';
COMMENT ON COLUMN public.bom_items.blank_compared_at IS 'When blank_comparison was made.';

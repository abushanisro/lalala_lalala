-- ============================================================================
-- Migration 1271: a part's kept NC programs may be a wire EDM's
-- ============================================================================
-- Before: bom_item_nc_programs.kind was 'mill' or 'lathe' (migration 1217). A part's Wire EDM cost line was timed from the machine's
-- technology table alone: no program of the wire's path was written or kept, so there was nothing to play on the model and the
-- line's time rested on the length a feature states, not on the slot's own outline.
--
-- Now: 'wire' is a third kind. The wire EDM program of the slots a route cuts by wire is written from the model's own faces
-- (cad-engine cam/wire_edm.py), timed on the route's wire EDM and kept with the part like its other programs (NcProgramService
-- .generateWire). The row's shape, its policies and its indexes are as they were: only the kinds a row may have change.
--
-- Idempotent: the check is dropped if it is there and added again with the three kinds. No row is changed.
-- Verify: SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'bom_item_nc_programs_kind_check';
--         -- CHECK ((kind = ANY (ARRAY['mill'::text, 'lathe'::text, 'wire'::text])))
-- ============================================================================

BEGIN;

ALTER TABLE public.bom_item_nc_programs DROP CONSTRAINT IF EXISTS bom_item_nc_programs_kind_check;
ALTER TABLE public.bom_item_nc_programs
  ADD CONSTRAINT bom_item_nc_programs_kind_check CHECK (kind IN ('mill', 'lathe', 'wire'));

COMMIT;

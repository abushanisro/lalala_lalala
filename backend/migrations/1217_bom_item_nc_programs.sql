-- ============================================================================
-- Migration 1217: a part's NC programs, each timed on a machine
-- ============================================================================
-- The second way a part's cycle time is found, beside the costing calculators: the NC program that will cut it (a Mastercam post, or
-- any Fanuc-style G-code), timed as a machine runs it by the CAD engine (POST /cam/nc-time: acceleration, cornering, arcs, rapids per
-- axis, tool changes, drilling cycles). One row per program uploaded for a part:
--   file_name, storage_path   the program as sent, kept in the file store
--   kind                      mill or lathe (a lathe reads X as a diameter and G98/G99 as feed modes)
--   machine                   the machine it was timed on and each of its values with where it came from (machine record or default)
--   result                    the engine's answer: total, by operation and by tool, the CAM-style estimate beside it, warnings
--   total_s                   the total, for lists and comparisons
-- Writes are made by the backend (service role) after it has checked, as the user, that the BOM item is theirs; users read their
-- organization's rows. Same pattern as calculator_field_overrides (migration 1011). Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.bom_item_nc_programs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_item_id     uuid NOT NULL REFERENCES public.bom_items(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  file_name       text NOT NULL CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 255),
  storage_path    text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('mill', 'lathe')),
  machine         jsonb NOT NULL,
  result          jsonb NOT NULL,
  total_s         numeric(14,3) NOT NULL CHECK (total_s >= 0),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS bom_item_nc_programs_item_idx ON public.bom_item_nc_programs (bom_item_id, created_at DESC);

COMMENT ON TABLE public.bom_item_nc_programs IS 'A part''s NC programs, each timed on a machine by the CAD engine (cam/nc_time.py): the CAM way of finding its cycle time.';

ALTER TABLE public.bom_item_nc_programs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_select_bom_item_nc_programs ON public.bom_item_nc_programs;
CREATE POLICY org_select_bom_item_nc_programs ON public.bom_item_nc_programs FOR SELECT
  USING (organization_id IN (SELECT current_user_org_ids()));

NOTIFY pgrst, 'reload schema';

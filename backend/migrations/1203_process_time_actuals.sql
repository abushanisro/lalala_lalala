-- ============================================================================
-- Migration 1203: measured cycle times, kept beside the estimates they are compared with
-- ============================================================================
-- Before: a part's cycle times were estimates only (process_cost_records.cycle_time, in seconds). A time measured on the shop floor
-- had nowhere to go, so no estimate could be compared with what the part really took, and nothing could be said of how close the
-- estimates are.
--
-- Now: process_time_actuals holds one measured cycle time of one operation of one part:
--   * which operation of which part (the applied line's name and machine class), where and at what batch size it was quoted;
--   * the estimate at the moment the measurement was recorded (estimated_cycle_sec), copied from the part's applied line by the
--     server, so a later re-costing does not rewrite what the measurement was compared with;
--   * the measured time (actual_cycle_sec), how it was measured (a time study, the machine's own log, an operator's report, a CAM
--     simulation), on how many parts, on which day and on which machine of the shop, with a note;
--   * who recorded it.
-- A measurement is a record: it is added and removed, never edited. The comparison and the accuracy figures are computed from these
-- rows when they are read (backend costing/shared/actuals/time-accuracy.ts); nothing is stored that could go stale.
--
-- Members of the part's organization read, add and remove its measurements; nobody else sees them. A row can only be added for a
-- part of the same organization, by the person adding it.
-- Idempotent.
-- Verify: SELECT count(*) FROM pg_policies WHERE tablename = 'process_time_actuals';  -- 3
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.process_time_actuals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  bom_item_id         uuid NOT NULL REFERENCES public.bom_items(id) ON DELETE CASCADE,
  operation           text NOT NULL CHECK (btrim(operation) <> '' AND char_length(operation) <= 200),
  machine_class       text CHECK (machine_class IS NULL OR char_length(machine_class) <= 100),
  machine_name        text CHECK (machine_name IS NULL OR char_length(machine_name) <= 200),
  location            text CHECK (location IS NULL OR char_length(location) <= 60),
  batch_size          numeric CHECK (batch_size IS NULL OR batch_size > 0),
  estimated_cycle_sec numeric(12, 4) NOT NULL CHECK (estimated_cycle_sec > 0),
  actual_cycle_sec    numeric(12, 4) NOT NULL CHECK (actual_cycle_sec > 0),
  source              text NOT NULL CHECK (source IN ('time_study', 'machine_log', 'operator_report', 'cam_simulation')),
  parts_measured      integer CHECK (parts_measured IS NULL OR parts_measured > 0),
  measured_on         date NOT NULL,
  shop_machine        text CHECK (shop_machine IS NULL OR char_length(shop_machine) <= 200),
  note                text CHECK (note IS NULL OR char_length(note) <= 1000),
  recorded_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.process_time_actuals IS
  'One measured cycle time of one operation of one part, with the estimate it was compared with when it was recorded. Added and removed, never edited.';
COMMENT ON COLUMN public.process_time_actuals.operation IS 'The applied cost line the time belongs to, by its name (process_cost_records.operation).';
COMMENT ON COLUMN public.process_time_actuals.machine_name IS 'The machine the estimate was made for.';
COMMENT ON COLUMN public.process_time_actuals.estimated_cycle_sec IS 'The applied line''s cycle time when the measurement was recorded, in seconds for one part. Copied by the server, never sent by the client.';
COMMENT ON COLUMN public.process_time_actuals.actual_cycle_sec IS 'The measured cycle time, in seconds for one part.';
COMMENT ON COLUMN public.process_time_actuals.source IS 'How the time was measured: time_study, machine_log, operator_report or cam_simulation.';
COMMENT ON COLUMN public.process_time_actuals.parts_measured IS 'How many parts the time is the mean of, when known.';
COMMENT ON COLUMN public.process_time_actuals.shop_machine IS 'The shop''s own machine the time was measured on, as the person names it.';

CREATE INDEX IF NOT EXISTS idx_process_time_actuals_item ON public.process_time_actuals (bom_item_id);
CREATE INDEX IF NOT EXISTS idx_process_time_actuals_organization ON public.process_time_actuals (organization_id, machine_class);

ALTER TABLE public.process_time_actuals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.process_time_actuals FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.process_time_actuals TO authenticated;
GRANT ALL ON public.process_time_actuals TO service_role;

DROP POLICY IF EXISTS process_time_actuals_select ON public.process_time_actuals;
CREATE POLICY process_time_actuals_select ON public.process_time_actuals FOR SELECT TO authenticated
  USING (organization_id IN (SELECT public.current_user_org_ids()));
-- Added by a member, in their own name, for a part of the same organization.
DROP POLICY IF EXISTS process_time_actuals_insert ON public.process_time_actuals;
CREATE POLICY process_time_actuals_insert ON public.process_time_actuals FOR INSERT TO authenticated
  WITH CHECK (
    organization_id IN (SELECT public.current_user_org_ids())
    AND recorded_by = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.bom_items i WHERE i.id = bom_item_id AND i.organization_id = process_time_actuals.organization_id)
  );
DROP POLICY IF EXISTS process_time_actuals_delete ON public.process_time_actuals;
CREATE POLICY process_time_actuals_delete ON public.process_time_actuals FOR DELETE TO authenticated
  USING (organization_id IN (SELECT public.current_user_org_ids()));

NOTIFY pgrst, 'reload schema';

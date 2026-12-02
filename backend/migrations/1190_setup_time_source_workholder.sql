-- ============================================================================
-- Migration 1190: allow setup_time_source = 'workholder'
--
-- A machined batch's setup is the larger of the machine's own setup time and
-- the install-and-remove time of the workholder its first setup is held in
-- (tblInstallingMillingWorkholders, tblInstallingTurningWorkholders): fitting
-- the holder is part of setting the machine up, and a holder that takes longer
-- to fit than the machine's setup allows (a 4-jaw chuck's 20 min on a lathe
-- that sets up in 15) is the setup. Such a line records source 'workholder',
-- so an applied quote says its setup time is the holder's, not the machine's.
--
-- Every value allowed before stays allowed: rows already written are history
-- and are not rewritten.
--
-- One DO block (the SQL editor runs statements one at a time). Idempotent.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'process_cost_records'::regclass
      AND conname = 'ck_pcr_setup_time_source_known'
  ) THEN
    ALTER TABLE process_cost_records DROP CONSTRAINT ck_pcr_setup_time_source_known;
  END IF;

  ALTER TABLE process_cost_records
    ADD CONSTRAINT ck_pcr_setup_time_source_known
    CHECK (setup_time_source IS NULL OR setup_time_source IN
           ('calculator', 'machine', 'operation_lookup', 'workholder', 'none', 'class_default'));

  RAISE NOTICE 'Migration 1190: ck_pcr_setup_time_source_known now allows workholder.';
END $$;

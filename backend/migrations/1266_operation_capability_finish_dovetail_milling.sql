-- ============================================================================
-- Migration 1266: an undercut (dovetail) groove's operation gets its tolerance capability
-- ============================================================================
-- operation_capability_process (staged by migration 882 from memory/Machining/lookup; migration 1120 added Obround Slot Milling)
-- names, for a machining operation, the row of tblGtolProcessCapabilities its tolerances are judged against. It has no row for
-- "Finish Dovetail Milling", the catalog's operation for an undercut groove (Finish Dovetail Milling//Slot on the mills, the 3 axis
-- lathes, MillTurn and Simultaneous Turning).
--
-- An undercut O-ring groove is recognised as a Slot of variant dovetail and cut by a dovetail mill in the part's CAM programs, and the
-- feature is now labelled by that operation (canonical-operation.ts). Without a link for it the groove's required tolerances are not
-- judged at all ("no operation with a capability on file makes a Slot (dovetail)"), and the Tolerance Editor states nothing for it.
--
-- This adds the one row, the project owner's decision of 2026-12-16 (as for Obround Slot Milling on 2026-11-23): the operation keeps
-- its own name and is judged by what Milling holds.
--   Operation "Finish Dovetail Milling", Capability Process "Milling", Basis "process family (user decision 2026-12-16)"
-- No cost moves by itself: a groove with no requirement of its own is held as before, and one required finer than Milling holds is
-- then said to need a finer operation instead of being left undecided.
--
-- The staged row stays consistent: the new row is appended to raw.rows, value (the row count) goes up by one, and notes says where
-- the row came from. raw.status, raw.columns and raw.source_files are unchanged.
--
-- Idempotent: the row is added only while the table has no "Finish Dovetail Milling" row. A database where migration 882 staged no
-- table is left as it is, with a notice. Listed in REFERENCE_DATA.json's exceptions.
-- ============================================================================

UPDATE machining_reference_data m
SET raw = jsonb_set(m.raw, '{rows}', (m.raw->'rows') || '[{"Operation":"Finish Dovetail Milling","Capability Process":"Milling","Basis":"process family (user decision 2026-12-16)"}]'::jsonb),
    value = (jsonb_array_length(m.raw->'rows') + 1)::text,
    notes = concat_ws('; ', m.notes, 'Finish Dovetail Milling -> Milling added by migration 1266 (user decision 2026-12-16)')
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'operation_capability_process'
  AND jsonb_typeof(m.raw->'rows') = 'array'
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(m.raw->'rows') r WHERE r->>'Operation' = 'Finish Dovetail Milling');

-- The check: where the table is staged, it links Finish Dovetail Milling to Milling, once.
DO $check$
DECLARE
  staged int;
  linked int;
BEGIN
  SELECT count(*) INTO staged FROM machining_reference_data
  WHERE category = 'lookup_table' AND source_version = '2026-03' AND key = 'operation_capability_process';
  IF staged = 0 THEN
    RAISE NOTICE 'Migration 1266: operation_capability_process is not staged in this database (migration 882); nothing to add';
    RETURN;
  END IF;

  SELECT count(*) INTO linked FROM machining_reference_data m
  WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'operation_capability_process'
    AND jsonb_typeof(m.raw->'rows') = 'array'
    AND (SELECT count(*) FILTER (WHERE r->>'Capability Process' = 'Milling') = 1 AND count(*) = 1
         FROM jsonb_array_elements(m.raw->'rows') r WHERE r->>'Operation' = 'Finish Dovetail Milling');
  IF linked <> staged THEN
    RAISE EXCEPTION 'Migration 1266 failed: operation_capability_process does not link Finish Dovetail Milling to Milling exactly once';
  END IF;
  RAISE NOTICE 'Migration 1266 OK: operation_capability_process links Finish Dovetail Milling to Milling';
END
$check$;

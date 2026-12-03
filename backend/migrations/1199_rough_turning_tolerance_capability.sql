-- ============================================================================
-- Migration 1199: a turned diameter's tolerances are judged against Turning
-- ============================================================================
-- On a machined part every feature is made by its own operation, and that operation's capability is what its tolerances are judged
-- against (feature-tolerance.service.ts). The operation is found by the feature (canonical-operation.ts), its capability by
-- operation_capability_process (migration 882).
--
-- A turned diameter (a Ring of variant outer_diameter) is made by Rough Turning, and the table has no row for it. So a tolerance on a
-- turned diameter was not judged at all ("no operation with a capability on file makes a Ring"): it was neither held nor sent to a
-- finer operation, whatever was asked of it. The capability table has had the process all along (Turning, IT6 at best), and the
-- company's rule names it (migration 1195: held from 0.005 mm, finer goes to grinding).
--
-- This links the operation to its process, as migration 1195 linked the slot, groove and cutout milling operations to Milling. A
-- turned diameter is then held by the lathe down to 0.005 mm, and finer than that it goes to the operations the catalog lists for a
-- Ring that hold it: cylindrical grinding (machining-need.ts leaves out the grinders that grind inside, or flats).
--
-- Idempotent: the link is added only while the staged table has no row for the operation. A database where migration 882 staged no
-- link table is left as it is, with a notice. Listed in REFERENCE_DATA.json's exceptions.
-- Verify: SELECT r FROM machining_reference_data m, jsonb_array_elements(m.raw->'rows') r
--         WHERE m.key = 'operation_capability_process' AND r->>'Operation' = 'Rough Turning';  -- one row, Capability Process "Turning".
-- ============================================================================

UPDATE machining_reference_data m
SET raw = jsonb_set(m.raw, '{rows}', (m.raw->'rows') || added.rows),
    value = (jsonb_array_length(m.raw->'rows') + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'Rough Turning -> Turning added by migration 1199 (process family)')
FROM (
  SELECT jsonb_agg(l.link) AS rows
  FROM machining_reference_data t,
       jsonb_array_elements('[
         {"Operation":"Rough Turning","Capability Process":"Turning","Basis":"process family (migration 1199)"}
       ]'::jsonb) AS l(link)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'operation_capability_process'
    AND jsonb_typeof(t.raw->'rows') = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw->'rows') r WHERE r->>'Operation' = l.link->>'Operation')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'operation_capability_process'
  AND jsonb_typeof(m.raw->'rows') = 'array'
  AND added.rows IS NOT NULL;

-- The check: where the link table is staged, Rough Turning is linked to Turning, once.
DO $check$
DECLARE
  staged int;
  linked int;
BEGIN
  SELECT count(*) INTO staged FROM machining_reference_data
  WHERE category = 'lookup_table' AND source_version = '2026-03' AND key = 'operation_capability_process';
  IF staged = 0 THEN
    RAISE NOTICE 'Migration 1199: operation_capability_process is not staged in this database (migration 882); no link added';
    RETURN;
  END IF;

  SELECT count(*) INTO linked FROM machining_reference_data m, jsonb_array_elements(m.raw->'rows') r
  WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'operation_capability_process'
    AND r->>'Operation' = 'Rough Turning' AND r->>'Capability Process' = 'Turning';
  IF linked <> staged THEN
    RAISE EXCEPTION 'Migration 1199 failed: operation_capability_process does not link Rough Turning to Turning exactly once';
  END IF;
  RAISE NOTICE 'Migration 1199 OK: a turned diameter is judged against Turning';
END
$check$;

-- ============================================================================
-- Migration 1198: the company's rule names the other operations of a machining centre and a lathe
-- ============================================================================
-- The project owner's rule of 2026-12-03 (migration 1195):
--   "up to 10 to 5 micron is possible on a VMC (3, 4 and 5 axis mills) and in turning; finer than 5 goes to grinding."
--
-- Migration 1195 staged it for milling, fine milling, reaming, boring and turning, and said that a requirement finer than 0.005 mm is
-- then held only by grinding, honing and lapping. That was not so. The reference (tblGtolProcessCapabilities) grades four more
-- operations of the same machines finer than 0.005 mm, and the rule did not name them:
--   Gun Drilling      IT5  (+/-0.004 mm on a 16 mm hole)
--   Tapping           IT3
--   Rotary Broaching  IT5
--   Plunging          IT6  (+/-0.003 mm on a 3 mm feature)
-- So a bore asked to +/-0.004 mm was judged held by gun drilling, on the mill, and priced as a gun-drilled hole: the opposite of the
-- rule. Each of the four is an operation of a machining centre or a lathe, and each is a finishing candidate of a feature
-- (operation_capability_process links an operation of its own name to it).
--
-- They are added to the rule's table with the same 0.005 mm. As for the first five, the rule is read both ways for a requirement in
-- mm (process-capability.ts): held from 0.005 mm, not held finer. Nothing else is named: the other cutting capabilities operations
-- are linked to (Milling IT9, Jig Boring IT8, Shaping IT10, Drilling IT11, Polygon Turning IT13) are coarser than 0.005 mm at every
-- size, and grinding, honing, lapping, jig grinding and wire EDM are not operations of a machining centre or a lathe.
--
-- Idempotent: a row is added only while the staged table has none for its process. The table is the one migration 1195 staged; a
-- database without it fails the check below. Listed in REFERENCE_DATA.json's exceptions.
-- Verify: SELECT r->>'Process', r->>'Held From (mm)' FROM machining_reference_data m, jsonb_array_elements(m.raw->'rows') r
--         WHERE m.key = 'company_tolerance_capability';  -- nine rule rows at 0.005, two tier rows at 0.002.
-- ============================================================================

UPDATE machining_reference_data m
SET raw = jsonb_set(m.raw, '{rows}', (m.raw->'rows') || added.rows),
    value = (jsonb_array_length(m.raw->'rows') + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'Gun Drilling, Tapping, Rotary Broaching, Plunging added by migration 1198 (operations of a machining centre and a lathe)')
FROM (
  SELECT jsonb_agg(l.rule) AS rows
  FROM machining_reference_data t,
       jsonb_array_elements('[
         {"Process": "Gun Drilling",     "Held From (mm)": 0.005, "Basis": "project owner''s rule 2026-12-03: an operation of a machining centre or a lathe (migration 1198)"},
         {"Process": "Tapping",          "Held From (mm)": 0.005, "Basis": "project owner''s rule 2026-12-03: an operation of a machining centre or a lathe (migration 1198)"},
         {"Process": "Rotary Broaching", "Held From (mm)": 0.005, "Basis": "project owner''s rule 2026-12-03: an operation of a machining centre or a lathe (migration 1198)"},
         {"Process": "Plunging",         "Held From (mm)": 0.005, "Basis": "project owner''s rule 2026-12-03: an operation of a machining centre or a lathe (migration 1198)"}
       ]'::jsonb) AS l(rule)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'company_tolerance_capability'
    AND jsonb_typeof(t.raw->'rows') = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw->'rows') r WHERE r->>'Process' = l.rule->>'Process')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'company_tolerance_capability'
  AND jsonb_typeof(m.raw->'rows') = 'array'
  AND added.rows IS NOT NULL;

-- The check: each of the four is in the rule once, at 0.005 mm, and is no tier row.
DO $check$
DECLARE
  ruled int;
BEGIN
  SELECT count(*) INTO ruled FROM machining_reference_data m, jsonb_array_elements(m.raw->'rows') r
  WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'company_tolerance_capability'
    AND r->>'Process' IN ('Gun Drilling', 'Tapping', 'Rotary Broaching', 'Plunging')
    AND (r->>'Held From (mm)')::numeric = 0.005 AND NOT (r ? 'Validated In');
  IF ruled IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'Migration 1198 failed: company_tolerance_capability names % of Gun Drilling, Tapping, Rotary Broaching and Plunging at 0.005 mm, expected each once', ruled;
  END IF;
  RAISE NOTICE 'Migration 1198 OK: gun drilling, tapping, rotary broaching and plunging hold from 0.005 mm, as the other operations of the machine do';
END
$check$;

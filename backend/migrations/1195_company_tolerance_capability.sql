-- ============================================================================
-- Migration 1195: the company's own rule for what a machining centre and a lathe hold
-- ============================================================================
-- The reference grades what each process holds by ISO 286 (tblGtolProcessCapabilities): milling at IT9, fine milling at IT7, so a
-- tolerance of +/-0.01 mm on a 50 mm feature reads as beyond the mill and calls for grinding. The project owner's rule of 2026-12-03
-- is the shop's own:
--   "up to 10 to 5 micron is possible on a VMC (3, 4 and 5 axis mills) and in turning; finer than 5 goes to grinding."
--
-- 1. The rule, staged as a table of its own (company_tolerance_capability). It is not reference data (memory/ has no such rule), and
--    it is read on top of the reference (process-capability.ts resolveCompanyCapability): for each process it names, a requirement in
--    mm is held from "Held From (mm)" and not held finer, whatever its grade works out to at the feature's size. The processes are the
--    operations of a machining centre and a lathe: milling, fine milling, reaming and boring on the mill, turning on the lathe. A
--    requirement finer than 0.005 mm is then held only by a process the reference grades finer and the rule does not name (grinding,
--    honing, lapping), which is what the rule says. Drilling is not named: a drilled hole with a tolerance the drill does not hold is
--    reamed or bored, on the same machine. Roughness and bend angles are not in mm and stay with the reference alone.
--    Published figures agree with the order of it: precision CNC milling and turning about +/-0.005 mm, grinding +/-0.002 to 0.005 mm.
--    The value is the owner's and is changed by a new migration, never in code.
--
--    The ultra-precision grinding tier is in the same table (the owner's decision of 2026-12-03: "add +/-0.002 mm as an ultra-precision
--    capability tier, conditional on validated machine/process capability; do not assume every grinder can achieve it"). The reference
--    grades surface grinding IT5 (+/-0.0055 mm at 32 mm), so a tolerance finer than the mill's 0.005 mm often found no process at all.
--    A tier row names where the shop's grinding is validated to it ("Validated In", a list of scenario locations) and applies there
--    only, on top of the reference and never in place of it. The lists are staged EMPTY: no grinder is assumed to hold 0.002 mm. Where
--    the tier is not validated the reference stands, and a requirement the tier would hold says so, for review. A location is added by
--    a new migration when its grinding has been validated. The figure is the published one for precision grinding (+/-0.002 mm).
--
-- 2. Three milling operations get their tolerance capability. operation_capability_process (migration 882; 1120 added Obround Slot
--    Milling) has no row for the operations a slot, a groove and a cutout are milled by (canonical-operation.ts: Slot Milling, Groove
--    Milling, Perimeter Milling), so a tolerance on one of them was not judged at all ("no operation with a capability on file").
--    They are linked to Milling, the capability of their process family, as migration 1120 linked the keyway's operation. On a cast,
--    forged or pressed part they join Rough Milling as milling operations that can finish such a feature; the machining priced after
--    those processes has no calculator for either, so no cost moves.
--
-- Idempotent: the table is inserted once and never overwritten; a link is added only while the staged table has no row for the
-- operation. A database where migration 882 staged no link table is left as it is, with a notice. Listed in REFERENCE_DATA.json's
-- exceptions.
-- Verify: SELECT raw->'rows' FROM machining_reference_data WHERE key = 'company_tolerance_capability';  -- five rule rows at 0.005, two
--         tier rows at 0.002 with "Validated In": [].
-- ============================================================================

INSERT INTO machining_reference_data (category, source_region, source_version, key, value, notes, raw)
VALUES (
  'lookup_table', 'USA', '2026-03', 'company_tolerance_capability', '7',
  'The company''s own rule (project owner, 2026-12-03): the finest tolerance in mm the operations of a machining centre and a lathe hold; finer goes to grinding. And the ultra-precision grinding tier, which applies only where it is validated',
  '{"table_name": "company_tolerance_capability", "columns": ["Process", "Held From (mm)", "Validated In", "Basis"], "rows": [
    {"Process": "Milling",      "Held From (mm)": 0.005, "Basis": "project owner''s rule 2026-12-03: 10 to 5 micron on a VMC (3, 4 and 5 axis mills)"},
    {"Process": "Milling Fine", "Held From (mm)": 0.005, "Basis": "project owner''s rule 2026-12-03: 10 to 5 micron on a VMC (3, 4 and 5 axis mills)"},
    {"Process": "Reaming",      "Held From (mm)": 0.005, "Basis": "project owner''s rule 2026-12-03: 10 to 5 micron on a VMC (3, 4 and 5 axis mills)"},
    {"Process": "Boring",       "Held From (mm)": 0.005, "Basis": "project owner''s rule 2026-12-03: 10 to 5 micron on a VMC (3, 4 and 5 axis mills)"},
    {"Process": "Turning",      "Held From (mm)": 0.005, "Basis": "project owner''s rule 2026-12-03: 10 to 5 micron in turning"},
    {"Process": "Surface Grinding",     "Held From (mm)": 0.002, "Validated In": [], "Basis": "ultra-precision tier, project owner''s decision 2026-12-03: only where the shop''s grinding is validated to it; published precision grinding +/-0.002 mm"},
    {"Process": "Cylindrical Grinding", "Held From (mm)": 0.002, "Validated In": [], "Basis": "ultra-precision tier, project owner''s decision 2026-12-03: only where the shop''s grinding is validated to it; published precision grinding +/-0.002 mm"}
  ]}'::jsonb
)
ON CONFLICT (category, source_region, source_version, key) DO NOTHING;

UPDATE machining_reference_data m
SET raw = jsonb_set(m.raw, '{rows}', (m.raw->'rows') || added.rows),
    value = (jsonb_array_length(m.raw->'rows') + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'Slot Milling, Groove Milling, Perimeter Milling -> Milling added by migration 1195 (process family)')
FROM (
  SELECT jsonb_agg(l.link) AS rows
  FROM machining_reference_data t,
       jsonb_array_elements('[
         {"Operation":"Slot Milling","Capability Process":"Milling","Basis":"process family (migration 1195)"},
         {"Operation":"Groove Milling","Capability Process":"Milling","Basis":"process family (migration 1195)"},
         {"Operation":"Perimeter Milling","Capability Process":"Milling","Basis":"process family (migration 1195)"}
       ]'::jsonb) AS l(link)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'operation_capability_process'
    AND jsonb_typeof(t.raw->'rows') = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw->'rows') r WHERE r->>'Operation' = l.link->>'Operation')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'operation_capability_process'
  AND jsonb_typeof(m.raw->'rows') = 'array'
  AND added.rows IS NOT NULL;

-- The check: the table is staged with its seven rows, and where the link table is staged each of the three operations is linked to
-- Milling, once.
DO $check$
DECLARE
  ruled int;
  staged int;
  linked int;
BEGIN
  SELECT jsonb_array_length(raw->'rows') INTO ruled FROM machining_reference_data
  WHERE category = 'lookup_table' AND source_version = '2026-03' AND key = 'company_tolerance_capability';
  IF ruled IS DISTINCT FROM 7 THEN
    RAISE EXCEPTION 'Migration 1195 failed: company_tolerance_capability holds % rows, expected 7', ruled;
  END IF;

  SELECT count(*) INTO staged FROM machining_reference_data
  WHERE category = 'lookup_table' AND source_version = '2026-03' AND key = 'operation_capability_process';
  IF staged = 0 THEN
    RAISE NOTICE 'Migration 1195: operation_capability_process is not staged in this database (migration 882); no link added';
    RETURN;
  END IF;

  SELECT count(*) INTO linked FROM machining_reference_data m, jsonb_array_elements(m.raw->'rows') r
  WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'operation_capability_process'
    AND r->>'Operation' IN ('Slot Milling', 'Groove Milling', 'Perimeter Milling') AND r->>'Capability Process' = 'Milling';
  IF linked <> 3 * staged THEN
    RAISE EXCEPTION 'Migration 1195 failed: operation_capability_process does not link Slot Milling, Groove Milling and Perimeter Milling to Milling exactly once each';
  END IF;
  RAISE NOTICE 'Migration 1195 OK: the company rule is staged, and slots, grooves and cutouts are judged against Milling';
END
$check$;

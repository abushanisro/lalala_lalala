-- ============================================================================
-- Migration 1269: how long one check with a measuring instrument takes (provisional figures)
-- ============================================================================
-- Before: a machined part's inspection was timed by its batch alone (60 s for the sampled parts of a batch, migration 1151), whatever
-- its drawing asked to be measured. The instruments an inspection plan chooses (inspection_instruments, migration 1204) had no time,
-- so a part with forty dimensions and a part with four were inspected in the same time.
--
-- Now: inspection_check_times, staged as a lookup table in machining_reference_data, gives the time of one check for an instrument:
--   * "Seconds Per Check": the time to measure one dimension with it, the instrument in hand;
--   * "Status": "published" where the figure is a published work-measurement value, "estimate" where it is an engineering estimate;
--   * "Basis" and "Source": the figure in words and where it comes from.
-- Every row is PROVISIONAL: the figures are the ones the sheet-metal check table already holds (inspection_operation_defaults,
-- migrations 423 and 1163), taken over until the costing engineer gives the times of a machined part's inspection. An instrument
-- with no row has no time on file: a check with it is listed as not timed, never given another instrument's figure. Six of the
-- eleven instruments have none: Three-point internal micrometer, Dial bore gauge, Air gauge, Linear height gauge, Surface roughness
-- tester and Roundness measuring machine.
--
-- Idempotent: the table is inserted once and never overwritten; a shop replaces a row by a new migration, never in code. Listed in
-- REFERENCE_DATA.json's exceptions (memory/ holds no check times).
-- Verify: SELECT key, value FROM machining_reference_data WHERE key = 'inspection_check_times';  -- 4
-- ============================================================================

BEGIN;

INSERT INTO machining_reference_data (category, source_region, source_version, key, value, notes, raw)
VALUES (
  'lookup_table', 'USA', '2026-03', 'inspection_check_times', '4',
  'The time of one check with a measuring instrument. PROVISIONAL: the figures of the sheet-metal check table (inspection_operation_defaults), until the costing engineer gives the times of a machined part''s inspection. An instrument with no row has no time on file.',
  '{"table_name": "inspection_check_times", "columns": ["Instrument", "Seconds Per Check", "Status", "Basis", "Source"], "rows": [
    {"Instrument": "Digital caliper", "Seconds Per Check": 5.76, "Status": "published",
     "Basis": "BasicMOST measure M16, calipers to 12 in: 160 TMU = 5.76 s",
     "Source": "Zandin, MOST Work Measurement Systems (a secondary copy of the measure card); the sheet-metal dimension check of inspection_operation_defaults (migration 1163)"},
    {"Instrument": "Outside micrometer", "Seconds Per Check": 15.12, "Status": "published",
     "Basis": "BasicMOST measure M42, micrometer to 4 in on an outside diameter: 420 TMU = 15.12 s",
     "Source": "Zandin, MOST Work Measurement Systems (a secondary copy of the measure card); the sheet-metal thickness check of inspection_operation_defaults (migration 1163)"},
    {"Instrument": "Height gauge", "Seconds Per Check": 9.0, "Status": "estimate",
     "Basis": "A dimension taken with a height gauge: 9 s, an engineering estimate with no published time behind it",
     "Source": "inspection_operation_defaults (migration 423), the height gauge method of a dimension"},
    {"Instrument": "Coordinate measuring machine", "Seconds Per Check": 15.0, "Status": "estimate",
     "Basis": "A dimension probed on a coordinate measuring machine: 15 s, an engineering estimate with no published time behind it",
     "Source": "inspection_operation_defaults (migration 423), the coordinate measuring machine method of a dimension"}
  ]}'::jsonb
)
ON CONFLICT (category, source_region, source_version, key) DO NOTHING;

COMMIT;

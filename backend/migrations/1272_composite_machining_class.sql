-- ============================================================================
-- Migration 1272: fibre composites get a machining class of their own
-- ============================================================================
-- A composite part laid up as a flat stack is machined to its shape, and CAM had no class to time that cut in: material_machining_class
-- (migration 1200) gave the Composites type no class ("no cutting data on file"). The reference has the cutting data under cut code 60.0,
-- the code every carbon and glass prepreg of raw_materials carries:
--   milling   tblMilling     Virtual Flat End Mill, Carbide, cut code 60.0 (HB 16): 128.4 m/min, 0.14655 mm per tooth, 3 teeth
--   drilling  tblDrilling    Virtual Drill, Carbide, cut code 60.0: 150 m/min solid; 0.1 mm/rev to 19.9 mm, 0.12 from 20, 0.152 at 60
-- (memory/Machining/lookup/tblMilling_partial.csv and tblDrilling__materials.csv). The workbook (migration 1137) tabulates no composite.
--
-- 1. The class composite, mapped to two workbook rows named for the cut code (tblCuttingMaterialGroup), and those rows:
--      tblMillingConditions  FIBRE COMPOSITE (CUT CODE 60.0)  128.4 to 128.4 m/min, 0.14655 to 0.14655 mm per tooth
--      tblDrillReamData      FIBRE COMPOSITE (CUT CODE 60.0)  Drilling, 150 m/min, by diameter 0.1 to 19.9 mm 0.1 mm/rev,
--                            20 to 59.9 mm 0.12, 60 mm 0.152 (each band the reference's feed at its lower bound)
--    No turning or HSS group: the reference has none for cut code 60.0, so a composite is not turned or tapped.
--
-- 2. The Composites type is the class composite (material_machining_class), in place of its row with no class.
--
-- 3. The three baseline tables keyed by class get a row, scaled from aluminium as migration 1201 scaled the cast irons:
--      tblMillingRemovalRate  60 000 x (128.4 x 0.14655) / (450 x 0.15) = 16 727 mm3/min
--      tblMillingFinishing    aluminium's cutter (10 mm, 3 teeth, 0.008 feed per tooth per diameter), its 183 m/min scaled by the
--                             milling speed: 183 x 128.4 / 450 = 52.2 m/min
--      tblMachiningMinWall    the plastics' figures (1.5 mm recommended, 1.0 mm feasible): the non-metal class on file.
--
-- Idempotent: a row is added only while its table has none for it. Listed in REFERENCE_DATA.json's exceptions.
-- ============================================================================

UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'composite added by migration 1272')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"MaterialClass": "composite", "DrillReamMaterial": "FIBRE COMPOSITE (CUT CODE 60.0)", "MillingMaterial": "FIBRE COMPOSITE (CUT CODE 60.0)", "CorraxData": false}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblCuttingMaterialGroup' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'MaterialClass' = n.r->>'MaterialClass')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblCuttingMaterialGroup' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'cut code 60.0 composite added by migration 1272 (tblMilling)')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"WorkMaterial": "FIBRE COMPOSITE (CUT CODE 60.0)", "SpeedMinMPerMin": 128.4, "SpeedMaxMPerMin": 128.4, "FeedPerToothMinMm": 0.14655, "FeedPerToothMaxMm": 0.14655}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblMillingConditions' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'WorkMaterial' = n.r->>'WorkMaterial')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblMillingConditions' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'cut code 60.0 composite added by migration 1272 (tblDrilling)')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"WorkMaterial": "FIBRE COMPOSITE (CUT CODE 60.0)", "Operation": "Drilling", "SpeedMinMPerMin": 150, "SpeedMaxMPerMin": 150, "DiameterMinMm": 0.1, "DiameterMaxMm": 19.9, "FeedMmPerRev": 0.1},
    {"WorkMaterial": "FIBRE COMPOSITE (CUT CODE 60.0)", "Operation": "Drilling", "SpeedMinMPerMin": 150, "SpeedMaxMPerMin": 150, "DiameterMinMm": 20, "DiameterMaxMm": 59.9, "FeedMmPerRev": 0.12},
    {"WorkMaterial": "FIBRE COMPOSITE (CUT CODE 60.0)", "Operation": "Drilling", "SpeedMinMPerMin": 150, "SpeedMaxMPerMin": 150, "DiameterMinMm": 60, "DiameterMaxMm": 60, "FeedMmPerRev": 0.152}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblDrillReamData' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'WorkMaterial' = n.r->>'WorkMaterial')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblDrillReamData' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'composite added by migration 1272 (scaled from aluminium by the milling speed x feed of cut code 60.0)')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"MaterialClass": "composite", "RemovalRateMm3PerMin": 16727}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblMillingRemovalRate' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'MaterialClass' = n.r->>'MaterialClass')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblMillingRemovalRate' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'composite added by migration 1272 (aluminium''s cutter, its speed scaled by the milling speed of cut code 60.0)')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"MaterialClass": "composite", "Teeth": 3, "ToolDiameterMm": 10, "CuttingSpeedMPerMin": 52.2, "FeedPerToothPerDiameter": 0.008}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblMillingFinishing' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'MaterialClass' = n.r->>'MaterialClass')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblMillingFinishing' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'composite added by migration 1272 (the plastics'' figures)')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"MaterialClass": "composite", "RecommendedMinWallMm": 1.5, "FeasibleMinWallMm": 1.0}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblMachiningMinWall' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'MaterialClass' = n.r->>'MaterialClass')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblMachiningMinWall' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

UPDATE machining_reference_data m
SET raw = jsonb_set(m.raw, '{rows}', (
      SELECT coalesce(jsonb_agg(
        CASE WHEN r->>'Material Type' = 'Composites' AND r->>'Machining Class' IS NULL
          THEN r || '{"Machining Class": "composite", "Basis": "fibre composite: cut code 60.0 of tblMilling and tblDrilling (migration 1272)"}'::jsonb
          ELSE r END), '[]'::jsonb)
      FROM jsonb_array_elements(m.raw->'rows') r)),
    notes = concat_ws('; ', m.notes, 'the Composites type given the class composite by migration 1272')
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'material_machining_class'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.raw->'rows') r WHERE r->>'Material Type' = 'Composites' AND r->>'Machining Class' IS NULL);

DO $check$
DECLARE
  tbl text;
  found int;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['tblCuttingMaterialGroup', 'tblMillingRemovalRate', 'tblMillingFinishing', 'tblMachiningMinWall'] LOOP
    SELECT count(*) INTO found FROM machining_reference_data m, jsonb_array_elements(m.raw) r
    WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = tbl AND r->>'MaterialClass' = 'composite';
    IF found > 1 THEN
      RAISE EXCEPTION 'Migration 1272 failed: % holds % rows for composite, expected one', tbl, found;
    END IF;
  END LOOP;
END
$check$;

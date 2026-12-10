-- ============================================================================
-- Migration 1201: the cast irons and magnesium get machining classes of their own
-- ============================================================================
-- Migration 1200 made a material's machining class its database record's, and said which types had no class of their own yet. A
-- grey, ductile or malleable iron and a magnesium alloy were still machined by their NAME: as mild steel mostly, and a grey iron
-- "Grade 20" as titanium, because its name holds "Grade 2".
--
-- Their cutting data has been in the reference all along. The machining workbook (migration 1137) tabulates
--   turning and HSS hole making   "Cast iron: grey, Ductile, Malleable" and "Magnesium alloys"       (tblTurningConditions, tblHssHoleSpeeds)
--   drilling, reaming and milling six cast irons by their matrix, and "MAGNESIUM ALLOY"               (tblDrillReamData, tblMillingConditions)
-- and no class reached those rows: the map from a class to the workbook's own material names (tblCuttingMaterialGroup) had seven rows.
--
-- 1. Seven classes, named as the workbook tabulates them, each mapped to the workbook rows it is (tblCuttingMaterialGroup):
--      gray_iron_ferritic, gray_iron_pearlitic, ductile_iron_ferritic, ductile_iron_martensitic, malleable_iron_ferritic,
--      malleable_iron_martensitic, magnesium
--
-- 2. Which material is which class (material_machining_class). raw_materials tells the kinds of one type apart by cut code, and the
--    hardness its rows carry agrees with the workbook's split:
--      Gray Iron            8.1 (ASTM classes 20 and 25, HB 180) ferritic       8.2 (classes 30 to 50, HB 220) pearlitic
--      Ductile Iron         9.1 (HB 160) ferritic                               9.2 (HB 250) martensitic and pearlitic-martensitic
--      Malleable Cast Iron  7.1 and 7.2 (HB 130 to 250) ferritic and pearlitic  7.3 (JMB 700-2, 800-1) tempered martensite
--      Magnesium            magnesium
--    A material of the type with another cut code, or none, is the kind most of the type's materials are.
--
-- 3. The three baseline tables keyed by class get a row for each (they had the seven original classes only), so nothing about the
--    new classes is a gap:
--      tblMillingRemovalRate   the rate of the staged class nearest to it (mild steel for the irons, aluminium for magnesium), scaled
--                              by the workbook's own milling data: (mean speed x mean feed per tooth) of its row over that of the
--                              nearest class's row. Grey iron ferritic: 12 000 x (103 x 0.115) / (90 x 0.115) = 13 700 mm3/min.
--      tblMillingFinishing     the nearest class's finishing cutter and speed, the speed scaled by the workbook's mean milling speed
--                              the same way; the feed per tooth is the nearest class's where the workbook feeds the material as it
--                              feeds that class, and the 0.004 of the harder classes where it feeds it as it feeds them (0.05 to 0.1).
--      tblMachiningMinWall     the metals' figures (0.8 mm recommended, 0.5 mm feasible): the published design guides state one
--                              figure for metals and none by alloy.
--    They are eMithran baselines, as the rows they join are; the scaling uses reference data only.
--
-- The representative hardness and cut-code family of each class, and its thread engagement, are in code beside the original seven
-- (machining-material-hardness.ts, cost-machining-engine.ts THREAD_ENGAGEMENT).
--
-- Not here: zinc, lead and the nickel and cobalt high-temperature alloys. The workbook has their drilling, reaming and milling rows
-- and no turning or HSS group, so a class for them would leave turning and tapping unpriced. Composites have no cutting data at all.
--
-- Idempotent: a row is added to a table only while it has none for the class; the four types' rows of material_machining_class are
-- replaced only while Gray Iron still has no class. Listed in REFERENCE_DATA.json's exceptions.
-- ============================================================================

-- 1. Each class's workbook rows.
UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'cast irons and magnesium added by migration 1201')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"MaterialClass": "gray_iron_ferritic",         "TurningGroup": "Cast iron: grey, Ductile, Malleable", "HssGroup": "Cast iron: grey, Ductile, Malleable", "DrillReamMaterial": "CAST IRON-GRAY FERRITIC & FERRITIC-PEARLITIC",          "MillingMaterial": "CAST IRON-GRAY FERRITIC & FERRITIC-PEARLITIC",          "CorraxData": false},
    {"MaterialClass": "gray_iron_pearlitic",        "TurningGroup": "Cast iron: grey, Ductile, Malleable", "HssGroup": "Cast iron: grey, Ductile, Malleable", "DrillReamMaterial": "CAST IRON-GRAY PEARLITIC",                               "MillingMaterial": "CAST IRON-GRAY PEARLITIC",                               "CorraxData": false},
    {"MaterialClass": "ductile_iron_ferritic",      "TurningGroup": "Cast iron: grey, Ductile, Malleable", "HssGroup": "Cast iron: grey, Ductile, Malleable", "DrillReamMaterial": "CAST IRON-DUCTILE FERRITIC & FERRITIC-PEARLITIC",       "MillingMaterial": "CAST IRON-DUCTILE FERRITIC & FERRITIC-PEARLITIC",       "CorraxData": false},
    {"MaterialClass": "ductile_iron_martensitic",   "TurningGroup": "Cast iron: grey, Ductile, Malleable", "HssGroup": "Cast iron: grey, Ductile, Malleable", "DrillReamMaterial": "CAST IRON-DUCTILE MARTENSITIC & PEARLITIC-MARTENSITIC", "MillingMaterial": "CAST IRON-DUCTILE MARTENSITIC & PEARLITIC-MARTENSITIC", "CorraxData": false},
    {"MaterialClass": "malleable_iron_ferritic",    "TurningGroup": "Cast iron: grey, Ductile, Malleable", "HssGroup": "Cast iron: grey, Ductile, Malleable", "DrillReamMaterial": "CAST IRON-MALLEABLE FERRITIC & PEARLITIC",               "MillingMaterial": "CAST IRON-MALLEABLE FERRITIC & PEARLITIC",               "CorraxData": false},
    {"MaterialClass": "malleable_iron_martensitic", "TurningGroup": "Cast iron: grey, Ductile, Malleable", "HssGroup": "Cast iron: grey, Ductile, Malleable", "DrillReamMaterial": "CAST IRON-MALLEABLE TEMPERED MARTENSITE",                "MillingMaterial": "CAST IRON-MALLEABLE TEMPERED MARTENSITE",                "CorraxData": false},
    {"MaterialClass": "magnesium",                  "TurningGroup": "Magnesium alloys",                    "HssGroup": "Magnesium alloys",                    "DrillReamMaterial": "MAGNESIUM ALLOY",                                        "MillingMaterial": "MAGNESIUM ALLOY",                                        "CorraxData": false}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblCuttingMaterialGroup' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'MaterialClass' = n.r->>'MaterialClass')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblCuttingMaterialGroup' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

-- 3a. The milling removal rate of each class.
UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'cast irons and magnesium added by migration 1201 (scaled from mild steel and aluminium by the workbook''s milling speed x feed)')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"MaterialClass": "gray_iron_ferritic",         "RemovalRateMm3PerMin": 13700},
    {"MaterialClass": "gray_iron_pearlitic",        "RemovalRateMm3PerMin": 5500},
    {"MaterialClass": "ductile_iron_ferritic",      "RemovalRateMm3PerMin": 13000},
    {"MaterialClass": "ductile_iron_martensitic",   "RemovalRateMm3PerMin": 10000},
    {"MaterialClass": "malleable_iron_ferritic",    "RemovalRateMm3PerMin": 12000},
    {"MaterialClass": "malleable_iron_martensitic", "RemovalRateMm3PerMin": 4800},
    {"MaterialClass": "magnesium",                  "RemovalRateMm3PerMin": 44700}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblMillingRemovalRate' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'MaterialClass' = n.r->>'MaterialClass')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblMillingRemovalRate' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

-- 3b. The finishing cutter of each class.
UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'cast irons and magnesium added by migration 1201 (the nearest class''s cutter, its speed scaled by the workbook''s milling speed)')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"MaterialClass": "gray_iron_ferritic",         "ToolDiameterMm": 10, "Teeth": 4, "CuttingSpeedMPerMin": 87,  "FeedPerToothPerDiameter": 0.008},
    {"MaterialClass": "gray_iron_pearlitic",        "ToolDiameterMm": 10, "Teeth": 4, "CuttingSpeedMPerMin": 53,  "FeedPerToothPerDiameter": 0.004},
    {"MaterialClass": "ductile_iron_ferritic",      "ToolDiameterMm": 10, "Teeth": 4, "CuttingSpeedMPerMin": 82,  "FeedPerToothPerDiameter": 0.008},
    {"MaterialClass": "ductile_iron_martensitic",   "ToolDiameterMm": 10, "Teeth": 4, "CuttingSpeedMPerMin": 63,  "FeedPerToothPerDiameter": 0.008},
    {"MaterialClass": "malleable_iron_ferritic",    "ToolDiameterMm": 10, "Teeth": 4, "CuttingSpeedMPerMin": 76,  "FeedPerToothPerDiameter": 0.008},
    {"MaterialClass": "malleable_iron_martensitic", "ToolDiameterMm": 10, "Teeth": 4, "CuttingSpeedMPerMin": 46,  "FeedPerToothPerDiameter": 0.004},
    {"MaterialClass": "magnesium",                  "ToolDiameterMm": 10, "Teeth": 3, "CuttingSpeedMPerMin": 136, "FeedPerToothPerDiameter": 0.008}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblMillingFinishing' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'MaterialClass' = n.r->>'MaterialClass')
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblMillingFinishing' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

-- 3c. The minimum wall of each class: the metals' figures.
UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'cast irons and magnesium added by migration 1201 (the metals'' figures)')
FROM (
  SELECT jsonb_agg(jsonb_build_object('MaterialClass', c.cls, 'RecommendedMinWallMm', 0.8, 'FeasibleMinWallMm', 0.5)) AS rows
  FROM machining_reference_data t,
       unnest(ARRAY['gray_iron_ferritic', 'gray_iron_pearlitic', 'ductile_iron_ferritic', 'ductile_iron_martensitic', 'malleable_iron_ferritic', 'malleable_iron_martensitic', 'magnesium']) AS c(cls)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblMachiningMinWall' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw) e WHERE e->>'MaterialClass' = c.cls)
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblMachiningMinWall' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

-- 2. Which material is which class: the four types' rows of material_machining_class, in place of the rows that said they had none.
UPDATE machining_reference_data m
SET raw = jsonb_set(
      jsonb_set(m.raw, '{rows}', (
        SELECT coalesce(jsonb_agg(r), '[]'::jsonb) FROM jsonb_array_elements(m.raw->'rows') r
        WHERE r->>'Material Type' IS NULL OR r->>'Material Type' NOT IN ('Gray Iron', 'Ductile Iron', 'Malleable Cast Iron', 'Magnesium')
      ) || '[
        {"Material Type": "Gray Iron",                              "Machining Class": "gray_iron_pearlitic",        "Basis": "grey iron with another cut code, or none: pearlitic, as most grey irons of the database are"},
        {"Material Type": "Gray Iron",           "Cut Code": 8.1,   "Machining Class": "gray_iron_ferritic",         "Basis": "cut code 8.1: ASTM classes 20 and 25, ferritic and ferritic-pearlitic grey iron (HB 180)"},
        {"Material Type": "Gray Iron",           "Cut Code": 8.2,   "Machining Class": "gray_iron_pearlitic",        "Basis": "cut code 8.2: ASTM classes 30 to 50, pearlitic grey iron (HB 220)"},
        {"Material Type": "Ductile Iron",                           "Machining Class": "ductile_iron_ferritic",      "Basis": "ductile iron with another cut code, or none: ferritic, as most ductile irons of the database are"},
        {"Material Type": "Ductile Iron",        "Cut Code": 9.1,   "Machining Class": "ductile_iron_ferritic",      "Basis": "cut code 9.1: ferritic and ferritic-pearlitic ductile iron (HB 160)"},
        {"Material Type": "Ductile Iron",        "Cut Code": 9.2,   "Machining Class": "ductile_iron_martensitic",   "Basis": "cut code 9.2: martensitic and pearlitic-martensitic ductile iron (HB 250)"},
        {"Material Type": "Malleable Cast Iron",                    "Machining Class": "malleable_iron_ferritic",    "Basis": "malleable iron of cut codes 7.1 and 7.2, another code, or none: ferritic and pearlitic (HB 130 to 250)"},
        {"Material Type": "Malleable Cast Iron", "Cut Code": 7.3,   "Machining Class": "malleable_iron_martensitic", "Basis": "cut code 7.3: tempered martensite malleable iron (JMB 700-2, JMB 800-1)"},
        {"Material Type": "Magnesium",                              "Machining Class": "magnesium",                  "Basis": "magnesium alloys (cut code 30.21)"}
      ]'::jsonb),
      '{columns}', '["Material Type", "Material Class", "Cut Code", "Cut Code Family", "Machining Class", "Basis"]'::jsonb),
    notes = concat_ws('; ', m.notes, 'the cast irons and magnesium given classes by migration 1201')
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'material_machining_class'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.raw->'rows') r WHERE r->>'Material Type' = 'Gray Iron' AND r->>'Machining Class' IS NULL);

UPDATE machining_reference_data m SET value = jsonb_array_length(m.raw->'rows')::text
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'material_machining_class';

-- The check: every new class is in each of the four class-keyed tables once, each workbook row it names exists in the workbook's own
-- table, and the four types are no longer without a class.
DO $check$
DECLARE
  classes text[] := ARRAY['gray_iron_ferritic', 'gray_iron_pearlitic', 'ductile_iron_ferritic', 'ductile_iron_martensitic', 'malleable_iron_ferritic', 'malleable_iron_martensitic', 'magnesium'];
  tbl text;
  found int;
  missing int;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['tblCuttingMaterialGroup', 'tblMillingRemovalRate', 'tblMillingFinishing', 'tblMachiningMinWall'] LOOP
    SELECT count(*) INTO found FROM machining_reference_data m, jsonb_array_elements(m.raw) r
    WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = tbl AND r->>'MaterialClass' = ANY (classes);
    IF found <> array_length(classes, 1) THEN
      RAISE EXCEPTION 'Migration 1201 failed: % holds % rows for the seven new classes, expected one each', tbl, found;
    END IF;
  END LOOP;

  SELECT count(*) INTO missing FROM machining_reference_data g, jsonb_array_elements(g.raw) r
  WHERE g.category = 'lookup_table' AND g.source_version = '2026-03' AND g.key = 'tblCuttingMaterialGroup' AND r->>'MaterialClass' = ANY (classes)
    AND (NOT EXISTS (SELECT 1 FROM machining_reference_data t, jsonb_array_elements(t.raw) x WHERE t.source_version = '2026-03' AND t.key = 'tblTurningConditions' AND x->>'WorkGroup' = r->>'TurningGroup')
      OR NOT EXISTS (SELECT 1 FROM machining_reference_data t, jsonb_array_elements(t.raw) x WHERE t.source_version = '2026-03' AND t.key = 'tblHssHoleSpeeds' AND x->>'WorkGroup' = r->>'HssGroup')
      OR NOT EXISTS (SELECT 1 FROM machining_reference_data t, jsonb_array_elements(t.raw) x WHERE t.source_version = '2026-03' AND t.key = 'tblDrillReamData' AND x->>'WorkMaterial' = r->>'DrillReamMaterial')
      OR NOT EXISTS (SELECT 1 FROM machining_reference_data t, jsonb_array_elements(t.raw) x WHERE t.source_version = '2026-03' AND t.key = 'tblMillingConditions' AND x->>'WorkMaterial' = r->>'MillingMaterial'));
  IF missing > 0 THEN
    RAISE EXCEPTION 'Migration 1201 failed: % of the new classes name a workbook row the workbook does not hold', missing;
  END IF;

  SELECT count(*) INTO missing FROM machining_reference_data m, jsonb_array_elements(m.raw->'rows') r
  WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'material_machining_class'
    AND r->>'Material Type' IN ('Gray Iron', 'Ductile Iron', 'Malleable Cast Iron', 'Magnesium') AND r->>'Machining Class' IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'Migration 1201 failed: % rows of material_machining_class still give a cast iron or magnesium no class', missing;
  END IF;
  RAISE NOTICE 'Migration 1201 OK: the cast irons and magnesium have classes that reach the workbook''s own rows';
END
$check$;

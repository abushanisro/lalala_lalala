-- ============================================================================
-- Migration 1207: drilling data for holes from 0.5 mm to under 1 mm
-- ============================================================================
-- The machining workbook's drilling table (tblDrillReamData, migration 1137) starts at 1 mm for every material. A hole under 1 mm
-- has no band there, and a size outside its bands is a named gap, never a neighbouring row: six 0.8 mm holes in a stainless ring
-- came out as a No Cost Feature, on Drilling and on Center Drilling (both read this table by the hole's diameter).
--
-- These rows are RESEARCHED, not reference data, and each says so with its source. They are a tool maker's published table for
-- solid carbide micro drills, read on 2026-12-03:
--   OSG, "Drilling Technical", General Drilling Operations, List 5340 EXOCARB MAX-MINI (high performance micro carbide drills)
--   https://osgtool.com/content/literature/8002024CA/Tech%20pg.%20List%20(s)-%205340.pdf
-- The table gives, per work material, a drilling speed range in SFM and, per drill diameter from 0.5 mm, a spindle speed and a feed
-- per revolution in inches. It is for holes under 3 x D deep with water-soluble fluid (deeper: a peck every 0.25 to 0.5 x D).
--
-- One band per material, 0.5 to 0.99 mm, for the four workbook materials a machining class reads (tblCuttingMaterialGroup) and the
-- maker's table has a row for:
--   speed   the table's own range for the material, in m/min (SFM x 0.3048)
--   feed    the table's feed at 0.5 mm, the smallest diameter of the band, in mm/rev (inches x 25.4); the middle of its range where
--           the table gives a range. The table's feed at 1.0 mm is about twice that: the band is priced at its slow end.
--
--   workbook material (machining class)                           the maker's material                    SFM       feed at 0.5 mm (in/rev)
--   STAINLESS STEEL 300 SERIES (stainless)                        Austenitic Stainless Steels 304, 316    50-130    0.0002 - 0.0006
--   STEEL-LOW & MEDIUM STRENGTH WROUGHT (mild_steel)              Carbon Steels 1015, 1050                65-260    0.0003
--   ALUMINUM ALLOY CAST AND WROUGHT (aluminum)                    Cast Aluminum (the slower of its two)   100-200   0.0003
--   COPPER ALLOY / BRASS / BRONZE FREE MACHINING (copper_alloy)   Copper, Copper Alloys C1020, S2600      65-150    0.0003
--
-- Not added: titanium and tool steel (the maker's columns for them could not be read with certainty), plastics, the cast irons and
-- magnesium (no column), and holes under 0.5 mm (the table starts there). They stay named gaps.
--
-- Idempotent: a material that already has a Drilling band starting under 1 mm is skipped. Listed in REFERENCE_DATA.json's exceptions.
-- Verify: SELECT e->>'WorkMaterial', e->>'DiameterMinMm', e->>'FeedMmPerRev' FROM machining_reference_data m, jsonb_array_elements(m.raw) e
--          WHERE m.key = 'tblDrillReamData' AND (e->>'DiameterMinMm')::numeric < 1;   -- 4 rows
-- ============================================================================

UPDATE machining_reference_data m
SET raw = m.raw || added.rows, value = (jsonb_array_length(m.raw) + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'researched drilling bands from 0.5 mm to under 1 mm added by migration 1207')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[
    {"WorkMaterial": "STAINLESS STEEL 300 SERIES",          "Operation": "Drilling", "SpeedMinMPerMin": 15.2, "SpeedMaxMPerMin": 39.6, "DiameterMinMm": 0.5, "DiameterMaxMm": 0.99, "FeedMmPerRev": 0.0102, "Researched": true, "Basis": "Austenitic Stainless Steels 304, 316: 50-130 SFM; 0.5 mm drill 17,465 rpm, 0.0002 - 0.0006 in/rev", "Source": "https://osgtool.com/content/literature/8002024CA/Tech%20pg.%20List%20(s)-%205340.pdf", "RetrievedOn": "2026-12-03"},
    {"WorkMaterial": "STEEL-LOW & MEDIUM STRENGTH WROUGHT", "Operation": "Drilling", "SpeedMinMPerMin": 19.8, "SpeedMaxMPerMin": 79.2, "DiameterMinMm": 0.5, "DiameterMaxMm": 0.99, "FeedMmPerRev": 0.0076, "Researched": true, "Basis": "Carbon Steels 1015, 1050: 65-260 SFM; 0.5 mm drill 25,000 rpm, 0.0003 in/rev", "Source": "https://osgtool.com/content/literature/8002024CA/Tech%20pg.%20List%20(s)-%205340.pdf", "RetrievedOn": "2026-12-03"},
    {"WorkMaterial": "ALUMINUM ALLOY CAST AND WROUGHT",     "Operation": "Drilling", "SpeedMinMPerMin": 30.5, "SpeedMaxMPerMin": 61.0, "DiameterMinMm": 0.5, "DiameterMaxMm": 0.99, "FeedMmPerRev": 0.0076, "Researched": true, "Basis": "Cast Aluminum: 100-200 SFM; 0.5 mm drill 25,000 rpm, 0.0003 in/rev (the slower of the table''s two aluminium columns; wrought 6061, 7075 is 100-260 SFM, 0.0006 in/rev)", "Source": "https://osgtool.com/content/literature/8002024CA/Tech%20pg.%20List%20(s)-%205340.pdf", "RetrievedOn": "2026-12-03"},
    {"WorkMaterial": "COPPER ALLOY / BRASS / BRONZE FREE MACHINING", "Operation": "Drilling", "SpeedMinMPerMin": 19.8, "SpeedMaxMPerMin": 45.7, "DiameterMinMm": 0.5, "DiameterMaxMm": 0.99, "FeedMmPerRev": 0.0076, "Researched": true, "Basis": "Copper, Copper Alloys C1020, S2600: 65-150 SFM; 0.5 mm drill 21,000 rpm, 0.0003 in/rev", "Source": "https://osgtool.com/content/literature/8002024CA/Tech%20pg.%20List%20(s)-%205340.pdf", "RetrievedOn": "2026-12-03"}
  ]'::jsonb) AS n(r)
  WHERE t.category = 'lookup_table' AND t.source_version = '2026-03' AND t.key = 'tblDrillReamData' AND jsonb_typeof(t.raw) = 'array'
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(t.raw) e
      WHERE e->>'WorkMaterial' = n.r->>'WorkMaterial' AND e->>'Operation' = 'Drilling' AND (e->>'DiameterMinMm')::numeric < 1
    )
) added
WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'tblDrillReamData' AND jsonb_typeof(m.raw) = 'array'
  AND added.rows IS NOT NULL;

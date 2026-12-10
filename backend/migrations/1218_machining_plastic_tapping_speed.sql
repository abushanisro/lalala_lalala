-- ============================================================================
-- Migration 1218: tapping speed for plastics
-- ============================================================================
-- The machining workbook's tblHssHoleSpeeds (migration 1137) has no work group for plastics, and tblCuttingMaterialGroup maps the plastic material class to
-- no group (HssGroup null): every tapped hole in a plastic part was "Not priced - missing real input: Speed Min, Speed Max".
--
-- Added: the work group "Plastics", Tapping, 7.6 to 15.2 m/min (25 to 50 ft/min), and the plastic class mapped to it.
-- Source: Machinery's Handbook (31st edition), the speed for tapping through holes in thin thermoplastics and thermosets, cast, molded or extruded: 50 ft/min
-- (15.2 m/min), and about half of it for filled materials (25 ft/min, 7.6 m/min); Engineers Edge, "Machining and Grinding Plastics Review", gives 8 to 15 m/min
-- (https://www.engineersedge.com/plastic/machining-grinding-plastics.htm; the Handbook's pages at online.flippingbook.com/view/954192180/668 and /670).
-- It is the Handbook's published range, not this workbook's: the workbook states none for plastics. Drilling and reaming of plastic read tblDrillReamData's
-- "PLASTIC" rows and are unchanged.
-- Idempotent. Listed in REFERENCE_DATA.json's exceptions.
-- Verify: SELECT jsonb_path_query(raw, '$[*] ? (@.WorkGroup == "Plastics")') FROM machining_reference_data WHERE key = 'tblHssHoleSpeeds';
-- ============================================================================

UPDATE machining_reference_data
   SET raw = raw || '[{"WorkGroup":"Plastics","Operation":"Tapping","SpeedMinMPerMin":7.6,"SpeedMaxMPerMin":15.2}]'::jsonb,
       value = (jsonb_array_length(raw) + 1)::text,
       notes = notes || ' Plastics (tapping) added by migration 1218 from Machinery''s Handbook 31st ed.: 50 ft/min thin thermoplastics and thermosets, half for filled; Engineers Edge 8 to 15 m/min.'
 WHERE category = 'lookup_table' AND key = 'tblHssHoleSpeeds'
   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(raw) e WHERE e->>'WorkGroup' = 'Plastics');

UPDATE machining_reference_data
   SET raw = (SELECT jsonb_agg(CASE WHEN e->>'MaterialClass' = 'plastic' THEN jsonb_set(e, '{HssGroup}', '"Plastics"') ELSE e END) FROM jsonb_array_elements(raw) e)
 WHERE category = 'lookup_table' AND key = 'tblCuttingMaterialGroup'
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(raw) e WHERE e->>'MaterialClass' = 'plastic' AND e->>'HssGroup' IS NULL);

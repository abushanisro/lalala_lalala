-- ============================================================================
-- Migration 1219: wire EDM feed rates for aluminium (PROVISIONAL)
-- ============================================================================
-- tblWireEDMing (memory/Machining/lookup, its note: built from a first batch of screenshots) holds 73 rows for the cut codes 1.x to 3.x, 10.x, 15.x, 20.x and 23.x.
-- It has none for the 30.x codes, so a Wire EDM cut in aluminium (cut codes 30.11 to 30.42, which magnesium shares) was "Not priced - missing real input:
-- Rough Feed Rate, Finish Feed Rate" and cost 0.
--
-- Added, for each 30.x code the turning table lists (30.11, 30.12, 30.21, 30.22, 30.3, 30.41, 30.42): Roughing 5.8 and Finishing 4.8 mm/min, the 0.1 mm zinc
-- coated brass wire rows of the same table for structural steel (1.0), and its other columns. This is a stand-in, not measured data: wire EDM cuts aluminium
-- at least as fast as steel (published: aluminium is cut at higher speeds than steel, Mitsubishi EDM via mmsonline.com, "Buying a wire EDM: speed, accuracy and
-- finish"), so steel's rates are the conservative figure (a longer time, a higher cost). Each row says so in "Provisional". Replace it with the rows of the
-- reference's own aluminium when the remaining screenshots of the table are staged.
-- Idempotent. Listed in REFERENCE_DATA.json's exceptions.
-- Verify: SELECT count(*) FROM machining_reference_data, jsonb_array_elements(raw->'rows') e WHERE key = 'tblWireEDMing' AND e->>'MaterialCutCodeName' LIKE '30.%';  -- 14
-- ============================================================================

UPDATE machining_reference_data m
   SET raw = jsonb_set(m.raw, '{rows}', (m.raw->'rows') || (
     SELECT jsonb_agg(
              (s.row - 'MaterialCutCodeName') || jsonb_build_object(
                'MaterialCutCodeName', c.code,
                'Provisional', 'Steel 1.0 rates as a stand-in for aluminium (wire EDM cuts aluminium at least as fast as steel); migration 1219. Replace with the reference''s own aluminium rows.')
            )
       FROM (VALUES ('30.11'), ('30.12'), ('30.21'), ('30.22'), ('30.3'), ('30.41'), ('30.42')) AS c(code)
       CROSS JOIN LATERAL (SELECT e AS row FROM jsonb_array_elements(m.raw->'rows') e WHERE e->>'MaterialCutCodeName' = '1.0') s
     ))
 WHERE m.category = 'lookup_table' AND m.key = 'tblWireEDMing'
   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(m.raw->'rows') e WHERE e->>'MaterialCutCodeName' LIKE '30.%');

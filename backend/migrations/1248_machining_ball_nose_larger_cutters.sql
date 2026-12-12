-- ============================================================================
-- Migration 1248: ball nose end mills larger than Haas publishes (PROVISIONAL)
-- ============================================================================
-- tblBallNoseCutData (migration 1154: Haas Tooling's published ball nose speeds and feeds) stops at the largest ball Haas lists for each material
-- (25.4 mm for steels, stainless, titanium, copper alloys and plastics; 25 mm for aluminium). A concave fillet or a groove is finished by a ball of its
-- own diameter (2 x its radius), so a fillet of R38.1 mm asks for a 76.2 mm ball and the line was "Not priced - missing real input: Teeth, Cutting Speed,
-- Table Cutter Diameter, Table Feed per Tooth ... has no DiameterMinMm-DiameterMaxMm band for Cutter Diameter 76.2": the part's cost was incomplete.
--
-- Each material's largest published row now also reads for any larger ball (its band runs on to 1000 mm). What that gives a larger ball:
--   cutting speed   the row's own, in m/min: a surface speed does not depend on the cutter's diameter, so the spindle speed falls as 1000 v / (pi D);
--   feed per tooth  the row's own, never more: the calculators' Feed per Tooth is the row's x min(1, D / the row's diameter), so a larger ball is not fed
--                   faster per tooth than the largest published (indexable ball and round-insert cutters of 50-100 mm run a higher chip load than a 25 mm
--                   solid ball; keeping the published figure is the conservative one: a longer time, a higher cost);
--   teeth           the row's own (2 for aluminium, 4 for the steels).
-- This is a stand-in, not a published figure for a large ball: each row says so in "Provisional". Replace it with a published large-ball (indexable) table
-- when one is staged. Same approach as migration 1219 (aluminium wire EDM): the conservative published row stands in for the missing one.
--
-- Idempotent (the band is set, not added to). Listed in REFERENCE_DATA.json's exceptions.
-- Verify: SELECT e->>'MillingMaterial', e->>'ToolDiameterMm', e->>'DiameterMaxMm' FROM machining_reference_data, jsonb_array_elements(raw) e
--          WHERE key = 'tblBallNoseCutData' AND e->>'DiameterMaxMm' = '1000';   -- 7 rows, one a material
-- ============================================================================

UPDATE machining_reference_data m
   SET raw = (
     SELECT jsonb_agg(
              CASE WHEN (t.e->>'ToolDiameterMm')::numeric = largest.diameter
                   THEN t.e || jsonb_build_object(
                          'DiameterMaxMm', 1000,
                          'Provisional', 'The largest published ball also stands in for any larger ball (migration 1248): its cutting speed, feed per tooth (never scaled up) and teeth. Replace with a published large-ball table.')
                   ELSE t.e END
              ORDER BY t.ord)
       FROM jsonb_array_elements(m.raw) WITH ORDINALITY AS t(e, ord)
       JOIN (SELECT e2->>'MillingMaterial' AS material, max((e2->>'ToolDiameterMm')::numeric) AS diameter
               FROM jsonb_array_elements(m.raw) e2 GROUP BY 1) largest
         ON largest.material = t.e->>'MillingMaterial')
 WHERE m.category = 'lookup_table' AND m.key = 'tblBallNoseCutData' AND jsonb_typeof(m.raw) = 'array';

DO $check$
DECLARE widened integer;
BEGIN
  SELECT count(*) INTO widened FROM machining_reference_data m, jsonb_array_elements(m.raw) e
   WHERE m.category = 'lookup_table' AND m.key = 'tblBallNoseCutData' AND e->>'DiameterMaxMm' = '1000';
  IF widened <> 7 THEN RAISE EXCEPTION 'tblBallNoseCutData: expected 7 widened rows (one a material), found %', widened; END IF;
END $check$;

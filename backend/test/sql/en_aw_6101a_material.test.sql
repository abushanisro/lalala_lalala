-- 1279: EN AW-6101A is one shared row with its own properties, the 6xxx family's Indian price and four aliases; run twice, nothing doubles.
-- migrations: 1279_en_aw_6101a_material
DO $$
DECLARE r raw_materials%ROWTYPE;
BEGIN
  SELECT * INTO r FROM raw_materials WHERE name = 'Generic Aluminum, ANSI 6101A';
  ASSERT r.id IS NOT NULL, 'the row is added';
  ASSERT r.grade = r.name AND r.en_name = 'EN AW-6101A' AND r.material_type = 'Aluminum', 'named like the other A-grades, EN name kept apart';
  ASSERT r.density = 2.70 AND r.uts_mpa = 200 AND r.yield_strength_mpa = 170 AND r.shear_strength_mpa = 120, 'T6 properties';
  ASSERT r.cut_code = 30.11, 'the cut code of its alloy family';
  ASSERT r.price_family = 'al_6xxx' AND r.cost_india = 4.6392 AND r.cost = 4.6392 AND r.cost_india_as_of = DATE '2026-11-01', 'the family''s Indian price, also the base cost';
  ASSERT (SELECT count(*) FROM material_aliases WHERE raw_material_id = r.id) = 4, 'four aliases';
  ASSERT (SELECT count(*) FROM material_aliases a JOIN raw_materials m ON m.id = a.raw_material_id
           WHERE m.name = 'Generic Aluminum, ANSI 6101') = 3, '6101 keeps its own aliases';
END $$;
\i /migrations/1279_en_aw_6101a_material.sql
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM raw_materials WHERE name = 'Generic Aluminum, ANSI 6101A') = 1, 'run again: still one row';
  ASSERT (SELECT count(*) FROM material_aliases) = 7, 'run again: no alias doubled';
END $$;

-- 1257: two materials with no cut code take it from their own alloy, where the catalog settles it; the rest are left alone.
-- migrations: 1257_cut_code_from_the_alloys_own_family
DO $$
BEGIN
  ASSERT (SELECT cut_code FROM raw_materials WHERE material_group = 'Ferrous & Non-Ferrous' AND grade = 'Generic Aluminum, ANSI 6101') = 30.11, '6101 takes the code its 6xxx series shares';
  ASSERT (SELECT cut_code FROM raw_materials WHERE material_group = 'Casting Investment' AND grade = 'Generic Aluminum, ANSI 6101') IS NULL, 'another group''s row is not touched';
  ASSERT (SELECT cut_code FROM raw_materials WHERE grade = 'SS304') = 5.20, 'SS304 takes AISI 304''s code, not 304L''s';
  ASSERT (SELECT cut_code FROM raw_materials WHERE grade = 'Generic Steel, Cold Worked, AISI 1012') IS NULL, 'a steel whose neighbours disagree is left without';
  ASSERT (SELECT count(*) FROM raw_materials WHERE cut_code IS NULL) = 2, 'only the two were filled';
END $$;

-- A series that does not share one code settles nothing: run again with the 6xxx rows split, the row stays without.
UPDATE raw_materials SET cut_code = NULL WHERE material_group = 'Ferrous & Non-Ferrous' AND grade = 'Generic Aluminum, ANSI 6101';
UPDATE raw_materials SET cut_code = 30.21 WHERE grade = 'Generic Aluminum, ANSI 6012';
\i /migrations/1257_cut_code_from_the_alloys_own_family.sql
DO $$
BEGIN
  ASSERT (SELECT cut_code FROM raw_materials WHERE material_group = 'Ferrous & Non-Ferrous' AND grade = 'Generic Aluminum, ANSI 6101') IS NULL, 'two codes in the series: none is taken';
END $$;

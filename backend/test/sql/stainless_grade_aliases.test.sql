-- 1255: a stainless grade is found by its shop names (SS416, AISI 316L), each alias derived from the row's own designation.
-- stainless_grade_aliases.setup.sql holds the catalog rows the cases need.
-- migrations: 1255_stainless_grade_aliases
DO $$
DECLARE target uuid;
BEGIN
  -- The shorthand of a grade held in two groups goes to the general group's row.
  SELECT raw_material_id INTO target FROM material_aliases WHERE alias_normalized = 'SS416';
  ASSERT target = '00000000-0000-0000-0000-000000000416', 'SS416 is the general 416 row';
  ASSERT (SELECT raw_material_id FROM material_aliases WHERE alias_normalized = 'AISI416') = '00000000-0000-0000-0000-000000000416', 'and so is AISI 416';
  -- A suffix and a precipitation hardening grade are the row's own; a space or a hyphen in what is typed changes nothing.
  ASSERT (SELECT raw_material_id FROM material_aliases WHERE alias_normalized = upper(regexp_replace('AISI 316L', '[\s\-]', '', 'g'))) = '00000000-0000-0000-0000-00000000316a', 'AISI 316L';
  ASSERT (SELECT raw_material_id FROM material_aliases WHERE alias_normalized = upper(regexp_replace('SS 17-4PH', '[\s\-]', '', 'g'))) = '00000000-0000-0000-0000-000000000174', 'SS 17-4PH';
  -- A grade held only outside the general group still gets its shorthand.
  ASSERT (SELECT raw_material_id FROM material_aliases WHERE alias_normalized = 'SS410') = '00000000-0000-0000-0000-00000000b410', 'SS410';
  -- A shorthand that is itself a material's name is left to that material; an alias on file is left as it is.
  ASSERT NOT EXISTS (SELECT 1 FROM material_aliases WHERE alias_normalized = 'SS304'), 'SS304 stays the name of its own row';
  ASSERT (SELECT raw_material_id FROM material_aliases WHERE alias_normalized = 'AISI304') = '00000000-0000-0000-0000-00000000a304', 'AISI304 is not moved';
  -- No alias for a designation that is not an AISI number, and none for another metal.
  ASSERT NOT EXISTS (SELECT 1 FROM material_aliases WHERE raw_material_id IN ('00000000-0000-0000-0000-0000000e1430', '00000000-0000-0000-0000-00000000a240')), 'no alias for an EN number or a plate standard';
  ASSERT (SELECT count(*) FROM material_aliases WHERE raw_material_id = '00000000-0000-0000-0000-000000006061') = 1, 'aluminium is untouched';
  ASSERT (SELECT count(*) FROM material_aliases) = 10, 'eight added to the two on file';
END $$;

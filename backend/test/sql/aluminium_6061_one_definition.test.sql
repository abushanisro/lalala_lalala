-- 1224: the general catalog held aluminium 6061 twice, and the short names pointed at the early, thinner row. Both names stay and
-- say the same thing. aluminium_6061_one_definition.setup.sql holds the two rows as they were, a neighbour alloy, the same grade
-- in another process group and a customer's own copy.
-- migrations: 1224_aluminium_6061_one_definition
DO $$
DECLARE e record; f record; n int;
BEGIN
  -- The short names are the alloy's, and the alloy is the reference row.
  ASSERT (SELECT count(*) FROM material_aliases WHERE raw_material_id = '00000000-0000-0000-0000-00000000f001' AND alias_normalized IN ('6061', 'AA6061', 'AL6061', 'LD30')) = 4,
    'the short names, and LD30, point at the reference row';
  ASSERT (SELECT count(*) FROM material_aliases WHERE raw_material_id = '00000000-0000-0000-0000-00000000e001') = 0, 'none is left on the early row';
  ASSERT (SELECT raw_material_id FROM material_aliases WHERE alias_normalized = '7075') = '00000000-0000-0000-0000-00000000a001', 'another alloy''s short name is not moved';

  SELECT * INTO e FROM raw_materials WHERE id = '00000000-0000-0000-0000-00000000e001';
  SELECT * INTO f FROM raw_materials WHERE id = '00000000-0000-0000-0000-00000000f001';
  -- Where both rows had a figure, the reference row's stands.
  ASSERT f.density_kg_m3 = 2700 AND e.density_kg_m3 = 2700, format('the density is the alloy''s (%s, %s)', f.density_kg_m3, e.density_kg_m3);
  ASSERT f.cost_usa = 5.875 AND e.cost_usa = 5.875 AND e.ultimate_tensile_strength = 310 AND e.shearing_strength = 230, 'the reference row''s figures stand on both';
  -- Where only one row had a figure, both have it now.
  ASSERT f.cost_china = 2.70 AND e.cost_china = 2.70, 'the early row''s regional price is the alloy''s';
  ASSERT f.uts_mpa = 310 AND f.shear_strength_mpa = 186 AND e.shear_strength_mpa = 186, 'and its verified strengths';
  ASSERT e.cost_mexico = 5.88 AND f.cost_mexico = 5.88, 'the reference row''s Mexico price reaches the early row';
  -- A zero on the early row was a blank, not a figure.
  ASSERT f.clamping_pressure_mpa IS NULL AND e.clamping_pressure_mpa IS NULL, 'a zero is not copied as a figure';
  -- Names and other text stay each row's own.
  ASSERT e.grade = 'Generic Aluminum, ANSI 6061 (LD30)' AND e.astm_standard = 'DIN3.3211' AND e.stock_form = 'Bar / Sheet / Plate / Extrusion', 'the early row keeps its name and text';
  ASSERT f.grade = 'Generic Aluminum, ANSI 6061' AND f.astm_standard IS NULL AND f.stock_form IS NULL, 'and the reference row its own';

  -- Properties and stock-form prices under both names.
  ASSERT (SELECT count(*) FROM raw_material_properties WHERE raw_material_id = e.id) = 2, 'the early row has the reference row''s properties';
  ASSERT (SELECT value_text FROM raw_material_properties WHERE raw_material_id = e.id AND property_key = 'usa_name') = 'AA 6061', 'with their values';
  SELECT count(*) INTO n FROM material_stock_prices WHERE reference_material = 'Generic Aluminum, ANSI 6061 (LD30)' AND raw_material_name = 'Generic Aluminum, ANSI 6061 (LD30)';
  ASSERT n = 3, format('the early row has the three stock-form prices under its own name (%s)', n);
  ASSERT (SELECT price_per_kg = 4.095 AND price_family = 'al_6xxx' AND family_factor = 0.8826 AND price_as_of = date '2026-11-01'
            FROM material_stock_prices WHERE reference_material = 'Generic Aluminum, ANSI 6061 (LD30)' AND stock_form = 'round_bar' AND location = 'India'),
    'an India row keeps its price family and factor, so it follows the same indices';
  ASSERT (SELECT count(*) FROM material_stock_prices WHERE reference_material = 'Aluminum, ANSI 6061') = 3, 'the reference row''s own prices are as they were';

  -- Nothing else is touched.
  ASSERT (SELECT density_kg_m3 = 2771 AND cost_usa = 3.00 AND cost_china IS NULL FROM raw_materials WHERE id = '00000000-0000-0000-0000-00000000c001'), 'a customer''s own material of the same name';
  ASSERT (SELECT cost_usa = 6.20 AND cost_china IS NULL AND uts_mpa IS NULL FROM raw_materials WHERE id = '00000000-0000-0000-0000-00000000b001'), 'the same grade in another process group';
  ASSERT (SELECT density_kg_m3 = 2810 AND cost_china IS NULL FROM raw_materials WHERE id = '00000000-0000-0000-0000-00000000a001'), 'another alloy';
  ASSERT (SELECT count(*) FROM material_stock_prices WHERE reference_material = 'Aluminum, ANSI 7075') = 1, 'and its stock prices';
END $$;

-- Running it again changes nothing.
CREATE TEMP TABLE before AS SELECT to_jsonb(r) AS row FROM raw_materials r;
\i /migrations/1224_aluminium_6061_one_definition.sql
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT to_jsonb(r) FROM raw_materials r EXCEPT SELECT row FROM before), 'no material changed on the second run';
  ASSERT (SELECT count(*) FROM material_aliases) = 5 AND (SELECT count(*) FROM material_stock_prices) = 7 AND (SELECT count(*) FROM raw_material_properties) = 4,
    'and no alias, stock price or property was added twice';
END $$;

-- Where the catalog does not hold both rows, nothing is changed and nothing fails.
DELETE FROM raw_materials WHERE id = '00000000-0000-0000-0000-00000000f001';
\i /migrations/1224_aluminium_6061_one_definition.sql
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM material_stock_prices WHERE reference_material = 'Generic Aluminum, ANSI 6061 (LD30)') = 3, 'the early row is left as it is';
END $$;

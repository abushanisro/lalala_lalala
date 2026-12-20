-- ============================================================================
-- Migration 1279: the busbar alloy EN AW-6101A is a material of the database
-- ============================================================================
-- Drawings of aluminium busbars state "EN AW-6101A T6". The database had 6101 (ASTM B317) but not 6101A, a different alloy of
-- EN 573-3 with its own strength and conductivity, so such a part was costed as the nearest other row chosen by the AI.
--
-- One row of raw_materials, in the group Machining and Sheet Metal read ("Ferrous & Non-Ferrous"), named like the catalogue's
-- other A-grades ("Generic Aluminum, ANSI 6101A") so that "EN AW-6101A", "6101A-T6" and "AA 6101A" match it while "EN AW-6101"
-- and "6101-T6" stay on 6101. Tempers are stripped by the matcher, so T6 and T7 land on this row; its properties are T6's.
--   Hydro, EN AW-6101A/B data sheet Rev.3 (10/2021), https://hydro.com/globalassets/08-about-hydro/hydro-worldwide/austria/nenzing/datenblatter-legierungen/hydro-en-aw-6101a-b.pdf
--     density 2.70 g/cm3; T6, up to 50 mm, EN 755-2 minimums: tensile 200 MPa, yield 170 MPa, elongation 10 %, 70 HBW;
--     modulus 70 GPa; melting range 590 to 650 C; specific heat 901 J/kg K; thermal conductivity 218 W/m K;
--     electrical conductivity 30 MS/m (T6), written as 51.7 % IACS (30 / 58.0).
--   Aalco, 6101A-T6 extrusion data sheet: tensile 200 MPa, yield 170 MPa (agrees).
--   shear 120 MPa: 0.6 x tensile, the ratio the catalogue's aluminium rows carry (migration 360); no published 6101A figure.
--   Poisson's ratio 0.33: the catalogue's value for aluminium (migration 384).
--   cut code: the 6101 row's (30.11), the alloy family's, as migration 1257 derives it.
--   price: the price family al_6xxx, the same family and Indian price as 6101 (memory/India prices, line 707), moved by the
--     aluminium index with the rest of the family. No other country has a 6101A price: the base cost is the Indian price and
--     the other countries' columns stay empty, as in migration 1250.
-- Aliases 6101A, AA6101A, AL6101A and EN AW-6101A point at the row.
--
-- Idempotent: the row is added only while no shared material has its name; an alias only while no alias has its spelling.
-- Undo: DELETE FROM raw_materials WHERE name = 'Generic Aluminum, ANSI 6101A' AND organization_id IS NULL (aliases cascade).
-- Listed in REFERENCE_DATA.json's exceptions.
-- ============================================================================

DO $al6101a$
DECLARE
  material_name constant text := 'Generic Aluminum, ANSI 6101A';
  sibling raw_materials%ROWTYPE;
  added uuid;
  n integer;
BEGIN
  SELECT * INTO sibling FROM raw_materials
   WHERE name = 'Generic Aluminum, ANSI 6101' AND organization_id IS NULL AND material_group = 'Ferrous & Non-Ferrous';
  IF sibling.id IS NULL THEN RAISE EXCEPTION 'Migration 1279: the shared 6101 row is missing'; END IF;
  IF sibling.price_family IS DISTINCT FROM 'al_6xxx' OR coalesce(sibling.cost_india, 0) <= 0 THEN
    RAISE EXCEPTION 'Migration 1279: the 6101 row has no al_6xxx Indian price to share';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM raw_materials WHERE name = material_name AND organization_id IS NULL) THEN
    INSERT INTO raw_materials (name, grade, en_name, material_group, material_type, density, density_kg_m3, cut_code,
                               ultimate_tensile_strength, uts_mpa, yield_tensile_strength, yield_strength_mpa,
                               shearing_strength, shear_strength_mpa, elongation_pct, hardness, hardness_system,
                               elastic_modulus_gpa, poisson_ratio, thermal_conductivity_w_mk, electrical_conductivity_iacs_pct,
                               solidus_temp_c, liquidus_temp_c, melting_temp_c, specific_heat_rt_j_kg_k,
                               cost, currency, cost_india, purchase_uom, price_family, price_source, price_version, country_code,
                               cost_india_kind, cost_india_confidence, cost_india_as_of, cost_india_source,
                               description, data_source)
    VALUES (material_name, material_name, 'EN AW-6101A', 'Ferrous & Non-Ferrous', 'Aluminum', 2.70, 2700, sibling.cut_code,
            200, 200, 170, 170,
            120, 120, 10, 70, 'HBW',
            70, 0.33, 218, 51.7,
            590, 650, 650, 901,
            sibling.cost_india, 'USD', sibling.cost_india, 'kg', 'al_6xxx', 'RESEARCH', '2026-12', 'GL',
            sibling.cost_india_kind, sibling.cost_india_confidence, sibling.cost_india_as_of, sibling.cost_india_source,
            'Wrought aluminium busbar alloy EN AW-6101A (EN 573-3), extruded bar and flat bar. Properties of the T6 temper (EN 755-2 minimums).',
            'https://hydro.com/globalassets/08-about-hydro/hydro-worldwide/austria/nenzing/datenblatter-legierungen/hydro-en-aw-6101a-b.pdf')
    RETURNING id INTO added;
  ELSE
    SELECT id INTO added FROM raw_materials WHERE name = material_name AND organization_id IS NULL;
  END IF;

  INSERT INTO material_aliases (raw_material_id, alias)
  SELECT added, a FROM unnest(ARRAY['6101A', 'AA6101A', 'AL6101A', 'EN AW-6101A']) AS a
   WHERE NOT EXISTS (
     SELECT 1 FROM material_aliases m WHERE m.alias_normalized = upper(regexp_replace(a, '[\s\-]', '', 'g'))
   );

  SELECT count(*) INTO n FROM raw_materials
   WHERE name = material_name AND organization_id IS NULL AND density = 2.70 AND uts_mpa = 200 AND cut_code IS NOT NULL
     AND cost_india > 0 AND price_family = 'al_6xxx' AND material_type = 'Aluminum';
  IF n <> 1 THEN RAISE EXCEPTION 'Migration 1279 failed: % shared rows of % with its density, strength, cut code and price (expected 1)', n, material_name; END IF;
  SELECT count(*) INTO n FROM material_aliases WHERE raw_material_id = added;
  IF n <> 4 THEN RAISE EXCEPTION 'Migration 1279 failed: % aliases of % (expected 4)', n, material_name; END IF;
END
$al6101a$;

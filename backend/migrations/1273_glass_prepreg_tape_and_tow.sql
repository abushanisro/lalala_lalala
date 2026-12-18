-- ============================================================================
-- Migration 1273: glass UD prepreg tape and tow, so tape layup and fibre placement price a glass part
-- ============================================================================
-- A composites route lays the part's own prepreg, or the same fibre's tape (automated tape layup) or tow (automated fibre placement)
-- when the part's prepreg is woven. Raw Materials (memory/Composites/materials.csv) holds carbon UD tape and tow and no glass one, so
-- a glass part had no tape or fibre-placement route.
--
-- Five glass materials, derived (no maker publishes a glass towpreg, and no glass UD tape price was found, 2026-12-18):
--   properties  NCAMP NMS 250/3 Rev A, TenCate BT250E-6 S2-glass unidirectional tape: fibre 284 g/m2 at 33% resin, so 424 g/m2
--               of prepreg; cured ply 0.234 mm; oven cure 1.7 C/min to 121 C, 120 min (NPS 81250); the cool rate is the 2 C/min
--               every composites material holds (the spec allows up to 6)
--               https://wichita.edu/industry_and_defense/NIAR/Research/tencate-bt250e-6/S2-Glass-Unitape.pdf
--   price       Glass - Woven Prepreg - Plain Weave 3K, 47.88 USD/kg (Raw Materials), x 0.424 kg/m2 = 20.30 USD/m2
--   utilization and drape angles: the carbon tape's and tow's of the same form (92% tape, 97% tow; 4.5, 6 and 3 degrees)
--   widths      6 and 12 in tape, 1/8, 1/4 and 1/2 in tow, the carbon rows' widths
--
-- Idempotent: a material is added only while Raw Materials has none of its name in group Composites. Listed in REFERENCE_DATA.json.
-- ============================================================================

WITH src(name, grade, width_mm, utilization, can_hlu, can_atl, can_afp) AS (VALUES
  ($str$Glass - Uni Directional Prepreg Tape - 6in$str$, $str$Generic Glass - Uni Directional Prepreg Tape - 6in$str$, 152.4, 92, true, true, false),
  ($str$Glass - Uni Directional Prepreg Tape - 12in$str$, $str$Generic Glass - Uni Directional Prepreg Tape - 12in$str$, 304.8, 92, true, true, false),
  ($str$Glass - Tow Prepreg - 1/8in$str$, $str$Generic Glass - Tow Prepreg - 1/8in$str$, 3.17, 97, false, false, true),
  ($str$Glass - Tow Prepreg - 1/4in$str$, $str$Generic Glass - Tow Prepreg - 1/4in$str$, 6.35, 97, false, false, true),
  ($str$Glass - Tow Prepreg - 1/2in$str$, $str$Generic Glass - Tow Prepreg - 1/2in$str$, 12.7, 97, false, false, true)
)
INSERT INTO raw_materials (id, name, grade, material_group, material_type, cut_code, cost, cost_usa, cost_units,
                           base_cost_per_unit_usd, currency, purchase_uom, price_source, data_source, is_global, country_code,
                           regrinding, yield_factor, scrap_factor)
SELECT gen_random_uuid(), s.name, s.grade, 'Composites', 'Composites', 60, 47.88, 47.88, 'Cost per Sq Meter',
       20.30, 'USD', 'kg', 'DERIVED', 'derived: properties of NCAMP NMS 250/3 (TenCate BT250E-6 S2-glass UD tape, 284 g/m2 fibre, 33% resin, 0.234 mm cured ply, 121 C cure); price = Glass - Woven Prepreg - Plain Weave 3K at 47.88 USD/kg x 0.424 kg/m2 (migration 1273)', false, 'GL', false, 0.85, 0.05
FROM src s
WHERE NOT EXISTS (SELECT 1 FROM raw_materials r WHERE r.name = s.name AND r.material_group = 'Composites');

WITH src(name, width_mm, utilization, can_hlu, can_atl, can_afp) AS (VALUES
  ($str$Glass - Uni Directional Prepreg Tape - 6in$str$, 152.4, 92, true, true, false),
  ($str$Glass - Uni Directional Prepreg Tape - 12in$str$, 304.8, 92, true, true, false),
  ($str$Glass - Tow Prepreg - 1/8in$str$, 3.17, 97, false, false, true),
  ($str$Glass - Tow Prepreg - 1/4in$str$, 6.35, 97, false, false, true),
  ($str$Glass - Tow Prepreg - 1/2in$str$, 12.7, 97, false, false, true)
),
props AS (
  SELECT s.name, p.key, p.num, p.txt, p.unit
  FROM src s
  CROSS JOIN LATERAL (VALUES
    ('material_form', NULL::numeric, 'Ply', NULL::text),
    ('material_utilization', s.utilization::numeric, NULL, '%'),
    ('material_width', s.width_mm::numeric, NULL, 'mm'),
    ('areal_weight', 424::numeric, NULL, 'g / m^2'),
    ('cured_thickness', 0.234::numeric, NULL, 'mm'),
    ('cure_temperature_ramp_up_rate', 1.7::numeric, NULL, '°C / min'),
    ('cure_hold_temperature', 121::numeric, NULL, '°C'),
    ('cure_dwell_time', 120::numeric, NULL, 'min'),
    ('cure_temperature_ramp_down_rate', 2::numeric, NULL, '°C / min'),
    ('deformation_average_angle', 4.5::numeric, NULL, 'deg'),
    ('deformation_limit_angle', 6::numeric, NULL, 'deg'),
    ('deformation_warning_angle', 3::numeric, NULL, 'deg'),
    ('can_hlu', NULL::numeric, s.can_hlu::text, NULL),
    ('can_atl', NULL::numeric, s.can_atl::text, NULL),
    ('can_afp', NULL::numeric, s.can_afp::text, NULL)
  ) AS p(key, num, txt, unit)
)
INSERT INTO raw_material_properties (raw_material_id, property_key, value_num, value_text, unit, source_version)
SELECT r.id, p.key, p.num, p.txt, p.unit, '2026-Composites'
FROM props p
JOIN raw_materials r ON r.name = p.name AND r.material_group = 'Composites'
ON CONFLICT (raw_material_id, property_key) DO NOTHING;

DO $check$
DECLARE
  found int;
BEGIN
  SELECT count(*) INTO found FROM raw_materials r
  WHERE r.material_group = 'Composites' AND r.name LIKE 'Glass - %' AND (r.name LIKE '%Tape%' OR r.name LIKE '%Tow%')
    AND (SELECT count(*) FROM raw_material_properties p WHERE p.raw_material_id = r.id) = 15;
  IF found <> 5 THEN
    RAISE EXCEPTION 'Migration 1273 failed: % glass tape and tow materials hold their 15 properties, expected 5', found;
  END IF;
END
$check$;

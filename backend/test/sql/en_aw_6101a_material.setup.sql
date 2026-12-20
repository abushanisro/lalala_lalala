-- Loaded before migration 1279 for en_aw_6101a_material.test.sql only (test/sql/run.sh): the catalog rows the cases need.
CREATE TABLE public.raw_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, material_group varchar(255) NOT NULL, grade varchar(255) NOT NULL,
  name varchar(255), en_name text, material_type varchar(100), density numeric, density_kg_m3 numeric, cut_code decimal(10,2),
  ultimate_tensile_strength numeric, uts_mpa numeric, yield_tensile_strength numeric, yield_strength_mpa numeric,
  shearing_strength numeric, shear_strength_mpa numeric, elongation_pct numeric, hardness numeric, hardness_system text,
  elastic_modulus_gpa numeric, poisson_ratio numeric, thermal_conductivity_w_mk numeric, electrical_conductivity_iacs_pct numeric,
  solidus_temp_c numeric, liquidus_temp_c numeric, melting_temp_c numeric, specific_heat_rt_j_kg_k numeric,
  cost numeric, currency text, cost_india numeric, purchase_uom text, price_family text, price_source text, price_version text,
  country_code text, cost_india_kind text, cost_india_confidence text, cost_india_as_of date, cost_india_source text,
  description text, data_source text
);
CREATE TABLE public.material_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), raw_material_id uuid NOT NULL REFERENCES raw_materials(id) ON DELETE CASCADE,
  alias varchar(100) NOT NULL,
  alias_normalized varchar(100) GENERATED ALWAYS AS (upper(regexp_replace(alias, '[\s\-]', '', 'g'))) STORED UNIQUE
);
INSERT INTO public.raw_materials (material_group, grade, name, material_type, cut_code, cost_india, price_family,
                                  cost_india_kind, cost_india_confidence, cost_india_as_of, cost_india_source)
VALUES ('Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6101', 'Generic Aluminum, ANSI 6101', 'Aluminum', 30.11, 4.6392, 'al_6xxx',
        'estimated_regional', 'derived', DATE '2026-11-01', 'the al_6xxx family price');
INSERT INTO public.material_aliases (raw_material_id, alias)
SELECT id, a FROM raw_materials, unnest(ARRAY['6101', '6101-T6', 'EN AW-6101']) a;

-- Loaded before migration 1224 for aluminium_6061_one_definition.test.sql only (test/sql/run.sh): the catalog tables as the real
-- database has them, with the alloy held twice as it was, a neighbour alloy and a customer's own copy.
CREATE TABLE public.raw_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), material_group varchar(255) NOT NULL, grade varchar(255) NOT NULL, name varchar(255),
  organization_id uuid, astm_standard varchar(100), stock_form varchar(100),
  density_kg_m3 numeric(10,2), cost_usa numeric(15,4), cost_india numeric(15,4), cost_china numeric(15,4), cost_mexico numeric(12,4),
  ultimate_tensile_strength numeric(10,2), uts_mpa numeric, shear_strength_mpa numeric, shearing_strength numeric(10,2),
  clamping_pressure_mpa numeric(10,2), price_family text
);
INSERT INTO public.raw_materials (id, material_group, grade, name, organization_id, astm_standard, stock_form, density_kg_m3, cost_usa, cost_india, cost_china,
    cost_mexico, ultimate_tensile_strength, uts_mpa, shear_strength_mpa, shearing_strength, clamping_pressure_mpa, price_family) VALUES
  ('00000000-0000-0000-0000-00000000e001', 'Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6061 (LD30)', 'Generic Aluminum, ANSI 6061 (LD30)', NULL,
    'DIN3.3211', 'Bar / Sheet / Plate / Extrusion', 2770, 5.47, 4.6392, 2.70, NULL, 270, 310, 186, 185, 0, 'al_6xxx'),
  ('00000000-0000-0000-0000-00000000f001', 'Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6061', 'Aluminum, ANSI 6061', NULL,
    NULL, NULL, 2700, 5.875, 4.6392, NULL, 5.88, 310, NULL, NULL, 230, NULL, 'al_6xxx'),
  ('00000000-0000-0000-0000-00000000a001', 'Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 7075', 'Aluminum, ANSI 7075', NULL,
    NULL, NULL, 2810, 9.10, 7.5522, NULL, NULL, 572, NULL, NULL, 331, NULL, 'al_7xxx'),
  ('00000000-0000-0000-0000-00000000c001', 'Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6061 (LD30)', 'Generic Aluminum, ANSI 6061 (LD30)',
    '00000000-0000-0000-0000-0000000000aa', NULL, NULL, 2771, 3.00, 3.10, NULL, NULL, 270, NULL, NULL, 185, NULL, NULL),
  ('00000000-0000-0000-0000-00000000b001', 'Bar and Tube Fabrication', 'Generic Aluminum, ANSI 6061', 'Aluminum, ANSI 6061', NULL,
    NULL, NULL, 2700, 6.20, 4.6392, NULL, NULL, 310, NULL, NULL, 230, NULL, 'al_6xxx');

CREATE TABLE public.material_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), raw_material_id uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  alias varchar(100) NOT NULL,
  alias_normalized varchar(100) GENERATED ALWAYS AS (upper(regexp_replace(alias::text, '[\s\-]', '', 'g'))) STORED UNIQUE
);
INSERT INTO public.material_aliases (raw_material_id, alias) VALUES
  ('00000000-0000-0000-0000-00000000e001', '6061'), ('00000000-0000-0000-0000-00000000e001', 'AA6061'), ('00000000-0000-0000-0000-00000000e001', 'AL6061'),
  ('00000000-0000-0000-0000-00000000a001', '7075');

CREATE TABLE public.raw_material_properties (
  raw_material_id uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE, property_key text NOT NULL, value_num numeric, value_text text,
  unit text, source_version varchar(20) NOT NULL, PRIMARY KEY (raw_material_id, property_key)
);
INSERT INTO public.raw_material_properties VALUES
  ('00000000-0000-0000-0000-00000000f001', 'specific_heat_rt_j_kg_k', 896, NULL, 'J/kg-K', 'reference'),
  ('00000000-0000-0000-0000-00000000f001', 'usa_name', NULL, 'AA 6061', NULL, 'reference');

CREATE TABLE public.material_stock_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reference_material text NOT NULL, raw_material_name text, stock_form text NOT NULL,
  location text NOT NULL, price_per_kg numeric NOT NULL CHECK (price_per_kg > 0), currency_code text NOT NULL, source text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), price_family text, family_factor numeric(8,4), price_as_of date, stale_since date,
  UNIQUE (reference_material, stock_form, location)
);
INSERT INTO public.material_stock_prices (reference_material, raw_material_name, stock_form, location, price_per_kg, currency_code, source, price_family, family_factor, price_as_of) VALUES
  ('Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'round_bar', 'India', 4.095, 'USD', 'Researched 8 Dec 2026', 'al_6xxx', 0.8826, '2026-11-01'),
  ('Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'plate', 'India', 5.184, 'USD', 'Researched 8 Dec 2026', 'al_6xxx', 1.1174, '2026-11-01'),
  ('Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'plate', 'USA', 7.438, 'USD', 'reference file', NULL, NULL, NULL),
  ('Aluminum, ANSI 7075', 'Generic Aluminum, ANSI 7075', 'plate', 'USA', 9.900, 'USD', 'reference file', NULL, NULL, NULL);

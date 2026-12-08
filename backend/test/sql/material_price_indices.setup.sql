-- Loaded before migration 1223 for material_price_indices.test.sql only (test/sql/run.sh).
-- the material catalog and the stock-form prices as the real database has them (migrations 069, 350, 833): migration 1223 gives the
-- catalog rows a price family and prices them from public price indices. One catalog row of each kind, and a customer's own copy.
CREATE TABLE public.raw_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), material_group varchar(255) NOT NULL, grade varchar(255) NOT NULL, organization_id uuid,
  cost numeric(15,4), cost_usa numeric(15,4), cost_india numeric(15,4), updated_at timestamptz DEFAULT now()
);
INSERT INTO public.raw_materials (material_group, grade, organization_id, cost_usa, cost_india) VALUES
  ('Ferrous & Non-Ferrous', 'Generic Stainless Steel, AISI 304', NULL, 5.10, 3.60),
  ('Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6061', NULL, 7.40, NULL),
  ('Bar and Tube Fabrication', 'Generic Titanium, Ti-6Al-4V', NULL, 60.00, 17.05),
  ('Ferrous & Non-Ferrous', 'Generic Default', NULL, 62.88, 62.88),
  ('Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6061', '00000000-0000-0000-0000-0000000000aa', 7.40, 3.10);
CREATE TABLE public.material_stock_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reference_material text NOT NULL, raw_material_name text, stock_form text NOT NULL,
  location text NOT NULL, price_per_kg numeric NOT NULL CHECK (price_per_kg > 0), currency_code text NOT NULL, source text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE (reference_material, stock_form, location)
);
INSERT INTO public.material_stock_prices (reference_material, raw_material_name, stock_form, location, price_per_kg, currency_code, source) VALUES
  ('Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'round_bar', 'India', 2.955, 'USD', 'reference file'),
  ('Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'plate', 'India', 3.741, 'USD', 'reference file'),
  ('Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'plate', 'USA', 7.438, 'USD', 'reference file'),
  ('Polycarbonate', 'Generic Polycarbonate', 'plate', 'India', 2.846, 'USD', 'reference file');

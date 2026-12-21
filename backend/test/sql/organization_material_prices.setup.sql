CREATE TABLE public.raw_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid REFERENCES public.organizations(id), user_id uuid,
  material_group varchar(255) NOT NULL, grade varchar(255) NOT NULL, name varchar(255),
  cost numeric, cost_usa numeric, cost_india numeric, cost_china numeric, cost_germany numeric, cost_france numeric,
  cost_w_europe numeric, cost_e_europe numeric, cost_uk numeric, cost_vietnam numeric, cost_mexico numeric,
  price_date date, cost_india_as_of date
);
ALTER TABLE public.raw_materials ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.raw_materials TO authenticated;
CREATE POLICY org_select_raw_materials ON public.raw_materials FOR SELECT
  USING (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY org_insert_raw_materials ON public.raw_materials FOR INSERT
  WITH CHECK (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY org_update_raw_materials ON public.raw_materials FOR UPDATE
  USING (organization_id IN (SELECT public.current_user_org_ids()))
  WITH CHECK (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY org_delete_raw_materials ON public.raw_materials FOR DELETE
  USING (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY master_insert_own ON public.raw_materials FOR INSERT
  WITH CHECK (user_id = auth.uid() AND (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids())));
CREATE POLICY master_update_own ON public.raw_materials FOR UPDATE
  USING (user_id = auth.uid() AND (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids())))
  WITH CHECK (user_id = auth.uid() AND (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids())));
CREATE POLICY master_delete_own ON public.raw_materials FOR DELETE
  USING (user_id = auth.uid() AND (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids())));

CREATE TABLE public.material_stock_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reference_material text NOT NULL, raw_material_name text,
  stock_form text NOT NULL, location text NOT NULL, price_per_kg numeric NOT NULL CHECK (price_per_kg > 0),
  currency_code text NOT NULL, source text NOT NULL, price_as_of date,
  UNIQUE (reference_material, stock_form, location)
);
ALTER TABLE public.material_stock_prices ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.material_stock_prices TO authenticated;
CREATE POLICY material_stock_prices_read ON public.material_stock_prices FOR SELECT TO authenticated USING (true);

INSERT INTO auth.users (id) VALUES
  ('11111111-0000-4000-8000-00000000000a'), ('11111111-0000-4000-8000-00000000000b'), ('11111111-0000-4000-8000-00000000000c');
INSERT INTO public.organizations (id) VALUES ('aaaaaaaa-0000-4000-8000-000000000001'), ('bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-0000-4000-8000-00000000000a', 'admin'),
  ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-0000-4000-8000-00000000000c', 'member'),
  ('bbbbbbbb-0000-4000-8000-000000000002', '11111111-0000-4000-8000-00000000000b', 'admin');

INSERT INTO public.raw_materials (id, user_id, material_group, grade, name, cost_usa, cost_india, price_date, cost_india_as_of) VALUES
  ('00000000-0000-4000-8000-00000000a061', '11111111-0000-4000-8000-00000000000a', 'Ferrous & Non-Ferrous',
   'Generic Aluminum, ANSI 6061', 'Aluminum, ANSI 6061', 5.875, 4.6392, DATE '2025-01-01', DATE '2026-11-01'),
  ('00000000-0000-4000-8000-00000000a062', '11111111-0000-4000-8000-00000000000a', 'Die Casting',
   'Generic Aluminum, ANSI 6061', 'Aluminum, ANSI 6061', 5.711, 4.6392, DATE '2025-01-01', DATE '2026-11-01'),
  ('00000000-0000-4000-8000-0000000c1018', NULL, 'Ferrous & Non-Ferrous',
   'Generic Carbon Steel, AISI 1018', 'Carbon Steel, AISI 1018', 1.2, NULL, DATE '2025-01-01', NULL);
INSERT INTO public.raw_materials (id, organization_id, user_id, material_group, grade, name, cost_india) VALUES
  ('00000000-0000-4000-8000-0000000a0a0a', 'aaaaaaaa-0000-4000-8000-000000000001', '11111111-0000-4000-8000-00000000000a',
   'Ferrous & Non-Ferrous', 'A house alloy', 'A house alloy', 3);

INSERT INTO public.material_stock_prices (reference_material, raw_material_name, stock_form, location, price_per_kg, currency_code, source, price_as_of) VALUES
  ('Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'round_bar', 'India', 4.095, 'USD', 'index', DATE '2026-11-01'),
  ('Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'plate', 'India', 5.184, 'USD', 'index', DATE '2026-11-01'),
  ('Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'round_bar', 'USA', 6.639, 'USD', 'workbook', NULL);

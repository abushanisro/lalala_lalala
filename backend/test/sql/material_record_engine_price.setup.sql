-- Loaded before migration 1244 for material_record_engine_price.test.sql only (test/sql/run.sh): the table the migration alters, as far
-- as the migration reads it, with records as Apply wrote them before.
CREATE TABLE IF NOT EXISTS public.raw_material_cost_records (
  id uuid PRIMARY KEY,
  unit_cost numeric(15,6) NOT NULL,
  notes text
);
INSERT INTO public.raw_material_cost_records (id, unit_cost, notes) VALUES
  -- written at the engine's price, no catalog price
  ('00000000-0000-0000-0000-00000000a001', 14.079882, 'No raw_materials price for "Grade A" at India: the unit cost is the cost engine''s price per kg (14.0799 USD).'),
  -- written at the engine's price over a catalog price
  ('00000000-0000-0000-0000-00000000a002', 7.011000, 'The unit cost is the cost engine''s price per kg (7.0110 USD), the price the quote used; raw_materials lists 5.3800 USD for "Grade B" at USA.'),
  -- the same note, but a person changed the unit cost since
  ('00000000-0000-0000-0000-00000000a003', 9.500000, 'No raw_materials price for "Grade C" at India: the unit cost is the cost engine''s price per kg (14.0799 USD).'),
  -- a catalog price, never the engine's
  ('00000000-0000-0000-0000-00000000a004', 2.770000, NULL),
  -- a person's own note
  ('00000000-0000-0000-0000-00000000a005', 3.100000, 'Supplier quote of March');

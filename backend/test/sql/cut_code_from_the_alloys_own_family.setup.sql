-- Loaded before migration 1257 for cut_code_from_the_alloys_own_family.test.sql only (test/sql/run.sh): the catalog rows the cases need.
CREATE TABLE public.raw_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), material_group varchar(255) NOT NULL, grade varchar(255) NOT NULL, name varchar(255), cut_code decimal(10,2)
);
INSERT INTO public.raw_materials (material_group, grade, cut_code) VALUES
  ('Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6012', 30.11), ('Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6061', 30.11),
  ('Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6061 (LD30)', 30.11), ('Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6101', NULL),
  ('Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 2024', 30.21),
  ('Casting Investment', 'Generic Aluminum, ANSI 6101', NULL),
  ('Ferrous & Non-Ferrous', 'Generic Stainless Steel, AISI 304', 5.20), ('Ferrous & Non-Ferrous', 'Generic Stainless Steel, AISI 304L', 5.21),
  ('Ferrous & Non-Ferrous', 'SS304', NULL),
  ('Ferrous & Non-Ferrous', 'Generic Steel, Cold Worked, AISI 1010', 1.10), ('Ferrous & Non-Ferrous', 'Generic Steel, Cold Worked, AISI 1018', 1.20),
  ('Ferrous & Non-Ferrous', 'Generic Steel, Cold Worked, AISI 1012', NULL);

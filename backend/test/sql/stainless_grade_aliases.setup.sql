-- Loaded before migration 1255 for stainless_grade_aliases.test.sql only (test/sql/run.sh): the catalog tables as the real database
-- has them, with a grade held in two process groups, one held only outside the general group, a row named by the shorthand itself,
-- rows whose designation is not an AISI number, and an alias already on file.
CREATE TABLE public.raw_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), material_group varchar(255) NOT NULL, grade varchar(255) NOT NULL, name varchar(255)
);
INSERT INTO public.raw_materials (id, material_group, grade, name) VALUES
  ('00000000-0000-0000-0000-000000000416', 'Ferrous & Non-Ferrous', 'Generic Stainless Steel, 416', 'Generic Stainless Steel, 416'),
  ('00000000-0000-0000-0000-00000000c416', 'Casting Investment', 'Generic Stainless Steel, 416', 'Stainless Steel, 416'),
  ('00000000-0000-0000-0000-00000000316a', 'Ferrous & Non-Ferrous', 'Generic Stainless Steel, AISI 316L', 'Stainless Steel, AISI 316L'),
  ('00000000-0000-0000-0000-000000000174', 'Ferrous & Non-Ferrous', 'Generic Stainless Steel, 17-4PH', 'Stainless Steel, 17-4PH'),
  ('00000000-0000-0000-0000-00000000b410', 'Bar and Tube Fabrication', 'Generic Stainless Steel, AISI 410', 'Stainless Steel, AISI 410'),
  ('00000000-0000-0000-0000-000000000304', 'Ferrous & Non-Ferrous', 'Generic Stainless Steel, AISI 304', 'Stainless Steel, AISI 304'),
  ('00000000-0000-0000-0000-00000000a304', 'Ferrous & Non-Ferrous', 'SS304', '304'),
  ('00000000-0000-0000-0000-0000000e1430', 'Ferrous & Non-Ferrous', 'Generic Stainless Steel, Alloy (EN 1.4307)', 'Generic Stainless Steel, Alloy (EN 1.4307)'),
  ('00000000-0000-0000-0000-00000000a240', 'Ferrous & Non-Ferrous', 'Generic Stainless Steel, A240', 'Stainless Steel, A240'),
  ('00000000-0000-0000-0000-000000006061', 'Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6061', 'Aluminum, ANSI 6061');
CREATE TABLE public.material_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), raw_material_id uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  alias varchar(100) NOT NULL,
  alias_normalized varchar(100) GENERATED ALWAYS AS (upper(regexp_replace(alias::text, '[\s\-]', '', 'g'))) STORED UNIQUE
);
INSERT INTO public.material_aliases (raw_material_id, alias) VALUES
  ('00000000-0000-0000-0000-00000000a304', 'AISI304'), ('00000000-0000-0000-0000-000000006061', 'AL6061');

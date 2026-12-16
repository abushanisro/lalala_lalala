-- Loaded before migration 1265 for mill_tilt_limit.test.sql only (test/sql/run.sh): machine records as the real database has them,
-- with the columns the migration reads and writes. A reference 5 axis mill in two locations, one with no specs yet, one a shop added
-- itself, and a machine of another class under a reference mill's name.
ALTER TABLE public.mhr_records
  ADD COLUMN IF NOT EXISTS machine_name varchar(255), ADD COLUMN IF NOT EXISTS machine_class varchar(100),
  ADD COLUMN IF NOT EXISTS specs jsonb, ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

INSERT INTO public.mhr_records (id, location, machine_name, machine_class, specs) VALUES
  ('00000000-0000-0000-0000-000000001201', 'USA',   'Virtual 5 Axis Mill - Large', '5_axis_mill', '{"index_time_s": 1.1, "rapid_traverse_mm_per_min": 38100}'),
  ('00000000-0000-0000-0000-000000001202', 'India', 'Virtual 5 Axis Mill - Large', '5_axis_mill', '{"index_time_s": 1.1, "rate_currency": "INR"}'),
  ('00000000-0000-0000-0000-000000000401', 'USA',   'Mazak Vortex 1400',           '5_axis_mill', NULL),
  ('00000000-0000-0000-0000-000000001101', 'India', 'DMU 40 eVo Linear',           '5_axis_mill', '{}'),
  ('00000000-0000-0000-0000-00000000aaaa', 'India', 'Our own 5 axis mill',         '5_axis_mill', '{"index_time_s": 2}'),
  ('00000000-0000-0000-0000-00000000bbbb', 'USA',   'Virtual 5 Axis Mill - Large', '4_axis_mill', '{"index_time_s": 1.8}');

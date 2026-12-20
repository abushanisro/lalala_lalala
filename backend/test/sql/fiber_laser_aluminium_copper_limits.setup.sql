-- Loaded before migration 1278 for fiber_laser_aluminium_copper_limits.test.sql only (test/sql/run.sh): the machine columns the cases need.
ALTER TABLE public.mhr_records
  ADD COLUMN machine_name text, ADD COLUMN process_group text, ADD COLUMN machine_class text, ADD COLUMN power_kw numeric,
  ADD COLUMN max_thickness_mm numeric, ADD COLUMN max_thickness_ms_mm numeric,
  ADD COLUMN max_thickness_al_mm numeric, ADD COLUMN max_thickness_cu_mm numeric;
INSERT INTO public.mhr_records (machine_name, location, process_group, machine_class, power_kw) VALUES
  ('fiber 2', 'India', 'Sheet Metal', 'fiber_laser', 2), ('fiber 3', 'USA', 'Sheet Metal', 'fiber_laser', 3),
  ('fiber 4', 'India', 'Sheet Metal', 'fiber_laser', 4), ('fiber 6', 'India', 'Sheet Metal', 'fiber_laser', 6),
  ('fiber 8', 'China', 'Sheet Metal', 'fiber_laser', 8), ('fiber 10', 'India', 'Sheet Metal', 'fiber_laser', 10),
  ('fiber 12', 'India', 'Sheet Metal', 'fiber_laser', 12), ('co2 4', 'India', 'Sheet Metal', 'co2_laser', 4);
INSERT INTO public.mhr_records (machine_name, location, process_group, machine_class, power_kw, max_thickness_al_mm, max_thickness_cu_mm)
VALUES ('fiber 6 set', 'India', 'Sheet Metal', 'fiber_laser', 6, 18, 8);
INSERT INTO public.mhr_records (machine_name, location, process_group, machine_class, power_kw, organization_id)
VALUES ('fiber 6 own', 'India', 'Sheet Metal', 'fiber_laser', 6, gen_random_uuid());

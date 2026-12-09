-- Loaded before migration 1243 for india_carburising_hard_chrome_market_price.test.sql only (test/sql/run.sh): the service rows the
-- migration writes to, and rows it must leave alone.
ALTER TABLE public.mhr_records
  ADD COLUMN IF NOT EXISTS location varchar(100), ADD COLUMN IF NOT EXISTS machine_name varchar(255), ADD COLUMN IF NOT EXISTS machine_class varchar(100),
  ADD COLUMN IF NOT EXISTS process_group varchar(100), ADD COLUMN IF NOT EXISTS organization_id uuid, ADD COLUMN IF NOT EXISTS specs jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, specs) VALUES
  -- India's reference rows of the two services, with the prices migration 1193 gave them.
  ('00000000-0000-0000-0000-0000000d1001', 'India', 'defaultCarburize',    'heat_treat_carburize',        'Heat Treatment',    NULL, '{"unit_weight_cost_usd_per_kg": 0.1346, "min_batch_cost_usd": 8.0546, "min_batch_weight_kg": 14.09}'),
  ('00000000-0000-0000-0000-0000000d1002', 'India', 'Default-Hard Chrome', 'surface_hard_chrome_plating', 'Surface Treatment', NULL, '{"application_cost_per_area_usd_per_m2": 5.0438, "extra_thickness_cost_per_area_usd_per_m2": 0.0507}'),
  -- Left alone: the same services in the reference country, another India service, and a customer's own India row.
  ('00000000-0000-0000-0000-0000000d1003', 'USA',   'defaultCarburize',    'heat_treat_carburize',        'Heat Treatment',    NULL, '{"unit_weight_cost_usd_per_kg": 1, "min_batch_cost_usd": 26.7, "min_batch_weight_kg": 14.09}'),
  ('00000000-0000-0000-0000-0000000d1004', 'USA',   'Default-Hard Chrome', 'surface_hard_chrome_plating', 'Surface Treatment', NULL, '{"application_cost_per_area_usd_per_m2": 91.58}'),
  ('00000000-0000-0000-0000-0000000d1005', 'India', 'defaultVacuumAirHarden', 'heat_treat_vacuum_air_harden', 'Heat Treatment', NULL, '{"unit_weight_cost_usd_per_kg": 0.186, "min_batch_cost_usd": 10.0456, "min_batch_weight_kg": 12.7}'),
  ('00000000-0000-0000-0000-0000000d1006', 'India', 'Our carburising', 'heat_treat_carburize', 'Heat Treatment', '00000000-0000-0000-0000-0000000000aa', '{"unit_weight_cost_usd_per_kg": 0.4}'),
  ('00000000-0000-0000-0000-0000000d1007', 'India', 'Default Zinc Plating', 'surface_zinc_plating', 'Surface Treatment', NULL, '{"application_cost_per_area_usd_per_m2": 2.4211}');

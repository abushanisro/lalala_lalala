-- Loaded before migration 1225 for india_region_machine_rates.test.sql only (test/sql/run.sh): the columns of mhr_records the
-- migration reads and writes (the shared stub has none of them), the budget exchange rate, and a handful of machines.
ALTER TABLE public.mhr_records
  ADD COLUMN IF NOT EXISTS location varchar(100), ADD COLUMN IF NOT EXISTS machine_name varchar(255), ADD COLUMN IF NOT EXISTS machine_class varchar(100),
  ADD COLUMN IF NOT EXISTS process_group varchar(100), ADD COLUMN IF NOT EXISTS commodity_code varchar(100), ADD COLUMN IF NOT EXISTS organization_id uuid,
  ADD COLUMN IF NOT EXISTS machine_price_usd numeric, ADD COLUMN IF NOT EXISTS machine_power_kw numeric, ADD COLUMN IF NOT EXISTS machine_length_mm numeric,
  ADD COLUMN IF NOT EXISTS machine_width_mm numeric, ADD COLUMN IF NOT EXISTS machine_life_yr numeric, ADD COLUMN IF NOT EXISTS footprint_allowance_factor numeric,
  ADD COLUMN IF NOT EXISTS wage_grade varchar(50), ADD COLUMN IF NOT EXISTS direct_overhead_rate numeric(12,4), ADD COLUMN IF NOT EXISTS indirect_overhead_rate numeric(12,4),
  ADD COLUMN IF NOT EXISTS benchmark_direct_overhead_rate_usd_hr numeric, ADD COLUMN IF NOT EXISTS benchmark_indirect_overhead_rate_usd_hr numeric,
  ADD COLUMN IF NOT EXISTS benchmark_labor_rate_usd_hr numeric, ADD COLUMN IF NOT EXISTS total_machine_hour_rate numeric(15,2),
  ADD COLUMN IF NOT EXISTS mhr_usd_per_hour numeric(15,4), ADD COLUMN IF NOT EXISTS manual_mhr_value numeric(15,2),
  ADD COLUMN IF NOT EXISTS fully_burdened_local_per_hr numeric(15,2), ADD COLUMN IF NOT EXISTS usd_lhr_total numeric(12,4),
  ADD COLUMN IF NOT EXISTS usd_labor_rate_per_hr numeric(12,4), ADD COLUMN IF NOT EXISTS mhr_source text, ADD COLUMN IF NOT EXISTS specs jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

CREATE TABLE IF NOT EXISTS public.exchange_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), from_currency text NOT NULL, to_currency text NOT NULL, rate numeric NOT NULL,
  rate_type text NOT NULL, effective_date date NOT NULL, is_active boolean NOT NULL DEFAULT true
);
INSERT INTO public.exchange_rates (from_currency, to_currency, rate, rate_type, effective_date) VALUES ('USD', 'INR', 93.93, 'budget', '2026-11-16');

INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs) VALUES
  -- Three machining centres of one class: the cheapest, the middle and the dearest of the reference.
  ('00000000-0000-0000-0000-0000000a0001', 'India', 'Mill small',  '3_axis_mill', 'Machining', NULL, 100000, 20, 3000, 2000, 10, 3, '5 - Metal', 9.00, 1.00, 10.00, 10.00, NULL, 2.75, 2.75, 'legacy_import', '{"is_preferred": true}'),
  ('00000000-0000-0000-0000-0000000a0002', 'India', 'Mill medium', '3_axis_mill', 'Machining', NULL, 250000, 20, 3000, 2000, 10, 3, '5 - Metal', 18.00, 2.00, 20.00, 20.00, 20.00, 2.75, 2.75, 'legacy_import', NULL),
  ('00000000-0000-0000-0000-0000000a0003', 'India', 'Mill large',  '3_axis_mill', 'Machining', NULL, 600000, 20, 3000, 2000, 10, 3, '5 - Metal', 45.00, 5.00, 50.00, 50.00, NULL, 2.75, 2.75, 'legacy_import', NULL),
  -- A class bought abroad, a saw of Stock Machining, a class with no economics, and a machine with no wage grade.
  ('00000000-0000-0000-0000-0000000a0004', 'India', 'Jig grinder', 'jig_grind', 'Machining', NULL, 250000, 30, 4000, 2500, 10, NULL, '2 - Metal', 11.00, 1.09, 12.09, 12.09, NULL, 1.65, 1.65, 'legacy_import', NULL),
  ('00000000-0000-0000-0000-0000000a0005', 'India', 'Band saw',    'band_saw', 'Stock Machining', NULL, 50000, 10, 2000, 1000, 10, 3, '2 - Metal', 7.00, 2.50, 9.50, 9.50, NULL, 1.65, 1.65, 'legacy_import', NULL),
  ('00000000-0000-0000-0000-0000000a0006', 'India', 'Demask cell', 'demask', 'Machining', NULL, 0, 2, 1000, 1000, 10, 3, '2 - Metal', 0.25, 4.07, 4.32, 4.32, NULL, 1.65, 1.65, 'legacy_import', NULL),
  ('00000000-0000-0000-0000-0000000a0007', 'India', 'Bench',       'machining_inspection', 'Machining', NULL, 5000, 0, 1000, 1000, 10, 3, NULL, 0.24, 0.88, 1.12, 1.12, NULL, 2.30, 2.30, 'legacy_import', NULL),
  -- Not touched: a customer's own machine, a machine of another process group, the same class in another country.
  ('00000000-0000-0000-0000-0000000a0008', 'India', 'Our own mill', '3_axis_mill', 'Machining', '00000000-0000-0000-0000-0000000000aa', 80000, 15, 2500, 2000, 10, 3, '5 - Metal', 6.00, 1.00, 7.00, 7.00, NULL, 3.00, 3.00, 'manual', NULL),
  ('00000000-0000-0000-0000-0000000a0009', 'India', 'Trim mill',   '3_axis_mill', 'Die Casting', NULL, 120000, 20, 3000, 2000, 10, 3, '5 - Metal', 12.00, 1.00, 13.00, 13.00, NULL, 2.75, 2.75, 'legacy_import', NULL),
  ('00000000-0000-0000-0000-0000000a0010', 'USA',   'Mill medium', '3_axis_mill', 'Machining', NULL, 250000, 20, 3000, 2000, 10, 3, '5 - Metal', 35.00, 4.00, 39.00, 39.00, NULL, 47.36, 47.36, 'legacy_import', NULL);

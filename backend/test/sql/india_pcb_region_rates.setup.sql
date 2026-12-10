-- Loaded before migrations 1225 to 1241 for india_pcb_region_rates.test.sql only (test/sql/run.sh): everything
-- india_assembly_composites_powder_region_rates.setup.sql holds, then the PCB rows migration 1241 works on.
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


-- ---- for migration 1226 ----
ALTER TABLE public.mhr_records ADD COLUMN IF NOT EXISTS country_code text, ADD COLUMN IF NOT EXISTS currency text,
  ADD COLUMN IF NOT EXISTS benchmark_source_key text, ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now(), ADD COLUMN IF NOT EXISTS operators numeric;

-- The electricity price table as migration 1004 makes it (the test database has it only where the shared stubs do).
CREATE TABLE IF NOT EXISTS public.location_electricity_prices (
  location text PRIMARY KEY, price_per_kwh numeric NOT NULL CHECK (price_per_kwh > 0), currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  basis text NOT NULL CHECK (char_length(btrim(basis)) >= 3), source_url text, retrieved_on date NOT NULL
);
INSERT INTO public.location_electricity_prices (location, price_per_kwh, currency, basis, retrieved_on) VALUES ('USA', 0.0851, 'USD', 'reference', '2026-11-13')
ON CONFLICT (location) DO UPDATE SET price_per_kwh = EXCLUDED.price_per_kwh;

INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- India forging: one screw press (a class with one machine is the typical one) and an induction heater whose energy is its rating.
  ('00000000-0000-0000-0000-0000000f0001', 'India', 'Screw press',      'forging_press',                   'Forging', NULL, 250000, 30, 2000, 2000, 10, 2.5, '3 - Metal', 50.00, 13.30, 63.30, 63.30, NULL, 1.73, 1.73, 'legacy_import', '{"press_force_kn": 10000, "cycle_time_s": 6}', 'IN', 'USD', 'Press:Screw press:India', 2),
  ('00000000-0000-0000-0000-0000000f0002', 'India', 'Induction heater', 'forging_conveyor_induction_heat', 'Forging', NULL, 550000, 1000, 5000, 2000, 10, 2.5, '4 - Metal', 300.00, 36.85, 336.85, 336.85, NULL, 2.30, 2.30, 'legacy_import', '{"total_coil_length_mm": 3000}', 'IN', 'USD', 'Heat:Induction heater:India', 1),
  -- USA forging twin of the press: the reference the India rate is held against.
  ('00000000-0000-0000-0000-0000000f0011', 'USA',   'Screw press',      'forging_press',                   'Forging', NULL, 250000, 30, 2000, 2000, 10, 2.5, '3 - Metal', 50.00, 13.30, 63.30, 63.30, NULL, 30.00, 30.00, 'legacy_import', '{"press_force_kn": 10000, "cycle_time_s": 6}', 'US', 'USD', 'Press:Screw press', 2),
  -- USA sand casting: a moulding machine, a melting furnace (no rate of its own: the engine works it out), a class with no Indian
  -- economics, and a customer's own machine. India has none of them before the migration.
  ('00000000-0000-0000-0000-0000000c0001', 'USA', 'Jolt squeeze', 'sand_casting_manual_std_moldmaking', 'Sand Casting', NULL, 55000, 10, 2000, 1500, 10, 2.5, '3 - Casting', 20.00, 6.51, 26.51, 26.51, NULL, 30.00, 30.00, 'legacy_import', '{"flask_height_mm": 300}', 'US', 'USD', 'Mould:Jolt squeeze', 1),
  ('00000000-0000-0000-0000-0000000c0002', 'USA', 'Induction - 1 t', 'sand_casting_melting', 'Sand Casting', NULL, 40000, 750, 3000, 2000, 10, 2.5, '3 - Casting', NULL, NULL, NULL, NULL, NULL, 30.00, 30.00, 'legacy_import', '{"furnace_capacity_m3": 0.14, "max_temperature_c": 1700, "yield_loss_factor": 0.05}', 'US', 'USD', 'Melt:Induction - 1 t', 1),
  ('00000000-0000-0000-0000-0000000c0003', 'USA', 'Odd machine',  'sand_casting_unknown_class', 'Sand Casting', NULL, 10000, 5, 1000, 1000, 10, 2.5, '2 - Casting', 5.00, 1.00, 6.00, 6.00, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'Odd:Odd machine', 1),
  ('00000000-0000-0000-0000-0000000c0004', 'USA', 'Own squeezer', 'sand_casting_manual_std_moldmaking', 'Sand Casting', '00000000-0000-0000-0000-00000000aaaa', 55000, 10, 2000, 1500, 10, 2.5, '3 - Casting', 20.00, 6.51, 26.51, 26.51, NULL, 30.00, 30.00, 'manual', '{}', 'US', 'USD', NULL, 1),
  -- India die casting: a pressure die casting machine, and the melting class, which is not rated.
  ('00000000-0000-0000-0000-0000000d0001', 'India', 'Die caster 250 t', 'die_casting_high_pressure_die_casting', 'Die Casting', NULL, 300000, 30, 5000, 2000, 10, 2.5, '2 - Casting', 18.00, 2.74, 20.74, 20.74, NULL, 2.14, 2.14, 'legacy_import', '{"clamping_force_kn": 2500}', 'IN', 'USD', 'HPDC:Die caster 250 t:India', 1),
  ('00000000-0000-0000-0000-0000000d0002', 'India', 'Crucible',         'die_casting_melting',                   'Die Casting', NULL,  40000, 25, 1000, 1000, 10, 2.5, '3 - Casting', NULL, NULL, 0, 0, NULL, 2.25, 2.25, 'legacy_import', '{"furnace_capacity_m3": 0.04}', 'IN', 'USD', 'Melt:Crucible:India', 1);


-- ---- for migration 1229 ----
INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- India sheet metal as the reference has it: no footprint, no life, no power, the rate in the total and the hand-entered column only.
  ('00000000-0000-0000-0000-0000000e0001', 'India', 'Fiber laser 6 kW', 'fiber_laser', 'Sheet Metal', NULL, 586000, NULL, NULL, NULL, NULL, NULL, '3 - Metal', 30.00, 6.88, 36.88, NULL, 36.88, 2.22, NULL, 'legacy_import', '{"is_preferred": "true"}', 'IN', 'USD', 'Fiber Laser:Fiber laser 6 kW:India', 1),
  ('00000000-0000-0000-0000-0000000e0011', 'USA',   'Fiber laser 6 kW', 'fiber_laser', 'Sheet Metal', NULL, 586000, NULL, NULL, NULL, NULL, NULL, '3 - Metal', 30.00, 6.88, 36.88, 36.88, 36.88, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'Fiber Laser:Fiber laser 6 kW', 1),
  -- A press with no class in India whose USA twin has one, one whose twin has none either, and a customer's own.
  ('00000000-0000-0000-0000-0000000e0002', 'India', 'Standard Press - 1,500kN', NULL, 'Sheet Metal', NULL, 105000, NULL, NULL, NULL, NULL, NULL, '3 - Metal', 28.00, 7.73, 35.73, NULL, 35.73, 2.22, NULL, 'legacy_import', '{}', 'IN', 'USD', 'Standard Press:Standard Press - 1,500kN:India', 1),
  ('00000000-0000-0000-0000-0000000e0012', 'USA',   'Standard Press - 1,500kN', 'standard_press', 'Sheet Metal', NULL, 105000, NULL, NULL, NULL, NULL, NULL, '3 - Metal', 28.00, 7.73, 35.73, 35.73, 35.73, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'Standard Press:Standard Press - 1,500kN', 1),
  ('00000000-0000-0000-0000-0000000e0003', 'India', 'Default Press', NULL, 'Sheet Metal', NULL, 529000, NULL, NULL, NULL, NULL, NULL, '3 - Metal', 28.00, 7.73, 35.73, NULL, 35.73, 2.22, NULL, 'legacy_import', '{}', 'IN', 'USD', 'Tandem Press:Default Press:India', 1),
  ('00000000-0000-0000-0000-0000000e0013', 'USA',   'Default Press', NULL, 'Sheet Metal', NULL, 529000, NULL, NULL, NULL, NULL, NULL, '3 - Metal', 28.00, 7.73, 35.73, 35.73, 35.73, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'Tandem Press:Default Press', 1),
  ('00000000-0000-0000-0000-0000000e0004', 'India', 'Standard Press - 1,500kN', NULL, 'Sheet Metal', '00000000-0000-0000-0000-00000000aaaa', 105000, NULL, NULL, NULL, NULL, NULL, '3 - Metal', 20.00, 2.00, 22.00, NULL, 22.00, 3.00, NULL, 'manual', '{}', 'IN', 'USD', NULL, 1);

-- ---- for migration 1230 ----
INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- Five India injection presses from a small one to one a hundred times its price: the middle one is ten times the smallest.
  ('00000000-0000-0000-0000-0000000b0001', 'India', 'Press 30 t',    'injection_molding', 'Plastic Molding', NULL,   30000,  15,  3500, 1000, 10, 2.5, NULL, 6.00, 1.00, 7.00, 7.00, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'IM:Press 30 t:India', 1),
  ('00000000-0000-0000-0000-0000000b0002', 'India', 'Press 100 t',   'injection_molding', 'Plastic Molding', NULL,  100000,  30,  4500, 1200, 10, 2.5, NULL, 9.00, 1.50, 10.50, 10.50, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'IM:Press 100 t:India', 1),
  ('00000000-0000-0000-0000-0000000b0003', 'India', 'Press 350 t',   'injection_molding', 'Plastic Molding', NULL,  300000,  70,  7000, 2000, 10, 2.5, NULL, 23.00, 4.00, 27.00, 27.00, NULL, 1.65, 1.65, 'legacy_import', '{"is_preferred": "true"}', 'IN', 'USD', 'IM:Press 350 t:India', 1),
  ('00000000-0000-0000-0000-0000000b0004', 'India', 'Press 1,000 t', 'injection_molding', 'Plastic Molding', NULL, 1000000, 130, 12000, 2500, 10, 2.5, NULL, 60.00, 10.00, 70.00, 70.00, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'IM:Press 1,000 t:India', 1),
  ('00000000-0000-0000-0000-0000000b0005', 'India', 'Press 3,000 t', 'injection_molding', 'Plastic Molding', NULL, 3000000, 300, 20000, 5000, 10, 2.5, NULL, 150.00, 25.00, 175.00, 175.00, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'IM:Press 3,000 t:India', 1),
  ('00000000-0000-0000-0000-0000000b0013', 'USA',   'Press 350 t',   'injection_molding', 'Plastic Molding', NULL,  300000,  70,  7000, 2000, 10, 2.5, NULL, 23.00, 4.00, 27.00, 27.00, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'IM:Press 350 t', 1),
  -- A two-colour press with no footprint of its own, a rotational moulding machine (its oven's heat is its rated power at half load),
  -- and the vacuum casting machine, which keeps the rate built for it.
  ('00000000-0000-0000-0000-0000000b0006', 'India', 'Two-colour 200 t', 'assembly_plastic_molding_multi_shot_molding', 'Assembly Plastic Molding', NULL, 790000, NULL, NULL, NULL, 10, NULL, '5 - Plastic', 40.00, 6.00, 46.00, 46.00, NULL, 2.15, 2.15, 'legacy_import', '{}', 'IN', 'USD', 'MS:Two-colour 200 t:India', 1),
  ('00000000-0000-0000-0000-0000000b0007', 'India', 'Roto shuttle',     'roto_blow_molding_rotational_mold',           'Roto & Blow Molding',      NULL, 270000,   80, 4000, 2000, 10, 2.5, '4 - Plastic', 21.00, 3.60, 24.60, 24.60, NULL, 1.96, 1.96, 'legacy_import', '{}', 'IN', 'USD', 'Roto:Roto shuttle:India', 1),
  ('00000000-0000-0000-0000-0000000b0008', 'India', 'Vacuum casting machine', 'vacuum_casting_machine',                'Plastic Molding',          NULL,   4791,    3, 1000, 1000, 10, 2.5, '3 - Plastic', 1.10, 0.20, 1.30, 1.30, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'VC:Vacuum casting machine:India', 1);

-- ---- for migration 1234 ----
INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- The Casting group: three pressure die casting machines (the cheapest, the middle and the dearest of the reference) with a USA twin
  -- of the middle one, a melting furnace the reference gives no hour rate, and a permanent-mould melter.
  ('00000000-0000-0000-0000-0000000ca001', 'India', 'Die caster small', 'casting_die_casting', 'Casting', NULL, 200000, 30, 5000, 2000, 10, 2.5, '3 - Casting', 12.00, 2.00, 14.00, 14.00, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'Cast:Die caster small:India', 1),
  ('00000000-0000-0000-0000-0000000ca002', 'India', 'Die caster medium', 'casting_die_casting', 'Casting', NULL, 275000, 45, 6000, 2500, 10, 2.5, '3 - Casting', 16.82, 2.60, 19.42, 19.42, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'Cast:Die caster medium:India', 1),
  ('00000000-0000-0000-0000-0000000ca003', 'India', 'Die caster large', 'casting_die_casting', 'Casting', NULL, 3975000, 200, 12000, 4000, 10, 2.5, '3 - Casting', 240.00, 30.00, 270.00, 270.00, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'Cast:Die caster large:India', 1),
  ('00000000-0000-0000-0000-0000000ca012', 'USA', 'Die caster medium', 'casting_die_casting', 'Casting', NULL, 275000, 45, 6000, 2500, 10, 2.5, '3 - Casting', 16.82, 2.60, 19.42, 19.42, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'Cast:Die caster medium', 1),
  ('00000000-0000-0000-0000-0000000ca004', 'India', 'Induction - DI', 'casting_melting', 'Casting', NULL, 68500, 0, 2440, 2440, 10, 2.5, '3 - Casting', 0.00, 0.00, 0.00, 0.00, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'Cast:Induction - DI:India', 1),
  ('00000000-0000-0000-0000-0000000ca005', 'India', 'Induction - DI', 'casting_pm_melting', 'Casting', NULL, 68500, 0, 2440, 2440, 10, 2.5, '3 - Casting', 5.32, 1.93, 7.25, 7.25, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'CastPM:Induction - DI:India', 1),
  -- Casting Investment: a wax press with a USA twin, a gas-fired burnout furnace, and three pouring furnaces from a small induction
  -- furnace to a vacuum casting furnace twenty-five times its price.
  ('00000000-0000-0000-0000-0000000cb001', 'India', 'Wax Injection 35 Ton', 'casting_investment_wax_pattern_molding', 'Casting Investment', NULL, 188000, 6.4, 2000, 1500, 10, 2.5, '3 - Casting', 9.92, 1.60, 11.52, 11.52, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'Inv:Wax Injection 35 Ton:India', 1),
  ('00000000-0000-0000-0000-0000000cb011', 'USA', 'Wax Injection 35 Ton', 'casting_investment_wax_pattern_molding', 'Casting Investment', NULL, 188000, 6.4, 2000, 1500, 10, 2.5, '3 - Casting', 9.92, 1.60, 11.52, 11.52, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'Inv:Wax Injection 35 Ton', 1),
  ('00000000-0000-0000-0000-0000000cb002', 'India', 'Burnout furnace', 'casting_investment_mold_burnout', 'Casting Investment', NULL, 185000, 594.5, 2000, 1600, 10, 2.5, '2 - Casting', 82.67, 9.00, 91.67, 91.67, NULL, 2.14, 2.14, 'legacy_import', '{}', 'IN', 'USD', 'Inv:Burnout furnace:India', 1),
  ('00000000-0000-0000-0000-0000000cb003', 'India', 'Induction 25 kg', 'casting_investment_metal_pouring', 'Casting Investment', NULL, 100000, 150, 900, 600, 10, 2.5, '3 - Casting', 29.50, 4.00, 33.50, 33.50, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'Inv:Induction 25 kg:India', 1),
  ('00000000-0000-0000-0000-0000000cb004', 'India', 'Induction 250 kg', 'casting_investment_metal_pouring', 'Casting Investment', NULL, 180000, 650, 1300, 1200, 10, 2.5, '3 - Casting', 89.31, 10.00, 99.31, 99.31, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'Inv:Induction 250 kg:India', 1),
  ('00000000-0000-0000-0000-0000000cb005', 'India', 'Vacuum furnace', 'casting_investment_metal_pouring', 'Casting Investment', NULL, 2500000, 550, 8000, 8000, 10, 2.5, '3 - Casting', 189.50, 20.00, 209.50, 209.50, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'Inv:Vacuum furnace:India', 1);

-- ---- for migration 1235 ----
INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- Three gas billet heaters: the smallest, the middle and the largest of the reference.
  ('00000000-0000-0000-0000-0000000f1001', 'India', 'Billet heater 3.5 in', 'bar_tube_fab_billet_preheat', 'Bar and Tube Fabrication', NULL, 75000, 18.5, 20000, 4200, 10, 2.5, '1 - Metal', 5.90, 1.00, 6.90, 6.90, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'BT:Billet heater 3.5 in:India', 1),
  ('00000000-0000-0000-0000-0000000f1002', 'India', 'Billet heater 9 in', 'bar_tube_fab_billet_preheat', 'Bar and Tube Fabrication', NULL, 250000, 39.5, 27000, 4200, 10, 2.5, '1 - Metal', 17.00, 2.50, 19.50, 19.50, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'BT:Billet heater 9 in:India', 1),
  ('00000000-0000-0000-0000-0000000f1003', 'India', 'Billet heater 16 in', 'bar_tube_fab_billet_preheat', 'Bar and Tube Fabrication', NULL, 500000, 47, 35000, 4500, 10, 2.5, '1 - Metal', 30.10, 4.00, 34.10, 34.10, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'BT:Billet heater 16 in:India', 1),
  -- A plate roll (the same equipment as the sheet metal class) with a USA twin, a tube bender the reference gives no price, power or size, three
  -- extrusion presses from a 3 inch press to one fifty-six times its price, and a stock station with no machine.
  ('00000000-0000-0000-0000-0000000f1004', 'India', '3 Roll Bender', 'bar_tube_fab_3_roll_bending', 'Bar and Tube Fabrication', NULL, 85000, 8, 4300, 1400, 10, 2.5, '4 - Metal', 5.10, 1.00, 6.10, 6.10, NULL, 2.30, 2.30, 'legacy_import', '{}', 'IN', 'USD', 'BT:3 Roll Bender:India', 1),
  ('00000000-0000-0000-0000-0000000f1014', 'USA', '3 Roll Bender', 'bar_tube_fab_3_roll_bending', 'Bar and Tube Fabrication', NULL, 85000, 8, 4300, 1400, 10, 2.5, '4 - Metal', 5.10, 1.00, 6.10, 6.10, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'BT:3 Roll Bender', 1),
  ('00000000-0000-0000-0000-0000000f1005', 'India', 'Rotary draw bender', 'bar_tube_fab_rotary_draw_bending', 'Bar and Tube Fabrication', NULL, NULL, NULL, NULL, NULL, 10, 2.5, '3 - Metal', 4.40, 0.90, 5.30, 5.30, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'BT:Rotary draw bender:India', 1),
  ('00000000-0000-0000-0000-0000000f1006', 'India', 'Press 3 in', 'bar_tube_fab_extrusion', 'Bar and Tube Fabrication', NULL, 500000, 125, 6500, 2000, 10, 2.5, '2 - Metal', 39.80, 5.00, 44.80, 44.80, NULL, 2.14, 2.14, 'legacy_import', '{}', 'IN', 'USD', 'BT:Press 3 in:India', 1),
  ('00000000-0000-0000-0000-0000000f1007', 'India', 'Press 7 in', 'bar_tube_fab_extrusion', 'Bar and Tube Fabrication', NULL, 4000000, 435, 12500, 5000, 10, 2.5, '2 - Metal', 248.00, 30.00, 278.00, 278.00, NULL, 2.14, 2.14, 'legacy_import', '{}', 'IN', 'USD', 'BT:Press 7 in:India', 1),
  ('00000000-0000-0000-0000-0000000f1008', 'India', 'Press 16 in', 'bar_tube_fab_extrusion', 'Bar and Tube Fabrication', NULL, 28000000, 2000, 20000, 10000, 10, 2.5, '2 - Metal', 1650.00, 200.00, 1850.00, 1850.00, NULL, 2.14, 2.14, 'legacy_import', '{}', 'IN', 'USD', 'BT:Press 16 in:India', 1),
  ('00000000-0000-0000-0000-0000000f1009', 'India', 'Default Material Stock', 'bar_tube_fab_material_stock', 'Bar and Tube Fabrication', NULL, 0, 0, NULL, NULL, 10, 2.5, '0 - Metal', 0.00, 0.00, 0.00, 0.00, NULL, 1.50, 1.50, 'legacy_import', '{}', 'IN', 'USD', 'BT:Default Material Stock:India', 1);

-- ---- for migration 1236 ----
INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- A roll forming line: the mill with a USA twin, a 200 kW high-frequency welder, the lines punch press (a press sheet metal already
  -- prices) and the coil stock station, which has no machine.
  ('00000000-0000-0000-0000-0000000f2001', 'India', 'Roll Former 2.5 in', 'sheet_roll_forming_roll_forming_mill', 'Sheet Metal Roll Forming', NULL, 275000, 37.28, 11200, 1200, 10, 2.5, '4 - Metal', 18.00, 2.50, 20.50, 20.50, NULL, 2.30, 2.30, 'legacy_import', '{}', 'IN', 'USD', 'RF:Roll Former 2.5 in:India', 1),
  ('00000000-0000-0000-0000-0000000f2011', 'USA', 'Roll Former 2.5 in', 'sheet_roll_forming_roll_forming_mill', 'Sheet Metal Roll Forming', NULL, 275000, 37.28, 11200, 1200, 10, 2.5, '4 - Metal', 18.00, 2.50, 20.50, 20.50, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'RF:Roll Former 2.5 in', 1),
  ('00000000-0000-0000-0000-0000000f2002', 'India', 'HFI Welder 200kW', 'sheet_roll_forming_integrated_hfi_welding', 'Sheet Metal Roll Forming', NULL, 225000, 230, 1800, 600, 10, 2.5, '3 - Metal', 39.40, 5.00, 44.40, 44.40, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'RF:HFI Welder 200kW:India', 1),
  ('00000000-0000-0000-0000-0000000f2003', 'India', '4 Post Hydraulic Press 75 Ton', 'sheet_roll_forming_punch_press', 'Sheet Metal Roll Forming', NULL, 90000, 24, 1800, 1300, 10, 2.5, '3 - Metal', 7.30, 1.00, 8.30, 8.30, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'RF:4 Post Hydraulic Press 75 Ton:India', 1),
  ('00000000-0000-0000-0000-0000000f2004', 'India', 'Default Coil Material Stock', 'sheet_roll_forming_coil_material_stock', 'Sheet Metal Roll Forming', NULL, 0, 0, NULL, NULL, 10, 2.5, '0 - Metal', 0.00, 0.00, 0.00, 0.00, NULL, 1.50, 1.50, 'legacy_import', '{}', 'IN', 'USD', 'RF:Default Coil Material Stock:India', 1),
  -- Hydroforming: a fluid-cell press, bought abroad, with a USA twin.
  ('00000000-0000-0000-0000-0000000f2005', 'India', 'Fluid cell press 0.7 x 1.8', 'hydroform', 'Sheet Metal - Hydroforming', NULL, 1000000, 75, 11000, 2300, 10, 2.5, '3 - Metal', 57.80, 7.00, 64.80, 64.80, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'HF:Fluid cell press 0.7 x 1.8:India', 1),
  ('00000000-0000-0000-0000-0000000f2015', 'USA', 'Fluid cell press 0.7 x 1.8', 'hydroform', 'Sheet Metal - Hydroforming', NULL, 1000000, 75, 11000, 2300, 10, 2.5, '3 - Metal', 57.80, 7.00, 64.80, 64.80, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'HF:Fluid cell press 0.7 x 1.8', 1);

-- ---- for migration 1237 ----
INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- Surface treatment equipment: a conveyor powder coating line with a USA twin, three gas-fired conveyor cure ovens (the smallest,
  -- the middle and the largest of the reference) and a hanger shot blast machine, which the foundry classes already price.
  ('00000000-0000-0000-0000-000000091001', 'India', 'Automated Conveyor Powder Coat', 'surface_conveyor_powder_coating', 'Surface Treatment', NULL, 930000, 80, 30000, 5000, 10, 2.5, '2 - Metal', 53.60, 6.00, 59.60, 59.60, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'ST:Automated Conveyor Powder Coat:India', 1),
  ('00000000-0000-0000-0000-000000091011', 'USA', 'Automated Conveyor Powder Coat', 'surface_conveyor_powder_coating', 'Surface Treatment', NULL, 930000, 80, 30000, 5000, 10, 2.5, '2 - Metal', 53.60, 6.00, 59.60, 59.60, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'ST:Automated Conveyor Powder Coat', 1),
  ('00000000-0000-0000-0000-000000091002', 'India', 'Conveyor Cure Oven - 150', 'surface_conveyor_oven_cure', 'Surface Treatment', NULL, 61000, 110, 10000, 3000, 10, 2.5, '2 - Metal', 18.00, 2.50, 20.50, 20.50, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'ST:Conveyor Cure Oven - 150:India', 1),
  ('00000000-0000-0000-0000-000000091003', 'India', 'Conveyor Cure Oven - 180', 'surface_conveyor_oven_cure', 'Surface Treatment', NULL, 64000, 139, 12000, 3000, 10, 2.5, '2 - Metal', 20.50, 2.80, 23.30, 23.30, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'ST:Conveyor Cure Oven - 180:India', 1),
  ('00000000-0000-0000-0000-000000091004', 'India', 'Conveyor Cure Oven - 210', 'surface_conveyor_oven_cure', 'Surface Treatment', NULL, 70000, 160, 14000, 3000, 10, 2.5, '2 - Metal', 23.00, 3.00, 26.00, 26.00, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'ST:Conveyor Cure Oven - 210:India', 1),
  ('00000000-0000-0000-0000-000000091005', 'India', 'Shot Blast - 1500mm x 2100mm', 'surface_shot_blast', 'Surface Treatment', NULL, 295000, 75, 4000, 3000, 10, 2.5, '2 - Metal', 23.60, 3.00, 26.60, 26.60, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'ST:Shot Blast - 1500mm x 2100mm:India', 1),
  -- Service rows: no machine, the step priced by the area or the kilogram from the prices on the row. Not rated.
  ('00000000-0000-0000-0000-000000091006', 'India', 'Default Zinc Plating', 'surface_zinc_plating', 'Surface Treatment', NULL, 0, 0, NULL, NULL, 10, 2.5, '2 - Metal', 0.00, 1.95, 1.95, 1.95, NULL, 1.65, 1.65, 'legacy_import', '{"application_cost_per_area_usd_per_m2": 2.4211, "extra_thickness_cost_per_area_usd_per_m2": 0.0242}', 'IN', 'USD', 'ST:Default Zinc Plating:India', 1),
  ('00000000-0000-0000-0000-000000091007', 'India', 'defaultCarburize', 'heat_treat_carburize', 'Heat Treatment', NULL, 0, 0, NULL, NULL, 10, 2.5, '4 - Metal', 0.00, 1.95, 1.95, 1.95, NULL, 2.30, 2.30, 'legacy_import', '{"unit_weight_cost_usd_per_kg": 0.1346, "min_batch_cost_usd": 8.0546, "min_batch_weight_kg": 14.09}', 'IN', 'USD', 'HT:defaultCarburize:India', 1),
  -- Heat treatment and inspection equipment: an ageing oven, a CMM, and the CT scanner the reference lists at a placeholder price.
  ('00000000-0000-0000-0000-000000091008', 'India', 'Virtual Oven - Medium', 'heat_treat_age', 'Heat Treatment', NULL, 39000, 152, 3000, 2500, 10, 2.5, '4 - Metal', 20.70, 2.50, 23.20, 23.20, NULL, 2.30, 2.30, 'legacy_import', '{}', 'IN', 'USD', 'HT:Virtual Oven - Medium:India', 1),
  ('00000000-0000-0000-0000-000000091009', 'India', 'Axiom Too 1200', 'cmm', 'Other Secondary Processes', NULL, 41000, 0, 2000, 1500, 10, 2.5, '2 - Metal', 2.00, 0.50, 2.50, 2.50, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'OS:Axiom Too 1200:India', 1),
  ('00000000-0000-0000-0000-000000091010', 'India', 'Default', 'ct_scan', 'Other Secondary Processes', NULL, 4000, 10, 2000, 1500, 10, 2.5, '2 - Metal', 1.90, 0.40, 2.30, 2.30, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'OS:Default:India', 1);

-- ---- for migration 1239 ----
INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- A metal powder bed machine with a USA twin and a material jetting machine: both bought abroad.
  ('00000000-0000-0000-0000-000000092001', 'India', 'Metal printer 250', 'metal_sintering', 'Additive Manufacturing', NULL, 650000, 8.5, 2500, 1300, 10, 2.5, '2 - Casting', 24.50, 3.00, 27.50, 27.50, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'AM:Metal printer 250:India', 1),
  ('00000000-0000-0000-0000-000000092011', 'USA', 'Metal printer 250', 'metal_sintering', 'Additive Manufacturing', NULL, 650000, 8.5, 2500, 1300, 10, 2.5, '2 - Casting', 48.00, 6.00, 54.00, 54.00, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'AM:Metal printer 250', 1),
  ('00000000-0000-0000-0000-000000092002', 'India', 'Jetting printer 500', 'printing', 'Additive Manufacturing', NULL, 133000, 1.5, 1400, 1100, 10, 2.5, '2 - Casting', 5.10, 0.70, 5.80, 5.80, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'AM:Jetting printer 500:India', 1),
  -- Stations: a blast cabinet (an Indian make), a hand station the reference prices at nothing, and a post-cure row that is no oven.
  ('00000000-0000-0000-0000-000000092003', 'India', 'Compressed Air Blasting', 'cleaning', 'Additive Manufacturing', NULL, 28000, 0.1, 1200, 900, 10, 2.5, '2 - Casting', 1.10, 0.20, 1.30, 1.30, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'AM:Compressed Air Blasting:India', 1),
  ('00000000-0000-0000-0000-000000092004', 'India', 'Manual Breakoff', 'breakoff', 'Additive Manufacturing', NULL, 0, 0, NULL, NULL, 10, 2.5, '2 - Casting', 0.00, 0.50, 0.50, 0.50, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'AM:Manual Breakoff:India', 1),
  ('00000000-0000-0000-0000-000000092005', 'India', 'No Curing Needed', 'rapid_prototyping_part_curing', 'Rapid Prototyping', NULL, 0, 0, NULL, NULL, 10, 2.5, '2 - Metal', 0.00, 0.00, 0.00, 0.00, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'RP:No Curing Needed:India', 1);

-- ---- for migration 1240 ----
INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- Assembly: a manual MIG set (its welder is wage grade 6, which India has no pay row for), a robotic MIG cell with a USA twin,
  -- and a sealing station the reference prices at nothing. Part Assembly: the same MIG set under its own class.
  ('00000000-0000-0000-0000-000000093001', 'India', 'C280 MIG set', 'manual_mig_welding', 'Assembly', NULL, 3000, 13.5, NULL, NULL, 10, 2.5, '6 - Metal', 1.80, 0.30, 2.10, 2.10, NULL, 2.60, 2.60, 'legacy_import', '{}', 'IN', 'USD', 'AS:C280 MIG set:India', 1),
  ('00000000-0000-0000-0000-000000093002', 'India', 'Robotic MIG cell', 'robotic_mig_welding', 'Assembly', NULL, 100000, 15.8, 4000, 3500, 10, 2.5, '5 - Metal', 6.80, 1.00, 7.80, 7.80, NULL, 2.50, 2.50, 'legacy_import', '{}', 'IN', 'USD', 'AS:Robotic MIG cell:India', 1),
  ('00000000-0000-0000-0000-000000093012', 'USA', 'Robotic MIG cell', 'robotic_mig_welding', 'Assembly', NULL, 100000, 15.8, 4000, 3500, 10, 2.5, '5 - Metal', 14.00, 2.00, 16.00, 16.00, NULL, 35.00, 35.00, 'legacy_import', '{}', 'US', 'USD', 'AS:Robotic MIG cell', 1),
  ('00000000-0000-0000-0000-000000093003', 'India', 'Manual Cap Sealing', 'cap_sealing', 'Assembly', NULL, 0, 0, NULL, NULL, 10, 2.5, '2 - Metal', 0.00, 0.40, 0.40, 0.40, NULL, 1.65, 1.65, 'legacy_import', '{}', 'IN', 'USD', 'AS:Manual Cap Sealing:India', 1),
  ('00000000-0000-0000-0000-000000093004', 'India', 'C280 MIG set', 'part_assembly_manual_mig_welding', 'Part Assembly', NULL, 3000, 10, NULL, NULL, 10, 2.5, '6 - Metal', 1.40, 0.30, 1.70, 1.70, NULL, 2.60, 2.60, 'legacy_import', '{}', 'IN', 'USD', 'PA:C280 MIG set:India', 1),
  -- Composites: a fibre placement machine, bought abroad, its operator also grade 6.
  ('00000000-0000-0000-0000-000000093005', 'India', 'Fibre placement 10 m', 'automated_fiber_placement', 'Composites', NULL, 4400000, 46.9, 10000, 4500, 10, 2.5, '6 - Metal', 205.80, 25.00, 230.80, 230.80, NULL, 2.60, 2.60, 'legacy_import', '{}', 'IN', 'USD', 'CO:Fibre placement 10 m:India', 1),
  -- Powder metal: three mesh-belt sintering furnaces, the smallest, the middle and the largest of the reference.
  ('00000000-0000-0000-0000-000000093006', 'India', 'Belt furnace 12 in', 'powder_metal_furnace_sintering', 'Powder Metal', NULL, 200000, 100, 12000, 1500, 10, 2.5, '4 - Metal', 22.00, 3.00, 25.00, 25.00, NULL, 2.30, 2.30, 'legacy_import', '{}', 'IN', 'USD', 'PM:Belt furnace 12 in:India', 1),
  ('00000000-0000-0000-0000-000000093007', 'India', 'Belt furnace 24 in', 'powder_metal_furnace_sintering', 'Powder Metal', NULL, 400000, 160, 14000, 2000, 10, 2.5, '4 - Metal', 34.80, 4.00, 38.80, 38.80, NULL, 2.30, 2.30, 'legacy_import', '{}', 'IN', 'USD', 'PM:Belt furnace 24 in:India', 1),
  ('00000000-0000-0000-0000-000000093008', 'India', 'Belt furnace 36 in', 'powder_metal_furnace_sintering', 'Powder Metal', NULL, 600000, 220, 16000, 2500, 10, 2.5, '4 - Metal', 48.00, 6.00, 54.00, 54.00, NULL, 2.30, 2.30, 'legacy_import', '{}', 'IN', 'USD', 'PM:Belt furnace 36 in:India', 1);

-- ---- for migration 1241 ----
INSERT INTO public.mhr_records (id, location, machine_name, machine_class, process_group, organization_id, machine_price_usd, machine_power_kw,
    machine_length_mm, machine_width_mm, machine_life_yr, footprint_allowance_factor, wage_grade, direct_overhead_rate, indirect_overhead_rate,
    total_machine_hour_rate, mhr_usd_per_hour, manual_mhr_value, usd_lhr_total, usd_labor_rate_per_hr, mhr_source, specs, country_code, currency, benchmark_source_key, operators) VALUES
  -- A CNC drilling machine (sold in India with a price) with a USA twin, a gantry plating line (bought abroad), a placement machine,
  -- and the material stock station, which has no machine.
  ('00000000-0000-0000-0000-000000094001', 'India', 'Drill 2 spindle', 'drill_circuit_holes', 'PCB', NULL, 95000, 10, 2400, 1650, 10, 2.5, '3 - Metal', 6.00, 0.90, 6.90, 6.90, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'PCB:Drill 2 spindle:India', 1),
  ('00000000-0000-0000-0000-000000094011', 'USA', 'Drill 2 spindle', 'drill_circuit_holes', 'PCB', NULL, 95000, 10, 2400, 1650, 10, 2.5, '3 - Metal', 12.00, 2.00, 14.00, 14.00, NULL, 30.00, 30.00, 'legacy_import', '{}', 'US', 'USD', 'PCB:Drill 2 spindle', 1),
  ('00000000-0000-0000-0000-000000094002', 'India', 'Plating Line - 8 Gantry', 'copper_plate_and_tin_coat', 'PCB', NULL, 2250000, 150, 20000, 4000, 10, 2.5, '4 - Metal', 127.80, 15.00, 142.80, 142.80, NULL, 2.30, 2.30, 'legacy_import', '{}', 'IN', 'USD', 'PCB:Plating Line - 8 Gantry:India', 1),
  ('00000000-0000-0000-0000-000000094003', 'India', 'Placement machine', 'pcba_pick_and_place', 'PCB', NULL, 67000, 0, 1400, 1500, 10, 2.5, '3 - Metal', 3.30, 0.50, 3.80, 3.80, NULL, 2.25, 2.25, 'legacy_import', '{}', 'IN', 'USD', 'PCB:Placement machine:India', 1),
  ('00000000-0000-0000-0000-000000094004', 'India', 'Default', 'material_stock', 'PCB', NULL, 0, 0, NULL, NULL, 10, 2.5, '0 - Metal', 0.00, 0.00, 0.00, 0.00, NULL, 1.50, 1.50, 'legacy_import', '{}', 'IN', 'USD', 'PCB:Default:India', 1);

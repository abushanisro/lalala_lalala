-- 1226: India's regions are listed by city and Coimbatore is one of them; forging, sand casting and die casting machines are rated
-- per region like machining; India gets the sand casting machines the engine reads and an electricity price for melting.
-- india_regions_forging_casting.setup.sql holds the machines of 1225's test, a forging press and heater, a die casting machine,
-- and the USA sand casting rows India's are made from.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates

-- Regions: named by city, the keys unchanged, Coimbatore added with Tamil Nadu's tariff and its own rent and wages.
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM cost_regions WHERE location = 'India') = 11, 'ten regions and Coimbatore';
  ASSERT (SELECT name FROM cost_regions WHERE region = 'Maharashtra') = 'Pune (Maharashtra)', 'Pune by name';
  ASSERT (SELECT (region, is_default) FROM cost_regions WHERE name = 'Pune (Maharashtra)') = ('Maharashtra'::text, true), 'the key and the default did not move';
  ASSERT (SELECT name FROM cost_regions WHERE region = 'Hosur') = 'Hosur (Tamil Nadu)', 'a region already named by its city is as it was';
  ASSERT (SELECT (state, name) FROM cost_regions WHERE region = 'Coimbatore') = ('Tamil Nadu'::text, 'Coimbatore (Tamil Nadu)'::text), 'Coimbatore';
  ASSERT (SELECT (electricity_per_kwh, rent_per_m2_month) FROM region_cost_inputs WHERE region = 'Coimbatore')
       = ((SELECT electricity_per_kwh FROM region_cost_inputs WHERE region = 'Tamil Nadu'), 172::numeric), 'Tamil Nadu''s tariff, its own rent';
  ASSERT (SELECT array_agg(rate_per_hour ORDER BY wage_grade) FROM region_labour_rates WHERE region = 'Coimbatore')
       = ARRAY[136.61, 142.74, 148.86, 159.37, 170.76, 188.27]::numeric[], format('its wages (%s)', (SELECT array_agg(rate_per_hour ORDER BY wage_grade) FROM region_labour_rates WHERE region = 'Coimbatore'));
  ASSERT (SELECT source FROM region_labour_rates WHERE region = 'Coimbatore' AND wage_grade = 3) LIKE 'What the role is paid: Coimbatore CNC operator%', 'and where they are from';
  ASSERT (SELECT rated_process_groups FROM location_cost_parameters WHERE location = 'India') = ARRAY['Machining', 'Stock Machining', 'Forging', 'Sand Casting', 'Die Casting'], 'the groups India rates';
END $$;

-- Machining is as migration 1225 left it, and is rated in Coimbatore too.
DO $$
BEGIN
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 339.12, 'the machining centre in Pune';
  ASSERT (SELECT (components ->> 'energy')::numeric FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Coimbatore') = 53.56, '5.2 kW at Tamil Nadu''s tariff';
  ASSERT (SELECT labour_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Coimbatore') = 188.27, 'Coimbatore''s labour';
  -- A mill listed under a group rated since this migration (Die Casting) is rated as a mill, by itself: the typical one.
  ASSERT (SELECT machine_price FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0009' AND region = 'Maharashtra') = 2900000, 'a mill of another rated group';
END $$;

-- Forging: the press is the typical Indian screw press (Rs 45 lakh, 16 kW); the heater's energy is its rating at 85%.
DO $$
DECLARE r machine_region_rates; m mhr_records;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f0001' AND region = 'Maharashtra';
  ASSERT r.machine_price = 4500000 AND r.direct_rate = 556.77 AND r.indirect_rate = 66.81 AND r.machine_rate = 623.58, format('the press in Pune (%s, %s)', r.direct_rate, r.machine_rate);
  ASSERT (r.components ->> 'energy')::numeric = 209.60 AND (r.components ->> 'space')::numeric = 10.84 AND r.labour_rate = 181.70, 'its energy, space and labour';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Coimbatore') = 568.71, 'cheaper in Coimbatore: power and rent';
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT m.direct_overhead_rate = 5.9275 AND m.indirect_overhead_rate = 0.7113 AND m.mhr_usd_per_hour = 6.6388 AND m.usd_labor_rate_per_hr = 1.9344,
    format('the default region in dollars, the columns forging reads (%s, %s)', m.mhr_usd_per_hour, m.usd_labor_rate_per_hr);
  ASSERT m.specs ->> 'press_force_kn' = '10000' AND m.specs ->> 'cycle_time_s' = '6' AND m.specs ->> 'rate_region' = 'Maharashtra' AND m.operators = 2, 'what the engine reads of the machine is kept';
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f0002' AND region = 'Maharashtra';
  ASSERT (r.components ->> 'energy')::numeric = 11135.00 AND r.machine_rate = 13421.90, format('the heater: 1,000 kW x 0.85 x 13.10 (%s, %s)', r.components ->> 'energy', r.machine_rate);
END $$;

-- Sand casting: India gets a twin of every USA machine whose class has Indian economics, rated from them.
DO $$
DECLARE m mhr_records; r machine_region_rates;
BEGIN
  ASSERT (SELECT count(*) FROM mhr_records WHERE location = 'India' AND process_group = 'Sand Casting') = 2, 'the moulding machine and the furnace; not the class without economics, not a customer''s machine';
  SELECT * INTO m FROM mhr_records WHERE location = 'India' AND machine_class = 'sand_casting_manual_std_moldmaking';
  ASSERT m.machine_name = 'Jolt squeeze' AND m.country_code = 'IN' AND m.currency = 'USD' AND m.benchmark_source_key = 'Mould:Jolt squeeze:India' AND m.organization_id IS NULL, 'the twin';
  ASSERT m.specs ->> 'flask_height_mm' = '300' AND m.machine_price_usd = 55000 AND m.wage_grade = '3 - Casting', 'with the USA row''s capability and reference price';
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = m.id AND region = 'Maharashtra';
  ASSERT r.machine_price = 1700000 AND r.machine_rate = 214.20 AND r.labour_rate = 181.70, format('at Indian rates (%s)', r.machine_rate);
  ASSERT m.mhr_usd_per_hour = 2.2804 AND m.usd_labor_rate_per_hr = 1.9344 AND m.mhr_source = 'calculated', format('in dollars (%s)', m.mhr_usd_per_hour);
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = m.id AND region = 'Coimbatore') = 198.15, 'and in Coimbatore';
  -- The furnace: the engine charges melting energy by the kWh, so its hour rate has none.
  SELECT * INTO m FROM mhr_records WHERE location = 'India' AND machine_class = 'sand_casting_melting';
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = m.id AND region = 'Maharashtra';
  ASSERT (r.components ->> 'energy')::numeric = 0 AND r.machine_rate = 428.49, format('the furnace without energy (%s, %s)', r.components ->> 'energy', r.machine_rate);
  ASSERT m.specs ->> 'yield_loss_factor' = '0.05', 'its own figures kept';
  -- Applying the migration's insert again adds nothing.
  ASSERT (SELECT count(*) FROM mhr_records WHERE location = 'USA' AND process_group = 'Sand Casting') = 4, 'the USA rows are as they were';
END $$;

-- Die casting: the machine is rated; the melting class, whose hour rate is not used, is not.
DO $$
DECLARE r machine_region_rates;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000d0001' AND region = 'Maharashtra';
  ASSERT r.machine_price = 5500000 AND r.machine_rate = 555.30 AND r.labour_rate = 170.76, format('the die casting machine (%s)', r.machine_rate);
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000d0002'), 'the melting class is not rated';
  ASSERT (SELECT (mhr_usd_per_hour, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000d0002') = (0::numeric, 'legacy_import'::text), 'and is as it was';
END $$;

-- India's electricity price for energy charged by the kWh: the default region's tariff, in rupees.
DO $$
BEGIN
  ASSERT (SELECT (price_per_kwh, currency) FROM location_electricity_prices WHERE location = 'India')
       = ((SELECT electricity_per_kwh FROM region_cost_inputs WHERE region = 'Maharashtra'), 'INR'::text), 'the default region''s tariff';
  ASSERT (SELECT basis FROM location_electricity_prices WHERE location = 'India') LIKE 'The default region (Pune (Maharashtra))%', 'and it says so';
  ASSERT (SELECT price_per_kwh FROM location_electricity_prices WHERE location = 'USA') = 0.0851, 'another location is as it was';
END $$;

-- The feedback: per-kilogram market ranges are on file, and no machine made and run in India costs more than in the reference location.
DO $$
DECLARE c record;
BEGIN
  ASSERT (SELECT count(*) FROM process_market_prices WHERE location = 'India') = 15, 'the market ranges';
  ASSERT (SELECT (price_low, price_typical, price_high) FROM process_market_prices WHERE process = 'forging' AND material = 'carbon_steel' AND price_kind = 'with_material')
       = (55::numeric, 100::numeric, 150::numeric), 'closed-die carbon steel forgings';
  ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.process_market_prices'::regclass), 'row-level security is on';
  ASSERT has_table_privilege('authenticated', 'public.process_market_prices', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.process_market_prices', 'INSERT'), 'read by everybody signed in, written by nobody';
  SELECT * INTO c FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'forging_press';
  -- 623.58 rupees at the researched rate (92.6882) over the USA machine's 63.30 dollars.
  ASSERT c.machines = 1 AND c.median_ratio = 0.106 AND c.verdict = 'within', format('the press against its USA twin (%s, %s)', c.median_ratio, c.verdict);
  ASSERT (SELECT median_ratio FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'sand_casting_manual_std_moldmaking') = 0.087, 'the moulding machine';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
  -- A wrong input shows: a screw press priced like a large imported line costs more than its USA twin.
  UPDATE location_machine_class_economics SET price_typical = 900000000, price_high = 900000000 WHERE machine_class = 'forging_press';
  PERFORM public.apply_region_machine_rates('India');
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'forging_press') = 'above', 'a wrong input shows as a rate above the reference';
  UPDATE location_machine_class_economics SET price_typical = 4500000, price_high = 30000000 WHERE machine_class = 'forging_press';
  PERFORM public.apply_region_machine_rates('India');
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f0001' AND region = 'Maharashtra') = 623.58, 'and corrected, it is back';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
DO $$
BEGIN
  ASSERT public.apply_region_machine_rates('India') = 0, 'nothing to change';
END $$;
\i /migrations/1226_india_regions_forging_casting_rates.sql
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM mhr_records WHERE location = 'India' AND process_group = 'Sand Casting') = 2, 'no second twin';
  ASSERT (SELECT count(*) FROM cost_regions WHERE location = 'India') = 11, 'no second Coimbatore';
  ASSERT (SELECT count(*) FROM process_market_prices WHERE location = 'India') = 15, 'no second market range';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

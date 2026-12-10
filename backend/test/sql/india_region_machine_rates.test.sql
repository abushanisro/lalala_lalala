-- 1225: a Machining or Stock Machining machine in India is rated from Indian inputs, in each state; the default state's figures
-- are what mhr_records holds, in USD. india_region_machine_rates.setup.sql holds three machining centres of one class, an
-- imported class, a saw, and the machines that must not change.
-- migrations: 1225_india_region_machine_rates

-- Everybody signed in reads the reference tables; nobody but the service role writes them or reprices.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cost_regions', 'region_cost_inputs', 'region_labour_rates', 'location_cost_parameters',
                           'location_machine_class_economics', 'machine_region_rates'] LOOP
    ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass), t || ': row-level security is on';
    ASSERT has_table_privilege('authenticated', 'public.' || t, 'SELECT'), t || ': a signed-in user reads it';
    ASSERT NOT has_table_privilege('authenticated', 'public.' || t, 'UPDATE'), t || ': and does not change it';
    ASSERT NOT has_table_privilege('anon', 'public.' || t, 'SELECT'), t || ': an anonymous caller reads nothing';
  END LOOP;
  ASSERT NOT has_function_privilege('authenticated', 'public.apply_region_machine_rates(text)', 'EXECUTE'), 'a user cannot reprice the machines';
END $$;

DO $$
DECLARE r record; m record; n int;
BEGIN
  ASSERT (SELECT region FROM cost_regions WHERE location = 'India' AND is_default) = 'Maharashtra', 'Maharashtra is the default state';
  ASSERT (SELECT count(*) FROM cost_regions WHERE location = 'India') = 10, 'nine states, and Hosur on its own';
  ASSERT (SELECT state FROM cost_regions WHERE region = 'Hosur') = 'Tamil Nadu', 'Hosur is a cluster of Tamil Nadu';
  ASSERT (SELECT count(*) FROM region_labour_rates WHERE location = 'India') = 60, 'six wage grades in each';

  -- Labour: gross x (1 + on-costs) x 12 / productive hours; the state minimum wage where it is above the market wage.
  ASSERT (SELECT rate_per_hour FROM region_labour_rates WHERE region = 'Maharashtra' AND wage_grade = 5) = 210.16, '24,000 x 1.35 x 12 / 1,850';
  ASSERT (SELECT rate_per_hour FROM region_labour_rates WHERE region = 'Maharashtra' AND wage_grade = 2) = 170.76, '19,500 x 1.35 x 12 / 1,850';
  ASSERT (SELECT gross_per_month FROM region_labour_rates WHERE region = 'Karnataka' AND wage_grade = 2) = 25714, 'Karnataka''s minimum wage is above what the role is paid';
  ASSERT (SELECT source FROM region_labour_rates WHERE region = 'Karnataka' AND wage_grade = 2) LIKE 'The state minimum wage for the category%', 'and the row says so';
  ASSERT (SELECT source FROM region_labour_rates WHERE region = 'Hosur' AND wage_grade = 3) LIKE 'What the role is paid: Hosur CNC operator%', 'where the market pays more, the row names the market figure';
  ASSERT (SELECT rate_per_hour FROM region_labour_rates WHERE region = 'Karnataka' AND wage_grade = 5) = 272.46, '31,114 x 1.35 x 12 / 1,850';
  ASSERT (SELECT rate_per_hour FROM region_labour_rates WHERE region = 'Punjab' AND wage_grade = 5) = 166.38, 'Ludhiana';
  ASSERT (SELECT rate_per_hour FROM region_labour_rates WHERE region = 'Hosur' AND wage_grade = 5) = 190.46, 'Hosur has its own wages';
  ASSERT NOT EXISTS (SELECT 1 FROM region_labour_rates a JOIN region_labour_rates b USING (location, region)
                      WHERE b.wage_grade = a.wage_grade + 1 AND b.rate_per_hour < a.rate_per_hour), 'a higher grade never costs less in a state';

  -- The middle machine of its class is the typical Indian machine (Rs 29 lakh); the rate is the sum of its parts.
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra';
  ASSERT r.machine_price = 2900000, format('the middle machine is priced as the typical one (%s)', r.machine_price);
  -- Energy: the class's running power at the middle of the class (5.2 kW), not the reference machine's rated 20 kW. Space: the
  -- footprint (6 m2) at the location's allowance of 2.5, not the machine's own 3.
  ASSERT r.components = '{"depreciation": 97.76, "interest": 59.43, "maintenance": 37.42, "insurance": 2.81, "space": 16.26, "energy": 68.12, "consumables": 21.00}'::jsonb,
    format('its parts (%s)', r.components);
  ASSERT r.direct_rate = 302.79 AND r.indirect_rate = 36.33 AND r.machine_rate = 339.12, format('direct, shop overhead of 12%%, total (%s, %s)', r.direct_rate, r.indirect_rate);
  ASSERT r.labour_rate = 210.16 AND r.currency = 'INR', 'with the state''s labour for its wage grade, in rupees';
  -- The cheapest and the dearest of the reference sit at the ends of the Indian price range.
  ASSERT (SELECT (machine_price, machine_rate) FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0001' AND region = 'Maharashtra') = (1100000::numeric, 165.21::numeric), 'the cheapest (2.7 kW)';
  ASSERT (SELECT (machine_price, machine_rate) FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0003' AND region = 'Maharashtra') = (8800000::numeric, 854.97::numeric), 'the dearest (9.7 kW)';
  -- Another state: its own tariff, rent and labour; the machine's price and capital cost are the same.
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Punjab';
  ASSERT r.machine_rate = 300.32 AND r.labour_rate = 166.38 AND (r.components ->> 'energy')::numeric = 41.60 AND (r.components ->> 'space')::numeric = 8.13
     AND (r.components ->> 'depreciation')::numeric = 97.76, format('Punjab (%s, %s)', r.machine_rate, r.components);
  -- A class bought abroad: the reference price landed, run three shifts.
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0004' AND region = 'Maharashtra';
  ASSERT r.machine_price = 25836835.75 AND r.machine_rate = 1501.06 AND r.labour_rate = 170.76, format('imported (%s, %s)', r.machine_price, r.machine_rate);
  -- A machine with no wage grade is rated, and keeps the labour it had.
  ASSERT (SELECT labour_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0007' AND region = 'Maharashtra') IS NULL, 'no grade, no state labour';
  ASSERT (SELECT count(*) FROM machine_region_rates) = 6 * 10, format('six machines in ten regions (%s)', (SELECT count(*) FROM machine_region_rates));
  -- Hosur: Tamil Nadu's tariff, its own rent (15 m2 x 237 x 12 / 3,100 = 13.76 against 16.26 at Chennai's 280) and its own wages.
  ASSERT (SELECT ((components ->> 'space')::numeric, (components ->> 'energy')::numeric, labour_rate) FROM machine_region_rates
           WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Hosur') = (13.76::numeric, 53.56::numeric, 190.46::numeric), 'Hosur';
  ASSERT (SELECT ((components ->> 'space')::numeric, labour_rate) FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Tamil Nadu') = (16.26::numeric, 194.84::numeric), 'Chennai';

  -- mhr_records holds the default state's figures in USD at the budget rate (93.93), and says how they were made.
  SELECT * INTO m FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000a0002';
  ASSERT m.direct_overhead_rate = 3.2236 AND m.indirect_overhead_rate = 0.3868, format('302.79 and 36.33 rupees in dollars (%s, %s)', m.direct_overhead_rate, m.indirect_overhead_rate);
  ASSERT round(m.total_machine_hour_rate, 2) = 3.61 AND m.mhr_usd_per_hour = 3.6104 AND round(m.manual_mhr_value, 2) = 3.61, 'the rate is direct + indirect, in every column that holds it';
  ASSERT m.usd_lhr_total = 2.2374 AND m.usd_labor_rate_per_hr = 2.2374, format('210.16 rupees of labour in dollars (%s)', m.usd_lhr_total);
  ASSERT m.mhr_source = 'calculated' AND m.specs ->> 'rate_region' = 'Maharashtra' AND (m.specs ->> 'machine_rate_local')::numeric = 339.12
     AND (m.specs ->> 'machine_price_local')::numeric = 2900000, format('and its basis is on the row (%s)', m.specs);
  ASSERT m.machine_price_usd = 250000, 'the reference price is left: the machine''s place in its class is read from it';
  ASSERT (SELECT specs ->> 'is_preferred' FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000a0001') = 'true', 'what specs already held is kept';
  ASSERT (SELECT manual_mhr_value FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000a0001') IS NULL, 'a manual value is not invented';
  ASSERT (SELECT usd_lhr_total FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000a0007') = 2.30, 'the bench keeps the labour it had';

  -- Not touched: a class with no economics, a customer's machine, another process group, another country.
  ASSERT (SELECT (total_machine_hour_rate, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000a0006') = (4.32::numeric, 'legacy_import'::text), 'a class with no Indian economics keeps the reference rate';
  ASSERT (SELECT (total_machine_hour_rate, usd_lhr_total, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000a0008') = (7.00::numeric, 3.00::numeric, 'manual'::text), 'a customer''s own machine';
  ASSERT (SELECT total_machine_hour_rate FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000a0009') = 13.00, 'a machine of another process group';
  ASSERT (SELECT total_machine_hour_rate FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000a0010') = 39.00, 'the same class in another country';

  SELECT public.apply_region_machine_rates('India') INTO n;
  ASSERT n = 0, format('rating again changes nothing (%s)', n);
  ASSERT public.apply_region_machine_rates('USA') = 0, 'a location with no parameters is left alone';
END $$;

-- The feedback loop: the middle machine of a class, machine + labour, with the market margin on top, against what job shops ask.
DO $$
DECLARE c record;
BEGIN
  ASSERT (SELECT count(*) FROM machine_rate_market_bands WHERE location = 'India') >= 13, 'the market ranges are there';
  SELECT * INTO c FROM machine_rate_market_check('India', 'Maharashtra') WHERE machine_class = '3_axis_mill';
  -- Three machines: the middle one is 339.12 + 210.16 x 1 operator = 549.28; with the 12% a job shop's price carries, 615.19.
  ASSERT c.machines = 3 AND c.calculated_cost = 549.28 AND c.calculated_price = 615.19, format('the middle machine (%s, %s)', c.calculated_cost, c.calculated_price);
  ASSERT c.market_low = 250 AND c.market_high = 1000 AND c.verdict = 'within', format('inside what the market asks (%s)', c.verdict);
  -- A class with no market range is not judged; a wrong input is: at the reference machine's rated power the saw is above the market.
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE machine_class = 'jig_grind'), 'no range, no verdict';
  UPDATE location_machine_class_economics SET running_kw_low = 30, running_kw_typical = 30, running_kw_high = 30 WHERE machine_class = 'band_saw';
  PERFORM public.apply_region_machine_rates('India');
  ASSERT (SELECT verdict FROM machine_rate_market_check('India', 'Maharashtra') WHERE machine_class = 'band_saw') = 'above', 'a wrong input shows as a rate above the market';
  UPDATE location_machine_class_economics SET running_kw_low = 1.5, running_kw_typical = 2.2, running_kw_high = 8.0 WHERE machine_class = 'band_saw';
  PERFORM public.apply_region_machine_rates('India');
  ASSERT (SELECT verdict FROM machine_rate_market_check('India', 'Maharashtra') WHERE machine_class = 'band_saw') = 'within', 'and corrected, it is back inside';
END $$;

-- A state's tariff changes: its machines move, the other states' and the default's do not.
UPDATE region_cost_inputs SET electricity_per_kwh = 9.10 WHERE region = 'Punjab';
DO $$
BEGIN
  ASSERT public.apply_region_machine_rates('India') = 0, 'mhr_records holds the default state, which did not change';
  ASSERT (SELECT (components ->> 'energy')::numeric FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Punjab') = 47.32, '5.2 kW x 9.10';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 339.12, 'Maharashtra is as it was';
END $$;

-- The budget exchange rate changes: the rupee figures stand, the dollars in mhr_records follow.
UPDATE exchange_rates SET rate = 95;
DO $$
BEGIN
  ASSERT public.apply_region_machine_rates('India') = 6, 'every rated machine is restated';
  ASSERT (SELECT round(total_machine_hour_rate, 2) FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000a0002') = 3.57, '339.12 rupees at 95';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 339.12, 'the rupee rate did not move';
END $$;

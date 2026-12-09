-- 1229: India's sheet metal machines are rated per region like machining; a machine with no footprint of its own is charged its
-- class's; a press takes its USA twin's machine class; the hourly market ranges of the cutting classes join the market check.
-- india_sheet_metal_region_rates.setup.sql holds the rows of the earlier tests, a fiber laser with its USA twin, and three presses.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates 1229_india_sheet_metal_region_rates

-- Sheet Metal is one of the groups India rates, and the earlier groups are as they were.
DO $$
BEGIN
  ASSERT (SELECT rated_process_groups FROM location_cost_parameters WHERE location = 'India')
       = ARRAY['Machining', 'Stock Machining', 'Forging', 'Sand Casting', 'Die Casting', 'Sheet Metal'], 'the groups India rates';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'the machining centre in Pune is as migration 1228 left it';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f0001' AND region = 'Maharashtra') = 469.20, 'the forging press too';
END $$;

-- The laser: the typical Indian fiber laser (Rs 27 lakh, 11 kW, assist gas in its consumables) over the 1,250 hours a job shop bills,
-- its operator paid by the month over 208 hours (migration 1228),
-- on the class's footprint (27 m2 at the allowance of 2.5), because the reference gives the machine none.
DO $$
DECLARE r machine_region_rates; m mhr_records;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000e0001' AND region = 'Maharashtra';
  ASSERT r.machine_price = 2700000 AND r.direct_rate = 863.26 AND r.indirect_rate = 103.59 AND r.machine_rate = 966.85, format('the laser in Pune (%s, %s, %s, %s, %s)', r.direct_rate, r.indirect_rate, r.machine_rate, r.labour_rate, r.components);
  ASSERT (r.components ->> 'space')::numeric = 181.44 AND (r.components ->> 'energy')::numeric = 144.10 AND (r.components ->> 'consumables')::numeric = 120.00 AND r.labour_rate = 99.76,
    format('its space, energy, consumables and labour (%s, %s)', r.components, r.labour_rate);
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Coimbatore') = 853.97, format('cheaper in Coimbatore: power and rent (%s)', (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Coimbatore'));
  -- The default region in dollars, in the columns sheet metal costing reads: the total, and the hand-entered column where it was set.
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT m.direct_overhead_rate = 9.1905 AND m.indirect_overhead_rate = 1.1028 AND round(m.total_machine_hour_rate, 2) = 10.29 AND round(m.manual_mhr_value, 2) = 10.29,
    format('in dollars (%s, %s, %s, %s)', m.direct_overhead_rate, m.indirect_overhead_rate, m.total_machine_hour_rate, m.manual_mhr_value);
  ASSERT m.usd_lhr_total = 1.0621 AND m.usd_labor_rate_per_hr IS NOT DISTINCT FROM 1.0621 AND m.mhr_source = 'calculated', format('its labour (%s, %s)', m.usd_lhr_total, m.usd_labor_rate_per_hr);
  ASSERT m.machine_name = 'Fiber laser 6 kW' AND m.specs ->> 'is_preferred' = 'true' AND m.machine_price_usd = 586000, 'its name, specs and reference price are kept';
END $$;

-- The presses: the one whose USA twin has a class takes it and is rated; the one whose twin has none, and a customer's own, are not touched.
DO $$
DECLARE r machine_region_rates;
BEGIN
  ASSERT (SELECT machine_class FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000e0002') = 'standard_press', 'the twin''s class';
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000e0002' AND region = 'Maharashtra';
  ASSERT r.machine_price = 1500000 AND r.machine_rate = 226.37 AND (r.components ->> 'space')::numeric = 16.67, format('rated as the typical Indian power press (%s, %s)', r.machine_rate, r.components);
  ASSERT (SELECT machine_class FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000e0003') IS NULL, 'no class in the USA either: left as it is';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000e0003'), 'and not rated';
  ASSERT (SELECT (machine_class, total_machine_hour_rate, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000e0004') IS NOT DISTINCT FROM (NULL::varchar, 22.00::numeric, 'manual'::text), 'a customer''s own press';
END $$;

-- The feedback: the laser's calculated hour against what shops ask, and against the same machine in the reference location.
DO $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM machine_rate_market_check('India', 'Maharashtra') WHERE machine_class = 'fiber_laser';
  -- 966.85 + 99.76 x 1 operator = 1,066.61; with the 12% a job shop's price carries, 1,194.60.
  ASSERT c.calculated_cost = 1066.61 AND c.calculated_price = 1194.60 AND c.market_low = 800 AND c.market_high = 5000 AND c.verdict = 'within', format('the laser against the market (%s, %s, %s)', c.calculated_cost, c.calculated_price, c.verdict);
  ASSERT (SELECT count(*) FROM machine_rate_market_bands WHERE location = 'India' AND machine_class IN ('fiber_laser', 'co2_laser', 'turret_punch', 'waterjet', 'plasma_cut')) = 5, 'the hourly ranges of the cutting classes';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_bands WHERE machine_class IN ('laser_3d', 'press_brake', 'shear')), 'no hourly range where shops do not quote by the hour';
  ASSERT (SELECT (median_ratio, verdict) FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'fiber_laser') = (0.283::numeric, 'within'::text), format('the laser against its USA twin (%s)', (SELECT median_ratio FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'fiber_laser'));
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
  -- A wrong input shows: a laser costed over the hours of a machine that never stands is below what any shop asks.
  UPDATE location_machine_class_economics SET productive_hours = 8000, price_low = 300000, price_typical = 300000, price_high = 300000, consumables_per_hour = 0 WHERE machine_class = 'fiber_laser';
  PERFORM public.apply_region_machine_rates('India');
  ASSERT (SELECT verdict FROM machine_rate_market_check('India', 'Maharashtra') WHERE machine_class = 'fiber_laser') = 'below', 'a wrong input shows as a rate below the market';
  UPDATE location_machine_class_economics SET productive_hours = 1250, price_low = 1600000, price_typical = 2700000, price_high = 8000000, consumables_per_hour = 120 WHERE machine_class = 'fiber_laser';
  PERFORM public.apply_region_machine_rates('India');
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000e0001' AND region = 'Maharashtra') = 966.85, 'and corrected, it is back';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1229_india_sheet_metal_region_rates.sql
DO $$
BEGIN
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 6, 'Sheet Metal once';
  ASSERT (SELECT count(*) FROM machine_rate_market_bands WHERE location = 'India' AND machine_class = 'fiber_laser') = 1, 'no second range';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

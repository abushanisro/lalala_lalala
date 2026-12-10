-- 1228: India's rates describe a small job shop. The labour hour rate is the monthly pay over 208 paid hours with no on-costs; a
-- machine works 5,040 hours a year (6,000 for a class run round the clock); installation 5%, maintenance 3%; the person at a CNC
-- lathe or a 3-axis machining centre is a CNC operator (grade 3). The machine hour rate holds no operator, before or after.
-- india_small_job_shop_rates.setup.sql holds the machines of the earlier tests.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates

-- The parameters.
DO $$
BEGIN
  ASSERT (SELECT (productive_hours, installation_pct, maintenance_pct, capital_rate_pct, shop_overhead_pct) FROM location_cost_parameters WHERE location = 'India')
       = (5040::numeric, 5::numeric, 3::numeric, 11::numeric, 12::numeric), 'a small job shop''s hours, installation and maintenance; interest and overhead as before';
  ASSERT (SELECT source FROM location_cost_parameters WHERE location = 'India') LIKE 'A small Indian job shop%', 'and the row says so';
  ASSERT NOT EXISTS (SELECT 1 FROM location_machine_class_economics WHERE location = 'India' AND productive_hours = 4800), 'no class left at the old three-shift hours';
  ASSERT (SELECT productive_hours FROM location_machine_class_economics WHERE machine_class = 'jig_grind') = 6000, 'a class too costly to stand works round the clock';
  ASSERT (SELECT productive_hours FROM location_machine_class_economics WHERE machine_class = 'special_inspection') = 1500, 'an inspection machine keeps its own hours';
END $$;

-- Labour: pay over 208 hours, every region and grade.
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM region_labour_rates WHERE location = 'India' AND (burden_pct <> 0 OR productive_hours <> 2496)), 'every India labour rate is on the new basis';
  ASSERT (SELECT array_agg(rate_per_hour ORDER BY wage_grade) FROM region_labour_rates WHERE region = 'Maharashtra')
       = ARRAY[81.73, 86.54, 93.75, 99.76, 105.77, 115.38]::numeric[], format('Pune: 17,000 to 24,000 a month over 208 hours (%s)', (SELECT array_agg(rate_per_hour ORDER BY wage_grade) FROM region_labour_rates WHERE region = 'Maharashtra'));
  ASSERT (SELECT rate_per_hour FROM region_labour_rates WHERE region = 'Maharashtra' AND wage_grade = 5) = round(24000 / 208.0, 2), '24,000 / 208';
  ASSERT (SELECT array_agg(rate_per_hour ORDER BY wage_grade) FROM region_labour_rates WHERE region = 'Coimbatore')
       = ARRAY[75.00, 78.37, 81.73, 87.50, 93.75, 103.37]::numeric[], 'Coimbatore';
  ASSERT (SELECT gross_per_month FROM region_labour_rates WHERE region = 'Maharashtra' AND wage_grade = 5) = 24000, 'the pay itself did not change';
END $$;

-- The machining centre: the same Indian price, power and footprint, over the new hours; its operator is a CNC operator (grade 3).
DO $$
DECLARE r machine_region_rates; m mhr_records;
BEGIN
  ASSERT (SELECT labour_grade FROM location_machine_class_economics WHERE machine_class = '3_axis_mill') = 3 AND (SELECT labour_grade FROM location_machine_class_economics WHERE machine_class = '4_axis_mill') = 4
     AND (SELECT labour_grade FROM location_machine_class_economics WHERE machine_class = '5_axis_mill') IS NULL, 'the grades the location gives its classes';
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra';
  ASSERT r.machine_price = 2900000, 'the price did not change';
  ASSERT r.components = '{"depreciation": 57.40, "interest": 34.89, "maintenance": 17.26, "insurance": 1.73, "space": 10.00, "energy": 68.12, "consumables": 21.00}'::jsonb,
    format('the parts of the rate: no operator among them (%s)', r.components);
  ASSERT r.direct_rate = 210.39 AND r.indirect_rate = 25.25 AND r.machine_rate = 235.64, format('the machine (%s, %s)', r.direct_rate, r.machine_rate);
  -- The reference grades the machine "5 - Metal"; the location puts a CNC operator at a 3-axis machining centre.
  ASSERT r.labour_rate = 99.76, format('its operator: 20,750 / 208 (%s)', r.labour_rate);
  ASSERT (SELECT wage_grade FROM mhr_records WHERE id = r.machine_id) = '5 - Metal', 'the machine keeps the grade the reference gave it';
  ASSERT (SELECT (machine_rate, labour_rate) FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Punjab') = (200.33::numeric, 79.33::numeric), 'Ludhiana';
  ASSERT (SELECT (machine_rate, labour_rate) FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Coimbatore') = (215.02::numeric, 87.50::numeric), 'Coimbatore';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0001' AND region = 'Maharashtra') = 121.61, 'the cheapest machining centre';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0003' AND region = 'Maharashtra') = 555.22, 'the dearest';
  -- The default region in dollars, in the columns costing reads.
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT m.direct_overhead_rate = 2.2399 AND m.indirect_overhead_rate = 0.2688 AND m.mhr_usd_per_hour = 2.5087 AND m.usd_lhr_total = 1.0621,
    format('in dollars (%s, %s, %s)', m.direct_overhead_rate, m.mhr_usd_per_hour, m.usd_lhr_total);
END $$;

-- The other groups follow the same parameters; a class with no grade of the location keeps the machine's own.
DO $$
BEGIN
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0004' AND region = 'Maharashtra') = 1157.63, 'the imported jig grinder over 6,000 hours';
  ASSERT (SELECT labour_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0004' AND region = 'Maharashtra') = 93.75, 'its grade 2 operator';
  ASSERT (SELECT (machine_rate, labour_rate) FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f0001' AND region = 'Maharashtra') = (469.20::numeric, 99.76::numeric), 'the forging press';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f0002' AND region = 'Maharashtra') = 13181.46, 'the induction heater over 6,000 hours';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000d0001' AND region = 'Maharashtra') = 479.10, 'the die casting machine';
  ASSERT (SELECT g.machine_rate FROM machine_region_rates g JOIN mhr_records m ON m.id = g.machine_id WHERE m.location = 'India' AND m.machine_class = 'sand_casting_manual_std_moldmaking' AND g.region = 'Maharashtra') = 154.15, 'the moulding machine';
  ASSERT (SELECT (g.machine_rate, (g.components ->> 'energy')::numeric) FROM machine_region_rates g JOIN mhr_records m ON m.id = g.machine_id WHERE m.location = 'India' AND m.machine_class = 'sand_casting_melting' AND g.region = 'Maharashtra')
       = (271.79::numeric, 0::numeric), 'the furnace, still without energy';
END $$;

-- The feedback: the middle machining centre with its operator and a job shop's margin sits by what shops ask.
DO $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM machine_rate_market_check('India', 'Maharashtra') WHERE machine_class = '3_axis_mill';
  -- Three rated machining centres and the mill listed under Die Casting are apart (a machine's place is among its own group):
  -- the middle of the three is 235.64 + 99.76 x 1 operator = 335.40; with 12%, 375.65.
  ASSERT c.calculated_cost = 335.40 AND c.calculated_price = 375.65 AND c.verdict = 'within', format('against the market (%s, %s, %s)', c.calculated_cost, c.calculated_price, c.verdict);
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE verdict <> 'within'), 'every class of every region is inside what shops ask';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'and nothing is above the reference';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1228_india_small_job_shop_rates.sql
DO $$
BEGIN
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'as it was';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

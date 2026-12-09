-- 1230: India's moulding machines are rated per region; a class that spans very different sizes is placed by price, so each
-- machine keeps its own size on the Indian price range; every class seeded before stays placed by rank.
-- india_moulding_region_rates.setup.sql holds the rows of the earlier tests, five injection presses from 30 t to 3,000 t with a USA
-- twin, a two-colour press, a rotational moulding machine and the vacuum casting machine.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates 1229_india_sheet_metal_region_rates 1230_india_moulding_region_rates

-- The four moulding groups are rated, after the groups rated before; what was rated before is as it was.
DO $$
BEGIN
  ASSERT (SELECT rated_process_groups FROM location_cost_parameters WHERE location = 'India')
       = ARRAY['Machining', 'Stock Machining', 'Forging', 'Sand Casting', 'Die Casting', 'Sheet Metal', 'Plastic Molding', 'Assembly Molding', 'Assembly Plastic Molding', 'Roto & Blow Molding'], 'the groups India rates';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'the machining centre in Pune is as it was';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000e0001' AND region = 'Maharashtra') = 966.85, 'the laser too';
  ASSERT (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND placement = 'price') = 4, 'four classes are placed by price';
  ASSERT (SELECT placement FROM location_machine_class_economics WHERE location = 'India' AND machine_class = '3_axis_mill') = 'rank', 'a class seeded before is placed by rank';
END $$;

-- Placed by price: the smallest, the middle and the largest press take the three researched prices; the 100 t and the 1,000 t press lie
-- between them by the ratio of their reference prices (100 is 0.523 of the way from 30 to 300 by ratio, as 1,000 is from 300 to 3,000),
-- not halfway as their rank would put them.
DO $$
DECLARE p numeric[]; r machine_region_rates; m mhr_records;
BEGIN
  SELECT array_agg(machine_price ORDER BY machine_price) INTO p FROM machine_region_rates
   WHERE region = 'Maharashtra' AND machine_id::text LIKE '00000000-0000-0000-0000-0000000b000%' AND machine_id::text < '00000000-0000-0000-0000-0000000b0006';
  ASSERT p = ARRAY[600000.00, 1779745.12, 4800000.00, 25834160.60, 120000000.00]::numeric[], format('the Indian prices of the five presses (%s)', p);
  -- The middle press: Rs 48 lakh with its auxiliaries, 22 kW drawn, over the 5,600 hours a moulding shop runs, a semi-skilled operator.
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000b0003' AND region = 'Maharashtra';
  ASSERT r.direct_rate = 486.96 AND r.machine_rate = 545.40 AND r.labour_rate = 86.54 AND (r.components ->> 'energy')::numeric = 288.20 AND (r.components ->> 'space')::numeric = 21.00, format('the 350 t press in Pune (%s, %s, %s, %s)', r.direct_rate, r.machine_rate, r.labour_rate, r.components);
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Hosur') = 472.80,
    format('cheaper in Hosur: power and rent (%s)', (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Hosur'));
  -- The default region in dollars, in the columns moulding costing reads; the press had no wage grade, and has its class's operator now.
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT round(m.total_machine_hour_rate, 2) = 5.81 AND m.usd_lhr_total = 0.9213 AND m.mhr_source = 'calculated' AND m.specs ->> 'is_preferred' = 'true' AND m.machine_price_usd = 300000,
    format('in dollars (%s, %s)', m.total_machine_hour_rate, m.usd_lhr_total);
END $$;

-- The others: the two-colour press on its class's footprint, the rotational machine's heat from its rated power, the vacuum casting
-- machine untouched.
DO $$
DECLARE r machine_region_rates;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000b0006' AND region = 'Maharashtra';
  ASSERT r.machine_price = 4500000 AND (r.components ->> 'space')::numeric = 18.00 AND r.labour_rate = 93.75, format('the two-colour press, the typical one of its class (%s, %s, %s)', r.machine_price, r.components, r.labour_rate);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000b0007' AND region = 'Maharashtra';
  ASSERT r.machine_price = 1900000 AND (r.components ->> 'energy')::numeric = 524.00, format('the rotational machine: 80 kW at half load (%s, %s)', r.machine_price, r.components);
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000b0008'), 'the vacuum casting machine is not rated by region';
  ASSERT (SELECT (total_machine_hour_rate, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000b0008') = (1.30::numeric, 'legacy_import'::text), 'and keeps its rate';
END $$;

-- The feedback: the middle press against what moulders ask, and against the same press in the reference location.
DO $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM machine_rate_market_check('India', 'Maharashtra') WHERE machine_class = 'injection_molding';
  ASSERT c.calculated_cost = 631.94 AND c.calculated_price = 707.77 AND c.market_low = 500 AND c.market_high = 1300 AND c.verdict = 'within', format('the press against the market (%s, %s, %s)', c.calculated_cost, c.calculated_price, c.verdict);
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE verdict <> 'within'), 'nothing outside the market in any region';
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'injection_molding') = 'within', 'the press against its USA twin';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1230_india_moulding_region_rates.sql
DO $$
BEGIN
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 10, 'each group once';
  ASSERT (SELECT count(*) FROM machine_rate_market_bands WHERE location = 'India' AND machine_class = 'injection_molding') = 1, 'no second range';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

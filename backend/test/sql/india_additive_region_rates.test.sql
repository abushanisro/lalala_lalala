-- 1239: India's Additive Manufacturing and Rapid Prototyping machines are rated per region. The build machines are bought abroad (the
-- reference price landed); a hand station and a row with no machine price are left alone; the metal machine is held against what an
-- hour of it is charged at in India.
-- india_additive_region_rates.setup.sql holds the rows of the earlier tests, a metal powder bed machine with a USA twin, a material
-- jetting machine, a blast cabinet, a hand station and a post-cure row that is no oven.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates 1229_india_sheet_metal_region_rates 1230_india_moulding_region_rates 1234_india_casting_region_rates 1235_india_bar_tube_region_rates 1236_india_roll_forming_hydroforming_region_rates 1237_india_finishing_region_rates 1239_india_additive_region_rates

-- The two groups are rated, after the groups rated before; what was rated before is as it was.
DO $$
BEGIN
  ASSERT (SELECT rated_process_groups[19:20] FROM location_cost_parameters WHERE location = 'India') = ARRAY['Additive Manufacturing', 'Rapid Prototyping'], 'the two groups, after the eighteen rated before';
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 20, 'twenty groups';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'the machining centre in Pune is as it was';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000091001' AND region = 'Maharashtra') = 752.02, 'and the powder coating line';
END $$;

-- The build machines: the reference price landed in India; the metal machine draws 3.2 kW and its argon is in the consumables.
DO $$
DECLARE r machine_region_rates; m mhr_records;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000092001' AND region = 'Maharashtra';
  ASSERT r.machine_price = 67175772.95 AND (r.components ->> 'energy')::numeric = 41.92 AND (r.components ->> 'consumables')::numeric = 150 AND r.machine_rate = 3107.90 AND r.labour_rate = 93.75,
    format('the metal machine in Pune (%s, %s, %s, %s)', r.machine_price, r.components, r.machine_rate, r.labour_rate);
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT round(m.mhr_usd_per_hour, 2) = 33.09 AND m.mhr_source = 'calculated' AND m.machine_price_usd = 650000, format('in dollars, in the column the additive engine reads (%s)', m.mhr_usd_per_hour);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000092002' AND region = 'Maharashtra';
  ASSERT r.machine_price = 13745196.62 AND (r.components ->> 'energy')::numeric = 9.83 AND r.machine_rate = 626.98,
    format('the jetting machine: its own 1.5 kW at half load (%s, %s, %s)', r.machine_price, r.components, r.machine_rate);
END $$;

-- The stations: the blast cabinet on Indian prices; the hand station and the row with no machine price are not rated.
DO $$
BEGIN
  ASSERT (SELECT machine_price FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000092003' AND region = 'Maharashtra') = 180000, 'the blast cabinet, the only one of its class';
  ASSERT NOT EXISTS (SELECT 1 FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'breakoff'), 'a hand station has no economics';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id IN ('00000000-0000-0000-0000-000000092004', '00000000-0000-0000-0000-000000092005')), 'the hand station and the row with no machine price are not rated';
  ASSERT (SELECT (total_machine_hour_rate, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000092004') = (0.50::numeric, 'legacy_import'::text), 'the hand station keeps its rate';
END $$;

-- The feedback: the metal machine against what an hour of it is charged at, and against its USA twin.
DO $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM machine_rate_market_check('India', 'Maharashtra') WHERE machine_class = 'metal_sintering';
  ASSERT c.market_low = 2500 AND c.market_high = 7100 AND c.verdict = 'within' AND c.calculated_price = 3585.85, format('the metal machine against the market (%s, %s, %s)', c.calculated_cost, c.calculated_price, c.verdict);
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE verdict <> 'within'), 'nothing outside the market in any region';
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'metal_sintering') = 'within',
    format('the metal machine against its USA twin (%s)', (SELECT row(x.*)::text FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') x WHERE machine_class = 'metal_sintering'));
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1239_india_additive_region_rates.sql
DO $$
BEGIN
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 20, 'each group once';
  ASSERT (SELECT count(*) FROM machine_rate_market_bands WHERE location = 'India' AND machine_class = 'metal_sintering') = 1, 'no second range';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

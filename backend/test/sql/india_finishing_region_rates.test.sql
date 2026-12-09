-- 1237: India's Surface Treatment, Heat Treatment and Other Secondary Processes equipment is rated per region. A service row (no
-- machine: its step is priced by the kilogram or the area from the prices on the row) gets no class economics and is left alone.
-- india_finishing_region_rates.setup.sql holds the rows of the earlier tests, a conveyor powder coating line with a USA twin, three
-- conveyor cure ovens, a hanger shot blast machine, two service rows, an ageing oven, a CMM and a CT scanner.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates 1229_india_sheet_metal_region_rates 1230_india_moulding_region_rates 1234_india_casting_region_rates 1235_india_bar_tube_region_rates 1236_india_roll_forming_hydroforming_region_rates 1237_india_finishing_region_rates

-- The three groups are rated, after the groups rated before; what was rated before is as it was.
DO $$
BEGIN
  ASSERT (SELECT rated_process_groups[16:18] FROM location_cost_parameters WHERE location = 'India') = ARRAY['Surface Treatment', 'Heat Treatment', 'Other Secondary Processes'], 'the three groups, after the fifteen rated before';
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 18, 'eighteen groups';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'the machining centre in Pune is as it was';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f1002' AND region = 'Maharashtra') = 2736.23, 'the billet heater too';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f2001' AND region = 'Maharashtra') = 368.84, 'and the roll forming mill';
END $$;

-- Surface treatment equipment: the powder coating line on Indian prices; the cure ovens' gas by size, their fans the power; the
-- hanger shot blast machine at the price the foundry class gives it.
DO $$
DECLARE c numeric[]; p numeric[]; r machine_region_rates; m mhr_records;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000091001' AND region = 'Maharashtra';
  ASSERT r.machine_price = 5000000 AND r.direct_rate = 671.45 AND r.machine_rate = 752.02 AND r.labour_rate = 93.75 AND (r.components ->> 'energy')::numeric = 209.60,
    format('the powder coating line in Pune (%s, %s, %s, %s, %s)', r.machine_price, r.direct_rate, r.machine_rate, r.labour_rate, r.components);
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Haryana') = 694.97,
    format('cheaper in Haryana, where the lines are made: power (%s)', (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Haryana'));
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT round(m.mhr_usd_per_hour, 2) = 8.01 AND m.mhr_source = 'calculated', format('in dollars, in the column the surface engine reads (%s)', m.mhr_usd_per_hour);
  SELECT array_agg((components ->> 'consumables')::numeric ORDER BY machine_price), array_agg(machine_price ORDER BY machine_price) INTO c, p FROM machine_region_rates
   WHERE region = 'Maharashtra' AND machine_id IN ('00000000-0000-0000-0000-000000091002', '00000000-0000-0000-0000-000000091003', '00000000-0000-0000-0000-000000091004');
  ASSERT c = ARRAY[150.00, 250.00, 450.00]::numeric[] AND p = ARRAY[500000.00, 1200000.00, 3300000.00]::numeric[], format('the cure ovens'' gas and prices (%s, %s)', c, p);
  ASSERT (SELECT (components ->> 'energy')::numeric FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000091003' AND region = 'Maharashtra') = 65.50, 'the middle oven''s fans: 5 kW';
  ASSERT (SELECT (c.price_low, c.price_typical, c.price_high, c.running_kw_typical, c.consumables_per_hour, c.basis, c.source)
               = (d.price_low, d.price_typical, d.price_high, d.running_kw_typical, d.consumables_per_hour, d.basis, d.source)
            FROM location_machine_class_economics c, location_machine_class_economics d
           WHERE c.location = 'India' AND c.machine_class = 'surface_shot_blast' AND d.location = 'India' AND d.machine_class = 'sand_casting_cleaning'),
    'the hanger shot blast class is the foundry''s cleaning class';
  ASSERT (SELECT machine_price FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000091005' AND region = 'Maharashtra') = 1200000, 'the shot blast machine, the only one of its class';
END $$;

-- Service rows are left alone: no class economics, no regional rate, their prices and their handling rate as they were.
DO $$
DECLARE m mhr_records;
BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM location_machine_class_economics WHERE location = 'India' AND machine_class IN ('surface_zinc_plating', 'heat_treat_carburize', 'ct_scan')), 'no economics for a service row or the CT scanner';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id IN ('00000000-0000-0000-0000-000000091006', '00000000-0000-0000-0000-000000091007', '00000000-0000-0000-0000-000000091010')), 'and no regional rate';
  SELECT * INTO m FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000091006';
  ASSERT m.mhr_source = 'legacy_import' AND m.total_machine_hour_rate = 1.95 AND (m.specs ->> 'application_cost_per_area_usd_per_m2')::numeric = 2.4211, format('the zinc plating service row (%s, %s, %s)', m.mhr_source, m.total_machine_hour_rate, m.specs);
  SELECT * INTO m FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000091007';
  ASSERT m.mhr_source = 'legacy_import' AND m.total_machine_hour_rate = 1.95 AND (m.specs ->> 'unit_weight_cost_usd_per_kg')::numeric = 0.1346 AND (m.specs ->> 'min_batch_cost_usd')::numeric = 8.0546,
    format('the carburising service row (%s, %s, %s)', m.mhr_source, m.total_machine_hour_rate, m.specs);
  ASSERT (SELECT (total_machine_hour_rate, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000091010') = (2.30::numeric, 'legacy_import'::text), 'the CT scanner keeps the reference''s rate';
END $$;

-- Heat treatment and inspection equipment: the ageing oven's power is its own rating at 40%; the CMM's includes its room.
DO $$
DECLARE r machine_region_rates;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000091008' AND region = 'Maharashtra';
  ASSERT r.machine_price = 2000000 AND (r.components ->> 'energy')::numeric = 796.48 AND r.machine_rate = 1003.21 AND r.labour_rate = 105.77,
    format('the ageing oven (%s, %s, %s, %s)', r.machine_price, r.components, r.machine_rate, r.labour_rate);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000091009' AND region = 'Maharashtra';
  ASSERT r.machine_price = 6500000 AND (r.components ->> 'energy')::numeric = 39.30 AND r.machine_rate = 334.56,
    format('the CMM (%s, %s, %s)', r.machine_price, r.components, r.machine_rate);
END $$;

-- The feedback: nothing above the reference, nothing outside a market range.
DO $$
BEGIN
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'surface_conveyor_powder_coating') = 'within', 'the powder coating line against its USA twin';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE verdict <> 'within'), 'nothing outside the market in any region';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1237_india_finishing_region_rates.sql
DO $$
BEGIN
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 18, 'each group once';
  ASSERT (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'surface_conveyor_oven_cure') = 1, 'no second row';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

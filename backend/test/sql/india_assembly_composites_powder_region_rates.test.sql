-- 1240: India's Assembly, Part Assembly, Composites and Powder Metal machines are rated per region. A class whose reference wage
-- grade India has no pay row for names the highest grade India has; a welding class of Part Assembly holds what Assembly's holds; a
-- hand station the reference prices at nothing is left alone.
-- india_assembly_composites_powder_region_rates.setup.sql holds the rows of the earlier tests, a manual MIG set under both groups, a
-- robotic MIG cell with a USA twin, a sealing station, a fibre placement machine and three sintering furnaces.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates 1229_india_sheet_metal_region_rates 1230_india_moulding_region_rates 1234_india_casting_region_rates 1235_india_bar_tube_region_rates 1236_india_roll_forming_hydroforming_region_rates 1237_india_finishing_region_rates 1239_india_additive_region_rates 1240_india_assembly_composites_powder_region_rates

-- The four groups are rated, after the groups rated before; what was rated before is as it was.
DO $$
BEGIN
  ASSERT (SELECT rated_process_groups[21:24] FROM location_cost_parameters WHERE location = 'India') = ARRAY['Assembly', 'Part Assembly', 'Composites', 'Powder Metal'], 'the four groups, after the twenty rated before';
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 24, 'twenty-four groups';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'the machining centre in Pune is as it was';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000092001' AND region = 'Maharashtra') = 3107.90, 'and the metal printer';
END $$;

-- Assembly: the MIG set on Indian prices, its welder at the highest grade India pays (the reference's grade 6 has no pay row); the
-- robot cell; the sealing station not rated. Part Assembly's MIG class holds the same figures.
DO $$
DECLARE r machine_region_rates; p machine_region_rates; m mhr_records;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000093001' AND region = 'Maharashtra';
  ASSERT r.machine_price = 100000 AND r.labour_rate = 115.38 AND (r.components ->> 'energy')::numeric = 39.30 AND (r.components ->> 'space')::numeric = 3.33 AND r.machine_rate = 74.45,
    format('the MIG set in Pune (%s, %s, %s, %s)', r.machine_price, r.labour_rate, r.components, r.machine_rate);
  ASSERT (SELECT labour_grade FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'manual_mig_welding') = 5, 'the class names grade 5';
  SELECT * INTO p FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000093004' AND region = 'Maharashtra';
  ASSERT (p.machine_price, p.machine_rate, p.labour_rate) = (r.machine_price, r.machine_rate, r.labour_rate), format('the same set under Part Assembly (%s, %s, %s)', p.machine_price, p.machine_rate, p.labour_rate);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000093002' AND region = 'Maharashtra';
  ASSERT r.machine_price = 2500000 AND (r.components ->> 'energy')::numeric = 144.10 AND r.machine_rate = 317.36 AND r.labour_rate = 115.38,
    format('the robotic MIG cell (%s, %s, %s, %s)', r.machine_price, r.components, r.machine_rate, r.labour_rate);
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT round(m.mhr_usd_per_hour, 2) = 3.38 AND m.mhr_source = 'calculated', format('in dollars (%s)', m.mhr_usd_per_hour);
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000093003'), 'the sealing station is not rated by region';
  ASSERT (SELECT (total_machine_hour_rate, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000093003') = (0.40::numeric, 'legacy_import'::text), 'and keeps its rate';
END $$;

-- Composites: the fibre placement machine at its reference price landed in India, its operator at grade 5.
DO $$
DECLARE r machine_region_rates;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000093005' AND region = 'Maharashtra';
  ASSERT r.machine_price = 454728309.20 AND r.labour_rate = 115.38 AND (r.components ->> 'energy')::numeric = 307.20 AND r.machine_rate = 20026.00,
    format('the fibre placement machine (%s, %s, %s, %s)', r.machine_price, r.labour_rate, r.components, r.machine_rate);
END $$;

-- Powder metal: the furnaces' atmosphere gas by belt width; the power their own rating at 60%.
DO $$
DECLARE c numeric[]; p numeric[];
BEGIN
  SELECT array_agg((components ->> 'consumables')::numeric ORDER BY machine_price), array_agg(machine_price ORDER BY machine_price) INTO c, p FROM machine_region_rates
   WHERE region = 'Maharashtra' AND machine_id IN ('00000000-0000-0000-0000-000000093006', '00000000-0000-0000-0000-000000093007', '00000000-0000-0000-0000-000000093008');
  ASSERT c = ARRAY[150.00, 300.00, 450.00]::numeric[] AND p = ARRAY[2500000.00, 6000000.00, 13000000.00]::numeric[], format('the furnaces'' gas and prices (%s, %s)', c, p);
  ASSERT (SELECT (components ->> 'energy')::numeric FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000093007' AND region = 'Maharashtra') = 1257.60, 'the middle furnace: 160 kW at 60%';
END $$;

-- The feedback: nothing above the reference, nothing outside a market range.
DO $$
BEGIN
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'robotic_mig_welding') = 'within', 'the robot cell against its USA twin';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE verdict <> 'within'), 'nothing outside the market in any region';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1240_india_assembly_composites_powder_region_rates.sql
DO $$
BEGIN
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 24, 'each group once';
  ASSERT (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'manual_mig_welding') = 1, 'no second row';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

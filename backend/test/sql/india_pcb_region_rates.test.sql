-- 1241: India's PCB machines are rated per region, the last group. A machine sold in India with a price is on that price; a production
-- line no Indian maker builds is the reference price landed; a station with no machine is left alone.
-- india_pcb_region_rates.setup.sql holds the rows of the earlier tests, a CNC drilling machine with a USA twin, a gantry plating line,
-- a placement machine and the material stock station.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates 1229_india_sheet_metal_region_rates 1230_india_moulding_region_rates 1234_india_casting_region_rates 1235_india_bar_tube_region_rates 1236_india_roll_forming_hydroforming_region_rates 1237_india_finishing_region_rates 1239_india_additive_region_rates 1240_india_assembly_composites_powder_region_rates 1241_india_pcb_region_rates

-- PCB is rated, after the groups rated before; what was rated before is as it was.
DO $$
BEGIN
  ASSERT (SELECT rated_process_groups[25] FROM location_cost_parameters WHERE location = 'India') = 'PCB', 'PCB, after the twenty-four rated before';
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 25, 'twenty-five groups';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'the machining centre in Pune is as it was';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000093002' AND region = 'Maharashtra') = 317.36, 'and the robotic welding cell';
END $$;

-- The drilling machine on its Indian price; the plating line at its reference price landed, its power its own rating at 60%; the
-- placement machine on its Indian price; the stock station not rated.
DO $$
DECLARE r machine_region_rates; m mhr_records;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000094001' AND region = 'Maharashtra';
  ASSERT r.machine_price = 4000000 AND (r.components ->> 'energy')::numeric = 104.80 AND (r.components ->> 'consumables')::numeric = 40 AND r.machine_rate = 341.47 AND r.labour_rate = 99.76,
    format('the drilling machine in Pune (%s, %s, %s, %s)', r.machine_price, r.components, r.machine_rate, r.labour_rate);
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Karnataka') = 310.16,
    format('in Bengaluru: cheaper power, dearer floor (%s)', (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Karnataka'));
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT round(m.mhr_usd_per_hour, 2) = 3.64 AND m.mhr_source = 'calculated', format('in dollars, in the column the PCB engine reads (%s)', m.mhr_usd_per_hour);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000094002' AND region = 'Maharashtra';
  ASSERT r.machine_price = 232531521.75 AND (r.components ->> 'energy')::numeric = 1179.00 AND r.machine_rate = 11518.85,
    format('the plating line (%s, %s, %s)', r.machine_price, r.components, r.machine_rate);
  ASSERT (SELECT price_basis FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'copper_plate_and_tin_coat') = 'imported', 'the class is bought abroad';
  ASSERT (SELECT machine_price FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000094003' AND region = 'Maharashtra') = 6000000, 'the placement machine, the only one of its class';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-000000094004'), 'the stock station is not rated by region';
  ASSERT NOT EXISTS (SELECT 1 FROM location_machine_class_economics WHERE location = 'India' AND machine_class IN ('material_stock', 'pcb_bench_operation')), 'a station has no economics';
END $$;

-- The feedback: nothing above the reference, nothing outside a market range.
DO $$
BEGIN
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'drill_circuit_holes') = 'within',
    format('the drilling machine against its USA twin (%s)', (SELECT row(x.*)::text FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') x WHERE machine_class = 'drill_circuit_holes'));
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE verdict <> 'within'), 'nothing outside the market in any region';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1241_india_pcb_region_rates.sql
DO $$
BEGIN
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 25, 'each group once';
  ASSERT (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'drill_circuit_holes') = 1, 'no second row';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

-- 1235: India's Bar and Tube Fabrication machines are rated per region. A class's consumables can be a range, read at the machine's
-- place in its class (a gas-fired billet heater burns with its size); every class seeded before has one figure and does not move.
-- india_bar_tube_region_rates.setup.sql holds the rows of the earlier tests, three billet heaters, a plate roll with a USA twin, a
-- tube bender with no price, three extrusion presses and a stock station.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates 1229_india_sheet_metal_region_rates 1230_india_moulding_region_rates 1234_india_casting_region_rates 1235_india_bar_tube_region_rates

-- The group is rated, after the groups rated before; what was rated before is as it was.
DO $$
BEGIN
  ASSERT (SELECT rated_process_groups FROM location_cost_parameters WHERE location = 'India')
       = ARRAY['Machining', 'Stock Machining', 'Forging', 'Sand Casting', 'Die Casting', 'Sheet Metal', 'Plastic Molding', 'Assembly Molding', 'Assembly Plastic Molding', 'Roto & Blow Molding', 'Casting', 'Casting Investment', 'Bar and Tube Fabrication'], 'the groups India rates';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'the machining centre in Pune is as it was';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000e0001' AND region = 'Maharashtra') = 966.85, 'the laser too';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000b0003' AND region = 'Maharashtra') = 545.40, 'the injection press';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000ca002' AND region = 'Maharashtra') = 486.94, 'the die casting machine';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000cb002' AND region = 'Maharashtra') = 756.74, 'and the burnout furnace, whose gas is one figure';
  ASSERT (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND (consumables_low IS NOT NULL OR consumables_high IS NOT NULL)) = 1, 'one class has a range of consumables';
END $$;

-- A range of consumables: the smallest, the middle and the largest heater burn 8, 33 and 110 cubic metres of gas an hour; the power
-- is the heater's own rating at half load.
DO $$
DECLARE c numeric[]; p numeric[]; r machine_region_rates; m mhr_records;
BEGIN
  SELECT array_agg((components ->> 'consumables')::numeric ORDER BY machine_price), array_agg(machine_price ORDER BY machine_price) INTO c, p FROM machine_region_rates
   WHERE region = 'Maharashtra' AND machine_id IN ('00000000-0000-0000-0000-0000000f1001', '00000000-0000-0000-0000-0000000f1002', '00000000-0000-0000-0000-0000000f1003');
  ASSERT c = ARRAY[400.00, 1650.00, 5500.00]::numeric[] AND p = ARRAY[1000000.00, 9000000.00, 40000000.00]::numeric[], format('the heaters'' gas and prices (%s, %s)', c, p);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f1002' AND region = 'Maharashtra';
  ASSERT r.direct_rate = 2443.06 AND r.machine_rate = 2736.23 AND r.labour_rate = 86.54 AND (r.components ->> 'energy')::numeric = 258.73,
    format('the middle heater in Pune (%s, %s, %s, %s)', r.direct_rate, r.machine_rate, r.labour_rate, r.components);
  -- The gas is the same in every region (one price for the country); power and rent are not.
  ASSERT (SELECT (components ->> 'consumables')::numeric FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Gujarat') = 1650.00, 'the same gas in Gujarat';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Gujarat') = 2551.14,
    format('cheaper in Gujarat: power and rent (%s)', (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Gujarat'));
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT round(m.mhr_usd_per_hour, 2) = 29.13 AND m.usd_labor_rate_per_hr = 0.9213 AND m.mhr_source = 'calculated', format('in dollars, in the columns bar and tube costing reads (%s, %s)', m.mhr_usd_per_hour, m.usd_labor_rate_per_hr);
END $$;

-- The others: the plate roll holds what the sheet metal class holds, the bender with no price is the middle one on its class's
-- footprint, the presses are placed by price, the stock station is not rated.
DO $$
DECLARE p numeric[]; r machine_region_rates;
BEGIN
  ASSERT (SELECT (c.price_low, c.price_typical, c.price_high, c.running_kw_typical, c.consumables_per_hour, c.footprint_m2, c.basis, c.source)
               = (d.price_low, d.price_typical, d.price_high, d.running_kw_typical, d.consumables_per_hour, d.footprint_m2, d.basis, d.source)
            FROM location_machine_class_economics c, location_machine_class_economics d
           WHERE c.location = 'India' AND c.machine_class = 'bar_tube_fab_3_roll_bending' AND d.location = 'India' AND d.machine_class = 'roll_bending_3'),
    'the plate roll class is the sheet metal one';
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f1004' AND region = 'Maharashtra';
  ASSERT r.machine_price = 2100000 AND r.machine_rate = 186.04, format('the plate roll, the only one of its class (%s, %s)', r.machine_price, r.machine_rate);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f1005' AND region = 'Maharashtra';
  ASSERT r.machine_price = 900000 AND (r.components ->> 'space')::numeric = 6.67 AND (r.components ->> 'energy')::numeric = 19.65 AND r.labour_rate = 99.76,
    format('the tube bender with no price: the middle machine, the class''s footprint (%s, %s, %s)', r.machine_price, r.components, r.labour_rate);
  SELECT array_agg(machine_price ORDER BY machine_price) INTO p FROM machine_region_rates
   WHERE region = 'Maharashtra' AND machine_id IN ('00000000-0000-0000-0000-0000000f1006', '00000000-0000-0000-0000-0000000f1007', '00000000-0000-0000-0000-0000000f1008');
  ASSERT p = ARRAY[6000000.00, 60000000.00, 1200000000.00]::numeric[], format('the presses by price (%s)', p);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f1007' AND region = 'Maharashtra';
  ASSERT (r.components ->> 'energy')::numeric = 1709.55 AND (r.components ->> 'consumables')::numeric = 100 AND r.machine_rate = 4721.86,
    format('the middle press: its own 435 kW at 30%% (%s, %s)', r.components, r.machine_rate);
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f1009'), 'the stock station is not rated by region';
  ASSERT (SELECT (total_machine_hour_rate, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000f1009') = (0.00::numeric, 'legacy_import'::text), 'and keeps what it had';
END $$;

-- The feedback: nothing above the reference, nothing outside a market range.
DO $$
BEGIN
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'bar_tube_fab_3_roll_bending') = 'within', 'the plate roll against its USA twin';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE verdict <> 'within'), 'nothing outside the market in any region';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1235_india_bar_tube_region_rates.sql
DO $$
BEGIN
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 13, 'each group once';
  ASSERT (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'bar_tube_fab_billet_preheat') = 1, 'no second row';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

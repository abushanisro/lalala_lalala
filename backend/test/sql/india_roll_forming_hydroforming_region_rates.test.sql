-- 1236: India's Sheet Metal Roll Forming and Sheet Metal - Hydroforming machines are rated per region. A line's presses take the
-- sheet metal press class's row; a hydroforming press is bought abroad; the coil stock station is left alone.
-- india_roll_forming_hydroforming_region_rates.setup.sql holds the rows of the earlier tests, a roll forming mill with a USA twin, a
-- high-frequency welder, a punch press, the coil stock station and a fluid-cell press with a USA twin.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates 1229_india_sheet_metal_region_rates 1230_india_moulding_region_rates 1234_india_casting_region_rates 1235_india_bar_tube_region_rates 1236_india_roll_forming_hydroforming_region_rates

-- The two groups are rated, after the groups rated before; what was rated before is as it was.
DO $$
BEGIN
  ASSERT (SELECT rated_process_groups FROM location_cost_parameters WHERE location = 'India')
       = ARRAY['Machining', 'Stock Machining', 'Forging', 'Sand Casting', 'Die Casting', 'Sheet Metal', 'Plastic Molding', 'Assembly Molding', 'Assembly Plastic Molding', 'Roto & Blow Molding', 'Casting', 'Casting Investment', 'Bar and Tube Fabrication', 'Sheet Metal Roll Forming', 'Sheet Metal - Hydroforming'], 'the groups India rates';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'the machining centre in Pune is as it was';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000e0001' AND region = 'Maharashtra') = 966.85, 'the laser too';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f1002' AND region = 'Maharashtra') = 2736.23, 'and the billet heater';
END $$;

-- The roll forming line: the mill on Indian prices, the welder whose hour is mostly its power, the punch press at the price sheet
-- metal gives a press, the stock station not rated.
DO $$
DECLARE r machine_region_rates; m mhr_records;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f2001' AND region = 'Maharashtra';
  ASSERT r.machine_price = 3300000 AND r.direct_rate = 329.32 AND r.machine_rate = 368.84 AND r.labour_rate = 105.77 AND (r.components ->> 'energy')::numeric = 170.30,
    format('the mill in Pune (%s, %s, %s, %s, %s)', r.machine_price, r.direct_rate, r.machine_rate, r.labour_rate, r.components);
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Gujarat') = 287.81,
    format('cheaper in Gujarat, where the mills are made: power and rent (%s)', (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Gujarat'));
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT round(m.mhr_usd_per_hour, 2) = 3.93 AND round(m.usd_labor_rate_per_hr, 2) = 1.13 AND m.mhr_source = 'calculated', format('in dollars, in the columns roll forming costing reads (%s, %s)', m.mhr_usd_per_hour, m.usd_labor_rate_per_hr);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f2002' AND region = 'Maharashtra';
  ASSERT r.machine_price = 2800000 AND (r.components ->> 'energy')::numeric = 1506.50 AND r.direct_rate = 1635.74,
    format('the welder: its own 230 kW at half load (%s, %s, %s)', r.machine_price, r.components, r.direct_rate);
  ASSERT (SELECT (c.price_low, c.price_typical, c.price_high, c.running_kw_typical, c.consumables_per_hour, c.footprint_m2, c.basis, c.source)
               = (d.price_low, d.price_typical, d.price_high, d.running_kw_typical, d.consumables_per_hour, d.footprint_m2, d.basis, d.source)
            FROM location_machine_class_economics c, location_machine_class_economics d
           WHERE c.location = 'India' AND c.machine_class = 'sheet_roll_forming_punch_press' AND d.location = 'India' AND d.machine_class = 'standard_press'),
    'the line''s punch press class is the sheet metal press class';
  ASSERT (SELECT machine_price FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f2003' AND region = 'Maharashtra') = 1500000, 'the punch press, the only one of its class';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f2004'), 'the coil stock station is not rated by region';
  ASSERT (SELECT (total_machine_hour_rate, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000f2004') = (0.00::numeric, 'legacy_import'::text), 'and keeps what it had';
END $$;

-- Hydroforming: the press at its reference price landed in India, its power its own rating at 35%.
DO $$
DECLARE r machine_region_rates;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000f2005' AND region = 'Maharashtra';
  ASSERT r.machine_price = 103347343.00 AND (r.components ->> 'energy')::numeric = 343.88 AND (r.components ->> 'consumables')::numeric = 100 AND r.machine_rate = 4985.71,
    format('the fluid-cell press (%s, %s, %s)', r.machine_price, r.components, r.machine_rate);
  ASSERT (SELECT price_basis FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'hydroform') = 'imported', 'the class is bought abroad';
END $$;

-- The feedback: nothing above the reference, nothing outside a market range.
DO $$
BEGIN
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'sheet_roll_forming_roll_forming_mill') = 'within', 'the mill against its USA twin';
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'hydroform') = 'within',
    format('the fluid-cell press against its USA twin (%s)', (SELECT row(x.*)::text FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') x WHERE machine_class = 'hydroform'));
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE verdict <> 'within'), 'nothing outside the market in any region';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1236_india_roll_forming_hydroforming_region_rates.sql
DO $$
BEGIN
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 15, 'each group once';
  ASSERT (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'hydroform') = 1, 'no second row';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

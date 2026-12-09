-- 1234: India's Casting and Casting Investment machines are rated per region. A class of the Casting group takes the economics of
-- the same equipment in Sand Casting or Die Casting; the investment casting classes have their own; a furnace the reference gives no
-- hour rate is left alone.
-- india_casting_region_rates.setup.sql holds the rows of the earlier tests, three pressure die casting machines of the Casting group
-- with a USA twin, two melting furnaces, a wax press with a USA twin, a burnout furnace and three pouring furnaces.
-- migrations: 1225_india_region_machine_rates 1226_india_regions_forging_casting_rates 1228_india_small_job_shop_rates 1229_india_sheet_metal_region_rates 1230_india_moulding_region_rates 1234_india_casting_region_rates

-- The two groups are rated, after the groups rated before; what was rated before is as it was.
DO $$
BEGIN
  ASSERT (SELECT rated_process_groups FROM location_cost_parameters WHERE location = 'India')
       = ARRAY['Machining', 'Stock Machining', 'Forging', 'Sand Casting', 'Die Casting', 'Sheet Metal', 'Plastic Molding', 'Assembly Molding', 'Assembly Plastic Molding', 'Roto & Blow Molding', 'Casting', 'Casting Investment'], 'the groups India rates';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000a0002' AND region = 'Maharashtra') = 235.64, 'the machining centre in Pune is as it was';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000e0001' AND region = 'Maharashtra') = 966.85, 'the laser too';
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000b0003' AND region = 'Maharashtra') = 545.40, 'and the injection press';
END $$;

-- The Casting group: a class holds what the same equipment holds in the group migration 1226 rated, so one machine has one price.
DO $$
DECLARE p numeric[]; r machine_region_rates; m mhr_records; other machine_region_rates;
BEGIN
  ASSERT (SELECT (c.price_low, c.price_typical, c.price_high, c.running_kw_typical, c.consumables_per_hour, c.productive_hours, c.energy_in_rate, c.basis, c.source)
               = (d.price_low, d.price_typical, d.price_high, d.running_kw_typical, d.consumables_per_hour, d.productive_hours, d.energy_in_rate, d.basis, d.source)
            FROM location_machine_class_economics c, location_machine_class_economics d
           WHERE c.location = 'India' AND c.machine_class = 'casting_die_casting' AND d.location = 'India' AND d.machine_class = 'die_casting_high_pressure_die_casting'),
    'the Casting group''s die casting class is the Die Casting group''s';
  ASSERT (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND machine_class LIKE 'casting\_%' AND machine_class NOT LIKE 'casting\_investment\_%') = 26,
    format('26 classes of the Casting group (%s)', (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND machine_class LIKE 'casting\_%' AND machine_class NOT LIKE 'casting\_investment\_%'));
  -- By rank among its own group's machines: the cheapest, the middle and the dearest take the three researched prices.
  SELECT array_agg(machine_price ORDER BY machine_price) INTO p FROM machine_region_rates
   WHERE region = 'Maharashtra' AND machine_id IN ('00000000-0000-0000-0000-0000000ca001', '00000000-0000-0000-0000-0000000ca002', '00000000-0000-0000-0000-0000000ca003');
  ASSERT p = ARRAY[800000.00, 5500000.00, 45000000.00]::numeric[], format('the Indian prices of the three die casting machines (%s)', p);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000ca002' AND region = 'Maharashtra';
  ASSERT r.direct_rate = 434.77 AND r.machine_rate = 486.94 AND r.labour_rate = 99.76 AND (r.components ->> 'energy')::numeric = 196.50, format('the middle die casting machine in Pune (%s, %s, %s, %s)', r.direct_rate, r.machine_rate, r.labour_rate, r.components);
  -- The Die Casting group's own machine did not move: it is the only one of its class there, so it is the typical machine.
  SELECT * INTO other FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000d0001' AND region = 'Maharashtra';
  ASSERT other.machine_price = 5500000, format('the Die Casting group''s machine keeps its place (%s)', other.machine_price);
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT round(m.total_machine_hour_rate, 2) = 5.18 AND m.usd_lhr_total = 1.0621 AND m.mhr_source = 'calculated' AND m.machine_price_usd = 275000, format('in dollars (%s, %s)', m.total_machine_hour_rate, m.usd_lhr_total);
END $$;

-- Melting: the furnace the reference gives no hour rate is not rated and keeps what it had; the permanent-mould melter is rated with
-- no energy in its rate (melting energy is charged by the kilogram or the kWh).
DO $$
DECLARE r machine_region_rates;
BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000ca004'), 'the furnace with no hour rate is not rated by region';
  ASSERT (SELECT (total_machine_hour_rate, mhr_source) FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000ca004') = (0.00::numeric, 'legacy_import'::text), 'and keeps what it had';
  ASSERT NOT EXISTS (SELECT 1 FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'casting_melting'), 'its class has no economics';
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000ca005' AND region = 'Maharashtra';
  ASSERT r.machine_price = 4500000 AND (r.components ->> 'energy')::numeric = 0 AND (r.components ->> 'consumables')::numeric = 60, format('the permanent-mould melter (%s, %s)', r.machine_price, r.components);
END $$;

-- Investment casting: the wax press, the gas-fired burnout furnace (its gas is in the consumables, its blower in the power), and the
-- pouring furnaces placed by price, with no energy in their rate.
DO $$
DECLARE p numeric[]; r machine_region_rates; m mhr_records;
BEGIN
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000cb001' AND region = 'Maharashtra';
  ASSERT r.machine_price = 1500000 AND r.direct_rate = 159.26 AND r.machine_rate = 178.37 AND r.labour_rate = 99.76 AND (r.components ->> 'energy')::numeric = 91.70,
    format('the wax press in Pune (%s, %s, %s, %s, %s)', r.machine_price, r.direct_rate, r.machine_rate, r.labour_rate, r.components);
  ASSERT (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Gujarat') = 137.56,
    format('cheaper in Gujarat, where the investment foundries are: power and rent (%s)', (SELECT machine_rate FROM machine_region_rates WHERE machine_id = r.machine_id AND region = 'Gujarat'));
  SELECT * INTO m FROM mhr_records WHERE id = r.machine_id;
  ASSERT round(m.mhr_usd_per_hour, 2) = 1.90 AND m.usd_labor_rate_per_hr = 1.0621 AND m.mhr_source = 'calculated', format('in dollars, in the columns casting reads (%s, %s)', m.mhr_usd_per_hour, m.usd_labor_rate_per_hr);
  SELECT * INTO r FROM machine_region_rates WHERE machine_id = '00000000-0000-0000-0000-0000000cb002' AND region = 'Maharashtra';
  ASSERT r.machine_price = 1150000 AND (r.components ->> 'consumables')::numeric = 600 AND (r.components ->> 'energy')::numeric = 26.20 AND r.machine_rate = 756.74,
    format('the burnout furnace: gas in the consumables, a 2 kW blower (%s, %s, %s)', r.machine_price, r.components, r.machine_rate);
  SELECT array_agg(machine_price ORDER BY machine_price) INTO p FROM machine_region_rates
   WHERE region = 'Maharashtra' AND machine_id IN ('00000000-0000-0000-0000-0000000cb003', '00000000-0000-0000-0000-0000000cb004', '00000000-0000-0000-0000-0000000cb005');
  ASSERT p = ARRAY[1000000.00, 3000000.00, 258000000.00]::numeric[], format('the pouring furnaces by price (%s)', p);
  ASSERT (SELECT bool_and((components ->> 'energy')::numeric = 0) FROM machine_region_rates WHERE machine_id::text LIKE '00000000-0000-0000-0000-0000000cb00%' AND machine_id::text > '00000000-0000-0000-0000-0000000cb002'),
    'no melting energy in a pouring furnace''s hour rate';
END $$;

-- The feedback: nothing above the reference, nothing outside a market range.
DO $$
BEGIN
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'casting_die_casting') = 'within', 'the die casting machine against its USA twin';
  ASSERT (SELECT verdict FROM machine_rate_reference_check('India', 'USA', 'Maharashtra') WHERE machine_class = 'casting_investment_wax_pattern_molding') = 'within', 'the wax press against its USA twin';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_reference_check('India') WHERE verdict = 'above'), 'nothing above the reference';
  ASSERT NOT EXISTS (SELECT 1 FROM machine_rate_market_check('India') WHERE verdict <> 'within'), 'nothing outside the market in any region';
END $$;

-- Running it again changes nothing, and so does applying the whole migration again.
\i /migrations/1234_india_casting_region_rates.sql
DO $$
BEGIN
  ASSERT (SELECT array_length(rated_process_groups, 1) FROM location_cost_parameters WHERE location = 'India') = 12, 'each group once';
  ASSERT (SELECT count(*) FROM location_machine_class_economics WHERE location = 'India' AND machine_class = 'casting_die_casting') = 1, 'no second row';
  ASSERT public.apply_region_machine_rates('India') = 0, 'and nothing to change';
END $$;

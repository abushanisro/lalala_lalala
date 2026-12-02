-- ============================================================================
-- Migration 1181: vacuum casting's machines, its time standards and its place in the process catalogue
-- ============================================================================
-- Migration 1179 staged what is PUBLISHED about vacuum casting (resins, silicone, mould life, the largest mould). A cost also
-- needs what no source publishes: the machines' hour rates, the minutes of each manual step, the silicone wall around the master
-- and the resin lost in the gate and the cup. This migration adds them, and says of each one how it was reached.
--
-- 1. MACHINES (mhr_records, process group Plastic Molding, USA and India; every rate in USD per hour, as HR Rates stores them).
--    A rate is built the way the reference builds the rate of its closest machine: that machine's direct overhead per dollar of
--    machine price, times this machine's price; its indirect overhead and its labour rate as they are.
--
--    vacuum_casting_machine: the machine that degasses, mixes and pours the resin under vacuum, one operator.
--      Price, India: 4,50,000 INR, a listed price ("Automatic Vacuum Casting Machine For Polyurethane Resin, Abs, Plastic Parts",
--        Chemzest Technoproducts, Chennai, on IndiaMART; read 2026-12-01), converted at the active USD -> INR rate of exchange_rates
--        when the migration runs. Other listings on the same page: 5,00,000 INR (XDM Printing Solutions, Pune, VCX-900
--        semi-automatic) and 1,20,000 INR (A7 Smart Tech, Jaipur).
--      Price, USA: no list price of a vacuum casting machine is published in the USA (makers quote on request). The India listing
--        at the exchange rate is taken. It is an ESTIMATE and the record says so; a supplier's quotation replaces it.
--      Reference machine: the reference's two-component polyurethane machine, Gusmer-Decker Reactor IP-40
--        (memory/Injection/machine/reaction_injection_molding_machines.json; 50,000 USD): direct overhead 5.29 USD/h (USA) and
--        4.29 USD/h (India), indirect 13.91 and 0.89, operator 34.48 and 1.65 USD/h.
--      Setup: 0.5 h a batch. An ESTIMATE (the vacuum pump warmed up, the resin brought to temperature): no source states one.
--
--    vacuum_casting_oven: the oven a poured mould cures in at 70 °C. Nobody attends it.
--      Price, USA: 1,574.99 USD, a listed price (Quincy Lab 40GCE-LT digital low-temperature gravity convection oven, Zoro;
--        read 2026-12-01). Its chamber is taken as 3.0 cubic feet (85 L), the size retailers list for the 40 series; the page read
--        states no capacity, so the chamber is an ESTIMATE.
--      Price, India: 25,000 INR, a listed price (hot air oven, 100 L, to 250 °C, 1.5 kW; D M Instruments, Ahmedabad, on IndiaMART;
--        read 2026-12-01), converted at the same rate.
--      Reference machine: the reference's smallest curing oven, ProCure 350 (memory/Rapid prototyping/Machines/
--        machines_part_curing.csv; 11,442 USD): direct overhead 0.72 USD/h (USA) and 0.56 (India), indirect 14.22 and 0.91.
--
--    vacuum_casting_bench: the bench a mould is made at and a casting is taken out, trimmed and checked at, one operator.
--      The reference's own bench (Manual Bench Cell - 2m x 2m Footprint: direct overhead 0.15 USD/h in the USA and 0.12 in India,
--      indirect 14.17 and 0.98), with the plastics operator of the machine above (34.48 and 1.65 USD/h). Nothing estimated.
--
-- 2. TIME STANDARDS AND ALLOWANCES (machining_reference_data, source version 2026-VacuumCasting, category variable).
--    Every one is an ESTIMATE: no page states the minutes of a manual step. Each row says so (raw.basis = 'estimate') with how the
--    figure was reached, and the published range its result is checked against (the lookup table vcPublishedRanges of 1179).
--    A measured time from the shop replaces it.
--
-- 3. THE PROCESS CATALOGUE: Plastic Molding -> Vacuum Casting, four operations, one machine class each. The rows are added
--    without a calculator and inactive; migration 1182 creates the calculators, links them and makes the rows active.
--
-- This writes reference rows after REFERENCE_DATA.json's cut-off, so it is listed there under `exceptions`.
-- Idempotent: a machine is matched by location, class and name, a figure by its key, a catalogue row by its operation.
-- Post-checked. Requires exchange_rates (migration 803) with an active USD -> INR rate, and migration 1179.
-- ============================================================================

DO $vc$
DECLARE
  inr_per_usd numeric;
  item jsonb;
  version constant text := '2026-VacuumCasting';
  machine_inr constant numeric := 450000;
  oven_usa_usd constant numeric := 1574.99;
  oven_india_inr constant numeric := 25000;
  price_usd numeric;
  direct numeric;
  n integer;
BEGIN
  SELECT rate INTO inr_per_usd FROM exchange_rates
   WHERE from_currency = 'USD' AND to_currency = 'INR' AND is_active ORDER BY effective_date DESC LIMIT 1;
  IF inr_per_usd IS NULL OR inr_per_usd <= 0 THEN RAISE EXCEPTION 'vacuum casting machines: no active USD -> INR rate in exchange_rates'; END IF;

  -- --------------------------------------------------------------------------
  -- 1. The machines. Each: its description, price, the reference machine's direct overhead per dollar, indirect overhead and labour.
  -- --------------------------------------------------------------------------
  FOR item IN SELECT * FROM jsonb_array_elements(jsonb_build_array(
    jsonb_build_object('location', 'India', 'country', 'IN', 'class', 'vacuum_casting_machine', 'name', 'Vacuum Casting Machine, Automatic',
      'price', round(machine_inr / inr_per_usd, 2), 'refDirect', 4.29, 'refPrice', 50000, 'indirect', 0.89, 'labour', 1.65, 'operators', 1, 'setup', 0.5,
      'life', 10, 'power', 3, 'length', 1200, 'width', 800, 'wage', '3 - Plastic',
      'description', 'Degasses, mixes and pours polyurethane resin under vacuum into a silicone mould. Price: 4,50,000 INR listed (Chemzest Technoproducts, Chennai, IndiaMART, read 2026-12-01) at the USD -> INR rate. Rates built as the reference''s Gusmer-Decker Reactor IP-40 (50,000 USD): its direct overhead per dollar of price (4.29 USD/h), indirect 0.89, operator 1.65 USD/h. Setup 0.5 h a batch is an estimate.',
      'specs', jsonb_build_object('source', 'https://m.indiamart.com/impcat/vacuum-casting-machines.html', 'price_basis', 'listed', 'price_inr', machine_inr,
        'price_read_on', '2026-12-01', 'reference_machine', 'Reaction Injection Molding:Gusmer-Decker Reactor IP-40', 'setup_basis', 'estimate')),
    jsonb_build_object('location', 'USA', 'country', 'US', 'class', 'vacuum_casting_machine', 'name', 'Vacuum Casting Machine, Automatic',
      'price', round(machine_inr / inr_per_usd, 2), 'refDirect', 5.29, 'refPrice', 50000, 'indirect', 13.91, 'labour', 34.48, 'operators', 1, 'setup', 0.5,
      'life', 10, 'power', 3, 'length', 1200, 'width', 800, 'wage', '3 - Plastic',
      'description', 'Degasses, mixes and pours polyurethane resin under vacuum into a silicone mould. Price: an ESTIMATE. No list price is published in the USA (makers quote on request), so the India listing of 4,50,000 INR at the USD -> INR rate is taken; a supplier''s quotation replaces it. Rates built as the reference''s Gusmer-Decker Reactor IP-40 (50,000 USD): its direct overhead per dollar of price (5.29 USD/h), indirect 13.91, operator 34.48 USD/h. Setup 0.5 h a batch is an estimate.',
      'specs', jsonb_build_object('source', 'https://m.indiamart.com/impcat/vacuum-casting-machines.html', 'price_basis', 'estimate', 'price_inr', machine_inr,
        'price_read_on', '2026-12-01', 'reference_machine', 'Reaction Injection Molding:Gusmer-Decker Reactor IP-40', 'setup_basis', 'estimate')),
    jsonb_build_object('location', 'USA', 'country', 'US', 'class', 'vacuum_casting_oven', 'name', 'Curing Oven, Low Temperature, 85 L',
      'price', oven_usa_usd, 'refDirect', 0.72, 'refPrice', 11442, 'indirect', 14.22, 'labour', 30.49, 'operators', 0, 'setup', 0,
      'life', 15, 'power', 1.5, 'length', 670, 'width', 780, 'wage', '2 - Metal',
      'description', 'Cures a poured silicone mould at 70 °C; nobody attends it. Price: 1,574.99 USD listed (Quincy Lab 40GCE-LT, Zoro, read 2026-12-01). Chamber 85 L (3.0 cubic feet) is an ESTIMATE: the size retailers list for the 40 series; the page read states none. Rates built as the reference''s ProCure 350 curing oven (11,442 USD): its direct overhead per dollar of price (0.72 USD/h), indirect 14.22.',
      'specs', jsonb_build_object('source', 'https://zoro.com/quincy-lab-oven-gravity-convection-digital-low-temp-40gce-lt/i/G0701403', 'price_basis', 'listed',
        'price_read_on', '2026-12-01', 'chamber_litres', 85, 'chamber_basis', 'estimate', 'max_temp_c', 99, 'reference_machine', 'Part Curing:ProCure 350')),
    jsonb_build_object('location', 'India', 'country', 'IN', 'class', 'vacuum_casting_oven', 'name', 'Hot Air Oven, 100 L',
      'price', round(oven_india_inr / inr_per_usd, 2), 'refDirect', 0.56, 'refPrice', 11442, 'indirect', 0.91, 'labour', 1.65, 'operators', 0, 'setup', 0,
      'life', 15, 'power', 1.5, 'length', 670, 'width', 780, 'wage', '2 - Metal',
      'description', 'Cures a poured silicone mould at 70 °C; nobody attends it. Price: 25,000 INR listed (hot air oven, 100 L, to 250 °C, 1.5 kW; D M Instruments, Ahmedabad, IndiaMART, read 2026-12-01) at the USD -> INR rate. Rates built as the reference''s ProCure 350 curing oven (11,442 USD): its direct overhead per dollar of price (0.56 USD/h), indirect 0.91.',
      'specs', jsonb_build_object('source', 'https://m.indiamart.com/dminstruments/general-laboratory-equipment.html', 'price_basis', 'listed', 'price_inr', oven_india_inr,
        'price_read_on', '2026-12-01', 'chamber_litres', 100, 'chamber_basis', 'listed', 'max_temp_c', 250, 'reference_machine', 'Part Curing:ProCure 350')),
    jsonb_build_object('location', 'USA', 'country', 'US', 'class', 'vacuum_casting_bench', 'name', 'Vacuum Casting Bench',
      'price', 0, 'refDirect', 0, 'refPrice', 1, 'fixedDirect', 0.15, 'indirect', 14.17, 'labour', 34.48, 'operators', 1, 'setup', 0,
      'life', 20, 'power', 1, 'length', 2000, 'width', 2000, 'wage', '3 - Plastic',
      'description', 'The bench a silicone mould is made at and a casting is taken out, trimmed and checked at. The reference''s own bench (Manual Bench Cell - 2m x 2m Footprint: direct overhead 0.15 USD/h, indirect 14.17) with the reference''s plastics operator (34.48 USD/h).',
      'specs', jsonb_build_object('source', 'reference: Manual Bench Cell - 2m x 2m Footprint', 'price_basis', 'reference', 'reference_machine', 'Manual Bench Cell - 2m x 2m Footprint')),
    jsonb_build_object('location', 'India', 'country', 'IN', 'class', 'vacuum_casting_bench', 'name', 'Vacuum Casting Bench',
      'price', 0, 'refDirect', 0, 'refPrice', 1, 'fixedDirect', 0.12, 'indirect', 0.98, 'labour', 1.65, 'operators', 1, 'setup', 0,
      'life', 20, 'power', 1, 'length', 2000, 'width', 2000, 'wage', '3 - Plastic',
      'description', 'The bench a silicone mould is made at and a casting is taken out, trimmed and checked at. The reference''s own bench (Manual Bench Cell - 2m x 2m Footprint: direct overhead 0.12 USD/h, indirect 0.98) with the reference''s plastics operator (1.65 USD/h).',
      'specs', jsonb_build_object('source', 'reference: Manual Bench Cell - 2m x 2m Footprint', 'price_basis', 'reference', 'reference_machine', 'Manual Bench Cell - 2m x 2m Footprint'))
  )) LOOP
    price_usd := (item->>'price')::numeric;
    direct := round(coalesce((item->>'fixedDirect')::numeric, price_usd * (item->>'refDirect')::numeric / (item->>'refPrice')::numeric), 4);

    INSERT INTO mhr_records (location, machine_name, machine_class, process_group, machine_description, operators, setup_time_hr,
      currency, currency_code, country_code, process_family, source_type, data_version, is_global, availability_status, mhr_source,
      shifts_per_day, hours_per_shift, working_days_per_year, capacity_utilization_rate, wage_grade, manufacturer_country,
      machine_price_usd, machine_length_mm, machine_width_mm, machine_life_yr, machine_power_kw, machine_uptime_pct,
      annual_maintenance_factor_pct, footprint_allowance_factor, installation_factor_pct, supplies_cost_per_year, salvage_value_factor_pct)
    SELECT item->>'location', item->>'name', item->>'class', 'Plastic Molding', item->>'description', (item->>'operators')::numeric, (item->>'setup')::numeric,
      'USD', 'USD', item->>'country', 'plastic_molded', 'BENCHMARK', 'FY2025-26', false, 'available', 'legacy_import',
      3, 8, 260, 95, item->>'wage', CASE WHEN item->>'country' = 'IN' THEN 'India' ELSE 'USA' END,
      price_usd, (item->>'length')::numeric, (item->>'width')::numeric, (item->>'life')::numeric, (item->>'power')::numeric, 80, 5, 3, 20, 0, 0
    WHERE NOT EXISTS (SELECT 1 FROM mhr_records WHERE location = item->>'location' AND machine_class = item->>'class' AND machine_name = item->>'name');

    UPDATE mhr_records SET
      machine_description = item->>'description', machine_price_usd = price_usd, specs = item->'specs',
      operators = (item->>'operators')::numeric, setup_time_hr = (item->>'setup')::numeric,
      direct_overhead_rate = direct, indirect_overhead_rate = (item->>'indirect')::numeric,
      total_machine_hour_rate = direct + (item->>'indirect')::numeric, mhr_usd_per_hour = direct + (item->>'indirect')::numeric,
      usd_labor_rate_per_hr = (item->>'labour')::numeric, usd_lhr_total = (item->>'labour')::numeric,
      benchmark_direct_overhead_rate_usd_hr = direct, benchmark_indirect_overhead_rate_usd_hr = (item->>'indirect')::numeric,
      benchmark_labor_rate_usd_hr = (item->>'labour')::numeric, benchmark_source_key = item->'specs'->>'reference_machine',
      direct_overhead_source = 'benchmark', indirect_overhead_source = 'benchmark', labor_rate_source = 'benchmark', updated_at = now()
    WHERE location = item->>'location' AND machine_class = item->>'class' AND machine_name = item->>'name';
  END LOOP;

  -- --------------------------------------------------------------------------
  -- 2. The time standards and allowances: estimates, each with how it was reached and what its result is checked against.
  -- --------------------------------------------------------------------------
  FOR item IN SELECT * FROM jsonb_array_elements($json$[
    {"key": "vcMouldMarginMm", "value": "25", "unit": "mm",
     "notes": "Estimate. Silicone left around the master on every side of the mould, and between two cavities.",
     "how": "Shop practice of 20 to 30 mm for a part of this size; the middle. No page states one.",
     "check": "With it a mould for a 126 x 95 x 31 mm part takes about 2.3 kg of silicone and costs within the published mould price of 200 to 1,000 USD."},
    {"key": "vcMouldFrameMin", "value": "45", "unit": "min",
     "notes": "Estimate. Building the mould frame, fixing the master in it, and placing the gate and the vents, a mould.",
     "how": "The steps of a silicone mould as the published guides list them, timed by judgement. No page states minutes.",
     "check": "The mould's labour and silicone together are checked against the published mould price of 200 to 1,000 USD."},
    {"key": "vcMouldPourMin", "value": "20", "unit": "min",
     "notes": "Estimate. Weighing, mixing and degassing the silicone and pouring it around the master, a mould.",
     "how": "Timed by judgement: a silicone with a 45 minute pot life is weighed, mixed, degassed and poured well inside it.",
     "check": "The mould's labour and silicone together are checked against the published mould price of 200 to 1,000 USD."},
    {"key": "vcMouldOpenMin", "value": "30", "unit": "min",
     "notes": "Estimate. Cutting the cured mould open along its parting line, taking the master out and cleaning the cavity, a mould.",
     "how": "Timed by judgement. No page states minutes.",
     "check": "The mould's labour and silicone together are checked against the published mould price of 200 to 1,000 USD."},
    {"key": "vcMouldPrepMin", "value": "8", "unit": "min",
     "notes": "Estimate. Preparing the mould for a casting: release agent, closing and taping it, placing it in the machine. Done while the resin degasses.",
     "how": "Timed by judgement. No page states minutes.",
     "check": "The labour of a casting (the casting, taking it out and trimming it) is checked against the published 8 to 22 USD a part."},
    {"key": "vcPourMin", "value": "3", "unit": "min",
     "notes": "Estimate. Pouring the mixed resin under vacuum, letting air back in and moving the mould to the oven, a casting.",
     "how": "Inside the shortest pot life of the resins on record (6 minutes) after the 2 minutes of mixing.",
     "check": "The labour of a casting is checked against the published 8 to 22 USD a part."},
    {"key": "vcDemouldMin", "value": "5", "unit": "min",
     "notes": "Estimate. Opening the cured mould, taking the castings out and cleaning the mould for the next one, a mould.",
     "how": "Timed by judgement. No page states minutes.",
     "check": "The labour of a casting is checked against the published 8 to 22 USD a part."},
    {"key": "vcTrimMin", "value": "8", "unit": "min",
     "notes": "Estimate. Cutting the gate and the vents off a casting, removing flash and checking it by eye, a casting.",
     "how": "Timed by judgement. No page states minutes.",
     "check": "The labour of a casting is checked against the published 8 to 22 USD a part."},
    {"key": "vcGateCupPct", "value": "30", "unit": "%",
     "notes": "Estimate. Resin that cures in the gate, the vents and the pouring cup, as a share of the castings' own resin.",
     "how": "A 39 g casting with its gate and cup takes about 50 g. No page states a share.",
     "check": "The resin a casting takes is checked against the published resin price range and cost a part."},
    {"key": "vcMixLossPct", "value": "12", "unit": "%",
     "notes": "Estimate. Resin left in the two cups and on the mixer after a pour, as a share of the resin poured.",
     "how": "Judgement for a shot of 50 to 500 g. No page states a share.",
     "check": "The resin a casting takes is checked against the published resin price range and cost a part."},
    {"key": "vcOvenFillFraction", "value": "0.5", "unit": "",
     "notes": "Estimate. The share of an oven's chamber that moulds can take; the rest is shelves and the air that carries the heat.",
     "how": "Judgement. No page states one.",
     "check": "It only sets how many of a job's moulds cure together, never more than the job has."},
    {"key": "vcMasterFinishMinPerDm2", "value": "15", "unit": "min/dm²",
     "notes": "Estimate. Hand work on a printed master pattern before a mould is made around it: cleaned, sanded through the grits and primed, by its surface.",
     "how": "About 75 minutes for a 5 dm² housing. No page states a rate.",
     "check": "The master pattern's cost is checked against the published 80 to 650 USD."}
  ]$json$::jsonb) LOOP
    INSERT INTO machining_reference_data (category, source_region, source_version, key, value, unit_type, notes, raw)
    VALUES ('variable', 'USA', version, item->>'key', item->>'value', nullif(item->>'unit', ''), item->>'notes',
      jsonb_build_object('variableName', item->>'key', 'stringValue', item->>'value', 'unitTypeName', item->>'unit', 'notes', item->>'notes',
        'basis', 'estimate', 'howReached', item->>'how', 'checkedAgainst', item->>'check', 'enteredOn', '2026-12-01'))
    ON CONFLICT (category, source_region, source_version, key)
    DO UPDATE SET value = EXCLUDED.value, unit_type = EXCLUDED.unit_type, notes = EXCLUDED.notes, raw = EXCLUDED.raw, imported_at = now();
  END LOOP;

  -- --------------------------------------------------------------------------
  -- 3. The process catalogue. A database without the reference catalogue (a schema-only installation) has nothing to place these
  --    in: its catalogue arrives whole in the reference-data package.
  -- --------------------------------------------------------------------------
  IF EXISTS (SELECT 1 FROM process_calculator_mappings) THEN
    INSERT INTO process_taxonomy (process_group, process_name, machine_class, roadmap_status, is_active, display_order)
    VALUES
      ('Plastic Molding', 'Vacuum Casting',   'vacuum_casting_machine', 'production', true, 13),
      ('Plastic Molding', 'Oven Cure',        'vacuum_casting_oven',    'production', true, 14),
      ('Plastic Molding', 'Demould and Trim', 'vacuum_casting_bench',   'production', true, 15),
      ('Plastic Molding', 'Insert Placing',   'vacuum_casting_bench',   'production', true, 16)
    ON CONFLICT (process_group, process_name) DO NOTHING;

    INSERT INTO process_calculator_mappings (process_group, process_route, operation, machine_class, applicable_families, is_active, display_order, canonical_process_id)
    SELECT 'Plastic Molding', 'Vacuum Casting', v.operation, v.machine_class, ARRAY['plastic_molded'], false, v.display_order, pt.id
    FROM (VALUES
      ('Vacuum Casting',   'vacuum_casting_machine', 13),
      ('Oven Cure',        'vacuum_casting_oven',    14),
      ('Demould and Trim', 'vacuum_casting_bench',   15),
      ('Insert Placing',   'vacuum_casting_bench',   16)
    ) AS v(operation, machine_class, display_order)
    JOIN process_taxonomy pt ON pt.process_group = 'Plastic Molding' AND pt.process_name = v.operation
    ON CONFLICT (process_group, process_route, operation) DO NOTHING;

    SELECT count(*) INTO n FROM process_calculator_mappings
     WHERE process_group = 'Plastic Molding' AND process_route = 'Vacuum Casting' AND machine_class LIKE 'vacuum_casting_%';
    IF n <> 4 THEN RAISE EXCEPTION 'vacuum casting catalogue: expected 4 operations under Plastic Molding -> Vacuum Casting, found %', n; END IF;
  ELSE
    RAISE NOTICE 'Migration 1181: no process catalogue in this database (schema-only installation); the catalogue rows are not added';
  END IF;

  -- --------------------------------------------------------------------------
  -- Post-checks.
  -- --------------------------------------------------------------------------
  SELECT count(*) INTO n FROM mhr_records
   WHERE machine_class IN ('vacuum_casting_machine', 'vacuum_casting_oven', 'vacuum_casting_bench') AND location IN ('USA', 'India')
     AND process_group = 'Plastic Molding' AND mhr_usd_per_hour > 0 AND usd_labor_rate_per_hr > 0 AND specs ? 'price_basis';
  IF n <> 6 THEN RAISE EXCEPTION 'vacuum casting machines: expected the machine, the oven and the bench in the USA and India, each with its rates, found %', n; END IF;
  SELECT count(*) INTO n FROM machining_reference_data
   WHERE source_version = version AND category = 'variable' AND raw->>'basis' = 'estimate' AND value IS NOT NULL AND raw->>'howReached' <> '';
  IF n <> 12 THEN RAISE EXCEPTION 'vacuum casting standards: expected 12 estimates, each saying how it was reached, found %', n; END IF;
END $vc$;

NOTIFY pgrst, 'reload schema';

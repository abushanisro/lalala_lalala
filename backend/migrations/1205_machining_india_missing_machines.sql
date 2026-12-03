-- ============================================================================
-- Migration 1205: the machining machines India lacked (4 axis mills, jig borers, stock prep mills, gear shavers and grinders,
-- the two inspection stations)
-- ============================================================================
-- HR Rates holds 327 Machining machines for the USA and 277 for India. The 44 machines added here were mostly whole machine classes:
--   4_axis_mill 21, stock_prep_mill 9, jig_bore 4, shaver 2, machining_inspection 1, special_inspection 1,
--   and single machines of threaded_wheel_gear_grinder (4), profile_gear_grinder (1) and stock_prep_lathe (1).
-- So in India no route could be made on a 4 axis mill (a part whose sides call for one went straight to a 5 axis mill, and a route
-- of a 3 axis mill with a 4 axis mill could not exist), a hole that calls for jig boring had no machine to be priced on, and a
-- gear had no shaver.
--
-- Every row added is the USA row of the same machine class and exact name with India's own rates, as migrations 1044, 1191 and
-- their kind made them: location, country code, the two overhead rates, the machine hour rate they add up to, and the labour rate.
-- Every other column (crew, setup time, spindle, travel, size limits, specs) is the USA row's: the machine is the same.
-- Labour is the India rate of the row's wage grade, the value India's machines of that grade carry (the most common one; the lower on a tie)
-- (2 - Metal 1.65, 3 - Metal 1.73, 4 - Metal 2.30, 5 - Metal 2.75 USD/h).
--
-- 1. Machines India's own reference lists (memory/Machining/machine/India/machining_final.csv): 14 machines, never staged because
--    the loader did not map their process ("Jig Boring", "Gear Shaving", and two lists whose process name the export does not
--    show). Their rates are the reference's own, to the cent:
--      jig_bore                      4   Jig Boring
--      shaver                        2   Gear Shaving
--      threaded_wheel_gear_grinder   4   Gear Grinding (the same four machines India has as profile grinders or not at all)
--      profile_gear_grinder          1   Gear Grinding
--      machining_inspection          1   "Default", the list with labour 2.30 (wage grade 4 - Metal, as the USA station's)
--      special_inspection            1   "Default", the list with labour 2.75 (wage grade 5 - Metal, as the USA station's)
--      stock_prep_lathe              1   the lathe list with labour 1.73; the USA row spells it "3000 -1250", the reference "3000 - 1250"
--
-- 2. Stock prep mills (9): the reference has no stock prep list for India. Each is the same machine as one of India's 3 axis mills
--    (the same name, the same price, the same USA rates), so it takes that India row's two overhead rates.
--
-- 3. 4 axis mills (21): the India reference lists none (its mills are 3 axis and 5 axis). Their rates are DERIVED, and each row says
--    so in specs.rate_basis. The reference gives both a USA and an India rate for 46 mills (22 three axis, 24 five axis). Across
--    those 46 its India figures follow from the machine's own data:
--      India direct overhead   = 0.26001 x USA direct overhead + 0.03291 x machine price (thousand USD) + 0.08313 x machine power (kW) + 0.01134
--                                R2 0.99997, largest error on any of the 46: 0.75 USD/h
--      India indirect overhead = 0.34043 x USA indirect overhead - 3.83898
--                                R2 0.99983, largest error 0.39 USD/h
--    (least squares on the 46 pairs as they stood in mhr_records on 2026-12-03). The same relation gives each 4 axis mill its India
--    rates from its own USA row. For the ten that are a 3 axis mill "w Rotary Table", scaling the India 3 axis row by the USA
--    4 axis to 3 axis ratio is a second way to the figure: the two agree within 1.3 USD/h on every one, and within 0.7 on eight
--    of the ten (17.49 against 18.18 for the first of them).
--    Published India job-work rates are of the same order (directory listings, marketplace quality: 4 axis milling 900 to 2,500
--    INR/h, an HMC at 1,000 INR/h; trade4asia.com, indiamart.com, December 2026): the small virtual 4 axis mill comes to 12.29 USD/h
--    of overhead plus 2.75 of labour. Replace a derived row with the shop's own machine and rate in HR Rates where it has one.
--
-- Not added: xrf_analyzer has its India work centre under the workbook's own name (migration 1145).
-- Idempotent: a machine that already has an India row of its class and name is skipped. Listed in REFERENCE_DATA.json's exceptions.
-- Verify: SELECT machine_class, count(*) FROM mhr_records WHERE location = 'India' AND process_group = 'Machining'
--           AND machine_class IN ('4_axis_mill','stock_prep_mill','jig_bore','shaver','machining_inspection','special_inspection')
--         GROUP BY 1 ORDER BY 1;   -- 21, 4, 1, 2, 1, 9
-- ============================================================================

DO $india_machining$
DECLARE
  cols text; sel text; r record; usa_id uuid; n_reference integer := 0; n_stock_prep integer := 0; n_four_axis integer := 0;
  missing text[] := '{}';
  derived constant text := 'Derived (migration 1205): the India reference lists no 4 axis mill. Rates follow from this machine''s USA row by the relation of the 46 mills the reference prices in both countries.';
BEGIN
  -- An India twin of a USA row: $1 the USA row, $2 direct overhead, $3 indirect overhead, $4 labour, $5 keys added to specs.
  SELECT
    string_agg(quote_ident(c.column_name), ', ' ORDER BY c.ordinal_position),
    string_agg(
      CASE c.column_name
        WHEN 'location'                                THEN '''India'''
        WHEN 'country_code'                            THEN '''IN'''
        WHEN 'direct_overhead_rate'                    THEN '$2'
        WHEN 'indirect_overhead_rate'                  THEN '$3'
        WHEN 'benchmark_direct_overhead_rate_usd_hr'   THEN '$2'
        WHEN 'benchmark_indirect_overhead_rate_usd_hr' THEN '$3'
        WHEN 'total_machine_hour_rate'                 THEN 'ROUND(($2 + $3)::numeric, 2)'
        WHEN 'mhr_usd_per_hour'                        THEN 'ROUND(($2 + $3)::numeric, 2)'
        WHEN 'manual_mhr_value'                        THEN 'ROUND(($2 + $3)::numeric, 2)'
        WHEN 'fully_burdened_local_per_hr'             THEN 'ROUND(($2 + $3)::numeric, 2)'
        WHEN 'usd_labor_rate_per_hr'                   THEN '$4'
        WHEN 'usd_lhr_total'                           THEN '$4'
        WHEN 'benchmark_labor_rate_usd_hr'             THEN '$4'
        WHEN 'benchmark_source_key'                    THEN 'usa_row.benchmark_source_key || '':India'''
        WHEN 'specs'                                   THEN 'COALESCE(usa_row.specs, ''{}''::jsonb) || $5'
        WHEN 'id'                                      THEN 'gen_random_uuid()'
        WHEN 'created_at'                              THEN 'now()'
        WHEN 'updated_at'                              THEN 'now()'
        ELSE 'usa_row.' || quote_ident(c.column_name)
      END, ', ' ORDER BY c.ordinal_position
    )
  INTO cols, sel
  FROM information_schema.columns c
  WHERE c.table_schema = 'public' AND c.table_name = 'mhr_records' AND c.is_generated = 'NEVER';

  -- 1. The machines India's own reference lists: (machine class, the USA row's name, labour, direct overhead, indirect overhead).
  FOR r IN SELECT * FROM (VALUES
    ('jig_bore',                    'SIP Hydroptic 6A',                  1.65,  7.44, 1.09),
    ('jig_bore',                    'Virtual CNC Jig Bore',              1.65, 19.51, 1.09),
    ('jig_bore',                    'Virtual Manual Jig Bore',           1.65,  7.44, 1.09),
    ('jig_bore',                    'YASDA YBM1218V Jig Bore',           1.65, 19.51, 1.09),
    ('shaver',                      'Gleason Genesis 130 SV',            1.73, 34.07, 1.43),
    ('shaver',                      'Gleason ZS300 Gear Shaver',         1.73, 37.41, 1.57),
    ('threaded_wheel_gear_grinder', 'Gleason P 2400 G',                  1.73, 87.55, 7.16),
    ('threaded_wheel_gear_grinder', 'Gleason P 800 G',                   1.73, 78.15, 5.82),
    ('threaded_wheel_gear_grinder', 'Gleason P 90 G',                    1.73, 67.52, 2.09),
    ('threaded_wheel_gear_grinder', 'Gleason Titan 1200G',               1.73, 97.20, 3.83),
    ('profile_gear_grinder',        'Gleason Titan 1200G',               1.73, 97.20, 3.83),
    ('machining_inspection',        'Default',                           2.30,  0.24, 0.88),
    ('special_inspection',          'Default',                           2.75,  0.86, 0.88),
    ('stock_prep_lathe',            'Binns & Berry Data 3000 -1250',     1.73, 26.26, 1.15)
  ) AS v(machine_class, usa_name, labor, direct, indirect)
  LOOP
    SELECT id INTO usa_id FROM mhr_records
    WHERE process_group = 'Machining' AND location = 'USA' AND machine_class = r.machine_class AND machine_name = r.usa_name
    ORDER BY created_at, id LIMIT 1;
    IF usa_id IS NULL THEN
      missing := array_append(missing, r.machine_class || ':' || r.usa_name);
      CONTINUE;
    END IF;
    IF EXISTS (SELECT 1 FROM mhr_records m WHERE m.location = 'India' AND m.machine_class = r.machine_class AND m.machine_name = r.usa_name) THEN
      CONTINUE;
    END IF;
    EXECUTE format('INSERT INTO mhr_records (%s) SELECT %s FROM mhr_records usa_row WHERE usa_row.id = $1', cols, sel)
      USING usa_id, r.direct::numeric, r.indirect::numeric, r.labor::numeric, '{}'::jsonb;
    n_reference := n_reference + 1;
  END LOOP;

  -- 2. Stock prep mills: the same machine as one of India's 3 axis mills, at that row's India overhead rates.
  FOR r IN
    SELECT DISTINCT ON (u.machine_name) u.id AS usa_id, u.machine_name, i.direct_overhead_rate AS direct, i.indirect_overhead_rate AS indirect,
           (SELECT g.usd_labor_rate_per_hr FROM mhr_records g
             WHERE g.location = 'India' AND g.process_group = 'Machining' AND g.wage_grade = u.wage_grade AND g.usd_labor_rate_per_hr IS NOT NULL
             GROUP BY g.usd_labor_rate_per_hr ORDER BY count(*) DESC, g.usd_labor_rate_per_hr LIMIT 1) AS labor
      FROM mhr_records u
      JOIN mhr_records i ON i.location = 'India' AND i.process_group = 'Machining' AND i.machine_class = '3_axis_mill' AND i.machine_name = u.machine_name
     WHERE u.location = 'USA' AND u.process_group = 'Machining' AND u.machine_class = 'stock_prep_mill'
       AND NOT EXISTS (SELECT 1 FROM mhr_records m WHERE m.location = 'India' AND m.machine_class = 'stock_prep_mill' AND m.machine_name = u.machine_name)
     ORDER BY u.machine_name, u.created_at, u.id
  LOOP
    CONTINUE WHEN r.direct IS NULL OR r.indirect IS NULL OR r.labor IS NULL;
    EXECUTE format('INSERT INTO mhr_records (%s) SELECT %s FROM mhr_records usa_row WHERE usa_row.id = $1', cols, sel)
      USING r.usa_id, r.direct::numeric, r.indirect::numeric, r.labor::numeric, '{}'::jsonb;
    n_stock_prep := n_stock_prep + 1;
  END LOOP;

  -- 3. 4 axis mills: derived from each machine's own USA row by the relation of the 46 mills the reference prices in both countries.
  FOR r IN
    SELECT DISTINCT ON (u.machine_name) u.id AS usa_id, u.machine_name,
           ROUND((0.26001 * u.direct_overhead_rate + 0.03291 * u.machine_price_usd / 1000 + 0.08313 * u.machine_power_kw + 0.01134)::numeric, 2) AS direct,
           ROUND((0.34043 * u.indirect_overhead_rate - 3.83898)::numeric, 2) AS indirect,
           (SELECT g.usd_labor_rate_per_hr FROM mhr_records g
             WHERE g.location = 'India' AND g.process_group = 'Machining' AND g.wage_grade = u.wage_grade AND g.usd_labor_rate_per_hr IS NOT NULL
             GROUP BY g.usd_labor_rate_per_hr ORDER BY count(*) DESC, g.usd_labor_rate_per_hr LIMIT 1) AS labor
      FROM mhr_records u
     WHERE u.location = 'USA' AND u.process_group = 'Machining' AND u.machine_class = '4_axis_mill'
       AND u.direct_overhead_rate > 0 AND u.indirect_overhead_rate > 0 AND u.machine_price_usd > 0 AND u.machine_power_kw IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM mhr_records m WHERE m.location = 'India' AND m.machine_class = '4_axis_mill' AND m.machine_name = u.machine_name)
     ORDER BY u.machine_name, u.created_at, u.id
  LOOP
    -- A rate the relation cannot give (no labour for the grade, or an overhead at or under zero) is not written: never a made-up row.
    CONTINUE WHEN r.labor IS NULL OR r.direct <= 0 OR r.indirect <= 0;
    EXECUTE format('INSERT INTO mhr_records (%s) SELECT %s FROM mhr_records usa_row WHERE usa_row.id = $1', cols, sel)
      USING r.usa_id, r.direct, r.indirect, r.labor::numeric, jsonb_build_object('rate_basis', derived);
    n_four_axis := n_four_axis + 1;
  END LOOP;

  RAISE NOTICE 'Machining India rows inserted: % from the India reference, % stock prep mills, % derived 4 axis mills', n_reference, n_stock_prep, n_four_axis;
  IF array_length(missing, 1) > 0 THEN
    RAISE WARNING 'Machining India rows with no USA row (not inserted): %', missing;
  END IF;
END $india_machining$;

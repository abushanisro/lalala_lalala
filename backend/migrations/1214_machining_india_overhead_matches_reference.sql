-- ============================================================================
-- Migration 1214: India machining machines whose overhead rates differ from India's own reference
-- ============================================================================
-- Audit 2026-12-04 of the 284 India Machining machines in mhr_records against memory/Countries data/India_XML_Data_.csv
-- (Commodity Machining, matched by machine name and machine type): 12 rows differ from the export's direct + indirect overhead
-- by more than 0.05 USD/h (the others differ only by the cents the loader rounds). The export prices these machines for India;
-- the rows carried the USA row's rate (stock prep lathes, which 1205 copied) or an older figure. Each is set to the export's own two rates
-- and the machine hour rate they add up to. Labour, price and every other column are unchanged.
-- Note on 1205: it states the India reference lists no 4 axis mill; the export does list them (Machine Type "4 Axis Mill"), and the
-- derived rows agree with it to the cent except Giddings & Lewis H70F w Rotary Table, corrected here.
-- Not changed: machine prices. The export lists the same USD price for India as for the USA on every machine; no India price exists in
-- the reference to write. Idempotent. Listed in REFERENCE_DATA.json's exceptions.
-- Verify: SELECT count(*) FROM mhr_records WHERE location = 'India' AND process_group = 'Machining' AND machine_name = 'Toyoda G Cylindrical Grinder'
--           AND mhr_usd_per_hour = 11.15;
-- ============================================================================

UPDATE mhr_records m
   SET direct_overhead_rate                    = v.direct,
       indirect_overhead_rate                  = v.indirect,
       benchmark_direct_overhead_rate_usd_hr   = v.direct,
       benchmark_indirect_overhead_rate_usd_hr = v.indirect,
       total_machine_hour_rate                 = ROUND((v.direct + v.indirect)::numeric, 2),
       mhr_usd_per_hour                        = ROUND((v.direct + v.indirect)::numeric, 2),
       manual_mhr_value                        = CASE WHEN m.manual_mhr_value IS NULL THEN NULL ELSE ROUND((v.direct + v.indirect)::numeric, 2) END,
       fully_burdened_local_per_hr             = CASE WHEN m.fully_burdened_local_per_hr IS NULL THEN NULL ELSE ROUND((v.direct + v.indirect)::numeric, 2) END,
       updated_at                              = now()
  FROM (VALUES
    ('Miyano BND-20S5', 'stock_prep_lathe', 4.58095, 1.70188),
    ('Miyano BND-34T5', 'stock_prep_lathe', 6.46321, 1.2074),
    ('Reishauer RZ 1000', 'threaded_wheel_gear_grinder', 92.49634, 1.77814),
    ('Mazak Vortex 815/80', '5_axis_mill', 53.51935, 4.10182),
    ('Virtual 3 Axis Mill - Large', '3_axis_mill', 23.86325, 3.42515),
    ('Miyano BND-34T5', '3_axis_lathe', 6.46321, 1.2074),
    ('Danobat VTC-1600', '2_axis_lathe', 78.79601, 2.63322),
    ('Binns & Berry Data 2000 - 1250', 'stock_prep_lathe', 23.83437, 1.70188),
    ('Virtual CNC Multi-Spindle, 8 Spindles, Large', 'simultaneous_turning', 100.23837, 2.93619),
    ('Binns & Berry Data 3000 -1250', 'stock_prep_lathe', 26.26066, 1.70188),
    ('Giddings & Lewis H70F w Rotary Table', '4_axis_mill', 18.06616, 2.48711),
    ('Toyoda G Cylindrical Grinder', 'cylindrical_grinder', 9.49278, 1.65269)
  ) AS v(machine_name, machine_class, direct, indirect)
 WHERE m.location = 'India' AND m.process_group = 'Machining'
   AND m.machine_name = v.machine_name AND m.machine_class = v.machine_class
   AND m.mhr_usd_per_hour IS DISTINCT FROM ROUND((v.direct + v.indirect)::numeric, 2);

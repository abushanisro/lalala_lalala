-- 1278: shared Sheet Metal fiber lasers get the aluminium and copper limit of their power; nothing else is touched; run twice, nothing changes.
-- migrations: 1278_fiber_laser_aluminium_copper_limits
DO $$
BEGIN
  ASSERT (SELECT array_agg(max_thickness_al_mm ORDER BY power_kw) FROM mhr_records
           WHERE machine_class = 'fiber_laser' AND organization_id IS NULL AND power_kw <= 10 AND machine_name NOT LIKE '%set')
         = ARRAY[8, 12, 14, 20, 25, 30]::numeric[], 'aluminium by power, every location';
  ASSERT (SELECT array_agg(max_thickness_cu_mm ORDER BY power_kw) FROM mhr_records
           WHERE machine_class = 'fiber_laser' AND organization_id IS NULL AND power_kw <= 10 AND machine_name NOT LIKE '%set')
         = ARRAY[6, 6, 8, 10, 12.7, 12]::numeric[], 'copper by power';
  ASSERT (SELECT max_thickness_al_mm = 18 AND max_thickness_cu_mm = 8 FROM mhr_records WHERE machine_name = 'fiber 6 set'), 'a value already set is kept';
  ASSERT (SELECT max_thickness_al_mm IS NULL AND max_thickness_cu_mm IS NULL FROM mhr_records WHERE machine_name = 'fiber 6 own'), 'an organization''s own machine is not touched';
  ASSERT (SELECT max_thickness_al_mm IS NULL FROM mhr_records WHERE machine_name = 'fiber 12'), 'a power without a listed limit is left';
  ASSERT (SELECT max_thickness_cu_mm IS NULL FROM mhr_records WHERE machine_name = 'co2 4'), 'a CO2 laser is left';
  ASSERT (SELECT count(*) FROM mhr_records WHERE max_thickness_ms_mm IS NOT NULL OR max_thickness_mm IS NOT NULL) = 0, 'no other limit is written';
END $$;
UPDATE mhr_records SET max_thickness_cu_mm = NULL WHERE machine_name = 'fiber 3';
\i /migrations/1278_fiber_laser_aluminium_copper_limits.sql
DO $$
BEGIN
  ASSERT (SELECT max_thickness_cu_mm = 6 AND max_thickness_al_mm = 12 FROM mhr_records WHERE machine_name = 'fiber 3'), 'run again: the emptied copper limit is filled, aluminium kept';
END $$;

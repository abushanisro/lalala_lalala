-- ============================================================================
-- Migration 1278: every fiber laser has an aluminium and a copper thickness limit
-- ============================================================================
-- No fiber laser in any location had max_thickness_al_mm or max_thickness_cu_mm, nor a general max_thickness_mm, so the route
-- capability check found no limit for aluminium, copper, brass or bronze and called a 2 kW laser capable of any thickness.
-- Copper had no limit anywhere: the laser cut table has no copper rows, so the selector's power gate skips it too.
--
-- Limits by laser power, written onto the shared Sheet Metal fiber_laser rows of that power where the column is empty:
--   aluminium (max_thickness_al_mm): the thickest aluminium the reference laser cut table cuts at that power,
--     memory/Sheetmetal/Lookup_Table_5_Laser_Cutting_Data.md (the selector's power gate reads the same table):
--     2 kW 8, 3 kW 12, 4 kW 14, 6 kW 20, 8 kW 25, 10 kW 30 mm.
--   copper (max_thickness_cu_mm, which the check also uses for brass and bronze): the reference data has no copper figure, so the
--     makers' published maximums, the lowest of TRUMPF, Amada and Bystronic at each power where any of them publishes one:
--       3 kW  6 mm   TRUMPF TruLaser 1000 Basic (TruFiber 3001), Amada ENSIS-AJ, Bystronic ByCut datasheet 30.9.2025 p. 5: all 6
--       4 kW  8 mm   TRUMPF 2D laser brochure Nov 2025 p. 31, Amada VENTIS-AJ, Bystronic ByCut: all 8
--       6 kW 10 mm   TRUMPF TruLaser 1030 fiber (TruFiber 6001) 10; Amada ENSIS-AJ 12; Bystronic ByCut 12
--       8 kW 12.7 mm TRUMPF 2D laser brochure Nov 2025 p. 31 (TruFiber 9001 at 8 kW); Amada and Bystronic publish no 8 kW figure
--      10 kW 12 mm   Bystronic ByCut datasheet 30.9.2025 p. 5; TRUMPF and Amada publish no 10 kW figure
--       2 kW  6 mm   no maker publishes a 2 kW fiber copper figure: the 3 kW maximum, as an upper bound (a 2 kW laser cuts no
--                    thicker than a 3 kW one), so the check is never looser than the next power's published limit
--     https://www.trumpf.com/en_INT/products/machines-systems/2d-laser-cutting-machines/trulaser-series-1000-basic-edition/
--     https://www.trumpf.com/en_SG/products/machines-systems/2d-laser-cutting-machines/trulaser-1030-fiber-1040-fiber-1060-fiber
--     https://www.trumpf.com/filestorage/TRUMPF_Master/Products/Machines_and_Systems/02_Brochures/TRUMPF-2D-laser-cutting-machines-brochure-EN.pdf
--     https://www.amada.eu/uk-en/products/sheet-metal-machines-and-automation/laser-cutting-machines/ensis-aje/
--     https://www.amada.eu/uk-en/products/sheet-metal-machines-and-automation/laser-cutting-machines/ventis-aje/
--     https://www.bystronic.com/sites/default/files/2025-10/custom%20(4)%20(1).pdf
--   Brass is checked against the copper limit, which is the lower of the two (the reference table's brass rows run thicker).
--
-- Left as they are: an organization's own machines, a value already set, fiber lasers of another power, and CO2 lasers (neither
-- the reference table nor these makers give their aluminium or copper limits). The mild steel column stays empty, so the rule
-- ck_mhr_aluminium_not_below_steel is not engaged.
--
-- Idempotent: only empty columns are written. Undo: set the two columns back to NULL on the rows this migration filled
-- (Sheet Metal fiber_laser rows of 2, 3, 4, 6, 8 and 10 kW whose values equal the ones above).
-- ============================================================================

DO $limits$
DECLARE
  n integer;
BEGIN
  WITH limits(power_kw, al_mm, cu_mm) AS (
    VALUES (2::numeric, 8::numeric, 6::numeric), (3, 12, 6), (4, 14, 8), (6, 20, 10), (8, 25, 12.7), (10, 30, 12)
  )
  UPDATE mhr_records m
     SET max_thickness_al_mm = coalesce(m.max_thickness_al_mm, l.al_mm),
         max_thickness_cu_mm = coalesce(m.max_thickness_cu_mm, l.cu_mm)
    FROM limits l
   WHERE m.organization_id IS NULL
     AND m.process_group = 'Sheet Metal'
     AND m.machine_class = 'fiber_laser'
     AND m.power_kw = l.power_kw
     AND (m.max_thickness_al_mm IS NULL OR m.max_thickness_cu_mm IS NULL);

  SELECT count(*) INTO n FROM mhr_records
   WHERE organization_id IS NULL AND process_group = 'Sheet Metal' AND machine_class = 'fiber_laser'
     AND power_kw IN (2, 3, 4, 6, 8, 10)
     AND (max_thickness_al_mm IS NULL OR max_thickness_cu_mm IS NULL);
  IF n <> 0 THEN RAISE EXCEPTION 'Migration 1278 failed: % shared fiber lasers of a listed power still lack an aluminium or copper limit', n; END IF;
END
$limits$;

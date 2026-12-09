-- ============================================================================
-- Migration 1241: India's PCB fabrication and assembly machines rated per region
-- ============================================================================
-- Migrations 1225 to 1240 rate India's machines per region from Indian inputs, group by group. PCB (122 machines: bare-board
-- fabrication and board assembly) was the last group still on the reference's hour rates.
--
-- What this migration does:
--   1. Seeds the PCB classes (researched 2026-12-09; each row says how its figure was found). The reference lists production
--      machines of the makes a volume fabricator runs (gantry plating lines, 25 m etching lines, direct imaging, bare-board AOI,
--      flying probe testers, laser via drills): India has no maker of that class and no price is published, so those classes
--      are the reference price landed in India. Machines sold in India with prices are on those prices: CNC drilling and routing
--      machines (Chinese and Taiwanese makes), ovens, board testers, punching presses, and the assembly line (stencil printer,
--      paste inspection, placement, reflow, AOI, wave and selective soldering, depanelling). The Indian-made machines of a small
--      board shop (200-600 mm etchers, developers, laminators at Rs 1-18 lakh) are a different class and are not used. The PCB
--      engine charges a board no energy of its own, so electricity is in the hour rate.
--   2. Adds PCB to the groups India rates and rates its machines in every region.
--
-- Not rated, and why: the two stations with no machine (material_stock, pcb_bench_operation).
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
VALUES
  -- Bare board: drilling and routing
  ('India', 'drill_circuit_holes', 'local_make', 2450000, 4000000, 11000000, 0.50, 5.0, 8.0, 20.0, 40, NULL, true, NULL, NULL, 'rank', 'listed', 'CNC PCB drilling machines sold in India (Chinese and Taiwanese makes): 2 spindles Rs 24.5-43 lakh, 6 spindles Rs 75-110 lakh; a 2-spindle machine is rated 10 kW. Drill bits in the consumables'),
  ('India', 'drill_registration_holes', 'local_make', 2450000, 3800000, 4300000, 0.50, 5.0, 6.0, 8.0, 20, NULL, true, NULL, NULL, 'rank', 'listed', 'CNC PCB drilling machines of 1-2 spindles sold in India: Rs 24.5-43 lakh'),
  ('India', 'pcb_router', 'local_make', 2500000, 3000000, 8000000, 0.50, 4.0, 6.0, 12.0, 40, NULL, true, NULL, NULL, 'rank', 'derived', 'CNC PCB routing machines sold in India: Chinese 4-spindle Rs 25-37 lakh; the largest is an estimate. Router bits in the consumables'),
  ('India', 'laser_drill_vias', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, 30, NULL, true, NULL, NULL, 'rank', 'derived', 'Laser via drilling machines are imported: no Indian price was found for a production machine of this class; the reference price landed in India. Power is the machines own rating at half load'),
  -- Bare board: wet process lines
  ('India', 'desmear_and_plate_through_holes', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 50, NULL, true, NULL, NULL, 'rank', 'derived', 'Gantry desmear and through-hole plating lines: no Indian maker or price was found for a production line of this size (Indian small-shop machines of 200-600 mm are a different class); the reference price landed in India. Power is the lines own rating at 60%'),
  ('India', 'copper_plate_and_tin_coat', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 50, NULL, true, NULL, NULL, 'rank', 'derived', 'Gantry copper and tin plating lines: no Indian maker or price was found for a production line of this size (Indian small-shop machines of 200-600 mm are a different class); the reference price landed in India. Power is the lines own rating at 60%'),
  ('India', 'electroless_nickel_immersion_gold', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 50, NULL, true, NULL, NULL, 'rank', 'derived', 'Nickel-gold finishing lines: no Indian maker or price was found for a production line of this size (Indian small-shop machines of 200-600 mm are a different class); the reference price landed in India. Power is the lines own rating at 60%'),
  ('India', 'organic_solderability_preservative', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 30, NULL, true, NULL, NULL, 'rank', 'derived', 'Preservative finishing lines: no Indian maker or price was found for a production line of this size (Indian small-shop machines of 200-600 mm are a different class); the reference price landed in India. Power is the lines own rating at 60%'),
  ('India', 'pcb_des', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 50, NULL, true, NULL, NULL, 'rank', 'derived', 'Develop-etch-strip lines: no Indian maker or price was found for a production line of this size (Indian small-shop machines of 200-600 mm are a different class); the reference price landed in India. Power is the lines own rating at 60%'),
  ('India', 'pcb_ses', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 50, NULL, true, NULL, NULL, 'rank', 'derived', 'Strip-etch-strip lines: no Indian maker or price was found for a production line of this size (Indian small-shop machines of 200-600 mm are a different class); the reference price landed in India. Power is the lines own rating at 60%'),
  ('India', 'surface_preparation', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 30, NULL, true, NULL, NULL, 'rank', 'derived', 'Brushing and surface preparation lines: no Indian maker or price was found for a production line of this size (Indian small-shop machines of 200-600 mm are a different class); the reference price landed in India. Power is the lines own rating at 60%'),
  ('India', 'develop_solder_mask', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 30, NULL, true, NULL, NULL, 'rank', 'derived', 'Solder mask developing lines: no Indian maker or price was found for a production line of this size (Indian small-shop machines of 200-600 mm are a different class); the reference price landed in India. Power is the lines own rating at 60%'),
  ('India', 'dissolve_unexposed_photo_resist', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 30, NULL, true, NULL, NULL, 'rank', 'derived', 'Photoresist developing lines: no Indian maker or price was found for a production line of this size (Indian small-shop machines of 200-600 mm are a different class); the reference price landed in India. Power is the lines own rating at 60%'),
  ('India', 'hot_air_solder_leveling', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, 60, NULL, true, NULL, NULL, 'rank', 'derived', 'Production hot air levelling machines: no Indian price was found for this size (small Indian machines are Rs 3.7-18 lakh); the reference price landed in India. Solder dross and flux in the consumables (estimate)'),
  -- Bare board: imaging, solder mask and legend
  ('India', 'apply_photo_resist', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, 10, NULL, true, NULL, NULL, 'rank', 'derived', 'Automatic dry film laminators: no Indian price was found for a production machine of this class; the reference price landed in India. Power is the machines own rating at half load'),
  ('India', 'photolithography', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, 20, NULL, true, NULL, NULL, 'rank', 'derived', 'Exposure units for inner and outer layers: no Indian price was found for a production machine of this class; the reference price landed in India. Power is the machines own rating at half load'),
  ('India', 'film_imaging', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, 20, NULL, true, NULL, NULL, 'rank', 'derived', 'Exposure units for film imaging: no Indian price was found for a production machine of this class; the reference price landed in India. Power is the machines own rating at half load'),
  ('India', 'wet_film_solder_mask', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, 10, NULL, true, NULL, NULL, 'rank', 'derived', 'Semi-automatic solder mask and legend screen printers of the references makes are imported: the reference price landed in India (Indian flat-bed printers at Rs 1.35-7 lakh are a smaller class)'),
  ('India', 'plug_vias', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, 10, NULL, true, NULL, NULL, 'rank', 'derived', 'Semi-automatic solder mask and legend screen printers of the references makes are imported: the reference price landed in India (Indian flat-bed printers at Rs 1.35-7 lakh are a smaller class)'),
  ('India', 'screen_printing', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, 10, NULL, true, NULL, NULL, 'rank', 'derived', 'Semi-automatic solder mask and legend screen printers of the references makes are imported: the reference price landed in India (Indian flat-bed printers at Rs 1.35-7 lakh are a smaller class)'),
  ('India', 'tack_dry_solder_mask', 'local_make', 250000, 600000, 1500000, 0.50, NULL, NULL, NULL, 5, NULL, true, NULL, NULL, 'rank', 'derived', 'Drying and curing ovens, Indian makes: batch Rs 0.75-4.5 lakh, conveyor Rs 3-12 lakh. Power is the ovens own rating at half load'),
  ('India', 'cure_solder_mask', 'local_make', 250000, 600000, 1500000, 0.50, NULL, NULL, NULL, 5, NULL, true, NULL, NULL, 'rank', 'derived', 'Drying and curing ovens, Indian makes: batch Rs 0.75-4.5 lakh, conveyor Rs 3-12 lakh. Power is the ovens own rating at half load'),
  ('India', 'cure_plugged_vias', 'local_make', 250000, 600000, 1500000, 0.50, NULL, NULL, NULL, 5, NULL, true, NULL, NULL, 'rank', 'derived', 'Drying and curing ovens, Indian makes: batch Rs 0.75-4.5 lakh, conveyor Rs 3-12 lakh. Power is the ovens own rating at half load'),
  ('India', 'silkscreen_cure', 'local_make', 250000, 600000, 1500000, 0.50, NULL, NULL, NULL, 5, NULL, true, NULL, NULL, 'rank', 'derived', 'Drying and curing ovens, Indian makes: batch Rs 0.75-4.5 lakh, conveyor Rs 3-12 lakh. Power is the ovens own rating at half load'),
  ('India', 'oven_cure_layers', 'imported', NULL, NULL, NULL, 0.40, NULL, NULL, NULL, 20, NULL, true, NULL, NULL, 'rank', 'derived', 'Multilayer vacuum lamination presses are imported: the reference price landed in India. Power is the presss own rating at 40%'),
  -- Bare board: test and finishing
  ('India', 'automated_optical_inspection', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 5, NULL, true, NULL, NULL, 'rank', 'derived', 'Bare-board optical inspection machines: no Indian price was found for a production tester of this class; the reference price landed in India'),
  ('India', 'automated_vision_inspection', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 5, NULL, true, NULL, NULL, 'rank', 'derived', 'Final visual inspection machines: no Indian price was found for a production tester of this class; the reference price landed in India'),
  ('India', 'flying_probe', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 5, NULL, true, NULL, NULL, 'rank', 'derived', 'Bare-board flying probe testers: no Indian price was found for a production tester of this class; the reference price landed in India (small testers are asked at Rs 11-12.5 lakh in India)'),
  ('India', 'bed_of_nails', 'local_make', 400000, 700000, 2000000, 0.50, 0.2, 0.4, 1.0, 5, NULL, true, NULL, NULL, 'rank', 'listed', 'Bare-board fixture testers sold in India: Rs 4-20 lakh'),
  ('India', 'pcb_stamp', 'local_make', 200000, 400000, 800000, 0.40, 0.3, 0.5, 1.5, 5, NULL, true, NULL, NULL, 'rank', 'estimate', 'A small punching press for board outlines (estimate)'),
  -- Board assembly
  ('India', 'pcba_stencil_printer', 'local_make', 1500000, 2000000, 3065000, 0.50, 1.0, 1.5, 2.3, 10, NULL, true, NULL, NULL, 'rank', 'listed', 'Automatic stencil printers sold in India: Rs 15-30.65 lakh'),
  ('India', 'pcba_solder_paste_inspection', 'local_make', 2000000, 3000000, 3400000, 0.60, 0.5, 1.0, 1.5, 5, NULL, true, NULL, NULL, 'rank', 'listed', '3D solder paste inspection machines sold in India: Rs 20-34 lakh'),
  ('India', 'pcba_pick_and_place', 'local_make', 4780000, 6000000, 7500000, 0.60, 1.5, 2.5, 4.0, 20, NULL, true, NULL, NULL, 'rank', 'listed', 'Mid-range placement machines in India: refurbished and landed machines of the references class Rs 47.8-75 lakh (desktop machines at Rs 2-5.5 lakh are not this class); a placer is rated about 4 kVA. Nozzles and feeders upkeep in the consumables'),
  ('India', 'pcba_reflow', 'local_make', 800000, 1500000, 2290000, 0.50, 5.5, 7.0, 9.0, 10, NULL, true, NULL, NULL, 'rank', 'listed', 'Reflow ovens of 8 zones sold in India: Rs 8-22.9 lakh; 5.5-9 kW while running (24-33 kW at start)'),
  ('India', 'pcba_aoi', 'local_make', 500000, 1300000, 4800000, 0.60, 0.5, 1.0, 2.0, 5, NULL, true, NULL, NULL, 'rank', 'listed', 'Optical inspection machines for assembled boards sold in India: Rs 5-48 lakh'),
  ('India', 'pcba_wave_solder', 'local_make', 1000000, 1500000, 2200000, 0.50, 5.0, 7.0, 9.0, 60, NULL, true, NULL, NULL, 'rank', 'listed', 'Lead-free wave soldering machines sold in India: Rs 10-22 lakh; about 7 kW while running. Flux and dross in the consumables (estimate)'),
  ('India', 'pcba_selective_solder', 'local_make', 1350000, 5000000, 9000000, 0.50, 2.0, 4.0, 6.0, 40, NULL, true, NULL, NULL, 'rank', 'listed', 'Selective soldering machines sold in India: Rs 13.5-90 lakh'),
  ('India', 'pcba_depanel_router', 'local_make', 1200000, 1500000, 3500000, 0.50, 1.0, 2.0, 3.0, 20, NULL, true, NULL, NULL, 'rank', 'listed', 'Depanelling routers sold in India: Rs 12-35 lakh'),
  ('India', 'pcba_in_circuit_test', 'imported', NULL, NULL, NULL, 0.60, NULL, NULL, NULL, 5, NULL, true, NULL, NULL, 'rank', 'derived', 'In-circuit testers for assembled boards: no Indian price was found for a production tester of this class; the reference price landed in India'),
  ('India', 'pcba_flying_probe', 'imported', NULL, NULL, NULL, 0.60, 1.0, 1.5, 2.0, 5, NULL, true, NULL, NULL, 'rank', 'derived', 'Flying probe testers for assembled boards: no Indian price was found for a production tester of this class; the reference price landed in India')
ON CONFLICT (location, machine_class) DO NOTHING;

UPDATE public.location_cost_parameters p
   SET rated_process_groups = p.rated_process_groups || ARRAY['PCB']
 WHERE p.location = 'India'
   AND NOT ('PCB' = ANY (p.rated_process_groups));

SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

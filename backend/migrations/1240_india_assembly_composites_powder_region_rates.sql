-- ============================================================================
-- Migration 1240: India's assembly, composites and powder metal machines rated per region
-- ============================================================================
-- Migrations 1225 to 1239 rate India's machines per region from Indian inputs, group by group. Four groups still carried the
-- reference's hour rates, worked out on the machines' USA prices: Assembly (65 machines: welding sets and cells, laser and electron
-- beam welders, ultrasonic welders, fastening tools), Part Assembly (25: the welding of a fabricated part), Composites (87: ply
-- cutters, tape laying and fibre placement machines, autoclaves, lay-up clean rooms) and Powder Metal (16: compaction presses and
-- sintering furnaces).
--
-- What this migration does:
--   1. Seeds the classes of the four groups (researched 2026-12-09; each row says how its figure was found). Welding sets, robot
--      cells, laser cells, ultrasonic welders, ply cutting tables, clean rooms, compaction presses and sintering furnaces are on
--      Indian asking prices; electron beam welders and tape laying and fibre placement machines are not made in India and are the
--      reference price landed. No autoclave price is published in India: the class is an estimate by size. No engine of these
--      groups charges energy of its own, so electricity is in the hour rate; a sintering furnace's atmosphere gas is in its
--      consumables as a range by belt width. A welding class of Part Assembly holds the same figures as Assembly's.
--   2. Two reference wage grades have no pay row in India (grade 6: manual welders, tape laying and fibre placement operators):
--      those classes name grade 5, the highest India has.
--   3. Adds the four groups to the groups India rates and rates their machines in every region.
--
-- Not rated, and why: the hand stations the reference prices at nothing and gives no machine (sealing, pick and place, mould
-- preparation, the composites bench): they keep the reference's rate.
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_low, consumables_per_hour, consumables_high, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
VALUES
  -- Assembly: welding
  ('India', 'manual_mig_welding', 'local_make', 40000, 100000, 190000, 0.30, 1.5, 3.0, 4.5, NULL, 20, NULL, NULL, true, 2.0, 5, 'rank', 'listed', 'Manual MIG welding sets, 250-650 A, with wire feeder and torch, Indian and imported makes: Rs 0.4-1.9 lakh. Tips and nozzles in the consumables'),
  ('India', 'manual_tig_welding', 'local_make', 13000, 75000, 260000, 0.30, 1.5, 3.0, 4.5, NULL, 20, NULL, NULL, true, 2.0, 5, 'rank', 'listed', 'Manual TIG welding sets: DC Rs 0.13-1.6 lakh, AC/DC Rs 0.75-2.6 lakh. Tungsten and nozzles in the consumables'),
  ('India', 'manual_spot_welding', 'local_make', 35000, 180000, 630000, 0.30, 1.5, 3.0, 4.5, NULL, 10, NULL, NULL, true, 2.0, 5, 'rank', 'listed', 'Manual resistance spot welders: 10-30 kVA Rs 0.35-1.8 lakh, 50-100 kVA Rs 2.2-6.3 lakh'),
  ('India', 'robotic_mig_welding', 'local_make', 1350000, 2500000, 4500000, 0.50, 5.0, 11.0, 15.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Robotic arc welding cells in India: robot with power source Rs 9.5-20 lakh, complete cells asked at Rs 9-25 lakh on marketplaces and Rs 25-45 lakh by integrators. The reference lists every cell at one price, so each is costed as the middle one'),
  ('India', 'robotic_tig_welding', 'local_make', 1350000, 2500000, 4500000, 0.50, 4.0, 8.0, 12.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'Robotic TIG welding cells: no ask was found for one by name; priced as a robotic arc welding cell (Rs 13.5-45 lakh)'),
  ('India', 'robotic_spot_welding', 'local_make', 1500000, 3000000, 5000000, 0.50, 5.0, 10.0, 15.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'Robotic spot welding cells: no ask was found for a complete cell (estimate: an arc welding cell with a spot gun and its transformer, Rs 15-50 lakh). The reference lists every cell at one price, so each is costed as the middle one'),
  ('India', 'laser_welding', 'local_make', 2000000, 4000000, 9500000, 0.60, 6.0, 20.0, 28.0, NULL, 60, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Laser welding cells, robotic or CNC, sold in India: Rs 20-50 lakh, one ask of Rs 95 lakh; handheld sets Rs 3.3-8.7 lakh are not this machine. Shielding gas and optics in the consumables'),
  ('India', 'electron_beam_welding', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, NULL, 30, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Electron beam welding machines: no Indian price, ask or tender value was found; the reference price landed in India. Power is the machines own rating at half load'),
  ('India', 'assembly_ultrasonic_welding', 'local_make', 110000, 200000, 430000, 0.40, 0.5, 1.5, 3.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Ultrasonic plastic welders, bench type, 15-40 kHz, Indian makes: Rs 1.1-3 lakh; an imported one Rs 4.3 lakh'),
  -- Assembly: fastening, bonding, preparation
  ('India', 'lock_bolt', 'local_make', 200000, 350000, 400000, 0.40, 0.5, 0.8, 1.0, NULL, 5, NULL, NULL, true, 1.0, NULL, 'rank', 'derived', 'Lockbolt installation tools with their power unit are imported: about Rs 3.5 lakh landed for a mid-size tool'),
  ('India', 'rivet', 'local_make', 20000, 60000, 200000, 0.40, 0.2, 0.3, 0.5, NULL, 2, NULL, NULL, true, 1.0, NULL, 'rank', 'estimate', 'A riveting tool station (estimate; riveting machines are asked at Rs 0.95-5.75 lakh and are not this station)'),
  ('India', 'threaded_insert', 'local_make', 20000, 60000, 200000, 0.40, 0.2, 0.3, 0.5, NULL, 2, NULL, NULL, true, 1.0, NULL, 'rank', 'estimate', 'A threaded-insert installation station (estimate)'),
  ('India', 'mechanical_assembly', 'local_make', 20000, 50000, 100000, 0.40, 0.1, 0.2, 0.5, NULL, 0, NULL, NULL, true, 4.0, NULL, 'rank', 'estimate', 'An assembly bench with hand tools (estimate)'),
  ('India', 'adhesive_bonding', 'local_make', 250000, 1500000, 5000000, 0.40, 0.5, 2.0, 4.0, NULL, 10, NULL, NULL, true, 4.0, NULL, 'rank', 'estimate', 'Adhesive dispensing: meter-mix units Rs 2.5-15 lakh; a robotic dispensing cell is an estimate (Rs 30-50 lakh)'),
  ('India', 'weld_prep', 'local_make', 5000, 15000, 50000, 0.40, 0.5, 1.0, 2.0, NULL, 30, NULL, NULL, true, 2.0, NULL, 'rank', 'estimate', 'Hand grinders and brushes for weld preparation and clean-up (estimate)'),
  ('India', 'weld_clean_up', 'local_make', 5000, 15000, 50000, 0.40, 0.5, 1.0, 2.0, NULL, 30, NULL, NULL, true, 2.0, NULL, 'rank', 'estimate', 'Hand grinders and brushes for weld preparation and clean-up (estimate)'),
  -- Part Assembly: the same equipment as Assembly
  ('India', 'part_assembly_manual_mig_welding', 'local_make', 40000, 100000, 190000, 0.30, 1.5, 3.0, 4.5, NULL, 20, NULL, NULL, true, 2.0, 5, 'rank', 'listed', 'Manual MIG welding sets, 250-650 A, with wire feeder and torch, Indian and imported makes: Rs 0.4-1.9 lakh. Tips and nozzles in the consumables'),
  ('India', 'part_assembly_manual_spot_welding', 'local_make', 35000, 180000, 630000, 0.30, 1.5, 3.0, 4.5, NULL, 10, NULL, NULL, true, 2.0, 5, 'rank', 'listed', 'Manual resistance spot welders: 10-30 kVA Rs 0.35-1.8 lakh, 50-100 kVA Rs 2.2-6.3 lakh'),
  ('India', 'part_assembly_robotic_mig_welding', 'local_make', 1350000, 2500000, 4500000, 0.50, 5.0, 11.0, 15.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Robotic arc welding cells in India: robot with power source Rs 9.5-20 lakh, complete cells asked at Rs 9-25 lakh on marketplaces and Rs 25-45 lakh by integrators. The reference lists every cell at one price, so each is costed as the middle one'),
  ('India', 'part_assembly_robotic_spot_welding', 'local_make', 1500000, 3000000, 5000000, 0.50, 5.0, 10.0, 15.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'Robotic spot welding cells: no ask was found for a complete cell (estimate: an arc welding cell with a spot gun and its transformer, Rs 15-50 lakh). The reference lists every cell at one price, so each is costed as the middle one'),
  ('India', 'laser_seam_welding', 'local_make', 2000000, 4000000, 9500000, 0.60, 6.0, 20.0, 28.0, NULL, 60, NULL, NULL, true, NULL, 5, 'rank', 'listed', 'Laser welding cells, robotic or CNC, sold in India: Rs 20-50 lakh, one ask of Rs 95 lakh; handheld sets Rs 3.3-8.7 lakh are not this machine. Shielding gas and optics in the consumables'),
  ('India', 'wire_brushing', 'local_make', 5000, 15000, 50000, 0.40, 0.5, 1.0, 2.0, NULL, 30, NULL, NULL, true, 2.0, NULL, 'rank', 'estimate', 'Hand grinders and brushes for weld preparation and clean-up (estimate)'),
  ('India', 'bevel_cutting', 'local_make', 5000, 15000, 50000, 0.40, 0.5, 1.0, 2.0, NULL, 30, NULL, NULL, true, 2.0, NULL, 'rank', 'estimate', 'Hand grinders and brushes for weld preparation and clean-up (estimate)'),
  ('India', 'grinding', 'local_make', 5000, 15000, 50000, 0.40, 0.5, 1.0, 2.0, NULL, 30, NULL, NULL, true, 2.0, NULL, 'rank', 'estimate', 'Hand grinders and brushes for weld preparation and clean-up (estimate)'),
  ('India', 'finish_grinding', 'local_make', 5000, 15000, 50000, 0.40, 0.5, 1.0, 2.0, NULL, 30, NULL, NULL, true, 2.0, NULL, 'rank', 'estimate', 'Hand grinders and brushes for weld preparation and clean-up (estimate)'),
  -- Composites
  ('India', 'composite_ultrasonic_cut', 'local_make', 1400000, 1900000, 20000000, 0.50, 3.0, 6.0, 11.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Ply cutting tables: Indian and Chinese knife tables Rs 14-19 lakh; one European cutter reported at about Rs 2 crore, taken for the largest'),
  ('India', 'automated_tape_layup', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, NULL, 50, NULL, NULL, true, NULL, 5, 'rank', 'derived', 'Automated tape laying machines are imported: no installed price was found; the reference price landed in India. Power is the machines own rating at half load'),
  ('India', 'automated_fiber_placement', 'imported', NULL, NULL, NULL, 0.50, NULL, NULL, NULL, NULL, 50, NULL, NULL, true, NULL, 5, 'rank', 'derived', 'Automated fibre placement machines are imported: the reference price landed in India (one national laboratory tender for a small gantry machine points at about Rs 16.5 crore, from its bid deposit). Power is the machines own rating at half load'),
  ('India', 'autoclave_cure', 'local_make', 5000000, 60000000, 250000000, 0.35, NULL, NULL, NULL, NULL, 200, NULL, NULL, true, NULL, NULL, 'price', 'estimate', 'Composite curing autoclaves: no order or tender value is published in India (a laboratory unit about Rs 50 lakh; Indian-built autoclaves are said to cost 50-70% of imports). An estimate by size: Rs 0.5 crore for 0.9 x 1.5 m, Rs 6 crore for 3 x 6 m, Rs 25 crore for 4 x 15 m. Power is the autoclaves own rating at 35%; nitrogen in the consumables (estimate)'),
  ('India', 'hand_layup', 'local_make', 130000, 1000000, 7500000, 0.60, 2.0, 8.0, 30.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Clean rooms for lay-up are built in India at Rs 1,500-5,500 a square foot: 2 x 2 m about Rs 1.3 lakh, 8 x 4 m Rs 10 lakh, 16 x 8 m Rs 41-76 lakh. The air handling is the power'),
  ('India', 'tool_clean', 'local_make', 20000, 200000, 3000000, 0.40, 0.2, 0.5, 2.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'Tool cleaning areas, from a hand bench to a blasting system (estimate)'),
  -- Powder metal
  ('India', 'powder_metal_compaction_pressing', 'local_make', 800000, 5000000, 20000000, 0.50, 5.0, 15.0, 40.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Powder compaction presses: Indian hydraulic 100-200 t Rs 8-20 lakh; Chinese mechanical presses USD 43-90 thousand at the port (Rs 50-105 lakh landed); the largest is an estimate'),
  ('India', 'powder_metal_furnace_sintering', 'local_make', 2500000, 6000000, 13000000, 0.60, NULL, NULL, NULL, 150, 300, 450, NULL, true, NULL, NULL, 'rank', 'derived', 'Mesh-belt sintering furnaces: Indian makes Rs 25-40 lakh; a Chinese 24 inch furnace USD 118 thousand (about Rs 1.3 crore landed). Power is the furnaces own rating at 60%; atmosphere gas in the consumables by belt width (estimate)')
ON CONFLICT (location, machine_class) DO NOTHING;

UPDATE public.location_cost_parameters p
   SET rated_process_groups = p.rated_process_groups || ARRAY(
         SELECT g FROM unnest(ARRAY['Assembly', 'Part Assembly', 'Composites', 'Powder Metal']) AS g
          WHERE NOT (g = ANY (p.rated_process_groups)))
 WHERE p.location = 'India'
   AND NOT (p.rated_process_groups @> ARRAY['Assembly', 'Part Assembly', 'Composites', 'Powder Metal']);

SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

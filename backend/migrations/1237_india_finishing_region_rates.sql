-- ============================================================================
-- Migration 1237: India's finishing, heat treatment and inspection equipment rated per region
-- ============================================================================
-- Migrations 1225 to 1236 rate India's machines per region from Indian inputs, group by group. Three groups were left on the
-- reference's hour rates, worked out on the machines' USA prices: Surface Treatment (200 rows), Heat Treatment (27) and Other
-- Secondary Processes (51).
--
-- These groups hold two kinds of row. A SERVICE row (carburising, zinc plating, bead blasting ...) has no machine: its step is
-- priced by the kilogram or by the area from prices held on the row itself (migration 1193 gave India its own), and its hour rate
-- pays only for handling. An EQUIPMENT row is a machine the part spends time on: a powder coating line, a cure oven, a blast
-- machine, an anodising line, a laser marker, an ageing oven, a CMM, a carton sealer.
--
-- What this migration does:
--   1. Seeds the equipment classes (researched 2026-12-09; each row says how its figure was found). None of the three engines
--      charges a part energy of its own, so electricity is in the hour rate; a conveyor cure oven burns gas, which is in its
--      consumables as a range by size, at Rs 50 a standard cubic metre (an estimate). The hanger shot blast machine is the
--      foundry's: it takes that class's row (migration 1226).
--   2. Adds the three groups to the groups India rates and rates the equipment in every region.
--
-- Not rated, and why:
--   * the service rows: they have no machine, and their prices are not hour rates. They get no class economics, so
--     apply_region_machine_rates passes them by and they keep the reference's handling rate;
--   * ct_scan: the reference lists its one machine at a placeholder price (USD 4,000) and rate; a real industrial CT system costs
--     Rs 1.5 to 10 crore, and no honest hour rate sits near the reference's.
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1a. The hanger shot blast machine is the foundry's cleaning machine: it takes that class's row.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
SELECT e.location, 'surface_shot_blast', e.price_basis, e.price_low, e.price_typical, e.price_high, e.load_factor, e.running_kw_low, e.running_kw_typical,
       e.running_kw_high, e.consumables_per_hour, e.productive_hours, e.energy_in_rate, e.footprint_m2, e.labour_grade, e.placement, e.basis, e.source
  FROM public.location_machine_class_economics e
 WHERE e.location = 'India' AND e.machine_class = 'sand_casting_cleaning'
ON CONFLICT (location, machine_class) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 1b. The other equipment classes: Indian prices (rupees: smallest / middle / largest machine of the class), running power,
--     consumables an hour.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_low, consumables_per_hour, consumables_high, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
VALUES
  -- Surface treatment: coating
  ('India', 'surface_conveyor_powder_coating', 'local_make', 1500000, 5000000, 30000000, 0.65, 8.0, 16.0, 30.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Conveyorised powder coating lines, Indian makes: with manual guns Rs 6-25 lakh, automatic with reciprocators and a recovery booth Rs 30-70 lakh; no price was found for a line with an imported quick-colour-change booth (estimate Rs 1.5-6 crore). The cure oven is its own class'),
  ('India', 'surface_powder_coat_cart', 'local_make', 100000, 170000, 1200000, 0.60, 1.5, 2.2, 5.0, NULL, 10, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Batch powder coating booths with a gun, Indian makes: Rs 1.0-3.7 lakh; walk-in and automatic booths Rs 4.6-12 lakh'),
  ('India', 'surface_conveyor_oven_cure', 'local_make', 500000, 1200000, 3300000, 0.60, 3.0, 5.0, 8.0, 150, 250, 450, NULL, true, NULL, NULL, 'rank', 'derived', 'Conveyor cure ovens, Indian makes: Rs 3-33 lakh. Gas-fired: 3, 5 and 9 standard cubic metres an hour for the smallest, the middle and the largest (from a heat balance: no maker states it), in the consumables; the fans are the power'),
  ('India', 'surface_oven_cure', 'local_make', 75000, 250000, 1200000, 0.50, NULL, NULL, NULL, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Batch curing ovens, Indian makes: 6 x 4 x 4 ft to 10 x 8 x 8 ft Rs 0.75-4.5 lakh, walk-in to 6 m Rs 7.5-12 lakh. Power is the ovens own rating at half load'),
  ('India', 'surface_conveyor_dry', 'local_make', 300000, 650000, 1200000, 0.50, NULL, NULL, NULL, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'Conveyor dry-off ovens: no Indian ask was found for one alone; from conveyor cure oven asks and one project figure (Rs 6.45 lakh). Power is the ovens own rating at half load'),
  ('India', 'surface_wet_coat_line', 'local_make', 1500000, 3500000, 5750000, 0.60, 8.0, 15.0, 30.0, NULL, 30, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Conveyorised wet painting lines, Indian makes: Rs 15-57.5 lakh (two asks; the middle is an estimate). The reference lists every line at one price, so each is costed as the middle one'),
  ('India', 'surface_manual_paint', 'local_make', 560000, 1200000, 2000000, 0.60, 3.0, 6.0, 11.0, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Paint booths, Indian makes: 7 x 4 x 3 m dry filter Rs 2.5-9 lakh, water wash Rs 4.85-15 lakh; no credible ask for a 12-18 m booth (estimate Rs 12-35 lakh)'),
  ('India', 'surface_mask_spray', 'imported', NULL, NULL, NULL, 0.40, NULL, NULL, NULL, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Automatic mask spray booths: no Indian maker or price was found; the reference price landed in India'),
  ('India', 'surface_mask_bench', 'local_make', 10000, 20000, 30000, 0.40, 0.1, 0.1, 0.1, NULL, 2, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'A masking bench (estimate)'),
  -- Surface treatment: cleaning and chemical lines
  ('India', 'surface_conveyor_conversion_coating', 'local_make', 2500000, 7000000, 25000000, 0.20, NULL, NULL, NULL, NULL, 20, NULL, NULL, true, 60.0, NULL, 'rank', 'derived', 'Conveyor spray pretreatment lines, Indian makes: 3-5 stages Rs 25-70 lakh; 7-12 stage stainless lines Rs 0.7-2.5 crore (one ask of Rs 2.5 crore; the middle of that range is an estimate). Power is the lines own rating (pumps and tank heat) at a fifth'),
  ('India', 'surface_degrease', 'local_make', 500000, 900000, 2000000, 0.50, NULL, NULL, NULL, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Parts washers, Indian makes (asks from search results): cabinet and rotary Rs 5-8.5 lakh, conveyor type Rs 9-20 lakh. Power is the washers own rating at half load'),
  ('India', 'surface_anodize', 'local_make', 1000000, 2000000, 7000000, 0.55, 11.0, 28.0, 80.0, NULL, 50, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Anodising lines with rectifier and chiller, Indian makes: manual 1,000 L Rs 7-15 lakh, 3,000-5,000 L semi-automatic Rs 15-32 lakh, automatic Rs 40-85 lakh; hard anodising lines Rs 15-40 lakh'),
  ('India', 'surface_passivation', 'local_make', 300000, 700000, 1500000, 0.50, 1.0, 2.7, 6.0, NULL, 30, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Passivation lines for stainless: none is sold by name in India; built from Indian tanks, a scrubber and a hoist as a pickling line, Rs 3-15 lakh'),
  ('India', 'surface_black_oxide', 'local_make', 200000, 500000, 1200000, 0.50, 10.0, 20.0, 40.0, NULL, 30, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'Black oxide lines: no Indian plant was found by name (estimate: five to seven steel tanks, one heated to 140 C, Rs 2-12 lakh, by likeness to dip pretreatment lines)'),
  -- Surface treatment: blasting and finishing
  ('India', 'surface_conveyor_shot_blast', 'local_make', 1100000, 5000000, 30000000, 0.75, 33.0, 50.0, 100.0, NULL, 80, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Roller conveyor shot blasting machines, Indian makes: 750-1,050 mm opening Rs 11-25 lakh (44-66 kW connected), plate and structure machines of 1,500-2,500 mm Rs 37-68 lakh; no price was found for a 3 m plate line (estimate Rs 1.5-4 crore). Shot and wear parts in the consumables'),
  ('India', 'surface_shot_peen', 'local_make', 150000, 500000, 10000000, 0.60, 2.0, 5.0, 40.0, NULL, 30, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Shot peening machines, Indian makes: manual and indexing Rs 1.5-10 lakh, automatic with Almen control Rs 10-40 lakh, robotic Rs 45-155 lakh'),
  ('India', 'surface_conveyor_abrasive_finishing', 'local_make', 820000, 1400000, 2500000, 0.60, 5.0, 9.0, 20.0, NULL, 40, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Wide-belt deburring and finishing machines, Indian makes (asks from search results): Rs 8.2-25 lakh for 600-1,550 mm; no price was found for a European machine. Belts and brushes in the consumables'),
  ('India', 'surface_vibratory_finishing', 'local_make', 85000, 250000, 400000, 0.80, 1.5, 2.0, 5.0, NULL, 15, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Vibratory finishing bowls and tubs, Indian makes: 60-80 L Rs 0.85-1.95 lakh, 200-250 L Rs 1.15-3.8 lakh, 500-800 L Rs 2.65-4 lakh. Media and compound in the consumables'),
  -- Surface treatment: marking
  ('India', 'surface_laser_engraving', 'local_make', 135000, 340000, 1250000, 0.60, 0.5, 1.5, 2.5, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Laser markers and engravers sold in India: 20-30 W fibre Rs 1.35-3 lakh, 50 W Rs 2.1-5.5 lakh, 100 W CO2 Rs 1.65-6.25 lakh, 60-100 W deep engraving Rs 7.4-12.5 lakh'),
  ('India', 'surface_dot_peen', 'local_make', 75000, 115000, 380000, 0.40, 0.2, 0.3, 0.5, NULL, 2, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Dot peen marking machines, Indian makes: benchtop Rs 0.9-1.85 lakh, portable Rs 0.75-2.2 lakh, imported heads Rs 3.8 lakh'),
  -- Heat treatment
  ('India', 'heat_treat_age', 'local_make', 500000, 2000000, 2500000, 0.40, NULL, NULL, NULL, NULL, 10, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Ageing ovens for aluminium, Indian makes: Rs 5-25 lakh. Power is the ovens own rating at 40% (no Indian figure was found)'),
  ('India', 'heat_treat_hot_isostatic_pressing', 'imported', NULL, NULL, NULL, 0.40, NULL, NULL, NULL, NULL, 50, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Hot isostatic presses: no Indian maker, ask or installed cost was found; the reference price landed in India'),
  -- Inspection
  ('India', 'cmm', 'local_make', 3000000, 6500000, 12000000, 0.60, 2.0, 3.0, 5.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'CNC bridge coordinate measuring machines sold in India: 500-700 mm travel Rs 25-40 lakh; 900-1,800 mm travel is an estimate from one ask of Rs 1.2 crore. Power includes the measuring rooms air-conditioning'),
  ('India', 'ultrasonic_a_scan', 'imported', NULL, NULL, NULL, 0.40, NULL, NULL, NULL, NULL, 10, NULL, NULL, true, NULL, 5, 'rank', 'derived', 'Immersion ultrasonic tanks of 3-12 m with a gantry: no Indian price was found (bench immersion sets are Rs 5-12 lakh and are not this machine); the reference price landed in India'),
  ('India', 'ultrasonic_c_scan', 'imported', NULL, NULL, NULL, 0.40, NULL, NULL, NULL, NULL, 10, NULL, NULL, true, NULL, 5, 'rank', 'derived', 'Immersion C-scan systems of 3-12 m: no Indian price was found; the reference price landed in India'),
  ('India', 'magnetic_particle_testing', 'local_make', 300000, 500000, 625000, 0.20, NULL, NULL, NULL, NULL, 20, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Wet horizontal magnetic particle benches, 1,000-3,000 A, Indian makes: Rs 3-6.25 lakh. Power is the benchs own rating at a fifth (short shots)'),
  ('India', 'fluorescent_penetrant_testing', 'local_make', 500000, 1000000, 2000000, 0.50, 2.0, 4.0, 8.0, NULL, 30, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'A five-station fluorescent penetrant line: none is listed in India (estimate Rs 5-20 lakh, by likeness to dip tanks and ovens)'),
  ('India', 'hydrostatic_leak_testing', 'local_make', 60000, 150000, 1000000, 0.40, 1.0, 2.0, 3.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Hydrostatic test benches, Indian makes (asks from search results): Rs 0.6-1.5 lakh, large benches to Rs 10-15 lakh'),
  ('India', 'xray_inspection', 'local_make', 450000, 500000, 650000, 0.50, 2.0, 3.5, 6.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Portable industrial X-ray sets, 250-300 kV: Rs 4.5-6.5 lakh. A cabinet system costs Rs 40-350 lakh and is not this machine'),
  -- Cleaning and packing
  ('India', 'ultrasonic_cleaning', 'local_make', 15000, 100000, 750000, 0.60, 0.5, 2.0, 6.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Ultrasonic cleaning tanks, Indian makes (asks from search results): 50 L Rs 0.5 lakh, 100-200 L Rs 1-7 lakh, multi-stage Rs 3-7.5 lakh'),
  ('India', 'pack_and_load', 'local_make', 30000, 60000, 400000, 0.40, 0.2, 0.5, 1.5, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Strapping, shrink and vacuum packing machines (asks from search results): Rs 0.3-4 lakh. A hand station the reference prices at nothing is the cheapest of its class'),
  ('India', 'carton_forming', 'local_make', 20000, 990000, 1250000, 0.40, 0.5, 1.0, 1.5, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Carton erectors: Rs 9.5-12.5 lakh (three asks of one seller, from search results). The lowest figure is a hand forming table, which the reference prices at nothing (estimate)'),
  ('India', 'carton_sealing', 'local_make', 60000, 100000, 500000, 0.40, 0.2, 0.5, 1.2, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Carton sealers: uniform-carton Rs 0.6-1.8 lakh, flap-folding and random-size Rs 1.5-5 lakh')
ON CONFLICT (location, machine_class) DO NOTHING;

UPDATE public.location_cost_parameters p
   SET rated_process_groups = p.rated_process_groups || ARRAY(
         SELECT g FROM unnest(ARRAY['Surface Treatment', 'Heat Treatment', 'Other Secondary Processes']) AS g
          WHERE NOT (g = ANY (p.rated_process_groups)))
 WHERE p.location = 'India'
   AND NOT (p.rated_process_groups @> ARRAY['Surface Treatment', 'Heat Treatment', 'Other Secondary Processes']);

-- ----------------------------------------------------------------------------
-- 2. Rate the equipment of the three groups in every region and write the default region to mhr_records.
-- ----------------------------------------------------------------------------
SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

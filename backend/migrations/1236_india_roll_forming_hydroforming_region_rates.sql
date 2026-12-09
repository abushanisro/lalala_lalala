-- ============================================================================
-- Migration 1236: India's roll forming and hydroforming machines rated per region
-- ============================================================================
-- Migrations 1225 to 1235 rate India's machining, forging, casting, sheet metal, moulding and bar and tube machines per region
-- from Indian inputs. Two sheet metal groups with engines of their own still carried the reference's hour rates, worked out on
-- the machines' USA prices: Sheet Metal Roll Forming (125 machines: mills, uncoilers, flatteners, the line's presses and
-- welders) and Sheet Metal - Hydroforming (56: fluid-cell and deep-draw presses and the presses that cut their blanks).
--
-- What this migration does:
--   1. Seeds the classes of the two groups (researched 2026-12-09; each row says how its figure was found). The presses of a roll
--      forming line and the blanking presses of hydroforming are the presses sheet metal already prices: they take those classes'
--      rows (migration 1229), so one machine has one price whichever group lists it. No fluid-cell or deep-draw hydroforming press
--      is built in India and no buyer's price is published: the class is the reference price landed in India. Neither engine
--      charges a part energy of its own, so electricity is in the hour rate (a high-frequency welder's rate is mostly its power).
--   2. Adds the two groups to the groups India rates and rates their machines in every region.
--
-- Not rated, and why: sheet_roll_forming_coil_material_stock, a stock station with no machine and no rate in the reference.
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1a. Classes that are the same equipment as a sheet metal class take its row.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
SELECT e.location, t.machine_class, e.price_basis, e.price_low, e.price_typical, e.price_high, e.load_factor, e.running_kw_low, e.running_kw_typical,
       e.running_kw_high, e.consumables_per_hour, e.productive_hours, e.energy_in_rate, e.footprint_m2, e.labour_grade, e.placement, e.basis, e.source
  FROM (VALUES
         ('sheet_roll_forming_punch_press',   'standard_press'),
         ('sheet_roll_forming_cut_off_press', 'standard_press'),
         ('hydroform_offline_blank',          'progressive_die_press')
       ) AS t(machine_class, as_class)
  JOIN public.location_machine_class_economics e ON e.location = 'India' AND e.machine_class = t.as_class
ON CONFLICT (location, machine_class) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 1b. The other classes: Indian prices (rupees: smallest / middle / largest machine of the class), running power, consumables.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
VALUES
  -- The roll forming line
  ('India', 'sheet_roll_forming_roll_forming_mill',              'local_make',  750000, 3300000, 10000000, 0.45,  2.5, 13.0, 30.0, 10, NULL, true, NULL, NULL, 'rank', 'listed',   'Roll forming mills, Indian makes: light sections of 7-12 stations Rs 3.4-12.5 lakh, roofing panel mills Rs 10-28 lakh, purlin mills of 16-19 stations with hydraulic punch and cut-off Rs 15-52 lakh (the middle of 29 asks Rs 33 lakh), guardrail mills to Rs 98.5 lakh. A Chinese mill landed costs about the same'),
  ('India', 'sheet_roll_forming_uncoiler',                       'local_make',   85000,  650000,  2850000, 0.40,  0.1,  1.5,  5.0,  2, NULL, true, NULL, NULL, 'rank', 'listed',   'Decoilers, Indian makes: manual 1-3 t Rs 0.35-1.9 lakh, hydraulic 5 t Rs 4-6.5 lakh, 10 t Rs 4.5-15 lakh (the dearer with a coil car), 15-30 t Rs 16.5-28.5 lakh'),
  ('India', 'sheet_roll_forming_coil_flattener',                 'local_make',  145000,  500000,  3000000, 0.45,  1.0,  1.5,  6.0,  2, NULL, true, NULL, NULL, 'rank', 'derived',  'Coil straighteners, Indian makes: light strip Rs 1.45-2.65 lakh, with a decoiler Rs 2.5-7.4 lakh, powered or hydraulic for 6 mm Rs 10-30 lakh. The listings rarely state the stock width: the sizes are read from the thickness and the price'),
  -- Welding in the line
  ('India', 'sheet_roll_forming_integrated_hfi_welding',         'local_make', 1600000, 2800000,  4500000, 0.50, NULL, NULL, NULL, 20, NULL, true, NULL, NULL, 'rank', 'derived',  'Solid-state high-frequency welders: Indian asks Rs 15-20 lakh (the rating mostly not stated); a Chinese 200 kW set landed Rs 39-41 lakh, 300 kW Rs 45-50 lakh. Power is the welder''s own input rating at half load: it is most of the hour'),
  ('India', 'sheet_roll_forming_integrated_rotary_spot_welding', 'local_make', 1000000, 1500000,  2500000, 0.30, NULL, NULL, NULL, 20, NULL, true, NULL, NULL, 'rank', 'estimate', 'Rotary seam welders built into a line: none is sold as a class in India; seam welding machines of 100-200 kVA are Rs 9.8-12 lakh, a line unit on such a transformer is an estimate (Rs 12-25 lakh)'),
  ('India', 'sheet_roll_forming_integrated_tig_welding',         'local_make',  150000,  300000,   400000, 0.60,  5.0,  6.5,  8.0, 60, NULL, true, NULL, NULL, 'rank', 'estimate', 'A TIG source for a tube mill with arc-length control: no price was found alone (estimate Rs 1.5-4 lakh); argon and tungsten in the consumables'),
  ('India', 'sheet_roll_forming_integrated_laser_welding',       'local_make', 6000000, 9000000, 12000000, 0.70, 18.0, 21.0, 24.0, 60, NULL, true, NULL, NULL, 'rank', 'estimate', 'An 8 kW laser seam welder for a line: no price was found; with a Chinese laser source, a seam-tracking head and a chiller, an estimate of Rs 0.6-1.2 crore'),
  -- Hydroforming
  ('India', 'hydroform',                                         'imported',       NULL,    NULL,     NULL, 0.35, NULL, NULL, NULL, 100, NULL, true, NULL, NULL, 'rank', 'derived',  'Fluid-cell and deep-draw hydroforming presses are imported (Sweden, the USA) and no price is published, in India or abroad: the reference price landed in India. Power is the press''s own rating at 35% (the intensifier loads only while it builds pressure); diaphragms and oil in the consumables (estimate)')
ON CONFLICT (location, machine_class) DO NOTHING;

UPDATE public.location_cost_parameters p
   SET rated_process_groups = p.rated_process_groups || ARRAY(
         SELECT g FROM unnest(ARRAY['Sheet Metal Roll Forming', 'Sheet Metal - Hydroforming']) AS g
          WHERE NOT (g = ANY (p.rated_process_groups)))
 WHERE p.location = 'India'
   AND NOT (p.rated_process_groups @> ARRAY['Sheet Metal Roll Forming', 'Sheet Metal - Hydroforming']);

-- ----------------------------------------------------------------------------
-- 2. Rate the machines of the two groups in every region and write the default region to mhr_records.
-- ----------------------------------------------------------------------------
SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

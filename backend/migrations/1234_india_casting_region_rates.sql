-- ============================================================================
-- Migration 1234: India's casting machines rated per region
-- ============================================================================
-- Migration 1226 rated the machines of the Sand Casting and Die Casting groups per region. Two casting groups were left on the
-- reference's hour rates, worked out on the machines' USA prices: Casting (the foundry equipment of the casting catalogue: 470
-- machines) and Casting Investment (112 machines).
--
-- What this migration does:
--   1. A class of the Casting group is the same equipment as a class migration 1226 seeded (a jolt-squeeze machine, a core
--      shooter, a pressure die casting machine): it takes that class's Indian price range, power, consumables and hours, so one
--      machine has one price whichever group lists it. Its place in the range is its place among its own group's machines.
--   2. Seeds the investment casting classes (researched 2026-12-09; each row says how its figure was found).
--   3. Adds the two groups to the groups India rates and rates their machines in every region.
--
-- Not rated, and why: casting_melting (the reference gives its furnaces no hour rate: melting is charged by the kilogram).
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. The Casting group: each class takes the economics of the same equipment in Sand Casting or Die Casting.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
SELECT e.location, t.machine_class, e.price_basis, e.price_low, e.price_typical, e.price_high, e.load_factor, e.running_kw_low, e.running_kw_typical,
       e.running_kw_high, e.consumables_per_hour, e.productive_hours, e.energy_in_rate, e.footprint_m2, e.labour_grade, e.placement, e.basis, e.source
  FROM (VALUES
         ('casting_manual_std_moldmaking',   'sand_casting_manual_std_moldmaking'),
         ('casting_manual_floor_moldmaking', 'sand_casting_manual_floor_moldmaking'),
         ('casting_manual_pit_moldmaking',   'sand_casting_manual_pit_moldmaking'),
         ('casting_vertical_automatic',      'sand_casting_vertical_automatic'),
         ('casting_horizontal_automatic',    'sand_casting_horizontal_automatic'),
         ('casting_isocure_gas',             'sand_casting_isocure_gas'),
         ('casting_co2_cured',               'sand_casting_co2_cured'),
         ('casting_hot_box',                 'sand_casting_hot_box'),
         ('casting_shell',                   'sand_casting_shell'),
         ('casting_no_bake',                 'sand_casting_no_bake'),
         ('casting_oil_core',                'sand_casting_oil_core'),
         ('casting_pour',                    'sand_casting_pour'),
         ('casting_cool',                    'sand_casting_cooling'),
         ('casting_shakeout',                'sand_casting_shakeout'),
         ('casting_cleaning',                'sand_casting_cleaning'),
         ('casting_finishing',               'sand_casting_finishing'),
         ('casting_inline_inspection',       'sand_casting_visual_inspection'),
         ('casting_die_casting',             'die_casting_high_pressure_die_casting'),
         ('casting_pm_molding',              'die_casting_gravity_die_casting'),
         ('casting_pm_coremaking',           'die_casting_coremaking'),
         ('casting_pm_melting',              'sand_casting_melting'),
         ('casting_pm_cleaning',             'die_casting_cleaning'),
         ('casting_pm_finishing',            'die_casting_finishing'),
         ('casting_pm_inspection',           'sand_casting_visual_inspection')
       ) AS t(machine_class, as_class)
  JOIN public.location_machine_class_economics e ON e.location = 'India' AND e.machine_class = t.as_class
ON CONFLICT (location, machine_class) DO NOTHING;

INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
VALUES
  ('India', 'casting_stock_core', 'local_make', 350000,  800000, 3500000, 0.40, 2.0, 5.0, 15.0, 15, NULL, true, NULL, NULL, 'rank', 'estimate', 'A machine for stock cores: no Indian price was found; taken as a cold-box core shooter (Rs 3.5-35 lakh)'),
  ('India', 'casting_x_ray',      'local_make', 450000,  500000,  650000, 0.50, 2.0, 3.5,  6.0,  5, NULL, true, NULL,    3, 'rank', 'listed',   'Portable industrial X-ray sets, 250-300 kV: Rs 4.5-6.5 lakh. A cabinet system for castings costs Rs 40-350 lakh and is not this machine')
ON CONFLICT (location, machine_class) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. Investment casting classes: Indian prices (rupees: smallest / middle / largest machine of the class), running power,
--    consumables an hour. Indian makers (Rajkot, Kolhapur, Ahmedabad, Mysuru, Halol) list prices only for the small machines a
--    Rajkot foundry runs; a larger machine is an estimate by size, and a class no Indian maker builds is the reference price
--    landed in India. Shell furnaces and the de-waxing boiler burn gas: the gas is in the consumables at Rs 50 a standard cubic
--    metre (an estimate: no current industrial price was found), not in the power. The pour's melting energy is charged by the
--    kWh by the cost engine, so the furnace's hour rate carries none.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
VALUES
  -- Wax room
  ('India', 'casting_investment_wax_pattern_molding',       'local_make',   650000,  1500000,   4000000, 0.35,  4.0,  7.0, 10.0,   5, NULL, true,  NULL, NULL, 'rank',  'derived',  'Wax injection presses, Indian makes: 6-20 t Rs 3.1-8.5 lakh with wax tanks of about Rs 1.2 lakh; 25-50 t one ask of Rs 18.3 lakh; 80-110 t automatic no price found (estimate Rs 25-60 lakh). Power includes a share of the wax room''s air-conditioning'),
  ('India', 'casting_investment_soluble_wax_core_making',   'local_make',   650000,  1500000,   4000000, 0.35,  4.0,  7.0, 10.0,   5, NULL, true,  NULL, NULL, 'rank',  'derived',  'Soluble-wax cores are injected on wax presses with a second wax tank: priced as the wax presses (6-20 t Rs 3.1-8.5 lakh, larger an estimate)'),
  -- Shell room. A slurry tank turns day and night so the slurry does not settle: its power is counted over the whole year.
  ('India', 'casting_investment_primary_slurry_dipping',    'local_make',    45000,   300000,    800000, 0.60,  0.9,  1.4,  4.0,   2, NULL, true,  NULL, NULL, 'rank',  'derived',  'Slurry tanks and mixers, Indian makes: 600-1,000 mm Rs 0.43-1.7 lakh; tanks of 1,200 mm and above are an estimate (Rs 3-8 lakh)'),
  ('India', 'casting_investment_secondary_slurry_dipping',  'local_make',    45000,   300000,    800000, 0.60,  0.9,  1.4,  4.0,   2, NULL, true,  NULL, NULL, 'rank',  'derived',  'Slurry tanks and mixers, Indian makes: 600-1,000 mm Rs 0.43-1.7 lakh; tanks of 1,200 mm and above are an estimate (Rs 3-8 lakh)'),
  ('India', 'casting_investment_primary_sand_coating',      'local_make',    60000,   150000,    400000, 0.50,  1.5,  3.0,  5.0,   2, NULL, true,  NULL, NULL, 'rank',  'estimate', 'Stucco sanders: fluidised bed Rs 0.6-1.2 lakh; one low ask of Rs 0.2 lakh for a rainfall sander, the rest an estimate'),
  ('India', 'casting_investment_secondary_sand_coating',    'local_make',    60000,   150000,    400000, 0.50,  1.5,  3.0,  5.0,   2, NULL, true,  NULL, NULL, 'rank',  'estimate', 'Stucco sanders: fluidised bed Rs 0.6-1.2 lakh; one low ask of Rs 0.2 lakh for a rainfall sander, the rest an estimate'),
  ('India', 'casting_investment_robotic_assist',            'imported',       NULL,     NULL,      NULL, 0.40,  2.0,  4.0,  6.0,   5, NULL, true,  NULL, NULL, 'rank',  'derived',  'Six-axis robots of 165-700 kg payload are imported: the reference price landed in India. No Indian price was found for a shell-building cell'),
  ('India', 'casting_investment_drying',                    'local_make',   100000,   300000,    800000, 0.50,  2.0,  3.0,  5.0,   0, NULL, true,   6.0, NULL, 'rank',  'estimate', 'A shell drying area: racks, fans and a dehumidifier (estimate)'),
  -- De-waxing and firing
  ('India', 'casting_investment_steam_autoclave_de_waxing', 'local_make',  3500000,  7000000,  15000000, 0.40,  2.0,  4.0,  6.0, 420, NULL, true,  NULL, NULL, 'rank',  'derived',  'De-waxing boilerclaves, Indian makes: 900-1,000 mm, quick door, automatic cycle Rs 35-45 lakh; larger vessels are an estimate by size. Gas-fired: about 100 kg of steam an hour, 8 standard cubic metres of gas, in the consumables'),
  ('India', 'casting_investment_flash_fire_de_waxing',      'local_make',   800000,  1200000,   2000000, 0.40,  1.0,  2.0,  3.0, 600, NULL, true,  NULL, NULL, 'rank',  'estimate', 'Flash de-waxing is done in an ordinary gas-fired shell furnace in India; no furnace is sold for it by name. Priced as a shell furnace; about 12 standard cubic metres of gas an hour in the consumables'),
  ('India', 'casting_investment_mold_burnout',              'local_make',   500000,  1150000,   2000000, 0.40,  1.0,  2.0,  3.0, 600, NULL, true,  NULL, NULL, 'rank',  'derived',  'Gas-fired shell furnaces, Indian makes: one ask of Rs 11.5 lakh, gas batch furnaces of the size Rs 5-20 lakh. A foundry''s shell firing takes about 18 standard cubic metres of gas an hour: two thirds here, a third in preheating'),
  ('India', 'casting_investment_mold_preheating',           'local_make',   500000,  1150000,   2000000, 0.40,  1.0,  2.0,  3.0, 300, NULL, true,  NULL, NULL, 'rank',  'derived',  'Gas-fired shell furnaces, Indian makes: one ask of Rs 11.5 lakh, gas batch furnaces of the size Rs 5-20 lakh. A third of the shell firing''s gas (about 6 standard cubic metres an hour) in the consumables'),
  -- Melting and pouring: induction furnaces of 25-350 kg and vacuum casting furnaces in one class, a hundred times apart in price.
  ('India', 'casting_investment_metal_pouring',             'local_make',  1000000,  3000000, 258000000, 0.60, NULL, NULL,  NULL,  60, NULL, false, NULL, NULL, 'price', 'derived',  'Induction furnaces, Indian makes, about Rs 5,000-7,500 a kW: 100-150 kW Rs 7.5-15 lakh, 550 kW Rs 28 lakh. No Indian price was found for a production vacuum casting furnace: the dearest is the reference price landed in India'),
  -- Ceramic cores
  ('India', 'casting_investment_ceramic_core_making',       'local_make',  1500000,  3000000,   6000000, 0.40, NULL, NULL,  NULL,  10, NULL, true,  NULL, NULL, 'rank',  'estimate', 'Ceramic core injection presses: an Indian maker lists one without a price; taken at two to three times a wax press of the size (estimate)'),
  ('India', 'casting_investment_ceramic_core_extrusion',    'imported',       NULL,     NULL,      NULL, 0.40, NULL, NULL,  NULL,  10, NULL, true,  NULL, NULL, 'rank',  'derived',  'Ceramic core extruders: no Indian maker or price was found; the reference price landed in India'),
  ('India', 'casting_investment_ceramic_core_firing',       'local_make',   300000,   600000,   1500000, 0.45, NULL, NULL,  NULL,   5, NULL, true,  NULL, NULL, 'rank',  'derived',  'Chamber kilns to 1,200-1,300 C, 0.2-1 cubic metre: Rs 3-15 lakh from the asks for box furnaces of the size; power is the kiln''s own rating at a little under half load'),
  ('India', 'casting_investment_ceramic_leaching',          'local_make',   200000,   600000,   2000000, 0.45, NULL, NULL,  NULL,  20, NULL, true,  NULL, NULL, 'rank',  'estimate', 'Caustic leaching tanks for ceramic cores: no Indian price was found (estimate: a heated tank with hood Rs 2-8 lakh, a pressure vessel Rs 10-40 lakh)'),
  ('India', 'casting_investment_soluble_wax_leaching',      'local_make',    50000,   150000,    400000, 0.45,  2.0,  4.0,  8.0,  10, NULL, true,  NULL, NULL, 'rank',  'estimate', 'Leaching tanks for soluble wax: no Indian price was found (estimate from plastic acid tanks of Rs 0.3-2.5 lakh with a heater and agitation)'),
  -- After the pour
  ('India', 'casting_investment_cooling',                   'local_make',    20000,    50000,    100000, 0.40,  0.1,  0.2,  0.5,   0, NULL, true,   4.0, NULL, 'rank',  'estimate', 'A cooling floor: no machine of its own (estimate)'),
  ('India', 'casting_investment_knockout',                  'local_make',    30000,   200000,    400000, 0.40,  1.5,  2.0,  3.0,  10, NULL, true,  NULL, NULL, 'rank',  'derived',  'Shell knock-out hammers, Indian makes: one ask of Rs 0.3 lakh, foundry knock-out machines Rs 1.75-5 lakh; pneumatic, the compressor share is the power'),
  ('India', 'casting_investment_band_saw',                  'local_make',   460000,  2400000,   2400000, 0.40, NULL, NULL,  NULL,  40, NULL, true,  NULL, NULL, 'rank',  'derived',  'Band saws: double column Rs 4.6 lakh, a large automatic one Rs 24 lakh (one ask). Rajkot foundries mostly cut gates with gas or an abrasive wheel'),
  ('India', 'casting_investment_belt_sand',                 'local_make',    35000,    70000,    100000, 0.60,  1.0,  1.5,  2.2,  30, NULL, true,  NULL, NULL, 'rank',  'listed',   'Belt grinders, 2-5 HP, Indian makes: Rs 0.35-1.0 lakh'),
  ('India', 'casting_investment_chemical_etching',          'local_make',   300000,   700000,   1500000, 0.50,  3.0,  6.0, 12.0,  50, NULL, true,  NULL, NULL, 'rank',  'derived',  'Pickling lines built from Indian tanks (Rs 0.3-1.8 lakh each), a scrubber (Rs 2.5 lakh) and a hoist: Rs 3-15 lakh'),
  ('India', 'casting_investment_bench_operation',           'local_make',    20000,    50000,    100000, 0.40,  0.1,  0.2,  0.5,   0, NULL, true,   4.0, NULL, 'rank',  'estimate', 'A work bench (estimate)')
ON CONFLICT (location, machine_class) DO NOTHING;

UPDATE public.location_cost_parameters p
   SET rated_process_groups = p.rated_process_groups || ARRAY(
         SELECT g FROM unnest(ARRAY['Casting', 'Casting Investment']) AS g
          WHERE NOT (g = ANY (p.rated_process_groups)))
 WHERE p.location = 'India'
   AND NOT (p.rated_process_groups @> ARRAY['Casting', 'Casting Investment']);

SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

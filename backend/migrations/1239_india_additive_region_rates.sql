-- ============================================================================
-- Migration 1239: India's additive manufacturing machines rated per region
-- ============================================================================
-- Migrations 1225 to 1237 rate India's machines per region from Indian inputs, group by group. Additive Manufacturing (103 machines)
-- and Rapid Prototyping (25) still carried the reference's hour rates.
--
-- What this migration does:
--   1. Seeds the classes of the two groups (researched 2026-12-09; each row says how its figure was found). The build machines of
--      the reference (laser powder bed for metal, laser sintering, vat photopolymerisation, material jetting: EOS, Concept Laser,
--      3D Systems, Stratasys) are not made in India: they are the reference price landed in India, which sits inside the asks seen
--      for them (a 250 mm metal machine Rs 5 to 9 crore). The engine charges a build no energy of its own, so electricity is in the
--      hour rate; a metal machine's argon and filters are in its consumables. Powder, resin and support material are the engine's.
--   2. Adds what Indian bureaus and institutes charge for an hour of a metal powder bed machine (machine_rate_market_bands), so
--      machine_rate_market_check() covers the class.
--   3. Adds the two groups to the groups India rates and rates their machines in every region.
--
-- Not rated, and why: the hand stations with no machine price (breakoff, hand and power tool base removal, the default cleaning
-- station of Rapid Prototyping, "No Curing Needed"): they keep the reference's rate.
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
VALUES
  -- Build machines: imported
  ('India', 'metal_sintering',                   'imported',   NULL,   NULL,   NULL, 0.40,  2.0,  3.2,  8.0, 150, NULL, true, NULL, NULL, 'rank', 'derived',  'Laser powder bed machines for metal are imported: the reference price landed in India (asks seen for 250-280 mm machines: Rs 5-9 crore; Indian-made 300 mm machines Rs 2-3 crore are not the machines listed). A 250 mm machine draws 3.2 kW typical, 8.5 kW at most (maker''s data sheet). Argon and filters in the consumables (estimate). Service contracts run at 8-12% of the price a year, above the 3% this rate carries'),
  ('India', 'laser_sintering',                   'imported',   NULL,   NULL,   NULL, 0.50, NULL, NULL, NULL,  50, NULL, true, NULL, NULL, 'rank', 'derived',  'Industrial polymer laser sintering machines are imported: the reference price landed in India (few Indian asks: a 300 mm machine Rs 45 lakh, an Indian 500 mm machine Rs 1 crore). Power is the machine''s own rating at half load; nitrogen and filters in the consumables (estimate)'),
  ('India', 'rapid_prototyping_laser_sintering', 'imported',   NULL,   NULL,   NULL, 0.50, NULL, NULL, NULL,  50, NULL, true, NULL, NULL, 'rank', 'derived',  'Industrial polymer laser sintering machines are imported: the reference price landed in India. Power is the machine''s own rating at half load; nitrogen and filters in the consumables (estimate)'),
  ('India', 'resin_curing',                      'imported',   NULL,   NULL,   NULL, 0.50, NULL, NULL, NULL,  20, NULL, true, NULL, NULL, 'rank', 'derived',  'Large stereolithography machines of the reference''s makes are imported: the reference price landed in India (Chinese 600-1,400 mm machines are asked at Rs 55 lakh to 1.7 crore and are not the machines listed). Power is the machine''s own rating at half load'),
  ('India', 'rapid_prototyping_resin_curing',    'imported',   NULL,   NULL,   NULL, 0.50, NULL, NULL, NULL,  20, NULL, true, NULL, NULL, 'rank', 'derived',  'Large stereolithography machines of the reference''s makes are imported: the reference price landed in India. Power is the machine''s own rating at half load'),
  ('India', 'printing',                          'imported',   NULL,   NULL,   NULL, 0.50, NULL, NULL, NULL,  20, NULL, true, NULL, NULL, 'rank', 'derived',  'Material jetting machines are imported: the reference price landed in India (asks seen: Rs 68-75 lakh for the smallest current machine, Rs 1.5 and 4.5 crore for larger ones). Power is the machine''s own rating at half load'),
  ('India', 'rapid_prototyping_printing',        'imported',   NULL,   NULL,   NULL, 0.50, NULL, NULL, NULL,  20, NULL, true, NULL, NULL, 'rank', 'derived',  'Material jetting machines are imported: the reference price landed in India. Power is the machine''s own rating at half load'),
  ('India', 'part_curing',                       'imported',   NULL,   NULL,   NULL, 0.50, NULL, NULL, NULL,   5, NULL, true, NULL, NULL, 'rank', 'derived',  'Post-cure ovens of the printer makers: no Indian price was found; the reference price landed in India. Power is the oven''s own rating at half load'),
  ('India', 'rapid_prototyping_part_curing',     'imported',   NULL,   NULL,   NULL, 0.50, NULL, NULL, NULL,   5, NULL, true, NULL, NULL, 'rank', 'derived',  'Post-cure ovens of the printer makers: no Indian price was found; the reference price landed in India. Power is the oven''s own rating at half load'),
  -- Stations around the build: Indian makes
  ('India', 'cleaning',                          'local_make', 170000, 180000, 225000, 0.40,  4.0,  6.0, 15.0,  10, NULL, true, NULL, NULL, 'rank', 'listed',   'Pressure blast cabinets, Indian makes: Rs 1.7-2.25 lakh; the compressor is the power'),
  ('India', 'sieving',                           'local_make',  60000, 150000, 300000, 0.40,  0.1,  0.4,  0.8,   2, NULL, true, NULL, NULL, 'rank', 'estimate', 'A vibratory powder sieve: no price was found for an inert sieving station (estimate for a plain industrial sieve)'),
  ('India', 'powder_loading',                    'local_make',  50000, 150000, 300000, 0.40,  0.1,  0.2,  0.5,   0, NULL, true,  1.0, NULL, 'rank', 'estimate', 'An electric lifting trolley for powder containers (estimate)')
ON CONFLICT (location, machine_class) DO NOTHING;

UPDATE public.location_cost_parameters p
   SET rated_process_groups = p.rated_process_groups || ARRAY(
         SELECT g FROM unnest(ARRAY['Additive Manufacturing', 'Rapid Prototyping']) AS g
          WHERE NOT (g = ANY (p.rated_process_groups)))
 WHERE p.location = 'India'
   AND NOT (p.rated_process_groups @> ARRAY['Additive Manufacturing', 'Rapid Prototyping']);

-- ----------------------------------------------------------------------------
-- What an hour of a metal powder bed machine is charged at in India, operator included, powder apart.
-- ----------------------------------------------------------------------------
INSERT INTO public.machine_rate_market_bands (location, machine_class, currency, rate_low, rate_typical, rate_high, basis, source, as_of) VALUES
  ('India', 'metal_sintering', 'INR', 2500, 4000, 7100, 'derived', 'Metal powder bed printing: a national laboratory''s rate chart charges Rs 2,500 (academic) and Rs 4,000 (industry) a machine hour, powder by the user; bureaus'' prices per gram (Rs 50-150) come to Rs 3,200-7,100 an hour at 10-20 cubic centimetres an hour, powder included', '2026-12-09')
ON CONFLICT (location, machine_class) DO NOTHING;

SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

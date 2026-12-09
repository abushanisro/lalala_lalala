-- ============================================================================
-- Migration 1235: India's bar and tube machines rated per region
-- ============================================================================
-- Migrations 1225 to 1234 rate India's machining, forging, casting, sheet metal and moulding machines per region from Indian
-- inputs. India's Bar and Tube Fabrication machines (288: saws, tube and section benders, plate rolls, ironworkers, tube end
-- formers, tube lasers, cutting tables, aluminium extrusion presses with their billet heaters and die ovens) still carried the
-- reference's hour rates, worked out on the machines' USA prices.
--
-- What this migration does:
--   1. A class's consumables can be a range (location_machine_class_economics.consumables_low, consumables_high, with
--      consumables_per_hour the middle): a gas-fired billet heater burns with its size, from a 3.5 inch furnace to a 16 inch one,
--      and one figure for the class cannot hold both. The figure is read at the machine's place in its class, as its price and
--      running power are. Every class seeded before has no range: its rates do not move.
--   2. Seeds the bar and tube classes (researched 2026-12-09; each row says how its figure was found). A class that is the same
--      equipment as a sheet metal class (plate rolls, the press brake, the laser, plasma and oxy-fuel tables) takes that class's
--      row, so one machine has one price whichever group lists it. The cost engine charges a bar and tube part no energy of its
--      own, so electricity is in the hour rate, and the billet heater's gas is in its consumables at Rs 50 a standard cubic metre
--      (an estimate: no current industrial price was found).
--   3. Adds the group to the groups India rates and rates its machines in every region.
--
-- Not rated, and why: the two stock stations (bar_tube_fab_material_stock, bar_tube_fab_sheet_stock), which have no machine and no
-- rate in the reference.
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

ALTER TABLE public.location_machine_class_economics
  ADD COLUMN IF NOT EXISTS consumables_low numeric CHECK (consumables_low >= 0),
  ADD COLUMN IF NOT EXISTS consumables_high numeric CHECK (consumables_high >= 0);
COMMENT ON COLUMN public.location_machine_class_economics.consumables_low IS 'Consumables an hour of the smallest machine of the class, where they grow with the machine (a gas-fired heater); consumables_per_hour is then the middle machine''s. Null: one figure for the class.';
COMMENT ON COLUMN public.location_machine_class_economics.consumables_high IS 'Consumables an hour of the largest machine of the class; see consumables_low.';

-- ----------------------------------------------------------------------------
-- 1a. Classes that are the same equipment as a sheet metal class take its row (migration 1229).
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
SELECT e.location, t.machine_class, e.price_basis, e.price_low, e.price_typical, e.price_high, e.load_factor, e.running_kw_low, e.running_kw_typical,
       e.running_kw_high, e.consumables_per_hour, e.productive_hours, e.energy_in_rate, e.footprint_m2, e.labour_grade, e.placement, e.basis, e.source
  FROM (VALUES
         ('bar_tube_fab_2_roll_bending',    'roll_bending_2'),
         ('bar_tube_fab_3_roll_bending',    'roll_bending_3'),
         ('bar_tube_fab_4_roll_bending',    'roll_bending_4'),
         ('bar_tube_fab_bar_bend_brake',    'press_brake'),
         ('bar_tube_fab_sheet_laser_cut',   'fiber_laser'),
         ('bar_tube_fab_sheet_plasma_cut',  'plasma_cut'),
         ('bar_tube_fab_sheet_oxyfuel_cut', 'oxyfuel_cut')
       ) AS t(machine_class, as_class)
  JOIN public.location_machine_class_economics e ON e.location = 'India' AND e.machine_class = t.as_class
ON CONFLICT (location, machine_class) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 1b. The other classes: Indian prices (rupees: smallest / middle / largest machine of the class), running power, consumables.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_low, consumables_per_hour, consumables_high, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
VALUES
  -- Sawing
  ('India', 'bar_tube_fab_band_saw', 'local_make', 200000, 1600000, 10000000, 0.50, 1.0, 6.0, 15.0, NULL, 40, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Band saws, Indian makes: manual to 300 mm Rs 1.2-3.25 lakh, double column automatic 300-450 mm Rs 8.6-12.9 lakh, 500-650 mm Rs 10.2-19.5 lakh, 850-1,200 mm Rs 13-42.5 lakh; no price found for 1,500-2,000 mm (estimate Rs 0.6-1.8 crore). Blades in the consumables'),
  ('India', 'bar_tube_fab_circular_saw', 'local_make', 225000, 2000000, 6000000, 0.50, 1.0, 5.0, 9.0, NULL, 40, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Circular cold saws, Indian makes: semi-automatic Rs 2.25-8.8 lakh, automatic carbide saws for 70-100 mm Rs 9.5-34.5 lakh, 150 mm Rs 58-60 lakh. Blades in the consumables'),
  ('India', 'bar_tube_fab_reciprocating_saw', 'local_make', 60000, 190000, 500000, 0.50, 0.5, 1.0, 2.0, NULL, 10, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Power hacksaws, Indian makes: hydraulic 8-18 inch Rs 0.45-1.9 lakh, automatic Rs 5 lakh. The reference lists every machine of the class at one price, so each is costed as the middle one'),
  -- Bending
  ('India', 'bar_tube_fab_profile_cnc_bend', 'local_make', 1250000, 5200000, 25000000, 0.40, 1.5, 3.5, 9.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'CNC mandrel tube benders, Indian and China-sourced: to 38 mm Rs 6-21 lakh, 50-63 mm Rs 10-33 lakh, 76-114 mm Rs 24-60 lakh; no price found from 130 mm up (estimate Rs 0.9-2.5 crore)'),
  ('India', 'bar_tube_fab_rotary_draw_bending', 'local_make', 350000, 900000, 4500000, 0.40, 0.6, 1.5, 8.0, NULL, 5, NULL, NULL, true, 4.0, NULL, 'rank', 'listed', 'NC rotary draw benders, Indian makes: 25-50 mm Rs 1.1-6.5 lakh, 63-114 mm Rs 4.5-14.5 lakh, 150 mm Rs 16.5 lakh. The reference gives these machines no price, so each is costed as the middle one'),
  ('India', 'bar_tube_fab_compression_bending', 'local_make', 45000, 160000, 375000, 0.40, 0.6, 1.5, 3.5, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Compression and motorised tube benders for 25-50 mm, Indian makes: Rs 0.45-3.75 lakh'),
  ('India', 'bar_tube_fab_profile_3_roll_bend', 'local_make', 450000, 1250000, 6000000, 0.40, 0.6, 1.6, 8.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Section and profile bending machines: 75-100 mm sections, Indian makes, Rs 1.9-7 lakh, 125-150 mm Rs 5.5-15 lakh, imported Rs 10-27 lakh; no price found for a CNC aluminium profile bender (the largest is an estimate)'),
  -- Punching, shearing, end forming
  ('India', 'bar_tube_fab_punching', 'local_make', 700000, 1750000, 4000000, 0.30, 1.0, 2.0, 3.5, NULL, 10, NULL, NULL, true, 2.0, NULL, 'rank', 'derived', 'Hydraulic ironworkers, Indian makes: 60-80 t Rs 6.7-11.5 lakh, 90-120 t Rs 8.25-17.5 lakh; 150-250 t one ask of Rs 23.65 lakh, the rest an estimate (Rs 20-40 lakh)'),
  ('India', 'bar_tube_fab_shear', 'local_make', 120000, 775000, 1750000, 0.30, 1.0, 2.0, 3.5, NULL, 10, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Ironworkers used as bar shears, Indian makes: light 40-60 t Rs 1.2-4.5 lakh, 60-80 t Rs 6.7-11.5 lakh, 90-120 t Rs 8.25-17.5 lakh'),
  ('India', 'bar_tube_fab_expansion', 'local_make', 350000, 900000, 1500000, 0.40, 0.5, 1.5, 5.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Tube end forming machines, Indian makes: single station for 25-40 mm Rs 1.45-8 lakh, 50-100 mm or multi-station Rs 7-15 lakh'),
  ('India', 'bar_tube_fab_flanging', 'local_make', 350000, 900000, 1500000, 0.40, 0.5, 1.5, 5.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Tube end forming machines, Indian makes: single station for 25-40 mm Rs 1.45-8 lakh, 50-100 mm or multi-station Rs 7-15 lakh'),
  ('India', 'bar_tube_fab_flaring', 'local_make', 350000, 900000, 1500000, 0.40, 0.5, 1.5, 5.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Tube end forming machines, Indian makes: single station for 25-40 mm Rs 1.45-8 lakh, 50-100 mm or multi-station Rs 7-15 lakh'),
  ('India', 'bar_tube_fab_reduction', 'local_make', 350000, 900000, 1500000, 0.40, 0.5, 1.5, 5.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Tube end forming machines, Indian makes: single station for 25-40 mm Rs 1.45-8 lakh, 50-100 mm or multi-station Rs 7-15 lakh'),
  ('India', 'bar_tube_fab_bar_forming', 'local_make', 350000, 900000, 1500000, 0.40, 0.5, 1.5, 5.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Tube end forming machines, Indian makes: single station for 25-40 mm Rs 1.45-8 lakh, 50-100 mm or multi-station Rs 7-15 lakh'),
  ('India', 'bar_tube_fab_flattening', 'local_make', 150000, 500000, 1200000, 0.40, 0.5, 1.5, 4.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'No Indian machine is sold for this by name (the work is done on presses and ironworkers): a small hydraulic press or punch-type machine (estimate)'),
  ('India', 'bar_tube_fab_notching', 'local_make', 150000, 500000, 1200000, 0.40, 0.5, 1.5, 4.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'No Indian machine is sold for this by name (the work is done on presses and ironworkers): a small hydraulic press or punch-type machine (estimate)'),
  ('India', 'bar_tube_fab_slotting', 'local_make', 150000, 500000, 1200000, 0.40, 0.5, 1.5, 4.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'No Indian machine is sold for this by name (the work is done on presses and ironworkers): a small hydraulic press or punch-type machine (estimate)'),
  ('India', 'bar_tube_fab_knurling', 'local_make', 150000, 500000, 1200000, 0.40, 0.5, 1.5, 4.0, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'No Indian machine is sold for this by name (the work is done on presses and ironworkers): a small hydraulic press or punch-type machine (estimate)'),
  -- Cutting
  ('India', 'bar_tube_fab_tube_laser', 'local_make', 2200000, 3000000, 4000000, 0.50, 5.0, 11.0, 15.0, NULL, 120, NULL, 1250, true, NULL, NULL, 'rank', 'listed', 'Tube laser cutting machines, Indian makes and Chinese assemblies: 1.5 kW Rs 16-34 lakh, 3 kW Rs 20-40 lakh. Costed over the hours a job shop bills, as the sheet lasers; assist gas and nozzles in the consumables'),
  ('India', 'bar_tube_fab_plasma_cnc_cut', 'imported', NULL, NULL, NULL, 0.50, 25.0, 45.0, 70.0, NULL, 150, NULL, NULL, true, NULL, NULL, 'rank', 'derived', 'Beam coping and cutting lines: no Indian maker or price was found; the reference price landed in India'),
  ('India', 'bar_tube_fab_plasma_torch_cut', 'local_make', 25000, 65000, 190000, 0.40, 2.0, 4.0, 8.0, NULL, 60, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'Hand air-plasma cutters: Rs 0.25-1.9 lakh; electrodes and nozzles in the consumables'),
  ('India', 'bar_tube_fab_oxyfuel_torch_cut', 'local_make', 18000, 22000, 26000, 0.40, 0.1, 0.1, 0.1, NULL, 120, NULL, NULL, true, NULL, NULL, 'rank', 'listed', 'A hand oxy-fuel cutting set with regulators and hoses: Rs 18,000-26,000; oxygen and fuel gas in the consumables (estimate)'),
  -- Aluminium extrusion
  ('India', 'bar_tube_fab_extrusion', 'local_make', 6000000, 60000000, 1200000000, 0.30, NULL, NULL, NULL, NULL, 100, NULL, NULL, true, NULL, NULL, 'price', 'derived', 'Aluminium extrusion presses, Indian makes, about Rs 11,000-15,000 a tonne of force: 4 inch Rs 60-90 lakh, 5-6 inch Rs 0.73-1.6 crore, 7 inch Rs 2.0-3.2 crore; nothing above 1,800 t has a price (estimate: 8-10 inch Rs 4-10 crore, the largest Rs 120 crore). The press alone; power is its own rating at 30%'),
  ('India', 'bar_tube_fab_billet_preheat', 'local_make', 1000000, 9000000, 40000000, 0.50, NULL, NULL, NULL, 400, 1650, 5500, NULL, true, NULL, NULL, 'rank', 'derived', 'Gas billet and log heaters: 4-6 inch, Indian makes, Rs 10-50 lakh; 7-9 inch Rs 0.5-1.3 crore (a Chinese 7 inch log furnace with hot shear, landed); 10-16 inch an estimate (Rs 1.5-5 crore). Gas at about 22 standard cubic metres a tonne heated, in the consumables: 8, 33 and 110 cubic metres an hour for the smallest, the middle and the largest'),
  ('India', 'bar_tube_fab_die_preheat', 'local_make', 500000, 1000000, 2500000, 0.50, NULL, NULL, NULL, NULL, 5, NULL, NULL, true, NULL, NULL, 'rank', 'estimate', 'Die ovens: no Indian price was found (estimate from electric box furnaces of the size); power is the oven''s own rating at half load')
ON CONFLICT (location, machine_class) DO NOTHING;

UPDATE public.location_cost_parameters p
   SET rated_process_groups = p.rated_process_groups || ARRAY['Bar and Tube Fabrication']
 WHERE p.location = 'India'
   AND NOT ('Bar and Tube Fabrication' = ANY (p.rated_process_groups));

-- ----------------------------------------------------------------------------
-- 2. The rate function, with the consumables read at the machine's place where the class gives a range. Otherwise as migration
--    1230 left it.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_region_machine_rates(p_location text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  par      location_cost_parameters;
  v_fx     numeric;
  v_region text;
  changed  integer;
BEGIN
  SELECT * INTO par FROM location_cost_parameters WHERE location = p_location;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  SELECT region INTO v_region FROM cost_regions WHERE location = p_location AND is_default;

  v_fx := par.base_fx;
  IF to_regclass('public.exchange_rates') IS NOT NULL THEN
    EXECUTE 'SELECT rate FROM public.exchange_rates WHERE from_currency = ''USD'' AND to_currency = $1 AND is_active AND rate_type = ''budget''
              ORDER BY effective_date DESC LIMIT 1' INTO v_fx USING par.currency::text;
    v_fx := coalesce(nullif(v_fx, 0), par.base_fx);
  END IF;

  -- A machine's place in its class is its place among the machines of its own process group: a mill listed under another group
  -- does not move the machining centres' places.
  WITH class_prices AS (
    -- The reference prices a class spans, for the classes placed by price: the cheapest, the middle and the dearest priced machine.
    SELECT coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')) AS grp, m.machine_class,
           min(m.machine_price_usd) FILTER (WHERE m.machine_price_usd > 0) AS ref_low,
           (percentile_cont(0.5) WITHIN GROUP (ORDER BY m.machine_price_usd) FILTER (WHERE m.machine_price_usd > 0))::numeric AS ref_mid,
           max(m.machine_price_usd) FILTER (WHERE m.machine_price_usd > 0) AS ref_high
      FROM mhr_records m
     WHERE m.location = p_location AND m.organization_id IS NULL
     GROUP BY 1, 2
  ), machines AS (
    SELECT m.id, m.machine_price_usd, m.machine_power_kw, m.machine_length_mm, m.machine_width_mm, m.footprint_allowance_factor,
           coalesce(nullif(m.machine_life_yr, 0), 10) AS life,
           -- The person at the machine: the grade the location gives the class where it names one, else the machine's own.
           coalesce(e.labour_grade, nullif(substring(m.wage_grade from '^\d+'), '')::smallint) AS grade,
           e.price_basis, e.price_low, e.price_typical, e.price_high, e.load_factor, e.consumables_per_hour, e.consumables_low, e.consumables_high,
           e.running_kw_low, e.running_kw_typical, e.running_kw_high, e.energy_in_rate, e.footprint_m2, e.placement,
           coalesce(e.productive_hours, par.productive_hours) AS hours,
           CASE
             -- Placed by price: where the machine's reference price lies between the cheapest and the middle machine of its class
             -- (0 to 0.5) or the middle and the dearest (0.5 to 1), on a ratio scale, so a class that runs from a small machine to
             -- one a hundred times its price keeps each machine at its own size. A machine with no price is the typical one.
             WHEN e.placement = 'price' THEN
               CASE
                 WHEN coalesce(m.machine_price_usd, 0) <= 0 OR s.ref_high IS NOT DISTINCT FROM s.ref_low THEN NULL
                 WHEN m.machine_price_usd <= s.ref_mid THEN coalesce(0.5 * ln(m.machine_price_usd / s.ref_low) / nullif(ln(s.ref_mid / s.ref_low), 0), 0.5)
                 ELSE 0.5 + coalesce(0.5 * ln(m.machine_price_usd / s.ref_mid) / nullif(ln(s.ref_high / s.ref_mid), 0), 0)
               END
             ELSE (percent_rank() OVER (PARTITION BY coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')), m.machine_class ORDER BY m.machine_price_usd))::numeric
           END AS place,
           min(m.machine_price_usd) OVER (PARTITION BY coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')), m.machine_class) AS class_low,
           max(m.machine_price_usd) OVER (PARTITION BY coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')), m.machine_class) AS class_high
      FROM mhr_records m
      JOIN location_machine_class_economics e ON e.location = m.location AND e.machine_class = m.machine_class
      LEFT JOIN class_prices s ON s.grp = coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')) AND s.machine_class = m.machine_class
     WHERE m.location = p_location
       AND m.organization_id IS NULL
       AND coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')) = ANY (par.rated_process_groups)
  ), priced AS (
    SELECT x.*,
           CASE
             WHEN x.price_basis = 'imported' THEN nullif(x.machine_price_usd, 0) * par.base_fx * (1 + par.import_landed_pct / 100)
             -- One machine in the class, all at one price, or no reference price: the typical machine.
             WHEN x.machine_price_usd IS NULL OR x.class_high IS NOT DISTINCT FROM x.class_low OR x.place IS NULL THEN x.price_typical
             -- Placed by price: along the ratio between the range's ends, as the place was taken.
             WHEN x.placement = 'price' AND x.place <= 0.5 THEN x.price_low * power(x.price_typical / x.price_low, x.place / 0.5)
             WHEN x.placement = 'price' THEN x.price_typical * power(x.price_high / x.price_typical, (x.place - 0.5) / 0.5)
             WHEN x.place <= 0.5 THEN x.price_low + (x.price_typical - x.price_low) * x.place / 0.5
             ELSE x.price_typical + (x.price_high - x.price_typical) * (x.place - 0.5) / 0.5
           END AS price,
           -- The power drawn while running: the class's own figure at the machine's place in the class, else rated power x load factor.
           CASE
             WHEN x.running_kw_typical IS NULL THEN coalesce(x.machine_power_kw, 0) * x.load_factor
             WHEN x.machine_price_usd IS NULL OR x.class_high IS NOT DISTINCT FROM x.class_low OR x.place IS NULL THEN x.running_kw_typical
             WHEN x.placement = 'price' AND x.place <= 0.5 THEN x.running_kw_low * power(x.running_kw_typical / x.running_kw_low, x.place / 0.5)
             WHEN x.placement = 'price' THEN x.running_kw_typical * power(x.running_kw_high / x.running_kw_typical, (x.place - 0.5) / 0.5)
             WHEN x.place <= 0.5 THEN x.running_kw_low + (x.running_kw_typical - x.running_kw_low) * x.place / 0.5
             ELSE x.running_kw_typical + (x.running_kw_high - x.running_kw_typical) * (x.place - 0.5) / 0.5
           END AS running_kw,
           -- The consumables an hour: one figure for the class, or, where the class gives a range (a gas-fired heater burns with its
           -- size), the figure at the machine's place in the class, read as its price is.
           CASE
             WHEN x.consumables_low IS NULL OR x.consumables_high IS NULL THEN x.consumables_per_hour
             WHEN x.machine_price_usd IS NULL OR x.class_high IS NOT DISTINCT FROM x.class_low OR x.place IS NULL THEN x.consumables_per_hour
             WHEN x.placement = 'price' AND x.place <= 0.5 THEN x.consumables_low * power(x.consumables_per_hour / x.consumables_low, x.place / 0.5)
             WHEN x.placement = 'price' THEN x.consumables_per_hour * power(x.consumables_high / x.consumables_per_hour, (x.place - 0.5) / 0.5)
             WHEN x.place <= 0.5 THEN x.consumables_low + (x.consumables_per_hour - x.consumables_low) * x.place / 0.5
             ELSE x.consumables_per_hour + (x.consumables_high - x.consumables_per_hour) * (x.place - 0.5) / 0.5
           END AS consumables
      FROM machines x
  ), parts AS (
    SELECT p.id, r.region, p.price, p.grade,
           p.price * (1 + par.installation_pct / 100) * (1 - par.salvage_pct / 100) / p.life / p.hours AS depreciation,
           p.price * (1 + par.installation_pct / 100) * (1 + par.salvage_pct / 100) / 2 * par.capital_rate_pct / 100 / p.hours AS interest,
           p.price * par.maintenance_pct / 100 / p.hours AS maintenance,
           p.price * par.insurance_pct / 100 / p.hours AS insurance,
           -- The machine's own footprint; where the reference gives it none, the footprint of a typical machine of its class.
           coalesce(nullif(p.machine_length_mm * p.machine_width_mm / 1000000.0, 0), p.footprint_m2, 0) * least(coalesce(nullif(p.footprint_allowance_factor, 0), par.space_allowance), par.space_allowance)
             * c.rent_per_m2_month * 12 / p.hours AS space,
           -- A class whose energy the cost engine charges by the kWh (a melting furnace) carries none in its hour rate.
           CASE WHEN p.energy_in_rate THEN p.running_kw * c.electricity_per_kwh ELSE 0 END AS energy,
           p.consumables AS consumables
      FROM priced p
      JOIN cost_regions r ON r.location = p_location
      JOIN region_cost_inputs c ON c.location = r.location AND c.region = r.region
     WHERE p.price IS NOT NULL
  ), rated AS (
    SELECT q.id, q.region, q.price, q.grade,
           round(q.depreciation + q.interest + q.maintenance + q.insurance + q.space + q.energy + q.consumables, 2) AS direct,
           jsonb_build_object('depreciation', round(q.depreciation, 2), 'interest', round(q.interest, 2), 'maintenance', round(q.maintenance, 2),
                              'insurance', round(q.insurance, 2), 'space', round(q.space, 2), 'energy', round(q.energy, 2),
                              'consumables', round(q.consumables, 2)) AS components
      FROM parts q
  )
  INSERT INTO machine_region_rates (machine_id, region, currency, machine_price, direct_rate, indirect_rate, labour_rate, components)
  SELECT t.id, t.region, par.currency, round(t.price, 2), t.direct, round(t.direct * par.shop_overhead_pct / 100, 2), l.rate_per_hour, t.components
    FROM rated t
    LEFT JOIN region_labour_rates l ON l.location = p_location AND l.region = t.region AND l.wage_grade = t.grade
  ON CONFLICT (machine_id, region) DO UPDATE
     SET currency = EXCLUDED.currency, machine_price = EXCLUDED.machine_price, direct_rate = EXCLUDED.direct_rate,
         indirect_rate = EXCLUDED.indirect_rate, labour_rate = EXCLUDED.labour_rate, components = EXCLUDED.components, computed_at = now()
   WHERE (machine_region_rates.machine_price, machine_region_rates.direct_rate, machine_region_rates.indirect_rate,
          machine_region_rates.labour_rate, machine_region_rates.components)
         IS DISTINCT FROM (EXCLUDED.machine_price, EXCLUDED.direct_rate, EXCLUDED.indirect_rate, EXCLUDED.labour_rate, EXCLUDED.components);

  -- The default state is what a part that names no state is costed at, and what HR Rates shows: in USD, as every reader expects.
  WITH usd AS (
    SELECT g.machine_id,
           round(g.direct_rate / v_fx, 4) AS direct,
           round(g.indirect_rate / v_fx, 4) AS indirect,
           round(g.labour_rate / v_fx, 4) AS labour,
           g.machine_price, g.machine_rate, g.labour_rate
      FROM machine_region_rates g
     WHERE g.region = v_region
       AND EXISTS (SELECT 1 FROM mhr_records m WHERE m.id = g.machine_id AND m.location = p_location AND m.organization_id IS NULL)
  )
  UPDATE mhr_records m
     SET direct_overhead_rate                    = u.direct,
         indirect_overhead_rate                  = u.indirect,
         benchmark_direct_overhead_rate_usd_hr   = u.direct,
         benchmark_indirect_overhead_rate_usd_hr = u.indirect,
         total_machine_hour_rate                 = u.direct + u.indirect,
         mhr_usd_per_hour                        = u.direct + u.indirect,
         manual_mhr_value                        = CASE WHEN m.manual_mhr_value IS NULL THEN NULL ELSE u.direct + u.indirect END,
         fully_burdened_local_per_hr             = CASE WHEN m.fully_burdened_local_per_hr IS NULL THEN NULL ELSE u.direct + u.indirect END,
         usd_lhr_total                           = coalesce(u.labour, m.usd_lhr_total),
         usd_labor_rate_per_hr                   = coalesce(u.labour, m.usd_labor_rate_per_hr),
         benchmark_labor_rate_usd_hr             = coalesce(u.labour, m.benchmark_labor_rate_usd_hr),
         mhr_source                              = 'calculated',
         specs                                   = coalesce(m.specs, '{}'::jsonb) || jsonb_build_object(
           'rate_basis', 'Calculated from Indian inputs for ' || v_region || ': depreciation, interest, maintenance, insurance, space, energy, consumables and shop overhead',
           'rate_region', v_region,
           'machine_price_local', u.machine_price,
           'machine_rate_local', u.machine_rate,
           'labour_rate_local', u.labour_rate,
           'rate_currency', par.currency::text,
           'rate_fx', v_fx),
         updated_at                              = now()
    FROM usd u
   WHERE m.id = u.machine_id
     -- Changed when the figures in the location's currency, the state or the exchange rate they were written at changed.
     AND (m.specs ->> 'rate_region', (m.specs ->> 'machine_price_local')::numeric, (m.specs ->> 'machine_rate_local')::numeric,
          (m.specs ->> 'labour_rate_local')::numeric, (m.specs ->> 'rate_fx')::numeric)
         IS DISTINCT FROM (v_region, u.machine_price, u.machine_rate, u.labour_rate, v_fx);
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_region_machine_rates(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_region_machine_rates(text) TO service_role;

-- ----------------------------------------------------------------------------
-- 3. Rate the bar and tube machines in every region and write the default region to mhr_records.
-- ----------------------------------------------------------------------------
SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

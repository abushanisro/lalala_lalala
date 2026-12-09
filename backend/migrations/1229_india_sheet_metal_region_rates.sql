-- ============================================================================
-- Migration 1229: India's sheet metal machines rated per region
-- ============================================================================
-- Migrations 1225, 1226 and 1228 rate India's machining, forging and casting machines per region from Indian inputs. India's 311 sheet
-- metal machines still carried the reference's hour rates, worked out on the machines' USA prices (a 6 kW fiber laser at about
-- Rs 3,460 an hour for the machine alone), and the HR Rates page said so: "not rated by state yet".
--
-- What this migration does:
--   1. Seeds the Indian price range, running power and consumables of the sheet metal classes (researched 2026-12-09: marketplace
--      asking prices dated 5-9 Dec 2026; "estimate" where no Indian price was found) and adds Sheet Metal to the groups India rates.
--      The cost engine charges a sheet metal part no electricity and no assist gas of its own, so both are in the hour rate. A
--      waterjet's garnet and nozzle wear are charged per part by the engine and are NOT in its rate.
--   2. The reference gives India's sheet metal machines no footprint, so they were charged no floor space: a class can now name
--      the footprint of a typical machine (location_machine_class_economics.footprint_m2), used where the machine has none.
--   3. Eight India presses (4 standard, 4 tandem) have no machine class although their USA twins have one, so the engine never
--      picked them: they take their twin's class. The 24 presses with no class in the USA either are left as they are.
--   4. Adds what Indian sheet metal shops ask for an hour where they quote by the hour (laser, turret punching, waterjet,
--      plasma) to machine_rate_market_bands, so machine_rate_market_check() covers them. Bending, shearing and press
--      work are quoted per kilogram, per metre or per stroke: they have no hourly range and are held against the reference check.
--      So are the 3D laser cells: the hourly asks found are for tube lasers, which are other machines.
--
-- These machines are costed over the hours a job shop bills, not the 5,040 machine hours migration 1228 gives a machining shop: an
-- hour of laser, plasma or waterjet cutting is charged for the time the machine cuts, which listings put at 35-50% of the time it is
-- manned (1,250 hours a year; 1,150 for a waterjet), a turret punch bills about 1,800, and a combination machine bought abroad is
-- run 6,000 (too costly to stand), as migration 1228 set for every class bought abroad. Everything else is as migration 1228 has it:
-- the person at the machine is paid by the month over 208 hours, installation is 5% of the price and maintenance 3% a year.
-- The figures were arrived at against the two checks: a first trial flagged a laser-punch dearer than in the USA, a turret punch
-- above the market and a tube laser and a waterjet below it; after migration 1228 lowered labour, the turret punch and the waterjet
-- fell just under their ranges in the cheapest regions, which is what set their hours. With these, every class of every region is
-- inside its market range and none is dearer than in the USA.
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

ALTER TABLE public.location_machine_class_economics
  ADD COLUMN IF NOT EXISTS footprint_m2 numeric(8,2) CHECK (footprint_m2 > 0);
COMMENT ON COLUMN public.location_machine_class_economics.footprint_m2 IS 'The floor a typical machine of the class stands on, in square metres: charged (times the space allowance) for a machine whose own length and width the reference does not give.';

-- ----------------------------------------------------------------------------
-- 1. Eight India presses take the machine class of their USA twin (same category and name).
-- ----------------------------------------------------------------------------
UPDATE public.mhr_records i
   SET machine_class = u.machine_class, updated_at = now()
  FROM public.mhr_records u
 WHERE i.location = 'India' AND i.organization_id IS NULL AND i.process_group = 'Sheet Metal' AND i.machine_class IS NULL
   AND u.location = 'USA' AND u.organization_id IS NULL AND u.process_group = 'Sheet Metal' AND u.machine_class IN ('standard_press', 'tandem_press')
   AND u.machine_name = i.machine_name
   AND split_part(u.benchmark_source_key, ':', 1) = split_part(i.benchmark_source_key, ':', 1);

-- ----------------------------------------------------------------------------
-- 2. Sheet metal classes: Indian prices (rupees, low / typical / high by size), running power, consumables an hour, footprint.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, basis, source)
VALUES
  ('India', 'fiber_laser',           'local_make', 1600000,  2700000,  8000000, 0.50,  5.0, 11.0, 38.0, 120, 1250, true, 27.0, 'listed',   'Fiber laser cutting machines, 3015 bed, Indian and China-sourced makes: 1-2 kW Rs 16-30 lakh, 3-4 kW Rs 20-45 lakh, 6 kW Rs 25.5-55 lakh, 12 kW Rs 65-120 lakh. Consumables: assist gas, nozzles and lenses'),
  ('India', 'co2_laser',             'local_make', 1500000,  3500000,  7000000, 0.60, 25.0, 35.0, 45.0, 200, 1250, true, 27.0, 'estimate', 'CO2 laser cutting machines are not sold new in India: used imports, about Rs 15-70 lakh (estimate). Consumables: laser gas, assist gas, optics'),
  ('India', 'laser_3d',              'local_make', 2000000,  5000000,  8500000, 0.50,  5.0, 12.0, 24.0, 120, 1250, true, 24.0, 'listed',   '3D and tube laser cutting machines: tube lasers 3 kW Rs 20-40 lakh and 6 kW Rs 58-85 lakh, a 3D robot cell Rs 85 lakh; the reference''s machines are 3D cells, so the typical one is above a tube laser'),
  ('India', 'laser_punch',           'imported',      NULL,     NULL,     NULL, 0.40, 10.0, 15.0, 25.0, 120, 6000, true, 40.0, 'derived',  'Laser-punch combination machines: none is listed in India; the reference price landed in India. Too costly to stand: run two to three shifts'),
  ('India', 'plasma_punch',          'imported',      NULL,     NULL,     NULL, 0.40, 15.0, 25.0, 36.0, 150, 6000, true, 40.0, 'derived',  'Plasma-punch combination machines: none is listed in India; the reference price landed in India. Too costly to stand: run two to three shifts'),
  ('India', 'turret_punch',          'local_make', 1500000,  3500000, 15000000, 0.40,  3.0,  4.5,  7.0,  30, 1800, true, 30.0, 'listed',   'CNC turret punch presses 20-30 t: used Amada and Muratec Rs 15-60 lakh (what most job shops run: the typical one), new Rs 24-150 lakh; servo-electric, 27 kVA connected'),
  ('India', 'press_brake',           'local_make',  500000,  2200000,  6500000, 0.40,  2.5,  3.5, 13.0,  10, NULL, true, 12.0, 'listed',   'Hydraulic press brakes, Indian makes: NC 40-100 t Rs 5-15 lakh, CNC 80-100 t Rs 14-27 lakh, CNC 160-200 t Rs 27-45 lakh, 400-500 t Rs 47-90 lakh'),
  ('India', 'shear',                 'local_make',  350000,   650000,  2200000, 0.40,  2.0,  5.0, 12.0,  10, NULL, true, 10.0, 'listed',   'Hydraulic and NC guillotine shears, Indian makes: 3 m x 6 mm Rs 3.5-12 lakh, 3 m x 10 mm Rs 6.5-20 lakh, 16 mm Rs 12-35 lakh'),
  ('India', 'standard_press',        'local_make',  300000,  1500000,  3200000, 0.40,  3.0,  9.0, 18.0,  10, NULL, true, 10.0, 'listed',   'Power presses, Indian makes: 60-100 t Rs 3-12 lakh, 150-250 t Rs 10-32 lakh'),
  ('India', 'tandem_press',          'imported',      NULL,     NULL,     NULL, 0.40, 20.0, 40.0, 100.0, 20, 6000, true, 60.0, 'derived',  'Tandem press lines: none is listed in India; the reference price landed in India'),
  ('India', 'progressive_die_press', 'local_make', 1500000,  7500000, 25000000, 0.40,  9.0, 13.0, 40.0,  20, NULL, true, 20.0, 'estimate', 'Straight-side presses for progressive dies: a 250 t Taiwanese press is Rs 48-100 lakh; no price was found for 500-1,000 t (estimate)'),
  ('India', 'plasma_cut',            'local_make',  450000,  2600000,  3900000, 0.60, 20.0, 28.0, 36.0, 150, 1250, true, 20.0, 'listed',   'CNC plasma cutting tables, Indian makes: 100 A Rs 4.5-12.5 lakh, 200 A Rs 15-39 lakh. Consumables: electrodes, nozzles, gas'),
  ('India', 'oxyfuel_cut',           'local_make',  650000,  1200000,  2600000, 0.40,  1.0,  2.0,  4.0, 250, NULL, true, 20.0, 'listed',   'CNC oxy-fuel gantry cutting machines: Rs 6.5-26 lakh. Consumables: oxygen and fuel gas'),
  ('India', 'waterjet',              'local_make', 3000000,  4500000,  7500000, 0.60, 15.0, 32.0, 65.0, 100, 1150, true, 20.0, 'listed',   'Abrasive waterjet cutting machines, Indian-built: Rs 30-75 lakh, pumps 15-37 kW. Consumables: seals and orifices only: the engine charges garnet and nozzle wear per part'),
  ('India', 'roll_bending_2',        'local_make',  240000,   500000,  1000000, 0.40,  1.0,  2.0,  4.0,  10, NULL, true,  6.0, 'estimate', 'Two-roll bending machines: no Indian price found; priced as light mechanical plate rolls (estimate)'),
  ('India', 'roll_bending_3',        'local_make',  240000,  2100000,  3500000, 0.40,  1.0,  5.0, 12.0,  10, NULL, true, 10.0, 'listed',   'Three-roll plate bending machines, Indian makes: 6 mm mechanical Rs 2.4-8 lakh, 16-25 mm pre-pinch Rs 7.5-35 lakh'),
  ('India', 'roll_bending_4',        'local_make', 1000000,  4000000, 15000000, 0.40,  3.0,  8.0, 20.0,  10, NULL, true, 12.0, 'estimate', 'Four-roll plate bending machines: no Indian price found (estimate from three-roll prices)'),
  ('India', 'cut_to_length',         'local_make', 6200000, 10000000, 17000000, 0.40, 15.0, 30.0, 55.0,  20, NULL, true, 60.0, 'listed',   'Cut-to-length lines, 12 mm class, Indian makes: Rs 62-170 lakh; power is an estimate'),
  ('India', 'router_2axis',          'local_make',  400000,   800000,  2000000, 0.40,  3.0,  5.0,  9.0,  20, NULL, true, 10.0, 'estimate', 'CNC routers for sheet: no price was researched (estimate)'),
  ('India', 'deburring',             'local_make',   15000,    25000,   650000, 0.40,  0.5,  1.0,  5.0,  30, NULL, true,  4.0, 'listed',   'Deslagging by hand tools (the reference''s machines), to a belt deburring machine at Rs 6.5 lakh and up')
ON CONFLICT (location, machine_class) DO NOTHING;

UPDATE public.location_cost_parameters
   SET rated_process_groups = array_append(rated_process_groups, 'Sheet Metal')
 WHERE location = 'India' AND NOT ('Sheet Metal' = ANY (rated_process_groups));

-- ----------------------------------------------------------------------------
-- 3. The rate function, with the class's footprint for a machine that has none of its own. Otherwise as migration 1228 left it.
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
  WITH machines AS (
    SELECT m.id, m.machine_price_usd, m.machine_power_kw, m.machine_length_mm, m.machine_width_mm, m.footprint_allowance_factor,
           coalesce(nullif(m.machine_life_yr, 0), 10) AS life,
           -- The person at the machine: the grade the location gives the class where it names one, else the machine's own.
           coalesce(e.labour_grade, nullif(substring(m.wage_grade from '^\d+'), '')::smallint) AS grade,
           e.price_basis, e.price_low, e.price_typical, e.price_high, e.load_factor, e.consumables_per_hour,
           e.running_kw_low, e.running_kw_typical, e.running_kw_high, e.energy_in_rate, e.footprint_m2,
           coalesce(e.productive_hours, par.productive_hours) AS hours,
           (percent_rank() OVER (PARTITION BY coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')), m.machine_class ORDER BY m.machine_price_usd))::numeric AS place,
           min(m.machine_price_usd) OVER (PARTITION BY coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')), m.machine_class) AS class_low,
           max(m.machine_price_usd) OVER (PARTITION BY coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')), m.machine_class) AS class_high
      FROM mhr_records m
      JOIN location_machine_class_economics e ON e.location = m.location AND e.machine_class = m.machine_class
     WHERE m.location = p_location
       AND m.organization_id IS NULL
       AND coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')) = ANY (par.rated_process_groups)
  ), priced AS (
    SELECT x.*,
           CASE
             WHEN x.price_basis = 'imported' THEN nullif(x.machine_price_usd, 0) * par.base_fx * (1 + par.import_landed_pct / 100)
             -- One machine in the class, all at one price, or no reference price: the typical machine.
             WHEN x.machine_price_usd IS NULL OR x.class_high IS NOT DISTINCT FROM x.class_low THEN x.price_typical
             WHEN x.place <= 0.5 THEN x.price_low + (x.price_typical - x.price_low) * x.place / 0.5
             ELSE x.price_typical + (x.price_high - x.price_typical) * (x.place - 0.5) / 0.5
           END AS price,
           -- The power drawn while running: the class's own figure at the machine's place in the class, else rated power x load factor.
           CASE
             WHEN x.running_kw_typical IS NULL THEN coalesce(x.machine_power_kw, 0) * x.load_factor
             WHEN x.machine_price_usd IS NULL OR x.class_high IS NOT DISTINCT FROM x.class_low THEN x.running_kw_typical
             WHEN x.place <= 0.5 THEN x.running_kw_low + (x.running_kw_typical - x.running_kw_low) * x.place / 0.5
             ELSE x.running_kw_typical + (x.running_kw_high - x.running_kw_typical) * (x.place - 0.5) / 0.5
           END AS running_kw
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
           p.consumables_per_hour AS consumables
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
-- 4. What Indian sheet metal shops ask for an hour, operator included, where they quote by the hour (2026 listings).
-- ----------------------------------------------------------------------------
INSERT INTO public.machine_rate_market_bands (location, machine_class, currency, rate_low, rate_typical, rate_high, basis, source, as_of) VALUES
  ('India', 'fiber_laser',  'INR',  800, 2200, 5000, 'listed',   'Fiber laser cutting job work per billed hour: 1-2 kW Rs 800-2,000, 3-4 kW Rs 1,500-2,700, 6 kW and above Rs 2,400-5,000 (Pune Rs 900-2,500, Coimbatore Rs 800-2,000, Faridabad Rs 1,500-2,700, Hyderabad Rs 2,000)', '2026-12-09'),
  ('India', 'co2_laser',    'INR', 1000, 2500, 3000, 'listed',   'CO2 laser cutting: Rs 2,500 an hour at an institute (industry rate, GST extra); few shops still quote it', '2026-12-09'),
  ('India', 'turret_punch', 'INR',  700,  900, 1200, 'listed',   'CNC turret punching job work: Rs 700-1,200 an hour (two asks; Bengaluru Rs 700)', '2026-12-09'),
  ('India', 'waterjet',     'INR', 1500, 2500, 4500, 'derived',  'Abrasive waterjet cutting job work is asked at Rs 2,000-5,000 an hour with the abrasive; less about Rs 500 an hour of garnet, which the engine charges per part and the calculated rate leaves out', '2026-12-09'),
  ('India', 'plasma_cut',   'INR',  600, 1500, 2000, 'estimate', 'CNC plasma cutting is quoted by the kilogram (Rs 5-90); an institute charges Rs 1,500 an hour', '2026-12-09')
ON CONFLICT (location, machine_class) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 5. Rate the sheet metal machines in every region and write the default region to mhr_records.
-- ----------------------------------------------------------------------------
SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

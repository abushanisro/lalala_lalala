-- ============================================================================
-- Migration 1226: India's regions by city (Pune, Coimbatore), and forging and casting machines rated per region
-- ============================================================================
-- Migration 1225 rated India's Machining and Stock Machining machines per region from Indian inputs. Asked for next:
-- Coimbatore as a region of its own, Pune shown by name, and the same for forging and casting.
--
-- What was wrong before this migration:
--   * A region was listed by its state ("Maharashtra") although its figures are those of one cluster (Pune).
--   * India's forging machines (migration 1049) and die casting machines carried the reference's hour rates, worked out on
--     the machines' USA prices.
--   * India had no sand casting machine the cost engine reads (the engine looks up classes sand_casting_*; only the USA
--     has them), so a sand casting made in India found no machine on any step.
--   * India had no row in location_electricity_prices, so the melting energy of a sand or investment casting made in India
--     was charged as zero (the engine says so in a note).
--
-- What this migration does:
--   1. Names every region by its cluster's city with the state in brackets, and adds Coimbatore (Tamil Nadu) with its own
--      wages and rent (researched 2026-12-09) at Tamil Nadu's tariff.
--   2. Lets a location list the process groups it rates (location_cost_parameters.rated_process_groups) and lets a class
--      keep energy out of its hour rate where the engine charges it by the kWh (location_machine_class_economics
--      .energy_in_rate): apply_region_machine_rates reads both.
--   3. Seeds the Indian price range and running power of the forging, sand casting and die casting classes, adds India's
--      sand casting machines as twins of the USA rows, and rates all of them in every region.
--   4. Adds India's electricity price for energy charged by the kWh (the default region's tariff).
--   5. Keeps what Indian forge shops and foundries ask per kilogram (process_market_prices) as the range a costed part is
--      checked against, and adds machine_rate_reference_check(): no machine made and run in India should cost more an
--      hour than the same machine in the reference location.
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Regions by city, and Coimbatore
-- ----------------------------------------------------------------------------
UPDATE public.cost_regions r SET name = v.name
  FROM (VALUES
    ('Maharashtra',   'Pune (Maharashtra)'),
    ('Karnataka',     'Bengaluru (Karnataka)'),
    ('Tamil Nadu',    'Chennai (Tamil Nadu)'),
    ('Gujarat',       'Ahmedabad and Rajkot (Gujarat)'),
    ('Haryana',       'Faridabad and Gurugram (Haryana)'),
    ('Delhi',         'Delhi NCR'),
    ('Telangana',     'Hyderabad (Telangana)'),
    ('Punjab',        'Ludhiana (Punjab)'),
    ('Uttar Pradesh', 'Noida and Ghaziabad (Uttar Pradesh)')
  ) AS v(region, name)
 WHERE r.location = 'India' AND r.region = v.region AND r.name IS DISTINCT FROM v.name;

INSERT INTO public.cost_regions (location, region, name, state, cluster, is_default) VALUES
  ('India', 'Coimbatore', 'Coimbatore (Tamil Nadu)', 'Tamil Nadu', 'Coimbatore (Ganapathy, Peelamedu, SIDCO Kurichi, Arasur)', false)
ON CONFLICT (location, region) DO NOTHING;

-- Power: Tamil Nadu's tariff applies; nothing in it is specific to Coimbatore. Rent: listings run Rs 10-32 a square foot a
-- month (outer clusters 10-20, the city 17-35); the middle, Rs 16, is Rs 172 a square metre.
INSERT INTO public.region_cost_inputs (location, region, currency, electricity_per_kwh, electricity_basis, electricity_source,
                                       rent_per_m2_month, rent_basis, rent_source, as_of)
SELECT 'India', 'Coimbatore', 'INR', c.electricity_per_kwh, c.electricity_basis, c.electricity_source,
       172, 'listed', 'Coimbatore industrial shed listings, 2026: Rs 10-32 a sq ft a month (Arasur, Malumichampatti Rs 10-20; Ganapathy, Peelamedu Rs 17-35), middle Rs 16', DATE '2026-12-09'
  FROM public.region_cost_inputs c
 WHERE c.location = 'India' AND c.region = 'Tamil Nadu'
ON CONFLICT (location, region) DO NOTHING;

-- Wages: what the role is paid in Coimbatore, or Tamil Nadu's Zone A minimum wage (Coimbatore Corporation) where that is higher.
-- The roles, on-costs and hours are those of every region.
INSERT INTO public.region_labour_rates (location, region, wage_grade, role, currency, gross_per_month, burden_pct, productive_hours, basis, source, as_of)
SELECT h.location, 'Coimbatore', h.wage_grade, h.role, h.currency, greatest(w.market, w.minimum), h.burden_pct, h.productive_hours, 'derived',
       CASE WHEN w.minimum > w.market
            THEN 'The state minimum wage for the category (Tamil Nadu Zone A, Rs ' || w.minimum || '): above what job ads offer the role in Coimbatore (Rs ' || w.market || ')'
            ELSE 'What the role is paid: Coimbatore CNC operator Rs 18,208 (Indeed average, 2026), experienced CNC and VMC operator Rs 18,000-25,000, helper Rs 15,500-17,000 (2026 job ads); above the Tamil Nadu Zone A minimum wage (Rs ' || w.minimum || ')'
       END, DATE '2026-12-09'
  FROM public.region_labour_rates h
  JOIN (VALUES (0, 15600, 15505), (1, 16300, 15880), (2, 17000, 15880), (3, 18200, 16105), (4, 19500, 16105), (5, 21500, 16105)) AS w(grade, market, minimum)
    ON w.grade = h.wage_grade
 WHERE h.location = 'India' AND h.region = 'Hosur'
ON CONFLICT (location, region, wage_grade) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. Which process groups a location rates, and energy the engine charges by the kWh
-- ----------------------------------------------------------------------------
ALTER TABLE public.location_cost_parameters
  ADD COLUMN IF NOT EXISTS rated_process_groups text[] NOT NULL DEFAULT ARRAY['Machining', 'Stock Machining'];
COMMENT ON COLUMN public.location_cost_parameters.rated_process_groups IS 'The process groups whose reference machines are rated per region from the location''s own inputs. A machine of another group keeps its stored rate.';

ALTER TABLE public.location_machine_class_economics
  ADD COLUMN IF NOT EXISTS energy_in_rate boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.location_machine_class_economics.energy_in_rate IS 'False for a class whose energy the cost engine charges by the kWh from location_electricity_prices (a melting furnace): its hour rate then carries no energy, or the energy would be charged twice.';

UPDATE public.location_cost_parameters
   SET rated_process_groups = ARRAY['Machining', 'Stock Machining', 'Forging', 'Sand Casting', 'Die Casting']
 WHERE location = 'India' AND rated_process_groups IS DISTINCT FROM ARRAY['Machining', 'Stock Machining', 'Forging', 'Sand Casting', 'Die Casting'];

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
           nullif(substring(m.wage_grade from '^\d+'), '')::smallint AS grade,
           e.price_basis, e.price_low, e.price_typical, e.price_high, e.load_factor, e.consumables_per_hour,
           e.running_kw_low, e.running_kw_typical, e.running_kw_high, e.energy_in_rate,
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
           coalesce(p.machine_length_mm * p.machine_width_mm / 1000000.0, 0) * least(coalesce(nullif(p.footprint_allowance_factor, 0), par.space_allowance), par.space_allowance)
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
-- 3a. Casting classes: what the equipment costs in India and the power it draws while running (researched 2026-12-09:
--     marketplace asking prices dated 6-8 Dec 2026 and maker catalogues; "estimate" where no Indian price was found).
--     Prices in rupees, low / typical / high by size. A class with no machine of its own (a bench, a cooling floor) is a station.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, basis, source)
VALUES
  -- Sand casting: moulding
  ('India', 'sand_casting_manual_std_moldmaking',   'local_make',   180000,  1700000,  3000000, 0.40,  2.0,   4.0,   7.5, 15, NULL, true,  'listed',   'Jolt-squeeze moulding machines, Indian makes: small Rs 1.8-9 lakh, medium Rs 8-22 lakh, large Rs 22-30 lakh; pneumatic, the compressor share is the power'),
  ('India', 'sand_casting_manual_floor_moldmaking', 'local_make',  3500000, 11000000, 25000000, 0.40, 10.0,  25.0,  60.0, 30, NULL, true,  'derived',  'A floor-moulding bay (continuous mixer, reclamation, knock-out, crane) built up from Indian component prices: Rs 35-250 lakh'),
  ('India', 'sand_casting_manual_pit_moldmaking',   'local_make',  5000000, 15000000, 30000000, 0.40, 10.0,  25.0,  60.0, 30, NULL, true,  'estimate', 'A pit-moulding bay: the floor-moulding bay with heavier handling (estimate)'),
  ('India', 'sand_casting_vertical_automatic',      'imported',       NULL,     NULL,     NULL, 0.60, 60.0, 100.0, 130.0, 60, 4800, true,  'derived',  'Vertical flaskless lines (DISAMATIC class): no Indian price is published; the reference price landed in India. Run two to three shifts'),
  ('India', 'sand_casting_horizontal_automatic',    'local_make', 15000000, 30000000, 50000000, 0.50, 20.0,  45.0, 100.0, 40, 4800, true,  'estimate', 'Horizontal moulding lines, complete, Indian makes: Rs 150-500 lakh (estimate from machine-only prices of Rs 10-80 lakh); imported lines cost several times more'),
  -- Sand casting: cores
  ('India', 'sand_casting_isocure_gas',             'local_make',   350000,   800000,  3500000, 0.40,  2.0,   5.0,  15.0, 15, NULL, true,  'listed',   'Cold-box core shooters, Indian makes: Rs 3.5-35 lakh'),
  ('India', 'sand_casting_co2_cured',               'local_make',   350000,   800000,  3500000, 0.40,  2.0,   5.0,  15.0, 15, NULL, true,  'derived',  'CO2 core shooters: priced as cold-box core shooters of the same size'),
  ('India', 'sand_casting_hot_box',                 'local_make',   400000,   800000,  2000000, 0.40,  4.0,  10.0,  28.0, 15, NULL, true,  'estimate', 'Hot-box core shooters: no Indian price found; between shell and cold-box machines. Heaters 12-48 kW connected'),
  ('India', 'sand_casting_shell',                   'local_make',   160000,   600000,  1500000, 0.40,  4.0,  10.0,  28.0, 15, NULL, true,  'listed',   'Shell core shooters Rs 4-8 lakh, shell moulding machines Rs 1.6-15 lakh; heaters 12-48 kW connected'),
  ('India', 'sand_casting_no_bake',                 'local_make',   750000,  1100000,  1450000, 0.40,  5.0,  10.0,  20.0, 15, NULL, true,  'listed',   'Continuous no-bake sand mixers, Indian makes: Rs 7.5-14.5 lakh'),
  ('India', 'sand_casting_oil_core',                'local_make',   300000,   600000,  1500000, 0.40,  2.0,   5.0,  10.0, 15, NULL, true,  'estimate', 'Oil-sand core blowers: no Indian price found (estimate)'),
  ('India', 'sand_casting_manual_coremaking',       'local_make',   100000,   300000,   800000, 0.40,  1.0,   2.0,   5.0, 10, NULL, true,  'estimate', 'A hand core-making station with its mixer (estimate)'),
  ('India', 'sand_casting_refractory_coat_oven_dry','local_make',   500000,  1500000,  4000000, 0.50, NULL,  NULL,  NULL, 10, NULL, true,  'estimate', 'Core and mould drying ovens (estimate); power is the oven''s own rating at half load'),
  ('India', 'sand_casting_refractory_coat_air_dry', 'local_make',    20000,    50000,   100000, 0.40,  0.1,   0.2,   0.5,  5, NULL, true,  'estimate', 'A coating station: racks and a spray gun (estimate)'),
  -- Sand casting: melting to finishing. The engine charges melting energy by the kWh, so the furnace's hour rate carries none.
  ('India', 'sand_casting_melting',                 'local_make',   750000,  4500000, 25000000, 0.60, NULL,  NULL,  NULL, 60, NULL, false, 'listed',   'Medium-frequency induction furnaces, Indian makes, about Rs 5,000-7,500 a kW: 100 kg Rs 7.5-15 lakh, 500 kg Rs 17-45 lakh, 1 t Rs 28-90 lakh, 2 t Rs 60-170 lakh, 5 t about Rs 150-450 lakh (estimate)'),
  ('India', 'sand_casting_pour',                    'local_make',    55000,  1500000, 15000000, 0.40,  1.0,   5.0,  20.0, 20, NULL, true,  'listed',   'Pouring: hand and monorail ladles Rs 0.55-15 lakh, Indian automatic pouring units Rs 15-150 lakh'),
  ('India', 'sand_casting_cooling',                 'local_make',    20000,    50000,   100000, 0.40,  0.1,   0.2,   0.5,  0, NULL, true,  'estimate', 'A cooling floor: no machine of its own (estimate)'),
  ('India', 'sand_casting_shakeout',                'local_make',   100000,   450000,  1000000, 0.50,  2.0,   5.0,   8.0, 10, NULL, true,  'listed',   'Knock-out and shake-out machines, Indian makes: Rs 1-4.5 lakh, larger decks to about Rs 10 lakh'),
  ('India', 'sand_casting_degating',                'local_make',    30000,    60000,   300000, 0.40,  2.0,   4.0,  10.0, 40, NULL, true,  'listed',   'Swing-frame and cut-off grinders: Rs 0.3-1.0 lakh; larger cut-off machines to about Rs 3 lakh'),
  ('India', 'sand_casting_cleaning',                'local_make',   250000,  1200000,  4000000, 0.60,  9.0,  15.0,  40.0, 60, NULL, true,  'listed',   'Shot blasting machines, Indian makes: tumblast 2-5 cu ft Rs 2.5-8 lakh (9-18 kW connected), 10-14 cu ft Rs 9.5-15 lakh, hanger type Rs 5-40 lakh'),
  ('India', 'sand_casting_finishing',               'local_make',     5000,    15000,    50000, 0.40,  0.5,   1.0,   2.0, 30, NULL, true,  'estimate', 'Hand and pedestal grinders (estimate)'),
  ('India', 'sand_casting_visual_inspection',       'local_make',    20000,    50000,   100000, 0.40,  0.1,   0.2,   0.5,  0, NULL, true,  'estimate', 'An inspection bench (estimate)'),
  -- Die casting
  ('India', 'die_casting_high_pressure_die_casting','local_make',   800000,  5500000, 45000000, 0.40,  6.0,  15.0, 100.0, 40, 4800, true,  'listed',   'Cold-chamber pressure die casting machines, new, Indian and Chinese makes: 80-150 t Rs 8-30 lakh, 160-250 t Rs 20-45 lakh, 300-500 t Rs 42-90 lakh, 650-900 t about Rs 55-200 lakh, 1,600-2,000 t Rs 365-700 lakh'),
  ('India', 'die_casting_gravity_die_casting',      'local_make',   250000,  1000000,  2200000, 0.40,  1.5,   3.0,   6.0, 20, NULL, true,  'listed',   'Tilt-pour gravity die casting machines, Indian makes: Rs 2.5-22 lakh'),
  ('India', 'die_casting_trim',                     'local_make',   300000,   800000,  2500000, 0.40,  3.0,   5.5,  11.0, 10, NULL, true,  'estimate', 'Hydraulic trimming presses for die castings, 10-60 t (estimate)'),
  ('India', 'die_casting_coremaking',               'local_make',   350000,   800000,  3500000, 0.40,  2.0,   5.0,  15.0, 15, NULL, true,  'listed',   'Core shooters, as for sand casting: Rs 3.5-35 lakh'),
  ('India', 'die_casting_refractory_coat_oven_dry', 'local_make',   500000,  1500000,  4000000, 0.50, NULL,  NULL,  NULL, 10, NULL, true,  'estimate', 'Drying ovens (estimate); power is the oven''s own rating at half load'),
  ('India', 'die_casting_cleaning',                 'local_make',   250000,  1200000,  4000000, 0.60,  9.0,  15.0,  40.0, 60, NULL, true,  'listed',   'Shot blasting machines, as for sand casting: Rs 2.5-40 lakh'),
  ('India', 'die_casting_finishing',                'local_make',     5000,    15000,    50000, 0.40,  0.5,   1.0,   2.0, 30, NULL, true,  'estimate', 'Hand and pedestal grinders (estimate)')
ON CONFLICT (location, machine_class) DO NOTHING;
-- Not rated, and why: die_casting_melting (its hour rate is not used: melting is a conversion cost per kilogram) and the three
-- die casting stations with no machine (coating, air drying, visual inspection), which keep the reference's overhead-only rate.

-- ----------------------------------------------------------------------------
-- 3a (forging). What forging equipment costs in India and the power it draws (researched 2026-12-09, Pune as the reference
--     cluster: marketplace asking prices and maker catalogues; "estimate" where no Indian price exists). The cost engine charges
--     a forging no heating energy of its own, so a heater's energy is in its hour rate: its rated power at the share it draws.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, basis, source)
VALUES
  ('India', 'forging_hammer',                  'local_make',  1200000,   9000000,  55000000, 0.40,  9.0,  30.0,  160.0, 40, NULL, true, 'listed',   'Forging hammers: friction-drop 0.5-3 t Rs 12-140 lakh (Ludhiana makes), pneumatic 1 t Rs 60-130 lakh, die-forging hammers 1-10 t Rs 150-2,500 lakh (imported; estimate)'),
  ('India', 'forging_press',                   'local_make',   550000,   4500000,  30000000, 0.40,  3.0,  16.0,   42.0, 30, NULL, true, 'listed',   'Friction screw presses, Indian makes: 100-400 t Rs 5.5-30 lakh, 500-1,000 t Rs 12-300 lakh'),
  ('India', 'forging_trim',                    'local_make',   350000,   1800000,   7000000, 0.40,  3.0,   7.0,   18.0, 15, NULL, true, 'listed',   'Trimming presses 100-630 t, Indian makes: Rs 3.5-70 lakh'),
  ('India', 'forging_mechanical_press',        'local_make',  6900000,  32000000, 450000000, 0.40, 20.0,  45.0,  150.0, 60, 4800, true, 'listed',   'Hot-forging mechanical presses: 1,000 t Rs 69-230 lakh, 1,600 t Rs 150-600 lakh (Indian to about 1,500 t), 4,000 t Rs 1,500-4,500 lakh (used Japanese and European; estimate). Run two to three shifts'),
  ('India', 'forging_open_die_press',          'local_make',  1450000,  45000000, 400000000, 0.35, 40.0, 400.0, 1500.0, 60, 4800, true, 'estimate', 'Open-die hydraulic forging presses: 500 t Rs 14.5-60 lakh (Indian), 2,000-3,500 t Rs 800-4,000 lakh (imported; estimate). Average draw is an estimate'),
  ('India', 'forging_ring_rolling',            'local_make',   600000,  10000000, 300000000, 0.40,  8.0,  80.0,  500.0, 40, NULL, true, 'listed',   'Ring rolling machines: radial, rings to 1.5 m, Rs 6-100 lakh (Rajkot makes); radial-axial 2-5 m Rs 400-6,000 lakh (imported; estimate)'),
  ('India', 'forging_band_saw',                'local_make',   120000,    650000,   2500000, 0.35,  1.5,   2.2,    8.0, 25, NULL, true, 'listed',   'Band saws for bar stock, as the saws of Stock Machining: semi-automatic 250-330 mm Rs 1.2-7.5 lakh, fully automatic and large to Rs 25 lakh'),
  ('India', 'forging_oven_furnace',            'local_make',   900000,   5000000,  15000000, 0.60, NULL,  NULL,   NULL, 40, NULL, true, 'listed',   'Heating and heat treatment furnaces, Indian makes: batch Rs 3.5-20 lakh, continuous Rs 21-150 lakh; energy is the furnace''s own rating at 60%'),
  ('India', 'forging_conveyor_induction_heat', 'local_make',  5000000,  18000000,  37000000, 0.85, NULL,  NULL,   NULL, 40, 4800, true, 'listed',   'Induction billet heaters, Indian makes, about Rs 9,000-10,000 a kW: 500 kW Rs 35-60 lakh, 4,000 kW Rs 350-800 lakh; they draw 80-90% of their rating while heating (350-450 kWh a tonne)')
ON CONFLICT (location, machine_class) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3b. India's sand casting machines: a twin of every USA machine of the group, at the USA row's capability. Its hour and
--     labour rates are written by apply_region_machine_rates below (every class of the group has Indian economics above).
--     An India row already there for a machine_class + machine_name is skipped (mhr_records has no unique constraint).
-- ----------------------------------------------------------------------------
DO $india_sand_casting$
DECLARE
  cols text; sel text; n integer;
BEGIN
  SELECT string_agg(quote_ident(c.column_name), ', ' ORDER BY c.ordinal_position),
         string_agg(CASE c.column_name
                      WHEN 'location'             THEN '''India'''
                      WHEN 'country_code'         THEN '''IN'''
                      WHEN 'currency'             THEN '''USD'''
                      WHEN 'benchmark_source_key' THEN 'u.benchmark_source_key || '':India'''
                      WHEN 'id'                   THEN 'gen_random_uuid()'
                      WHEN 'created_at'           THEN 'now()'
                      WHEN 'updated_at'           THEN 'now()'
                      ELSE 'u.' || quote_ident(c.column_name)
                    END, ', ' ORDER BY c.ordinal_position)
    INTO cols, sel
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.table_name = 'mhr_records' AND c.is_generated = 'NEVER';

  EXECUTE format(
    'INSERT INTO public.mhr_records (%s)
     SELECT %s
       FROM public.mhr_records u
      WHERE u.location = ''USA'' AND u.organization_id IS NULL AND u.process_group = ''Sand Casting''
        AND EXISTS (SELECT 1 FROM public.location_machine_class_economics e WHERE e.location = ''India'' AND e.machine_class = u.machine_class)
        AND NOT EXISTS (SELECT 1 FROM public.mhr_records i
                         WHERE i.location = ''India'' AND i.organization_id IS NULL
                           AND i.machine_class = u.machine_class AND i.machine_name = u.machine_name)', cols, sel);
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'India sand casting machines added: %', n;
END
$india_sand_casting$;

-- ----------------------------------------------------------------------------
-- 4. India's electricity price for energy the engine charges by the kWh (melting): the default region's all-in tariff.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_electricity_prices (location, price_per_kwh, currency, basis, source_url, retrieved_on)
SELECT 'India', c.electricity_per_kwh, 'INR',
       'The default region (' || r.name || '), all-in high-tension industrial tariff: ' || c.electricity_source,
       'https://www.mahadiscom.in/wp-content/uploads/2026/07/Tariff-Order_Case-No.-75-of-2025-dated-25th-March-2026.pdf', c.as_of
  FROM public.cost_regions r
  JOIN public.region_cost_inputs c ON c.location = r.location AND c.region = r.region
 WHERE r.location = 'India' AND r.is_default
ON CONFLICT (location) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 5. The feedback for forging and casting. Forge shops and foundries quote by the kilogram, not by the machine hour, so the
--    hourly check of migration 1225 has nothing to compare with. Two checks stand in for it:
--    (a) process_market_prices: what they ask per kilogram, the range a costed part's cost per kilogram is held against;
--    (b) machine_rate_reference_check(): a machine bought and run in the location must not cost more an hour than the same
--        machine in the reference location. A class above it has a wrong input.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.process_market_prices (
  location       text NOT NULL,
  process        text NOT NULL,
  material       text NOT NULL,
  price_kind     text NOT NULL CHECK (price_kind IN ('with_material', 'conversion')),
  currency       char(3) NOT NULL,
  price_low      numeric(12,2) NOT NULL CHECK (price_low > 0),
  price_typical  numeric(12,2) NOT NULL CHECK (price_typical >= price_low),
  price_high     numeric(12,2) NOT NULL CHECK (price_high >= price_typical),
  unit           text NOT NULL DEFAULT 'kg' CHECK (unit IN ('kg')),
  basis          text NOT NULL CHECK (basis IN ('listed', 'derived', 'estimate')),
  source         text NOT NULL,
  as_of          date NOT NULL,
  PRIMARY KEY (location, process, material, price_kind)
);
COMMENT ON TABLE public.process_market_prices IS 'What suppliers of a location ask for a kilogram of finished work of a process and material: with the material in the price, or for the conversion alone (the customer''s material). A range to check a costed part against, never a price the engine uses.';
ALTER TABLE public.process_market_prices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS process_market_prices_read ON public.process_market_prices;
CREATE POLICY process_market_prices_read ON public.process_market_prices FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.process_market_prices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.process_market_prices TO authenticated;
GRANT ALL ON public.process_market_prices TO service_role;

INSERT INTO public.process_market_prices (location, process, material, price_kind, currency, price_low, price_typical, price_high, basis, source, as_of) VALUES
  ('India', 'sand_casting',       'grey_iron',          'with_material', 'INR',  70,  95, 115, 'listed',  'Foundry asking prices 2025-26: Rajkot Rs 70-95, Howrah Rs 75-80, Ahmedabad Rs 90-115, Coimbatore Rs 98 a kg', '2026-12-09'),
  ('India', 'sand_casting',       'grey_iron',          'conversion',    'INR',  30,  40,  50, 'derived', 'Derived: asking price less scrap and pig iron; a cost model puts metal at about Rs 46 of a Rs 104 price', '2026-12-09'),
  ('India', 'sand_casting',       'ductile_iron',       'with_material', 'INR',  80, 100, 150, 'listed',  'Foundry asking prices 2025-26: Coimbatore Rs 80-90, Kolhapur Rs 90-120, Rajkot Rs 70-150, Ahmedabad Rs 90-130 a kg', '2026-12-09'),
  ('India', 'sand_casting',       'ductile_iron',       'conversion',    'INR',  40,  50,  60, 'derived', 'Derived: asking price less charge metal and nodulariser', '2026-12-09'),
  ('India', 'sand_casting',       'carbon_steel',       'with_material', 'INR', 100, 135, 225, 'listed',  'Foundry asking prices 2025-26: Coimbatore Rs 100-225, Rajkot Rs 85-210, Pune Rs 141 a kg', '2026-12-09'),
  ('India', 'investment_casting', 'carbon_steel',       'with_material', 'INR', 170, 350, 550, 'listed',  'Investment foundry asking prices 2025-26: Rajkot Rs 170-500, Ahmedabad Rs 550 a kg', '2026-12-09'),
  ('India', 'investment_casting', 'stainless_steel',    'with_material', 'INR', 300, 385, 420, 'listed',  'Investment foundry asking prices 2025-26, SS304: Rajkot Rs 300-420 a kg', '2026-12-09'),
  ('India', 'die_casting',        'aluminium_pressure', 'with_material', 'INR', 190, 375, 470, 'listed',  'Aluminium pressure die casting asking prices 2025-26: Rajkot Rs 190-470 a kg', '2026-12-09'),
  ('India', 'die_casting',        'aluminium_pressure', 'conversion',    'INR',  80,  90, 100, 'listed',  'Aluminium pressure die casting job work on the customer''s metal: Rs 80-100 a kg', '2026-12-09'),
  ('India', 'die_casting',        'aluminium_gravity',  'with_material', 'INR', 200, 400, 450, 'listed',  'Aluminium gravity die casting asking prices 2025-26: Mumbai Rs 200, Coimbatore Rs 400, Rajkot Rs 450 a kg', '2026-12-09'),
  ('India', 'forging',            'carbon_steel',       'with_material', 'INR',  55, 100, 150, 'listed',  'Closed-die carbon steel forging asking prices 2025-26 (Pune, Ludhiana, Rajkot): Rs 55-150 a kg, most Rs 95-110', '2026-12-09'),
  ('India', 'forging',            'alloy_steel',        'with_material', 'INR',  90, 140, 250, 'derived', 'Closed-die alloy steel forgings: the carbon steel price with the alloy premium (estimate): Rs 90-250 a kg', '2026-12-09'),
  ('India', 'forging',            'steel',              'conversion',    'INR',  25,  35,  70, 'derived', 'No forge shop publishes a conversion rate. Derived: asking price less steel, in line with a cost structure of 70-80% raw material; Pune power alone is Rs 7-8.5 a kg forged', '2026-12-09'),
  ('India', 'ring_rolling',       'steel',              'with_material', 'INR',  60, 105, 250, 'listed',  'Rolled steel ring asking prices 2025-26: Rs 60-250 a kg, most Rs 90-120', '2026-12-09'),
  ('India', 'open_die_forging',   'steel',              'with_material', 'INR',  75, 125, 200, 'listed',  'Open-die steel forging asking prices 2025-26 (few sources): Rs 75-200 a kg', '2026-12-09')
ON CONFLICT (location, process, material, price_kind) DO NOTHING;

CREATE OR REPLACE FUNCTION public.machine_rate_reference_check(p_location text, p_reference text DEFAULT 'USA', p_region text DEFAULT NULL)
RETURNS TABLE (region text, process_group text, machine_class text, machines integer, median_ratio numeric, highest_ratio numeric, verdict text)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH pair AS (
    SELECT g.region, coalesce(nullif(m.process_group, ''), m.commodity_code) AS process_group, m.machine_class,
           g.machine_rate / par.base_fx / u.mhr_usd_per_hour AS ratio
      FROM machine_region_rates g
      JOIN mhr_records m ON m.id = g.machine_id AND m.location = p_location AND m.organization_id IS NULL
      JOIN location_cost_parameters par ON par.location = p_location
      JOIN mhr_records u ON u.location = p_reference AND u.organization_id IS NULL
                        AND u.machine_class = m.machine_class AND u.machine_name = m.machine_name AND u.mhr_usd_per_hour > 0
     WHERE p_region IS NULL OR g.region = p_region
  )
  SELECT p.region, p.process_group, p.machine_class, count(*)::integer,
         round((percentile_cont(0.5) WITHIN GROUP (ORDER BY p.ratio))::numeric, 3),
         round(max(p.ratio), 3),
         CASE WHEN percentile_cont(0.5) WITHIN GROUP (ORDER BY p.ratio) > 1 THEN 'above' ELSE 'within' END
    FROM pair p
   GROUP BY p.region, p.process_group, p.machine_class
   ORDER BY p.region, p.process_group, p.machine_class;
$$;
COMMENT ON FUNCTION public.machine_rate_reference_check(text, text, text) IS 'For each region and machine class: the calculated machine hour rate of the location''s machines over the same machines'' rate in the reference location (the middle and the highest), and "above" where the middle machine costs more than in the reference location.';
REVOKE ALL ON FUNCTION public.machine_rate_reference_check(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.machine_rate_reference_check(text, text, text) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 6. Rate every machine of the rated groups in every region (Coimbatore included), and write the default region to mhr_records.
-- ----------------------------------------------------------------------------
SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

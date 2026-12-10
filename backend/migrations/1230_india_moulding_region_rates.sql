-- ============================================================================
-- Migration 1230: India's moulding machines rated per region
-- ============================================================================
-- Migrations 1225 to 1229 rate India's machining, forging, casting and sheet metal machines per region from Indian inputs. India's
-- moulding machines (Plastic Molding, Assembly Molding, Assembly Plastic Molding, Roto & Blow Molding: 524 machines) still carried
-- the reference's hour rates, worked out on the machines' USA prices: a 350 t injection press at about Rs 2,560 an hour for the
-- machine alone, where Indian moulders ask Rs 500 to 1,300 for the hour with the operator.
--
-- What this migration does:
--   1. A class can be placed by PRICE instead of by rank (location_machine_class_economics.placement). The moulding classes run
--      from a 30 t press to one of 5,600 t, 180 times its price. By rank, the three researched prices (smallest, middle, largest)
--      cannot hold both the middle of the class and its top: the dearest tenth came out at a fifth of its price. By price, a
--      machine's place is where its reference price lies between the cheapest, the middle and the dearest machine of the class on
--      a ratio scale, and its Indian price and running power are read along the same ratio. Every class seeded before stays
--      placed by rank: its rates do not move.
--   2. Seeds the Indian price range, running power, consumables, hours and operator's grade of the moulding classes (researched
--      2026-12-09; each row says how its figure was found) and adds the four groups to the groups India rates. The price and the
--      power of a press include its auxiliaries (chiller, mould temperature controller, conveyor): shops charge one hour for the
--      cell. The cost engine charges a moulding press no electricity of its own, so it is in the hour rate; the material dryer is
--      charged by the engine and is not in it. A moulding shop runs 20 to 22 hours a day: its presses are costed over 5,600 hours.
--      The vacuum casting machine, oven and bench keep the rates migration 1181 built for them: they get no class economics.
--   3. Adds what Indian moulders ask for an hour of a 350 t injection press (machine_rate_market_bands), so
--      machine_rate_market_check() covers the class. No hourly ask was found for insert, two-colour, compression, blow or
--      rotational moulding: those classes are held against the reference check only.
--
-- A part already costed keeps its cost until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

ALTER TABLE public.location_machine_class_economics
  ADD COLUMN IF NOT EXISTS placement text NOT NULL DEFAULT 'rank' CHECK (placement IN ('rank', 'price'));
COMMENT ON COLUMN public.location_machine_class_economics.placement IS 'How a machine is placed in its class to read its price and running power off the class''s range: rank (its place among the class''s machines by reference price) or price (where its reference price lies between the cheapest, the middle and the dearest machine, on a ratio scale: for a class that spans very different sizes).';

-- ----------------------------------------------------------------------------
-- 1. Moulding classes: Indian prices (rupees: smallest / middle / largest machine of the class), running power, consumables an hour.
-- ----------------------------------------------------------------------------
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, running_kw_low, running_kw_typical, running_kw_high,
   consumables_per_hour, productive_hours, energy_in_rate, footprint_m2, labour_grade, placement, basis, source)
VALUES
  ('India', 'injection_molding',                           'local_make',  600000, 4800000, 120000000, 0.25,  3.0, 22.0, 250.0, 12, 5600, true, NULL,    1, 'price', 'listed',   'Horizontal injection moulding machines, Indian and China-sourced servo machines with their auxiliaries: 100 t Rs 8.5-20 lakh, 250 t Rs 27-36 lakh, 450 t Rs 28-65 lakh, 850 t Rs 0.85-1.45 crore, 1,300-2,000 t Rs 1.9-3.6 crore (estimate); the largest (5,600 t) is an estimate. Running power: servo-hydraulic draw plus auxiliaries (100 t 7.5 kW, 250 t 16 kW, 450 t 28 kW, 850 t 50 kW)'),
  ('India', 'assembly_molding_insert_injection_molding',   'local_make',  300000,  600000, 120000000, 0.25,  1.5,  3.0, 250.0,  8, 5600, true, NULL,    1, 'price', 'listed',   'Vertical and insert injection moulding machines: 25 t Rs 5 lakh, 55 t Rs 11 lakh, 100 t Rs 9.5 lakh, 150-250 t Rs 17.5-30 lakh; the class''s large presses are priced as horizontal machines of their size. The smallest and the largest are estimates'),
  ('India', 'assembly_plastic_molding_multi_shot_molding', 'local_make', 1100000, 4500000, 180000000, 0.25,  5.0, 18.0, 300.0, 15, 5600, true, 12.0,    2, 'price', 'estimate', 'Two-colour injection moulding machines: vertical rotary Rs 9.5-48 lakh; no Indian price was found for a horizontal two-colour machine, taken at 1.5 times a single-shot machine of its size (estimate)'),
  ('India', 'compression_molding',                         'local_make',  400000, 4500000,  60000000, 0.30,  3.0, 25.0, 150.0, 10, NULL, true, NULL,    1, 'price', 'derived',  'Compression moulding presses: 50-100 t Rs 4-18 lakh, 150-300 t Rs 8-42 lakh, 400-600 t Rs 12-40 lakh; no price was found from 800 t up (estimate). Power is an estimate'),
  ('India', 'structural_foam_molding',                     'imported',       NULL,    NULL,      NULL, 0.30, NULL, NULL,  NULL, 20, 6000, true, NULL,    2, 'rank',  'derived',  'Structural foam moulding machines: no Indian maker or price was found; the reference price landed in India'),
  ('India', 'reaction_injection_molding',                  'local_make',  800000, 1650000,   3000000, 0.40,  2.0,  5.0,  10.0, 10, NULL, true, NULL,    1, 'rank',  'listed',   'Polyurethane dispensing machines: low pressure about Rs 8 lakh, high pressure about Rs 16.5 lakh; the upper figure is an estimate'),
  ('India', 'assembly_molding_insert_pick_and_place',      'local_make',  125000,  650000,   1500000, 0.40,  0.3,  1.0,   3.0,  2, 5600, true,  1.0, NULL, 'rank',  'listed',   'Take-out robots for moulding machines: sprue picker Rs 1.25 lakh, 3-axis servo robot Rs 6.5 lakh; a robot for a press of 650 t and above is an estimate'),
  ('India', 'assembly_plastic_molding_pick_and_place',     'local_make',  125000,  650000,   1500000, 0.40,  0.3,  1.0,   3.0,  2, 5600, true,  1.0, NULL, 'rank',  'listed',   'Take-out robots for moulding machines: sprue picker Rs 1.25 lakh, 3-axis servo robot Rs 6.5 lakh; a robot for a press of 650 t and above is an estimate'),
  ('India', 'roto_blow_molding_extrusion_blow_mold',       'local_make', 1250000, 3500000,  11000000, 0.40, 12.0, 35.0, 110.0, 15, 5600, true, NULL,    1, 'rank',  'derived',  'Extrusion blow moulding machines: 2-5 L Rs 12.5 lakh, 20 L Rs 20 lakh, 200 L about USD 92-95 thousand at the Chinese port (landed about Rs 1.1 crore); the middle and the power are estimates'),
  ('India', 'roto_blow_molding_rotational_mold',           'local_make',  800000, 1900000,   3500000, 0.50, NULL, NULL,  NULL, 20, NULL, true, NULL,    1, 'rank',  'listed',   'Rotational moulding machines: rock-and-roll Rs 8 lakh, bi-axial two-arm or shuttle Rs 19 lakh, three and four arm Rs 35 lakh. No burner rating was found: the oven''s heat is charged as the machine''s rated power at half load'),
  ('India', 'roto_blow_molding_grind',                     'local_make',  150000,  250000,    600000, 0.40,  3.0,  5.0,  15.0,  5, NULL, true, NULL,    0, 'rank',  'listed',   'Plastic granulators: 5-10 HP about Rs 1.5 lakh; larger ones are an estimate'),
  ('India', 'roto_blow_molding_router',                    'local_make',  400000,  800000,   2000000, 0.40,  3.0,  5.0,   9.0, 20, NULL, true, NULL,    2, 'rank',  'estimate', 'CNC routers for trimming plastic parts: no price was researched (estimate, as the sheet metal router)'),
  ('India', 'roto_blow_molding_saw',                       'local_make',   60000,  100000,    250000, 0.40,  1.0,  2.0,   3.0,  5, NULL, true, NULL,    1, 'rank',  'estimate', 'Band saws for trimming plastic parts: no price was researched (estimate)')
ON CONFLICT (location, machine_class) DO NOTHING;

UPDATE public.location_cost_parameters p
   SET rated_process_groups = p.rated_process_groups || ARRAY(
         SELECT g FROM unnest(ARRAY['Plastic Molding', 'Assembly Molding', 'Assembly Plastic Molding', 'Roto & Blow Molding']) AS g
          WHERE NOT (g = ANY (p.rated_process_groups)))
 WHERE p.location = 'India'
   AND NOT (p.rated_process_groups @> ARRAY['Plastic Molding', 'Assembly Molding', 'Assembly Plastic Molding', 'Roto & Blow Molding']);

-- ----------------------------------------------------------------------------
-- 2. The rate function, with a class placed by price. Otherwise as migration 1229 left it.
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
           e.price_basis, e.price_low, e.price_typical, e.price_high, e.load_factor, e.consumables_per_hour,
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

-- ----------------------------------------------------------------------------
-- 3. What Indian moulders ask for an hour of the class's middle machine (a 350 t injection press), operator included.
-- ----------------------------------------------------------------------------
INSERT INTO public.machine_rate_market_bands (location, machine_class, currency, rate_low, rate_typical, rate_high, basis, source, as_of) VALUES
  ('India', 'injection_molding', 'INR', 500, 800, 1300, 'derived', 'Injection moulding job work per machine hour, customer''s material and mould: 150-250 t Rs 350-850 (Ahmedabad 250 t Rs 550, Ghaziabad Rs 500, New Delhi Rs 400), 350-500 t Rs 600-1,400 (no ask found at this size: from the trade''s rule of Rs 10-15 a tonne for an 8-hour shift and a cost build); the range is for a 350 t press', '2026-12-09')
ON CONFLICT (location, machine_class) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 4. Rate the moulding machines in every region and write the default region to mhr_records.
-- ----------------------------------------------------------------------------
SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

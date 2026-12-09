-- ============================================================================
-- Migration 1228: India's machine and labour rates describe a small job shop
-- ============================================================================
-- Migrations 1225 and 1226 rated India's machines per region. Checked against how Indian shops build the two rates, the result
-- was too high: a small CNC lathe in Pune stood at Rs 174 an hour for the machine and Rs 210 for the operator, Rs 384 together,
-- where Pune job shops ASK Rs 200-350 with the operator, and published Indian worked examples for such a lathe reach Rs 225-271.
--
-- The machine hour rate never held the operator: it is depreciation, interest, maintenance, insurance, space, power, consumables
-- and shop overhead. The operator is the labour hour rate alone. Both rested on assumptions heavier than Indian practice.
--
-- The user decided (2026-12-09) that the default rates describe a small job shop. What changes, each against research of that day:
--   * Labour hour rate = the operator's monthly pay over 208 paid hours (26 days x 8 hours: the divisor Indian costing uses), with
--     no employer on-costs. It was gross x 1.35 x 12 over 1,850 productive hours a year, which also counted lost time twice
--     (the machine's hours already allow for it). Every labour rate of every region is replaced.
--   * The person at a CNC lathe or a 3-axis machining centre is a CNC operator, not the shop's most experienced one: the
--     reference grades every CNC machine at its top wage grade. A class can now name its grade for the location
--     (location_machine_class_economics.labour_grade): 2-axis lathes and 3-axis mills at grade 3, turn-mill and 4-axis at grade 4.
--   * A machine works two 12-hour shifts: 2 x 12 h x 300 days at 70% = 5,040 hours a year (it was 3,100). A class too costly to
--     stand, run round the clock, works 6,000 (it was 4,800). An inspection machine stays at its own 1,500.
--   * Installation 5% of the price (it was 10%; Indian practice 3-7%) and maintenance 3% a year (it was 4%; practice 2-3%).
--
-- Not changed: machine prices, running power, tariffs, rents, the wages themselves, interest (11% on the average investment),
-- the 12% shop overhead, one operator per machine.
--
-- After it, the small lathe is about Rs 129 for the machine and Rs 100 for the operator. A part already costed keeps its cost
-- until it is applied again. Idempotent: every statement can run twice.
-- ============================================================================

ALTER TABLE public.location_machine_class_economics
  ADD COLUMN IF NOT EXISTS labour_grade smallint CHECK (labour_grade BETWEEN 0 AND 5);
COMMENT ON COLUMN public.location_machine_class_economics.labour_grade IS 'The wage grade of the person at a machine of the class in this location, where it differs from the grade the reference gives the machine (which grades every CNC machine at the top).';

-- ----------------------------------------------------------------------------
-- 1. The location's parameters: a small job shop's hours, installation and maintenance.
-- ----------------------------------------------------------------------------
UPDATE public.location_cost_parameters
   SET productive_hours = 5040, installation_pct = 5, maintenance_pct = 3,
       source = 'A small Indian job shop (the user''s decision of 2026-12-09, against research of that day): two 12-hour shifts x 300 days at 70% = 5,040 machine hours a year; installation 5% of the price (practice 3-7%); maintenance 3% a year (practice 2-3%); interest 11% on the average investment and 12% shop overhead as before',
       as_of = DATE '2026-12-09'
 WHERE location = 'India'
   AND (productive_hours, installation_pct, maintenance_pct) IS DISTINCT FROM (5040::numeric, 5::numeric, 3::numeric);

-- A class run round the clock because it is too costly to stand: 6,000 hours (three shifts), above the shop's 5,040.
UPDATE public.location_machine_class_economics
   SET productive_hours = 6000
 WHERE location = 'India' AND productive_hours = 4800;

-- ----------------------------------------------------------------------------
-- 2. Labour: the monthly pay over 208 paid hours, no on-costs. rate_per_hour is generated from these columns.
-- ----------------------------------------------------------------------------
UPDATE public.region_labour_rates
   SET burden_pct = 0, productive_hours = 2496
 WHERE location = 'India' AND (burden_pct, productive_hours) IS DISTINCT FROM (0::numeric, 2496::numeric);
COMMENT ON COLUMN public.region_labour_rates.rate_per_hour IS 'What an hour of the person costs: gross x (1 + on-costs) x 12 / the hours in the divisor. For India the divisor is 2,496 (208 paid hours a month, as Indian costing has it) with no on-costs.';

-- ----------------------------------------------------------------------------
-- 3. The person at a CNC lathe or a 3-axis machining centre is a CNC operator (grade 3); at a turn-mill or a 4-axis, grade 4.
--    The machines keep the grade the reference gave them; 5-axis, gear, EDM and multi-spindle machines keep the top grade.
-- ----------------------------------------------------------------------------
UPDATE public.location_machine_class_economics e
   SET labour_grade = v.grade
  FROM (VALUES
    ('2_axis_lathe', 3), ('stock_prep_lathe', 3), ('3_axis_mill', 3), ('stock_prep_mill', 3), ('3_axis_router', 3),
    ('3_axis_lathe', 4), ('4_axis_mill', 4), ('2_axis_bar_feed_lathe_with_sub_spindle', 4), ('3_axis_bar_feed_lathe_with_sub_spindle', 4)
  ) AS v(machine_class, grade)
 WHERE e.location = 'India' AND e.machine_class = v.machine_class AND e.labour_grade IS DISTINCT FROM v.grade;

-- ----------------------------------------------------------------------------
-- 4. The rate function, reading the class's labour grade. Otherwise as migration 1226 left it.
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
-- 5. Every rated machine, in every region, at the new figures; the default region to mhr_records.
-- ----------------------------------------------------------------------------
SELECT public.apply_region_machine_rates('India');

NOTIFY pgrst, 'reload schema';

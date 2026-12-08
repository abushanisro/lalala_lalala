-- ════════════════════════════════════════════════════════════════════════════════
-- Migration 1225: India machine and labour hour rates, by state, from Indian inputs
--
-- An India machine's hour rate was the reference file's figure, and that figure was
-- worked out on the machine's USA price (the reference lists the same price for
-- India as for the USA). It fits an imported premium machine and is 4 to 10 times
-- the rate of the Indian-made machines most Indian shops run: a 3-axis machining
-- centre stood at about Rs 1,830 an hour where Indian job shops ask Rs 300 to 900
-- with the operator. Labour was one India figure per wage grade.
--
-- The rate of a Machining or Stock Machining machine in India is now calculated,
-- for each state (and for Hosur on its own), from researched Indian inputs (2026-12-08):
--
--   investment   = Indian price x (1 + installation)
--   per year     = investment x (1 - salvage) / life                  depreciation
--                + investment x (1 + salvage) / 2 x cost of capital   interest
--                + price x maintenance + price x insurance
--                + footprint x allowance x state rent x 12            space
--   direct       = per year / productive hours
--                + power drawn while running x state tariff           energy
--                + consumables per hour
--   indirect     = direct x shop overhead
--   machine rate = direct + indirect            labour = the state's rate for the grade
--
-- The Indian price of a machine: where Indian makers build the class, the place of
-- the machine's reference price within its class (lowest, middle, highest) on the
-- researched Indian price range (low, typical, high); for a class only imported,
-- the reference price landed in India (duty and clearing).
--
--   cost_regions                       the states of a location (and a cluster of its own where its costs differ: Hosur),
--                                      one of them the default
--   region_cost_inputs                 a state's electricity price and factory rent
--   region_labour_rates                a state's labour cost per productive hour, by wage grade
--   location_cost_parameters           the location's costing parameters (life is the machine's own)
--   location_machine_class_economics   per machine class: the Indian price range or 'imported',
--                                      load factor, consumables per hour
--   machine_region_rates               each machine's price, rate, components and labour in each state
--   machine_rate_market_bands          what job shops ask for an hour of a class: machine_rate_market_check() says
--                                      whether each class's calculated rate falls inside it (the feedback loop)
--
-- apply_region_machine_rates('India') fills machine_region_rates for every state and
-- writes the default state's figures (Maharashtra, Pune: the user's choice) to
-- mhr_records in USD at the active budget rate, as every reader expects. A part
-- already costed keeps its cost until it is applied again. machine_price_usd is left
-- as the reference price: the machine's place in its class is read from it.
--
-- Sources and how each figure was found are in the rows (basis: listed, derived,
-- estimate). Many prices are marketplace asking prices and some are estimates: no
-- maker publishes an INR price list.
-- ════════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.cost_regions (
  location   text NOT NULL,
  region     text NOT NULL,
  name       text NOT NULL,
  state      text NOT NULL,
  cluster    text NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  PRIMARY KEY (location, region)
);
CREATE UNIQUE INDEX IF NOT EXISTS cost_regions_one_default ON public.cost_regions (location) WHERE is_default;
COMMENT ON COLUMN public.cost_regions.state IS 'The state the region lies in. A state''s own entry is its main cluster; another cluster of the state (Hosur in Tamil Nadu) has an entry of its own where its costs differ.';
COMMENT ON COLUMN public.cost_regions.cluster IS 'The industrial cluster the region''s figures are for.';

CREATE TABLE IF NOT EXISTS public.region_cost_inputs (
  location              text NOT NULL,
  region                text NOT NULL,
  currency              char(3) NOT NULL,
  electricity_per_kwh   numeric(10,4) NOT NULL CHECK (electricity_per_kwh > 0),
  electricity_basis     text NOT NULL CHECK (electricity_basis IN ('listed', 'derived', 'estimate')),
  electricity_source    text NOT NULL,
  rent_per_m2_month     numeric(10,2) NOT NULL CHECK (rent_per_m2_month > 0),
  rent_basis            text NOT NULL CHECK (rent_basis IN ('listed', 'derived', 'estimate')),
  rent_source           text NOT NULL,
  as_of                 date NOT NULL,
  PRIMARY KEY (location, region),
  FOREIGN KEY (location, region) REFERENCES public.cost_regions (location, region) ON DELETE CASCADE
);
COMMENT ON COLUMN public.region_cost_inputs.electricity_per_kwh IS 'All-in price per kWh for a medium machine shop on the high-tension industrial tariff: energy, demand charge per unit, wheeling, fuel surcharge and duty.';

CREATE TABLE IF NOT EXISTS public.region_labour_rates (
  location          text NOT NULL,
  region            text NOT NULL,
  wage_grade        smallint NOT NULL CHECK (wage_grade BETWEEN 0 AND 5),
  role              text NOT NULL,
  currency          char(3) NOT NULL,
  gross_per_month   numeric(12,2) NOT NULL CHECK (gross_per_month > 0),
  burden_pct        numeric(5,2) NOT NULL CHECK (burden_pct >= 0),
  productive_hours  numeric(8,2) NOT NULL CHECK (productive_hours > 0),
  rate_per_hour     numeric(10,2) GENERATED ALWAYS AS (round(gross_per_month * (1 + burden_pct / 100) * 12 / productive_hours, 2)) STORED,
  basis             text NOT NULL CHECK (basis IN ('listed', 'derived', 'estimate')),
  source            text NOT NULL,
  as_of             date NOT NULL,
  PRIMARY KEY (location, region, wage_grade),
  FOREIGN KEY (location, region) REFERENCES public.cost_regions (location, region) ON DELETE CASCADE
);
COMMENT ON COLUMN public.region_labour_rates.wage_grade IS 'The number of the machine''s wage grade ("5 - Metal" is 5).';
COMMENT ON COLUMN public.region_labour_rates.gross_per_month IS 'The gross monthly pay of the role: the market wage, or the state''s minimum wage for the grade''s category where that is higher.';
COMMENT ON COLUMN public.region_labour_rates.rate_per_hour IS 'What an hour of productive work costs the employer: gross x (1 + on-costs) x 12 / productive hours a year.';

CREATE TABLE IF NOT EXISTS public.location_cost_parameters (
  location            text PRIMARY KEY,
  currency            char(3) NOT NULL,
  base_fx             numeric(12,6) NOT NULL CHECK (base_fx > 0),
  capital_rate_pct    numeric(5,2) NOT NULL,
  maintenance_pct     numeric(5,2) NOT NULL,
  insurance_pct       numeric(5,2) NOT NULL,
  installation_pct    numeric(5,2) NOT NULL,
  import_landed_pct   numeric(5,2) NOT NULL,
  salvage_pct         numeric(5,2) NOT NULL,
  productive_hours    numeric(8,2) NOT NULL CHECK (productive_hours > 0),
  shop_overhead_pct   numeric(5,2) NOT NULL,
  space_allowance     numeric(5,2) NOT NULL CHECK (space_allowance > 0),
  market_margin_pct   numeric(5,2) NOT NULL DEFAULT 12,
  source              text NOT NULL,
  as_of               date NOT NULL
);
COMMENT ON COLUMN public.location_cost_parameters.base_fx IS 'Units of the location''s currency per US dollar when the inputs were researched: an imported machine''s reference price is brought in at it.';
COMMENT ON COLUMN public.location_cost_parameters.import_landed_pct IS 'What an imported machine costs over its price abroad: customs duty that cannot be credited, clearing and inland freight.';
COMMENT ON COLUMN public.location_cost_parameters.space_allowance IS 'Floor area charged per unit of machine footprint (access, material, operator): the most a machine is charged, and what it is charged where it has no allowance of its own.';

CREATE TABLE IF NOT EXISTS public.location_machine_class_economics (
  location              text NOT NULL REFERENCES public.location_cost_parameters (location) ON DELETE CASCADE,
  machine_class         text NOT NULL,
  price_basis           text NOT NULL CHECK (price_basis IN ('local_make', 'imported')),
  price_low             numeric(14,2),
  price_typical         numeric(14,2),
  price_high            numeric(14,2),
  load_factor           numeric(4,2) NOT NULL CHECK (load_factor > 0 AND load_factor <= 1),
  running_kw_low        numeric(8,2),
  running_kw_typical    numeric(8,2),
  running_kw_high       numeric(8,2),
  consumables_per_hour  numeric(10,2) NOT NULL CHECK (consumables_per_hour >= 0),
  productive_hours      numeric(8,2) CHECK (productive_hours > 0),
  basis                 text NOT NULL CHECK (basis IN ('listed', 'derived', 'estimate')),
  source                text NOT NULL,
  PRIMARY KEY (location, machine_class),
  CHECK (price_basis = 'imported' OR (price_low > 0 AND price_typical >= price_low AND price_high >= price_typical)),
  CHECK (running_kw_typical IS NULL OR (running_kw_low > 0 AND running_kw_typical >= running_kw_low AND running_kw_high >= running_kw_typical))
);
COMMENT ON COLUMN public.location_machine_class_economics.price_basis IS 'local_make: makers in the location build the class, and the price range is theirs (in the location''s currency). imported: the class is bought abroad, and a machine''s price is its reference price landed.';
COMMENT ON COLUMN public.location_machine_class_economics.load_factor IS 'Average power drawn over the machine''s rated power: used where the class has no running power of its own.';
COMMENT ON COLUMN public.location_machine_class_economics.running_kw_typical IS 'The average power a machine of the class draws while it runs, in kW, as machines of the location are built (low, typical, high by size). The reference machine''s rated power is that of a larger machine and overstates it.';
COMMENT ON COLUMN public.location_machine_class_economics.productive_hours IS 'Productive hours a year of this class where they differ from the location''s (a machine too costly to stand is run three shifts).';

CREATE TABLE IF NOT EXISTS public.machine_region_rates (
  machine_id      uuid NOT NULL REFERENCES public.mhr_records (id) ON DELETE CASCADE,
  region          text NOT NULL,
  currency        char(3) NOT NULL,
  machine_price   numeric(16,2) NOT NULL,
  direct_rate     numeric(12,2) NOT NULL,
  indirect_rate   numeric(12,2) NOT NULL,
  machine_rate    numeric(12,2) GENERATED ALWAYS AS (direct_rate + indirect_rate) STORED,
  labour_rate     numeric(12,2),
  components      jsonb NOT NULL,
  computed_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (machine_id, region)
);
COMMENT ON TABLE public.machine_region_rates IS 'What a reference machine costs an hour in each state of its location, in the location''s currency, with the parts the figure is made of.';

-- Reference data: everybody signed in may read it (a part's state is chosen from it), only the service role writes it.
ALTER TABLE public.cost_regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.region_cost_inputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.region_labour_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.location_cost_parameters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.location_machine_class_economics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.machine_region_rates ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cost_regions', 'region_cost_inputs', 'region_labour_rates', 'location_cost_parameters',
                           'location_machine_class_economics', 'machine_region_rates'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true)', t || '_read', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- Calculates every reference Machining and Stock Machining machine of a location in each of its states, keeps the result in
-- machine_region_rates, and writes the default state's figures to mhr_records in USD (the active budget rate, else the rate the
-- inputs were researched at). Returns how many machines of mhr_records changed. Running it again changes nothing.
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

  WITH machines AS (
    SELECT m.id, m.machine_price_usd, m.machine_power_kw, m.machine_length_mm, m.machine_width_mm, m.footprint_allowance_factor,
           coalesce(nullif(m.machine_life_yr, 0), 10) AS life,
           nullif(substring(m.wage_grade from '^\d+'), '')::smallint AS grade,
           e.price_basis, e.price_low, e.price_typical, e.price_high, e.load_factor, e.consumables_per_hour,
           e.running_kw_low, e.running_kw_typical, e.running_kw_high,
           coalesce(e.productive_hours, par.productive_hours) AS hours,
           (percent_rank() OVER (PARTITION BY m.machine_class ORDER BY m.machine_price_usd))::numeric AS place,
           min(m.machine_price_usd) OVER (PARTITION BY m.machine_class) AS class_low,
           max(m.machine_price_usd) OVER (PARTITION BY m.machine_class) AS class_high
      FROM mhr_records m
      JOIN location_machine_class_economics e ON e.location = m.location AND e.machine_class = m.machine_class
     WHERE m.location = p_location
       AND m.organization_id IS NULL
       AND coalesce(nullif(m.process_group, ''), nullif(m.commodity_code, '')) IN ('Machining', 'Stock Machining')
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
           p.running_kw * c.electricity_per_kwh AS energy,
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
           'rate_basis', 'Calculated from Indian inputs for ' || v_region || ' (migration 1225): depreciation, interest, maintenance, insurance, space, energy, consumables and shop overhead',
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
-- The feedback loop: what job shops of the location charge for an hour of each class, and how the calculated rate compares.
-- A calculated rate is a cost; a job shop's price carries its margin, so the calculated machine + labour rate of the middle
-- machine of a class, with the location's market margin on top, must fall inside the range the market asks. A class outside
-- its range is a wrong input (price, power, wages, hours), to be found and corrected, not a number to ship.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.machine_rate_market_bands (
  location       text NOT NULL REFERENCES public.location_cost_parameters (location) ON DELETE CASCADE,
  machine_class  text NOT NULL,
  currency       char(3) NOT NULL,
  rate_low       numeric(12,2) NOT NULL CHECK (rate_low > 0),
  rate_typical   numeric(12,2) NOT NULL,
  rate_high      numeric(12,2) NOT NULL,
  basis          text NOT NULL CHECK (basis IN ('listed', 'derived', 'estimate')),
  source         text NOT NULL,
  as_of          date NOT NULL,
  PRIMARY KEY (location, machine_class),
  CHECK (rate_typical >= rate_low AND rate_high >= rate_typical)
);
COMMENT ON TABLE public.machine_rate_market_bands IS 'What job shops of a location ask for an hour of a machine class, operator included, material, tooling and tax excluded: the range the calculated rates are checked against.';
COMMENT ON COLUMN public.location_cost_parameters.market_margin_pct IS 'The margin a job shop''s asking price carries over its cost: added to a calculated rate before it is compared with the market range.';

ALTER TABLE public.machine_rate_market_bands ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS machine_rate_market_bands_read ON public.machine_rate_market_bands;
CREATE POLICY machine_rate_market_bands_read ON public.machine_rate_market_bands FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.machine_rate_market_bands FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.machine_rate_market_bands TO authenticated;
GRANT ALL ON public.machine_rate_market_bands TO service_role;

-- Each class that has a market range, in each region: the middle machine's calculated machine + labour rate, the same with the
-- market margin, the range, and the verdict (within, above, below).
CREATE OR REPLACE FUNCTION public.machine_rate_market_check(p_location text, p_region text DEFAULT NULL)
RETURNS TABLE (region text, machine_class text, machines integer, calculated_cost numeric, calculated_price numeric,
               market_low numeric, market_typical numeric, market_high numeric, verdict text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH rated AS (
    SELECT g.region, m.machine_class::text AS machine_class,
           g.machine_rate + coalesce(g.labour_rate, 0) * coalesce(nullif(m.operators, 0), 1) AS cost
      FROM machine_region_rates g
      JOIN mhr_records m ON m.id = g.machine_id
     WHERE m.location = p_location AND (p_region IS NULL OR g.region = p_region)
  ), middle AS (
    SELECT r.region, r.machine_class, count(*)::integer AS machines,
           round((percentile_cont(0.5) WITHIN GROUP (ORDER BY r.cost))::numeric, 2) AS cost
      FROM rated r
     GROUP BY r.region, r.machine_class
  )
  SELECT x.region, x.machine_class, x.machines, x.cost, round(x.cost * (1 + par.market_margin_pct / 100), 2),
         b.rate_low, b.rate_typical, b.rate_high,
         CASE WHEN x.cost * (1 + par.market_margin_pct / 100) > b.rate_high THEN 'above'
              WHEN x.cost * (1 + par.market_margin_pct / 100) < b.rate_low THEN 'below'
              ELSE 'within' END
    FROM middle x
    JOIN machine_rate_market_bands b ON b.location = p_location AND b.machine_class = x.machine_class
    JOIN location_cost_parameters par ON par.location = p_location
   ORDER BY x.region, x.machine_class;
$$;
REVOKE ALL ON FUNCTION public.machine_rate_market_check(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.machine_rate_market_check(text, text) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Reference rows (researched 2026-12-08)
-- ----------------------------------------------------------------------------
INSERT INTO public.location_cost_parameters
  (location, currency, base_fx, capital_rate_pct, maintenance_pct, insurance_pct, installation_pct, import_landed_pct, salvage_pct,
   productive_hours, shop_overhead_pct, space_allowance, source, as_of)
VALUES
  ('India', 'INR', 92.6882, 11, 4, 0.3, 10, 11.5, 5, 3100, 12, 2.5,
   'Cost of capital: MSME machinery term loans 9.75-12.5% (repo 6.00% from 4 Dec 2026, bank benchmarks 8.65-9.0%). Hours: two shifts x 8 h x 300 days at 65% utilisation. Import: 8.25% duty on CIF not creditable + clearing. Maintenance, insurance, installation, salvage and shop overhead are estimates within the ranges found (ICMAI CAS-3; job-shop cost guides). FX: RBI reference rate of 7 Dec 2026.',
   '2026-12-08')
ON CONFLICT (location) DO NOTHING;

INSERT INTO public.cost_regions (location, region, name, state, cluster, is_default) VALUES
  ('India', 'Maharashtra',   'Maharashtra',        'Maharashtra',   'Pune (Chakan, Bhosari, Pimpri-Chinchwad)', true),
  ('India', 'Karnataka',     'Karnataka',          'Karnataka',     'Bengaluru (Peenya, Bommasandra)',          false),
  ('India', 'Tamil Nadu',    'Tamil Nadu',         'Tamil Nadu',    'Chennai (Ambattur, Sriperumbudur, Oragadam)', false),
  ('India', 'Hosur',         'Hosur (Tamil Nadu)', 'Tamil Nadu',    'Hosur (SIPCOT)',                           false),
  ('India', 'Gujarat',       'Gujarat',            'Gujarat',       'Ahmedabad (Vatva, Sanand), Rajkot',        false),
  ('India', 'Haryana',       'Haryana',            'Haryana',       'Faridabad, Manesar, Gurugram',             false),
  ('India', 'Delhi',         'Delhi',              'Delhi',         'Delhi NCR',                                false),
  ('India', 'Telangana',     'Telangana',          'Telangana',     'Hyderabad (Jeedimetla, Patancheru)',       false),
  ('India', 'Punjab',        'Punjab',             'Punjab',        'Ludhiana (Focal Point)',                   false),
  ('India', 'Uttar Pradesh', 'Uttar Pradesh',      'Uttar Pradesh', 'Noida, Ghaziabad',                         false)
ON CONFLICT (location, region) DO NOTHING;

INSERT INTO public.region_cost_inputs
  (location, region, currency, electricity_per_kwh, electricity_basis, electricity_source, rent_per_m2_month, rent_basis, rent_source, as_of)
VALUES
  ('India', 'Maharashtra', 'INR', 13.10, 'listed', 'MERC order of 25 Mar 2026 (Case 75 of 2025), HT I(A): Rs 650/kVA + Rs 8.44/kVAh + wheeling Rs 0.81, duty 7.5% and tax on sale 27.9 p/unit: Rs 13.08/kWh for a 500 kVA two-shift shop; LT industry Rs 12.10',
     280, 'derived', 'Chakan factory sheds, median of 2026 listings Rs 26/sq ft (Knight Frank warehousing 23-33); inner Pune galas run to Rs 48/sq ft', '2026-12-08'),
  ('India', 'Karnataka', 'INR', 9.40, 'listed', 'KERC order of 3 Mar 2026, BESCOM HT-2(a): Rs 365/kVA + Rs 6.70/kWh, 9% tax, true-up and pension surcharge as reported: Rs 9.43/kWh; LT-5 industry Rs 7.37',
     350, 'derived', 'Peenya Rs 35/sq ft and Bommasandra Rs 30/sq ft (2026 listings; Knight Frank 22-42)', '2026-12-08'),
  ('India', 'Tamil Nadu', 'INR', 10.30, 'listed', 'TNERC T.O. 7 of 2026, HT tariff I: Rs 608/kVA + Rs 7.50/kWh, 5% tax (the July 2026 rise is deferred for industry): Rs 9.90/kWh, 10.89 with the peak-hour charge; CEA March 2026 edition Rs 10.30',
     280, 'derived', 'Sriperumbudur / Oragadam Rs 26/sq ft (Knight Frank 22-28); Ambattur Rs 30/sq ft', '2026-12-08'),
  ('India', 'Hosur', 'INR', 10.30, 'listed', 'Tamil Nadu''s tariff applies: TNERC T.O. 7 of 2026, HT tariff I: Rs 608/kVA + Rs 7.50/kWh, 5% tax: Rs 9.90/kWh, 10.89 with the peak-hour charge',
     237, 'derived', 'Hosur Rs 22/sq ft (Knight Frank warehousing range 21-26; no shed listings read)', '2026-12-08'),
  ('India', 'Gujarat', 'INR', 8.15, 'derived', 'GERC tariff schedule from 1 Apr 2026, HTP-I (state discoms): Rs 150/kVA + Rs 4.00/kWh, duty 15%, fuel surcharge about Rs 2.55/kWh as reported: Rs 8.15/kWh; Torrent Ahmedabad is about Rs 10.9',
     180, 'derived', 'Ahmedabad Vatva Rs 16 and Sanand Rs 18/sq ft (2026 listings; Knight Frank 18-27); Rajkot Rs 12', '2026-12-08'),
  ('India', 'Haryana', 'INR', 8.80, 'derived', 'DHBVN sales circular D-06/2026: Rs 290/kVA + Rs 6.95/kVAh, duty 10 p/kWh + 2% municipal tax: Rs 8.55/kWh, 9.03 if the 47 p fuel surcharge continues',
     300, 'derived', 'Faridabad Rs 25, Gurugram Rs 28 and IMT Manesar Rs 32/sq ft (2026 listings)', '2026-12-08'),
  ('India', 'Delhi', 'INR', 12.00, 'estimate', 'DERC tariff of 2021 still in force (Rs 250/kVA + Rs 7.75/kVAh, 5% tax) with the June 2026 power purchase adjustment and pension and regulatory surcharges, a stack that is partly estimated: Rs 12.03/kWh',
     300, 'estimate', 'No Delhi shed listings read; Gurugram''s Rs 28/sq ft stands in', '2026-12-08'),
  ('India', 'Telangana', 'INR', 9.90, 'listed', 'TGERC order of 30 Mar 2026, HT-I(A): Rs 500/kVA + Rs 7.65/kVAh, duty 6 p/kWh: Rs 9.63/kWh, 10.15 with the two-shift time-of-day charge',
     269, 'derived', 'Hyderabad Jeedimetla / Patancheru Rs 25/sq ft (2026 listings; Knight Frank 18-28)', '2026-12-08'),
  ('India', 'Punjab', 'INR', 8.00, 'listed', 'PSERC tariff order FY 2026-27, Large Supply: Rs 210/kVA + Rs 5.90/kVAh, duty 13-15%: Rs 7.73/kWh, 8.21 with cess and municipal tax',
     140, 'derived', 'Ludhiana Focal Point Rs 13/sq ft (2026 listings)', '2026-12-08'),
  ('India', 'Uttar Pradesh', 'INR', 9.40, 'derived', 'UPPCL public notice FY 2026-27, HV-2: Rs 300/kVA + Rs 7.10/kVAh, duty 7.5%: Rs 9.00/kWh before the monthly fuel surcharge (up to +10%)',
     243, 'estimate', 'No UP shed listings read; the NCR warehousing average of Rs 22.6/sq ft (Knight Frank H1 2026) stands in', '2026-12-08')
ON CONFLICT (location, region) DO NOTHING;

-- Labour: gross monthly pay by wage grade, researched by city on 2026-12-09: what the role is paid there (job postings and
-- salary pages of 2026), or the state's minimum wage for the grade's category where that is higher (grade 0 unskilled, 1-2
-- semi-skilled, 3-4 skilled, 5 highly skilled). The person at the machine every hour is its operator: grade 5 (CNC mills and
-- lathes) is an experienced CNC operator of the city (Pune Rs 24,000), not the setter or the programmer, who are shared between
-- machines. Shop-floor pay is compressed just above the minimum wage, and the ladder says so. On-costs 35%
-- (provident fund 13%, ESI or insurance, bonus 8.33%, gratuity 4.81%, canteen and transport). 1,850 productive hours a year.
INSERT INTO public.region_labour_rates (location, region, wage_grade, role, currency, gross_per_month, burden_pct, productive_hours, basis, source, as_of)
SELECT 'India', s.region, g.grade, g.role, 'INR',
       greatest(s.market[g.grade + 1],
                CASE g.category WHEN 'unskilled' THEN s.min_unskilled WHEN 'semi' THEN s.min_semi WHEN 'skilled' THEN s.min_skilled ELSE s.min_high END),
       35, 1850,
       s.basis,
       CASE WHEN CASE g.category WHEN 'unskilled' THEN s.min_unskilled WHEN 'semi' THEN s.min_semi WHEN 'skilled' THEN s.min_skilled ELSE s.min_high END
                 > s.market[g.grade + 1]
            THEN 'The state minimum wage for the category (' || s.min_source || '), which is above what the role is paid (' || s.market_source || ')'
            ELSE 'What the role is paid: ' || s.market_source || '; above the state minimum (' || s.min_source || ')' END,
       '2026-12-09'
  FROM (VALUES
    (0, 'Helper, machine tender',                        'unskilled'),
    (1, 'Semi-skilled operator',                         'semi'),
    (2, 'Machine operator (saw, grinder, drill)',        'semi'),
    (3, 'Operator of a CNC or gear machine',             'skilled'),
    (4, 'CNC operator; inspector',                       'skilled'),
    (5, 'CNC operator, experienced',                     'high')
  ) AS g(grade, role, category)
  CROSS JOIN (VALUES
    ('Maharashtra',   ARRAY[17000, 18000, 19500, 20750, 22000, 24000], 16800, 17815, 19240, 19240, 'derived',
       'Maharashtra engineering industry, Zone I, 1 Jul-31 Dec 2026', 'Pune CNC operator Rs 25,290 (Jooble, Nov 2026), job ads Rs 25,000-38,000, Indeed Rs 18,293 (Jan 2024)'),
    ('Karnataka',     ARRAY[17000, 18500, 20000, 21000, 22000, 24000], 23376, 25714, 28285, 31114, 'derived',
       'Karnataka notification of 22 May 2026, Bengaluru, as the government stated it (a published table is 10% higher); challenged in the High Court, in force', 'Bengaluru CNC and VMC operator job ads Rs 20,000-30,000, undated'),
    ('Tamil Nadu',    ARRAY[16000, 17000, 18500, 19500, 20500, 22250], 15505, 15880, 16105, 16105, 'derived',
       'Tamil Nadu general engineering and fabrication, Zone A, with the 2026-27 dearness allowance', 'Chennai CNC operator Rs 18,000-22,000, VMC operator Rs 25,000-35,000 cost to company (2026 job ads)'),
    ('Hosur',         ARRAY[15600, 16500, 18000, 19000, 20000, 21750], 15505, 15880, 16105, 16105, 'derived',
       'Tamil Nadu general engineering and fabrication, Zone A, with the 2026-27 dearness allowance', 'Hosur CNC operator Rs 19,929 (Indeed, Jan 2026), VMC operator Rs 20,000-22,000, helper Rs 15,000-19,000 (2025-26 job ads)'),
    ('Gujarat',       ARRAY[14000, 15000, 16500, 17500, 18500, 20250], 13637, 13897, 14209, 14209, 'estimate',
       'Gujarat Zone I, 1 Oct 2026', 'Ahmedabad Rs 19,403 and Rajkot Rs 16,328 CNC operator (Indeed, Dec 2023), carried forward'),
    ('Haryana',       ARRAY[15300, 16800, 18000, 19250, 20500, 22250], 15221, 16781, 18501, 19426, 'estimate',
       'Haryana, 1 Apr 2026', 'Faridabad Rs 17,512, Manesar Rs 20,012, Gurugram Rs 21,836 CNC operator (Indeed, Dec 2023), carried forward'),
    ('Delhi',         ARRAY[18500, 20400, 21500, 22000, 22500, 24000], 18456, 20371, 22411, 24356, 'estimate',
       'Delhi, 1 Apr 2025, still the latest order', 'no Delhi wage data found: the minimum wage with a small premium'),
    ('Telangana',     ARRAY[16000, 17000, 18500, 19250, 20000, 22000], 16000, 17000, 18500, 20000, 'estimate',
       'Telangana G.O.Ms.No.6, Zone I, 1 Jun 2026 (basic; the dearness allowance was not found)', 'Hyderabad CNC operator Rs 16,949 (Indeed, Jan 2024), carried forward'),
    ('Punjab',        ARRAY[13500, 14500, 15500, 16500, 17500, 19000], 13486, 14383, 15414, 16601, 'estimate',
       'Punjab, 1 May 2026', 'Ludhiana CNC operator Rs 16,266 (Indeed, Dec 2023), carried forward'),
    ('Uttar Pradesh', ARRAY[14000, 15500, 17200, 18350, 19500, 21250], 13884, 15271, 17106, 17106, 'estimate',
       'Uttar Pradesh Zone I (Noida, Ghaziabad), 1 Oct 2026', 'Noida CNC operator Rs 21,772 (Indeed, Mar 2024)')
  ) AS s(region, market, min_unskilled, min_semi, min_skilled, min_high, basis, min_source, market_source)
ON CONFLICT (location, region, wage_grade) DO NOTHING;

-- Machine classes. Prices in rupees, ex-works India, excluding GST: marketplace asking prices and listed-company averages
-- (Jyoti CNC Rs 35.6 lakh a machine, Macpower Rs 20-29 lakh) unless the basis says estimate.
INSERT INTO public.location_machine_class_economics
  (location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, consumables_per_hour, basis, source)
SELECT v.location, v.machine_class, v.price_basis, v.price_low::numeric, v.price_typical::numeric, v.price_high::numeric, v.load_factor, v.consumables_per_hour, v.basis, v.source
  FROM (VALUES
  ('India', 'band_saw',        'local_make',   120000,   650000,  2500000, 0.50,  5, 'listed',   'Band saws: manual 200-300 mm Rs 0.8-2.7 lakh, semi-automatic double column 300-400 mm Rs 3.6-7.8 lakh (the typical saw), automatic NC Rs 9-18.5 lakh (Multicut, Indotech, ITL), large automatic Rs 25-45 lakh (estimate)'),
  ('India', 'stock_prep_lathe','local_make',   650000,  1750000,  5000000, 0.30, 15, 'listed',   'CNC 2-axis turning centres: small Rs 6.5-16 lakh (LMW Smart Turn Rs 13.5 lakh), medium Rs 12.75-28 lakh (Macpower average Rs 20 lakh), large Rs 30-90 lakh'),
  ('India', 'stock_prep_mill', 'local_make',  1100000,  2900000,  8800000, 0.30, 21, 'listed',   'Vertical machining centres: small Rs 11-24.5 lakh (BFW BMV-50, Macpower V855), medium Rs 17.5-47.5 lakh, large Rs 34-88 lakh'),
  ('India', '2_axis_lathe',    'local_make',   650000,  1750000,  9000000, 0.30, 15, 'listed',   'CNC 2-axis turning centres: small Rs 6.5-16 lakh (LMW Smart Turn Rs 13.5 lakh), medium Rs 12.75-28 lakh, large 15 inch and over Rs 30-90 lakh'),
  ('India', '3_axis_lathe',    'local_make',  1975000,  3500000,  5500000, 0.30, 15, 'listed',   'Turn-mill centres with live tooling Rs 19.75-55 lakh'),
  ('India', '2_axis_bar_feed_lathe_with_sub_spindle', 'local_make', 4500000, 6500000, 9000000, 0.30, 15, 'estimate', 'Twin-spindle bar-feed lathes, Indian make Rs 45-90 lakh; no listing found'),
  ('India', '3_axis_bar_feed_lathe_with_sub_spindle', 'local_make', 5000000, 7500000, 10000000, 0.30, 15, 'estimate', 'Sub-spindle bar-feed lathes with live tooling, Indian make; no listing found'),
  ('India', '3_axis_mill',     'local_make',  1100000,  2900000,  8800000, 0.30, 21, 'listed',   'Vertical machining centres: small Rs 11-24.5 lakh, medium Rs 17.5-47.5 lakh (Macpower Rs 29 lakh), large Rs 34-88 lakh'),
  ('India', '4_axis_mill',     'local_make',  1500000,  4500000, 16000000, 0.30, 21, 'listed',   'Machining centre with a rotary axis (add-on Rs 2-6.5 lakh) to horizontal machining centres: 400 pallet Rs 28-85 lakh, 500/630 pallet Rs 35-160 lakh'),
  ('India', '5_axis_mill',     'local_make',  3500000, 12500000, 60000000, 0.30, 25, 'listed',   '5-axis machining centres: Indian small trunnion Rs 35-125 lakh; medium and large are imported, Rs 2-6 crore (estimate)'),
  ('India', '3_axis_router',   'local_make',   380000,  1000000,  1800000, 0.35,  5, 'listed',   'CNC routers 1325: Rs 3.8-8 lakh, with tool changer Rs 12-18 lakh'),
  ('India', '5_axis_router',   'local_make',  3500000,  5500000,  7000000, 0.35,  8, 'listed',   '5-axis CNC routers Rs 35-70 lakh'),
  ('India', 'drill_press',     'local_make',    45000,   150000,  1200000, 0.35,  2, 'listed',   'Pillar drills Rs 0.45-1 lakh, radial drills Rs 1.2-12 lakh'),
  ('India', 'gun_drill',       'local_make',   750000,  5000000, 15000000, 0.35, 15, 'listed',   'Gun drilling machines Rs 7.5 lakh to Rs 1.5 crore'),
  ('India', 'deep_bore_machine','local_make', 3200000,  8500000, 30000000, 0.35, 15, 'listed',   'Deep-hole (BTA) boring machines Rs 32 lakh to Rs 3 crore (Precihole Rs 85 lakh)'),
  ('India', 'broach',          'local_make',   600000,  1000000,  4000000, 0.35,  8, 'listed',   'Hydraulic broaching machines 10-25 t Rs 6-10.85 lakh; larger Rs 15-40 lakh (estimate)'),
  ('India', 'shaper',          'local_make',   120000,   200000,   400000, 0.35,  3, 'estimate', 'Slotters and shapers; no listing found'),
  ('India', 'internal_grinder','local_make',   575000,  2500000,  8000000, 0.45, 10, 'listed',   'Internal grinders Rs 5.75-25 lakh; CNC Rs 30-80 lakh (estimate)'),
  ('India', 'cylindrical_grinder','local_make', 320000, 1800000,  9000000, 0.45, 10, 'listed',   'Cylindrical grinders: hydraulic Rs 3.2-25 lakh, CNC Rs 15-25 lakh (the typical one), Micromatic Grinding class Rs 35-90 lakh (estimate)'),
  ('India', 'reciprocating_surface_grinder','local_make', 190000, 1000000, 6000000, 0.45, 8, 'listed', 'Surface grinders: manual Rs 1.25-4 lakh, hydraulic Rs 3.6-19 lakh, CNC Rs 25-60 lakh (estimate)'),
  ('India', 'rotary_surface_grinder','local_make', 950000, 1500000, 2500000, 0.45,  8, 'listed',   'Rotary surface grinders Rs 9.5-25 lakh (Alex R40)'),
  ('India', 'wire_edm',        'local_make',   510000,  1800000,  6000000, 0.50, 10, 'listed',   'Wire EDM: reusable-wire Rs 5.1-12.5 lakh, brass-wire submerged Rs 11.5-45 lakh (Electronica; the typical one about Rs 18 lakh), imported Rs 40-75 lakh (estimate)'),
  ('India', 'hob_machine',     'local_make',  1400000,  7250000, 25000000, 0.35, 10, 'listed',   'Gear hobbing: mechanical Rs 2.5-14 lakh, CNC Rs 45-93 lakh, imported Rs 2-5 crore (estimate)'),
  ('India', 'manual_bench_cell','local_make',   30000,    60000,   100000, 0.30,  1, 'estimate', 'Bench with air tools; no listing found'),
  ('India', 'manual_deburr',   'local_make',    30000,    60000,   100000, 0.30,  1, 'estimate', 'Deburring bench with air tools; no listing found'),
  ('India', 'automated_deburr','local_make',   650000,  3500000,  9000000, 0.35,  5, 'listed',   'Deburring machines Rs 1-12.8 lakh, cobot cells Rs 10.8-15 lakh, robotic cells Rs 35-90 lakh (estimate)'),
  ('India', 'machining_inspection','local_make', 100000,  250000,   400000, 0.30,  1, 'estimate', 'Inspection bench (surface plate, height gauge); no listing found'),
  ('India', 'special_inspection','local_make',  700000,  3200000,  5500000, 0.30,  2, 'listed',   'Coordinate measuring machines: manual Rs 7 lakh, bridge Rs 30-35 lakh (Mitutoyo), to Rs 55 lakh'),
  ('India', 'simultaneous_turning','imported',  NULL, NULL, NULL, 0.30, 15, 'derived', 'Twin-turret and multi-spindle turning is imported: the reference price landed in India'),
  ('India', 'machining_millturn','imported',    NULL, NULL, NULL, 0.30, 20, 'derived', 'Multi-tasking mill-turn centres are imported (Rs 1.5-6 crore, estimate): the reference price landed in India'),
  ('India', 'jig_bore',        'imported',      NULL, NULL, NULL, 0.35, 10, 'derived', 'Jig borers are imported: the reference price landed in India'),
  ('India', 'jig_grind',       'imported',      NULL, NULL, NULL, 0.45, 10, 'derived', 'Jig grinders are imported: the reference price landed in India'),
  ('India', 'threaded_wheel_gear_grinder','imported', NULL, NULL, NULL, 0.45, 15, 'derived', 'Generating gear grinders are imported: the reference price landed in India'),
  ('India', 'profile_gear_grinder','imported',  NULL, NULL, NULL, 0.45, 15, 'derived', 'Profile gear grinders are imported: the reference price landed in India'),
  ('India', 'bevel_gear_cutting_machine','imported', NULL, NULL, NULL, 0.35, 12, 'derived', 'CNC bevel gear cutting machines are imported: the reference price landed in India'),
  ('India', 'shaver',          'imported',      NULL, NULL, NULL, 0.35, 10, 'derived', 'Gear shaving machines are imported: the reference price landed in India'),
  ('India', 'spline_roller',   'imported',      NULL, NULL, NULL, 0.35, 10, 'derived', 'Spline rolling machines are imported: the reference price landed in India'),
  ('India', 'scribe',          'imported',      NULL, NULL, NULL, 0.30,  8, 'derived', 'Chemical-milling scribing cells: the reference price landed in India'),
  ('India', 'etch_cell',       'imported',      NULL, NULL, NULL, 0.50, 20, 'derived', 'Chemical-milling etch cells: the reference price landed in India'),
  ('India', 'mask_cure',       'imported',      NULL, NULL, NULL, 0.50,  5, 'derived', 'Chemical-milling mask cure ovens: the reference price landed in India'),
  ('India', 'xrf_analyzer',    'imported',      NULL, NULL, NULL, 0.30,  1, 'derived', 'XRF analysers are imported: the reference price landed in India')
  ) AS v(location, machine_class, price_basis, price_low, price_typical, price_high, load_factor, consumables_per_hour, basis, source)
ON CONFLICT (location, machine_class) DO NOTHING;

-- The power a machine of the location draws on average while it runs (kW), researched 2026-12-09. Indian makers' connected loads
-- (BFW, LMW, Macpower: a machining centre of 600-900 mm travel is 19-28 kVA, a 250 mm turning centre 25 kVA, a 300 mm band saw
-- 4-5 kW; Electronica wire EDM 3-10 kVA) and measured draw (15-25% of connected load for mills and lathes: Heidenhain, NIST),
-- plus 0.7 kW a CNC machine for the shop's compressed air and lighting. The reference machines are larger: their rated power
-- overstated the energy three to four times.
UPDATE public.location_machine_class_economics e
   SET running_kw_low = v.low, running_kw_typical = v.typical, running_kw_high = v.high
  FROM (VALUES
    ('band_saw', 1.5, 2.2, 8.0),
    ('stock_prep_lathe', 2.5, 4.7, 8.0),
    ('stock_prep_mill', 2.7, 5.2, 9.7),
    ('2_axis_lathe', 2.5, 4.7, 10.7),
    ('3_axis_lathe', 4.7, 6.2, 8.7),
    ('2_axis_bar_feed_lathe_with_sub_spindle', 5.0, 7.0, 10.0),
    ('3_axis_bar_feed_lathe_with_sub_spindle', 5.5, 7.5, 10.5),
    ('3_axis_mill', 2.7, 5.2, 9.7),
    ('4_axis_mill', 3.9, 8.7, 15.7),
    ('5_axis_mill', 6.7, 10.0, 16.7),
    ('3_axis_router', 1.5, 3.0, 5.0),
    ('5_axis_router', 4.0, 7.0, 10.0),
    ('drill_press', 0.5, 1.0, 1.8),
    ('gun_drill', 6.0, 9.0, 14.0),
    ('deep_bore_machine', 8.0, 14.0, 25.0),
    ('broach', 2.0, 4.0, 8.0),
    ('shaper', 1.0, 2.0, 3.0),
    ('internal_grinder', 2.5, 3.5, 5.0),
    ('cylindrical_grinder', 3.0, 4.5, 7.0),
    ('reciprocating_surface_grinder', 1.5, 3.5, 5.0),
    ('rotary_surface_grinder', 4.0, 6.0, 10.0),
    ('wire_edm', 1.8, 4.0, 6.0),
    ('hob_machine', 3.0, 4.5, 7.0),
    ('manual_bench_cell', 0.2, 0.3, 0.5),
    ('manual_deburr', 0.2, 0.3, 0.5),
    ('automated_deburr', 1.0, 3.0, 8.0),
    ('machining_inspection', 0.1, 0.2, 0.3),
    ('special_inspection', 0.6, 2.5, 3.0)
  ) AS v(machine_class, low, typical, high)
 WHERE e.location = 'India' AND e.machine_class = v.machine_class AND e.running_kw_typical IS NULL;

-- A measuring machine works one shift and stands between jobs: 1,500 productive hours (estimate).
UPDATE public.location_machine_class_economics SET productive_hours = 1500
 WHERE location = 'India' AND machine_class = 'special_inspection' AND productive_hours IS NULL;

-- What Indian job shops ask for an hour, operator included (2026 listings with seller and city, and tool-room and institute
-- rate charts). Low: the small shops; high: organised shops and tool rooms. A small shop's price is often below a full cost
-- (written-down machines, the owner at the machine): the calculated rate of a compliant shop sits between the two.
INSERT INTO public.machine_rate_market_bands (location, machine_class, currency, rate_low, rate_typical, rate_high, basis, source, as_of) VALUES
  ('India', 'band_saw',            'INR',  100,  200,  350, 'estimate', 'No hourly market rate found (Pune asks Rs 300 a piece); institutes charge Rs 200 (IIT Kanpur) to Rs 750', '2026-12-09'),
  ('India', '2_axis_lathe',        'INR',  125,  325,  800, 'listed',   'CNC turning job work: small shops Rs 125-550 (Pune Rs 200-350, Gujarat Rs 250-550, Chennai Rs 240); tool rooms Rs 200-450; guides Rs 450-1,000', '2026-12-09'),
  ('India', 'stock_prep_lathe',    'INR',  125,  325,  800, 'listed',   'CNC turning job work, as for the 2-axis lathe', '2026-12-09'),
  ('India', '3_axis_lathe',        'INR',  250,  450,  900, 'estimate', 'Turn-mill job work: no rate found; judged from CNC turning and machining-centre asks', '2026-12-09'),
  ('India', '3_axis_mill',         'INR',  250,  475, 1000, 'listed',   'VMC job work: small shops Rs 250-850 (Pune Rs 250-550, Bengaluru Rs 420-550, Gujarat Rs 360-800); tool rooms Rs 350-800, CSIR-CMERI Rs 1,400; large beds Rs 700-1,500', '2026-12-09'),
  ('India', 'stock_prep_mill',     'INR',  250,  475, 1000, 'listed',   'VMC job work, as for the 3-axis mill', '2026-12-09'),
  ('India', '4_axis_mill',         'INR',  380,  800, 1200, 'listed',   'VMC with 4th axis Rs 380-500 (CSIR-CMERI Rs 1,030); horizontal machining centres Rs 800-1,200 (Faridabad, Pune, Kolhapur, Vadodara)', '2026-12-09'),
  ('India', '5_axis_mill',         'INR',  550, 1750, 3000, 'listed',   '5-axis job work: Ahmedabad shops Rs 550-750; Kolkata tool room Rs 800, CSIR-CMERI Rs 1,750, Ludhiana tool room Rs 3,000 (2021); guides Rs 1,200-2,600', '2026-12-09'),
  ('India', 'wire_edm',            'INR',  175,  400, 1240, 'listed',   'Wire EDM job work: small shops Rs 175-400 (Pune Rs 350-400), imported machines Rs 800; tool rooms Rs 640-800, CSIR-CMERI Rs 1,240', '2026-12-09'),
  ('India', 'cylindrical_grinder', 'INR',  150,  300,  900, 'listed',   'Cylindrical grinding job work: Pune Rs 150-480 (seven sellers, middle Rs 300), Coimbatore and Bengaluru Rs 165-500; CNC Rs 500 (Ludhiana tool room) to Rs 900 (CSIR-CMERI)', '2026-12-09'),
  ('India', 'reciprocating_surface_grinder', 'INR', 125, 300, 760, 'listed', 'Surface grinding job work: Pune Rs 200-350 (eight sellers), CNC or large Rs 500-550; tool rooms Rs 125-300, CSIR-CMERI Rs 730-760', '2026-12-09'),
  ('India', 'special_inspection',  'INR',  450, 1000, 1850, 'listed',   'CMM inspection: Pune Rs 800-1,000, Chennai Rs 1,000-1,500; tool rooms Rs 450-800, CSIR-CMERI Rs 1,850', '2026-12-09'),
  ('India', 'drill_press',         'INR',  100,  150,  300, 'estimate', 'Drilling job work: no rate found; bench work Rs 110 (Ludhiana tool room) and conventional-machine rates', '2026-12-09')
ON CONFLICT (location, machine_class) DO NOTHING;

-- A machine bought abroad at these prices is not left standing: three shifts x 8 h x 300 days at 67% (estimate).
UPDATE public.location_machine_class_economics SET productive_hours = 4800
 WHERE location = 'India' AND price_basis = 'imported' AND productive_hours IS NULL;

SELECT public.apply_region_machine_rates('India');

-- One India labour benchmark held its dollar figure in the rupee column (2.75 labelled INR beside siblings of about 230): the
-- location comparison's labels read it. Its rupee figure is the one its sibling of the same dollar rate holds.
DO $$
BEGIN
  IF to_regclass('public.lhr_benchmark_rates') IS NOT NULL THEN
    UPDATE public.lhr_benchmark_rates b
       SET lhr = s.lhr
      FROM public.lhr_benchmark_rates s
     WHERE b.location = 'India' AND b.currency = 'INR' AND b.lhr = b.lhr_usd_effective
       AND s.location = 'India' AND s.currency = 'INR' AND s.lhr_usd_effective = b.lhr_usd_effective AND s.lhr > s.lhr_usd_effective * 10;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

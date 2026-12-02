-- ============================================================================
-- Migration 1192: the rates of an ex-works quote, by company and by factory
-- ============================================================================
-- Before: a part's cost ended at its manufacturing cost (material, process, tooling, packaging records, procured parts). What a
-- supplier adds to it to quote the part (overhead on the material and on the process, rejection, SG&A, profit and packing) was
-- not on file: the Excel view declared those columns "not modelled", and the only SG&A and profit figures were two global
-- numbers in costing_settings (364), the same for every company and every factory.
--
-- Now:
--   * factory_quote_rates holds the six rates of an ex-works quote for one Digital Factory location, in percent:
--       material overhead  on the material cost
--       process overhead   on the process cost
--       rejection, SG&A, profit and packing, each on the part cost
--     Ex-works quote = part cost + material overhead + process overhead + rejection + SG&A + profit + packing.
--   * A row with no organization is the default for that factory. An organization sets its own rates for a factory
--     (set_factory_quote_rates), which then apply to that organization's quotes only; clear_factory_quote_rates returns the
--     factory to the default. The effective rates of a factory for an organization are its own active row, else the default.
--   * Members read the defaults and their own organizations' rows. Only an admin (or the owner) of the organization changes its
--     rates, as for its budget exchange rates (944). A replaced row is kept as inactive history with who set it and why.
--   * The functions run as the caller (SECURITY INVOKER), so row-level security is the gate.
-- The default rows carry the same six rates for every factory: one set is on file. They are the starting point a company edits.
-- Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.factory_quote_rates (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL: the default for every organization.
  organization_id       uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  location              text NOT NULL CHECK (btrim(location) <> '' AND char_length(location) <= 60),
  material_overhead_pct numeric(6, 3) NOT NULL CHECK (material_overhead_pct >= 0 AND material_overhead_pct <= 100),
  process_overhead_pct  numeric(6, 3) NOT NULL CHECK (process_overhead_pct >= 0 AND process_overhead_pct <= 100),
  rejection_pct         numeric(6, 3) NOT NULL CHECK (rejection_pct >= 0 AND rejection_pct <= 100),
  sga_pct               numeric(6, 3) NOT NULL CHECK (sga_pct >= 0 AND sga_pct <= 100),
  profit_pct            numeric(6, 3) NOT NULL CHECK (profit_pct >= 0 AND profit_pct <= 100),
  packing_pct           numeric(6, 3) NOT NULL CHECK (packing_pct >= 0 AND packing_pct <= 100),
  is_active             boolean NOT NULL DEFAULT true,
  set_by                uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason                text NOT NULL CHECK (btrim(reason) <> ''),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.factory_quote_rates IS
  'The rates of an ex-works quote for one Digital Factory location, in percent (2 = 2%). organization_id NULL: the default; else that organization''s own rates, which override the default for it only.';
COMMENT ON COLUMN public.factory_quote_rates.material_overhead_pct IS 'Percent of the material cost.';
COMMENT ON COLUMN public.factory_quote_rates.process_overhead_pct IS 'Percent of the process cost.';
COMMENT ON COLUMN public.factory_quote_rates.rejection_pct IS 'Percent of the part cost.';
COMMENT ON COLUMN public.factory_quote_rates.sga_pct IS 'Percent of the part cost.';
COMMENT ON COLUMN public.factory_quote_rates.profit_pct IS 'Percent of the part cost.';
COMMENT ON COLUMN public.factory_quote_rates.packing_pct IS 'Percent of the part cost.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_factory_quote_rates_active_org
  ON public.factory_quote_rates (organization_id, location) WHERE is_active AND organization_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_factory_quote_rates_active_default
  ON public.factory_quote_rates (location) WHERE is_active AND organization_id IS NULL;

ALTER TABLE public.factory_quote_rates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.factory_quote_rates FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.factory_quote_rates TO authenticated;
GRANT UPDATE (is_active, updated_at) ON public.factory_quote_rates TO authenticated;
GRANT ALL ON public.factory_quote_rates TO service_role;

DROP POLICY IF EXISTS factory_quote_rates_select ON public.factory_quote_rates;
CREATE POLICY factory_quote_rates_select ON public.factory_quote_rates FOR SELECT TO authenticated
  USING (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids()));
-- A default row (no organization) passes neither write policy: the defaults are maintained by migrations and operators.
DROP POLICY IF EXISTS factory_quote_rates_insert ON public.factory_quote_rates;
CREATE POLICY factory_quote_rates_insert ON public.factory_quote_rates FOR INSERT TO authenticated
  WITH CHECK (organization_id IN (SELECT public.current_user_admin_org_ids()) AND set_by = (SELECT auth.uid()) AND is_active);
DROP POLICY IF EXISTS factory_quote_rates_update ON public.factory_quote_rates;
CREATE POLICY factory_quote_rates_update ON public.factory_quote_rates FOR UPDATE TO authenticated
  USING (organization_id IN (SELECT public.current_user_admin_org_ids()))
  WITH CHECK (organization_id IN (SELECT public.current_user_admin_org_ids()));

-- The default rates of every Digital Factory location the app knows (backend: LOCATION_INFO). A location that has a default
-- row already, active or retired, is left as it is.
INSERT INTO public.factory_quote_rates
  (organization_id, location, material_overhead_pct, process_overhead_pct, rejection_pct, sga_pct, profit_pct, packing_pct, reason)
SELECT NULL, v.location, 2, 3, 2, 10, 10, 3, 'Default ex-works quote rates'
  FROM (VALUES ('India'), ('USA'), ('China'), ('Germany'), ('France'), ('W. Europe'), ('E. Europe'), ('UK'), ('Vietnam'), ('Mexico'), ('Other')) AS v(location)
 WHERE NOT EXISTS (SELECT 1 FROM public.factory_quote_rates d WHERE d.organization_id IS NULL AND d.location = v.location);

-- Sets the organization's own rates for one factory. The replaced row, if any, is kept as inactive history. Only a factory that
-- has default rates can be set, so a misspelt location is refused instead of stored where nothing reads it.
CREATE OR REPLACE FUNCTION public.set_factory_quote_rates(
  p_organization_id uuid, p_location text,
  p_material_overhead_pct numeric, p_process_overhead_pct numeric, p_rejection_pct numeric,
  p_sga_pct numeric, p_profit_pct numeric, p_packing_pct numeric, p_reason text
) RETURNS public.factory_quote_rates
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_location text := btrim(coalesce(p_location, ''));
  v_pct numeric;
  next_row public.factory_quote_rates;
BEGIN
  IF auth.uid() IS NULL OR p_organization_id IS NULL
     OR p_organization_id NOT IN (SELECT public.current_user_admin_org_ids()) THEN
    RAISE EXCEPTION 'not an admin of organization %', p_organization_id USING ERRCODE = '42501';
  END IF;
  FOREACH v_pct IN ARRAY ARRAY[p_material_overhead_pct, p_process_overhead_pct, p_rejection_pct, p_sga_pct, p_profit_pct, p_packing_pct] LOOP
    IF v_pct IS NULL OR v_pct < 0 OR v_pct > 100 THEN
      RAISE EXCEPTION 'each quote rate is a percentage from 0 to 100' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'a reason is required to change quote rates' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.factory_quote_rates WHERE organization_id IS NULL AND location = v_location AND is_active) THEN
    RAISE EXCEPTION 'no default quote rates for factory %', v_location USING ERRCODE = '22023';
  END IF;

  UPDATE public.factory_quote_rates SET is_active = false, updated_at = now()
   WHERE organization_id = p_organization_id AND location = v_location AND is_active;

  INSERT INTO public.factory_quote_rates
    (organization_id, location, material_overhead_pct, process_overhead_pct, rejection_pct, sga_pct, profit_pct, packing_pct, is_active, set_by, reason)
  VALUES
    (p_organization_id, v_location, p_material_overhead_pct, p_process_overhead_pct, p_rejection_pct, p_sga_pct, p_profit_pct, p_packing_pct, true, auth.uid(), btrim(p_reason))
  RETURNING * INTO next_row;
  RETURN next_row;
END
$fn$;

-- Returns the factory to the default rates: the organization's own row is retired (kept as history). Returns how many were.
CREATE OR REPLACE FUNCTION public.clear_factory_quote_rates(p_organization_id uuid, p_location text)
RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $fn$
DECLARE
  retired integer;
BEGIN
  IF auth.uid() IS NULL OR p_organization_id IS NULL
     OR p_organization_id NOT IN (SELECT public.current_user_admin_org_ids()) THEN
    RAISE EXCEPTION 'not an admin of organization %', p_organization_id USING ERRCODE = '42501';
  END IF;
  UPDATE public.factory_quote_rates SET is_active = false, updated_at = now()
   WHERE organization_id = p_organization_id AND location = btrim(coalesce(p_location, '')) AND is_active;
  GET DIAGNOSTICS retired = ROW_COUNT;
  RETURN retired;
END
$fn$;

REVOKE ALL ON FUNCTION public.set_factory_quote_rates(uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clear_factory_quote_rates(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_factory_quote_rates(uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.clear_factory_quote_rates(uuid, text) TO authenticated;

-- The data API reads its schema once: have it read the new table and functions now.
NOTIFY pgrst, 'reload schema';

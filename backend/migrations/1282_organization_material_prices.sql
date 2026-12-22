-- ============================================================================
-- Migration 1282: an organization's own material prices and stock prices, over the shared catalog
-- ============================================================================
-- Before: every material price and stock price was one shared row. An organization could not change one without changing
-- every organization's costs, so the Edit Material dialog refused it. And three loose policies on raw_materials
-- (master_insert_own, master_update_own, master_delete_own, tightened by 967) let the account named in a shared row's user_id
-- insert, change or delete shared catalog rows that every organization reads.
--
-- Now:
--   * organization_material_prices: one organization's price per kg of one shared raw_materials row at one costing location.
--   * organization_stock_prices: one organization's price per kg of one alloy's stock form at one costing location, under the
--     two names material_stock_prices uses (reference_material for the page, raw_material_name for costing).
--   * Each row records who set it, why, the kind of price, and the shared price it replaced, so a later move of the shared price
--     can be shown. A replaced or cleared row stays as inactive history. Members read their organization's rows; only an admin
--     (or the owner) writes them, through set_ and clear_ functions that run as the caller.
--   * The shared rows stay as they are and stay read-only. The three loose policies are dropped: the org_* policies already
--     cover an organization's own materials, and a row with no organization is written only by migrations and the service role.
-- Nothing reads the new tables yet. Idempotent.
-- ============================================================================

DROP POLICY IF EXISTS "master_insert_own" ON public.raw_materials;
DROP POLICY IF EXISTS "master_update_own" ON public.raw_materials;
DROP POLICY IF EXISTS "master_delete_own" ON public.raw_materials;

DO $domain$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                  WHERE n.nspname = 'public' AND t.typname = 'costing_location') THEN
    CREATE DOMAIN public.costing_location AS text
      CHECK (VALUE IN ('India', 'USA', 'China', 'Germany', 'France', 'W. Europe', 'E. Europe', 'UK', 'Vietnam', 'Mexico', 'Other'));
  END IF;
END
$domain$;

CREATE TABLE IF NOT EXISTS public.organization_material_prices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  raw_material_id     uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  location            public.costing_location NOT NULL,
  price_per_kg        numeric(14, 4) NOT NULL CHECK (price_per_kg > 0),
  currency_code       text NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  price_kind          text NOT NULL CHECK (price_kind IN ('supplier_quote', 'customer_approved')),
  master_price_per_kg numeric(14, 4),
  master_currency     text,
  master_as_of        date,
  is_active           boolean NOT NULL DEFAULT true,
  set_by              uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason              text NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 500),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.organization_material_prices IS
  'An organization''s own price per kg of a shared raw_materials row at one costing location; it overrides the shared price for that organization only. Inactive rows are history.';
COMMENT ON COLUMN public.organization_material_prices.master_price_per_kg IS 'The shared price at that location when this row was set, in master_currency.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_material_prices_active
  ON public.organization_material_prices (organization_id, location, raw_material_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_organization_material_prices_material
  ON public.organization_material_prices (raw_material_id);

CREATE TABLE IF NOT EXISTS public.organization_stock_prices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  reference_material  text NOT NULL CHECK (btrim(reference_material) <> '' AND char_length(reference_material) <= 255),
  raw_material_name   text NOT NULL CHECK (btrim(raw_material_name) <> '' AND char_length(raw_material_name) <= 255),
  stock_form          text NOT NULL CHECK (stock_form IN ('round_bar', 'hex_bar', 'rectangular_bar', 'square_bar', 'round_tube',
                        'square_tube', 'rectangular_tube', 'plate', 'angle_bar', 'channel_bar', 'i_beam', 't_beam', 'sheet')),
  location            public.costing_location NOT NULL,
  price_per_kg        numeric(14, 4) NOT NULL CHECK (price_per_kg > 0),
  currency_code       text NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  price_kind          text NOT NULL CHECK (price_kind IN ('supplier_quote', 'customer_approved')),
  master_price_per_kg numeric(14, 4),
  master_currency     text,
  master_as_of        date,
  is_active           boolean NOT NULL DEFAULT true,
  set_by              uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason              text NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 500),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.organization_stock_prices IS
  'An organization''s own price per kg of one alloy''s stock form at one costing location; it overrides material_stock_prices for that organization only. Inactive rows are history.';
COMMENT ON COLUMN public.organization_stock_prices.raw_material_name IS 'The name costing matches the alloy by, as in material_stock_prices.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_stock_prices_active
  ON public.organization_stock_prices (organization_id, location, reference_material, stock_form) WHERE is_active;

ALTER TABLE public.organization_material_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_stock_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organization_material_prices FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.organization_stock_prices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.organization_material_prices TO authenticated;
GRANT SELECT, INSERT ON public.organization_stock_prices TO authenticated;
GRANT UPDATE (is_active, updated_at) ON public.organization_material_prices TO authenticated;
GRANT UPDATE (is_active, updated_at) ON public.organization_stock_prices TO authenticated;
GRANT ALL ON public.organization_material_prices TO service_role;
GRANT ALL ON public.organization_stock_prices TO service_role;

DROP POLICY IF EXISTS organization_material_prices_select ON public.organization_material_prices;
CREATE POLICY organization_material_prices_select ON public.organization_material_prices FOR SELECT TO authenticated
  USING (organization_id IN (SELECT public.current_user_org_ids()));
DROP POLICY IF EXISTS organization_material_prices_insert ON public.organization_material_prices;
CREATE POLICY organization_material_prices_insert ON public.organization_material_prices FOR INSERT TO authenticated
  WITH CHECK (organization_id IN (SELECT public.current_user_admin_org_ids()) AND set_by = (SELECT auth.uid()) AND is_active);
DROP POLICY IF EXISTS organization_material_prices_update ON public.organization_material_prices;
CREATE POLICY organization_material_prices_update ON public.organization_material_prices FOR UPDATE TO authenticated
  USING (organization_id IN (SELECT public.current_user_admin_org_ids()))
  WITH CHECK (organization_id IN (SELECT public.current_user_admin_org_ids()));

DROP POLICY IF EXISTS organization_stock_prices_select ON public.organization_stock_prices;
CREATE POLICY organization_stock_prices_select ON public.organization_stock_prices FOR SELECT TO authenticated
  USING (organization_id IN (SELECT public.current_user_org_ids()));
DROP POLICY IF EXISTS organization_stock_prices_insert ON public.organization_stock_prices;
CREATE POLICY organization_stock_prices_insert ON public.organization_stock_prices FOR INSERT TO authenticated
  WITH CHECK (organization_id IN (SELECT public.current_user_admin_org_ids()) AND set_by = (SELECT auth.uid()) AND is_active);
DROP POLICY IF EXISTS organization_stock_prices_update ON public.organization_stock_prices;
CREATE POLICY organization_stock_prices_update ON public.organization_stock_prices FOR UPDATE TO authenticated
  USING (organization_id IN (SELECT public.current_user_admin_org_ids()))
  WITH CHECK (organization_id IN (SELECT public.current_user_admin_org_ids()));

CREATE OR REPLACE FUNCTION public.set_organization_material_price(
  p_organization_id uuid, p_raw_material_id uuid, p_location text,
  p_price_per_kg numeric, p_currency_code text, p_price_kind text, p_reason text
) RETURNS public.organization_material_prices
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_location public.costing_location;
  m public.raw_materials;
  v_master numeric;
  next_row public.organization_material_prices;
BEGIN
  IF auth.uid() IS NULL OR p_organization_id IS NULL
     OR p_organization_id NOT IN (SELECT public.current_user_admin_org_ids()) THEN
    RAISE EXCEPTION 'not an admin of organization %', p_organization_id USING ERRCODE = '42501';
  END IF;
  BEGIN
    v_location := btrim(coalesce(p_location, ''));
  EXCEPTION WHEN check_violation THEN
    RAISE EXCEPTION 'unknown costing location %', p_location USING ERRCODE = '22023';
  END;
  IF p_price_per_kg IS NULL OR p_price_per_kg <= 0 THEN
    RAISE EXCEPTION 'a price per kg above zero is required' USING ERRCODE = '22023';
  END IF;
  IF p_currency_code IS NULL OR p_currency_code !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'a three-letter currency code is required' USING ERRCODE = '22023';
  END IF;
  IF p_price_kind IS NULL OR p_price_kind NOT IN ('supplier_quote', 'customer_approved') THEN
    RAISE EXCEPTION 'the price is a supplier quote or a customer-approved price' USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'a reason is required to set a price' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO m FROM public.raw_materials WHERE id = p_raw_material_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'material % not found', p_raw_material_id USING ERRCODE = 'P0002';
  END IF;
  IF m.organization_id IS NOT NULL THEN
    RAISE EXCEPTION 'an organization''s own material is edited directly, not priced over' USING ERRCODE = '22023';
  END IF;
  v_master := CASE v_location::text
    WHEN 'India' THEN m.cost_india
    WHEN 'USA' THEN m.cost_usa
    WHEN 'China' THEN m.cost_china
    WHEN 'Germany' THEN m.cost_germany
    WHEN 'France' THEN m.cost_france
    WHEN 'W. Europe' THEN m.cost_w_europe
    WHEN 'E. Europe' THEN m.cost_e_europe
    WHEN 'UK' THEN m.cost_uk
    WHEN 'Vietnam' THEN m.cost_vietnam
    WHEN 'Mexico' THEN m.cost_mexico
    WHEN 'Other' THEN m.cost_usa
  END;

  UPDATE public.organization_material_prices SET is_active = false, updated_at = now()
   WHERE organization_id = p_organization_id AND raw_material_id = p_raw_material_id AND location = v_location AND is_active;

  INSERT INTO public.organization_material_prices
    (organization_id, raw_material_id, location, price_per_kg, currency_code, price_kind,
     master_price_per_kg, master_currency, master_as_of, is_active, set_by, reason)
  VALUES
    (p_organization_id, p_raw_material_id, v_location, p_price_per_kg, p_currency_code, p_price_kind,
     CASE WHEN v_master > 0 THEN v_master END, CASE WHEN v_master > 0 THEN 'USD' END,
     CASE WHEN v_master > 0 THEN CASE WHEN v_location::text = 'India' THEN m.cost_india_as_of ELSE m.price_date END END,
     true, auth.uid(), btrim(p_reason))
  RETURNING * INTO next_row;
  RETURN next_row;
END
$fn$;

CREATE OR REPLACE FUNCTION public.clear_organization_material_price(
  p_organization_id uuid, p_raw_material_id uuid, p_location text
) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $fn$
DECLARE
  retired integer;
BEGIN
  IF auth.uid() IS NULL OR p_organization_id IS NULL
     OR p_organization_id NOT IN (SELECT public.current_user_admin_org_ids()) THEN
    RAISE EXCEPTION 'not an admin of organization %', p_organization_id USING ERRCODE = '42501';
  END IF;
  UPDATE public.organization_material_prices SET is_active = false, updated_at = now()
   WHERE organization_id = p_organization_id AND raw_material_id = p_raw_material_id
     AND location::text = btrim(coalesce(p_location, '')) AND is_active;
  GET DIAGNOSTICS retired = ROW_COUNT;
  RETURN retired;
END
$fn$;

CREATE OR REPLACE FUNCTION public.set_organization_stock_price(
  p_organization_id uuid, p_reference_material text, p_stock_form text, p_location text,
  p_price_per_kg numeric, p_currency_code text, p_price_kind text, p_reason text
) RETURNS public.organization_stock_prices
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_location public.costing_location;
  v_reference text := btrim(coalesce(p_reference_material, ''));
  v_names text[];
  v_name text;
  master public.material_stock_prices;
  next_row public.organization_stock_prices;
BEGIN
  IF auth.uid() IS NULL OR p_organization_id IS NULL
     OR p_organization_id NOT IN (SELECT public.current_user_admin_org_ids()) THEN
    RAISE EXCEPTION 'not an admin of organization %', p_organization_id USING ERRCODE = '42501';
  END IF;
  BEGIN
    v_location := btrim(coalesce(p_location, ''));
  EXCEPTION WHEN check_violation THEN
    RAISE EXCEPTION 'unknown costing location %', p_location USING ERRCODE = '22023';
  END;
  IF p_price_per_kg IS NULL OR p_price_per_kg <= 0 THEN
    RAISE EXCEPTION 'a price per kg above zero is required' USING ERRCODE = '22023';
  END IF;
  IF p_currency_code IS NULL OR p_currency_code !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'a three-letter currency code is required' USING ERRCODE = '22023';
  END IF;
  IF p_price_kind IS NULL OR p_price_kind NOT IN ('supplier_quote', 'customer_approved') THEN
    RAISE EXCEPTION 'the price is a supplier quote or a customer-approved price' USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'a reason is required to set a price' USING ERRCODE = '22023';
  END IF;
  IF p_stock_form IS NULL OR p_stock_form NOT IN ('round_bar', 'hex_bar', 'rectangular_bar', 'square_bar', 'round_tube',
       'square_tube', 'rectangular_tube', 'plate', 'angle_bar', 'channel_bar', 'i_beam', 't_beam', 'sheet') THEN
    RAISE EXCEPTION 'unknown stock form %', p_stock_form USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(DISTINCT s.raw_material_name) INTO v_names
    FROM public.material_stock_prices s
   WHERE s.reference_material = v_reference AND s.raw_material_name IS NOT NULL;
  IF v_names IS NULL THEN
    SELECT array_agg(DISTINCT r.grade) INTO v_names
      FROM public.raw_materials r
     WHERE r.organization_id IS NULL AND coalesce(nullif(btrim(r.name), ''), r.grade) = v_reference;
  END IF;
  IF v_names IS NULL THEN
    RAISE EXCEPTION 'no shared material is named %', v_reference USING ERRCODE = 'P0002';
  END IF;
  IF array_length(v_names, 1) > 1 THEN
    RAISE EXCEPTION 'the name % belongs to more than one alloy', v_reference USING ERRCODE = '22023';
  END IF;
  v_name := v_names[1];

  SELECT * INTO master FROM public.material_stock_prices
   WHERE reference_material = v_reference AND stock_form = p_stock_form AND location = v_location::text;

  UPDATE public.organization_stock_prices SET is_active = false, updated_at = now()
   WHERE organization_id = p_organization_id AND reference_material = v_reference
     AND stock_form = p_stock_form AND location = v_location AND is_active;

  INSERT INTO public.organization_stock_prices
    (organization_id, reference_material, raw_material_name, stock_form, location, price_per_kg, currency_code, price_kind,
     master_price_per_kg, master_currency, master_as_of, is_active, set_by, reason)
  VALUES
    (p_organization_id, v_reference, v_name, p_stock_form, v_location, p_price_per_kg, p_currency_code, p_price_kind,
     master.price_per_kg, master.currency_code, master.price_as_of, true, auth.uid(), btrim(p_reason))
  RETURNING * INTO next_row;
  RETURN next_row;
END
$fn$;

CREATE OR REPLACE FUNCTION public.clear_organization_stock_price(
  p_organization_id uuid, p_reference_material text, p_stock_form text, p_location text
) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $fn$
DECLARE
  retired integer;
BEGIN
  IF auth.uid() IS NULL OR p_organization_id IS NULL
     OR p_organization_id NOT IN (SELECT public.current_user_admin_org_ids()) THEN
    RAISE EXCEPTION 'not an admin of organization %', p_organization_id USING ERRCODE = '42501';
  END IF;
  UPDATE public.organization_stock_prices SET is_active = false, updated_at = now()
   WHERE organization_id = p_organization_id AND reference_material = btrim(coalesce(p_reference_material, ''))
     AND stock_form = p_stock_form AND location::text = btrim(coalesce(p_location, '')) AND is_active;
  GET DIAGNOSTICS retired = ROW_COUNT;
  RETURN retired;
END
$fn$;

REVOKE ALL ON FUNCTION public.set_organization_material_price(uuid, uuid, text, numeric, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clear_organization_material_price(uuid, uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_organization_stock_price(uuid, text, text, text, numeric, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clear_organization_stock_price(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_organization_material_price(uuid, uuid, text, numeric, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.clear_organization_material_price(uuid, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_organization_stock_price(uuid, text, text, text, numeric, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.clear_organization_stock_price(uuid, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

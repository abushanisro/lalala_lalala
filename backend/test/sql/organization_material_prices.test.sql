-- 1282: an organization's own material and stock prices over the shared catalog. Only its admins set them, only its members see
-- them, a replaced or cleared price stays as history, the shared rows never change, and the seeding account can no longer write
-- shared rows.
-- migrations: 1282_organization_material_prices 1282_organization_material_prices

SET ROLE authenticated;
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000a', false);
SELECT set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', false);

DO $$
DECLARE n integer;
BEGIN
  UPDATE public.raw_materials SET cost_india = 1 WHERE organization_id IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'the account named on a shared row cannot change it';
  DELETE FROM public.raw_materials WHERE organization_id IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'nor delete it';
  BEGIN
    INSERT INTO public.raw_materials (user_id, material_group, grade, name, cost_india)
    VALUES ('11111111-0000-4000-8000-00000000000a', 'Ferrous & Non-Ferrous', 'Generic Aluminum, ANSI 6061', 'Aluminum, ANSI 6061', 0.01);
    RAISE EXCEPTION 'a member added a shared catalog row';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.raw_materials SET cost_india = 3.5 WHERE id = '00000000-0000-4000-8000-0000000a0a0a';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the organization still edits its own material';
END $$;

SELECT public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061',
  ' India ', 420, 'INR', 'supplier_quote', 'Supplier quote Dec 2026');
SELECT public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061',
  'India', 410, 'INR', 'customer_approved', 'Customer agreed price');
SELECT public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000c1018',
  'India', 85, 'INR', 'supplier_quote', 'No shared Indian price');
SELECT public.set_organization_stock_price('aaaaaaaa-0000-4000-8000-000000000001', 'Aluminum, ANSI 6061', 'round_bar', 'India',
  380, 'INR', 'supplier_quote', 'Bar from our supplier');
SELECT public.set_organization_stock_price('aaaaaaaa-0000-4000-8000-000000000001', 'Aluminum, ANSI 6061', 'sheet', 'India',
  450, 'INR', 'supplier_quote', 'A form with no shared price');
SELECT public.set_organization_stock_price('aaaaaaaa-0000-4000-8000-000000000001', 'Carbon Steel, AISI 1018', 'round_bar', 'India',
  90, 'INR', 'supplier_quote', 'An alloy with no shared stock prices');

DO $$
DECLARE
  p public.organization_material_prices;
  s public.organization_stock_prices;
BEGIN
  ASSERT (SELECT count(*) FROM public.organization_material_prices
           WHERE raw_material_id = '00000000-0000-4000-8000-00000000a061') = 2, 'the replaced price is kept as history';
  SELECT * INTO p FROM public.organization_material_prices
   WHERE raw_material_id = '00000000-0000-4000-8000-00000000a061' AND is_active;
  ASSERT (p.location, p.price_per_kg, p.currency_code, p.price_kind, p.reason, p.set_by)
       = ('India'::public.costing_location, 410::numeric(14,4), 'INR', 'customer_approved', 'Customer agreed price',
          '11111111-0000-4000-8000-00000000000a'::uuid), 'the active price, its kind, who set it and why';
  ASSERT (p.master_price_per_kg, p.master_currency, p.master_as_of) = (4.6392::numeric(14,4), 'USD', DATE '2026-11-01'),
    'the shared Indian price it replaced, with its date';
  ASSERT (SELECT count(*) FROM public.organization_material_prices
           WHERE raw_material_id = '00000000-0000-4000-8000-00000000a062') = 0, 'a price covers one row, not the alloy''s other rows';
  SELECT * INTO p FROM public.organization_material_prices
   WHERE raw_material_id = '00000000-0000-4000-8000-0000000c1018' AND is_active;
  ASSERT p.master_price_per_kg IS NULL AND p.master_currency IS NULL AND p.master_as_of IS NULL,
    'no shared price at the location: nothing recorded as replaced';

  SELECT * INTO s FROM public.organization_stock_prices WHERE stock_form = 'round_bar' AND reference_material = 'Aluminum, ANSI 6061';
  ASSERT s.raw_material_name = 'Generic Aluminum, ANSI 6061', 'the name costing matches is taken from the shared stock rows';
  ASSERT (s.master_price_per_kg, s.master_currency, s.master_as_of) = (4.095::numeric(14,4), 'USD', DATE '2026-11-01'),
    'the shared Indian round bar price it replaced';
  SELECT * INTO s FROM public.organization_stock_prices WHERE stock_form = 'sheet';
  ASSERT s.raw_material_name = 'Generic Aluminum, ANSI 6061' AND s.master_price_per_kg IS NULL, 'a form the catalog has no price for';
  SELECT * INTO s FROM public.organization_stock_prices WHERE reference_material = 'Carbon Steel, AISI 1018';
  ASSERT s.raw_material_name = 'Generic Carbon Steel, AISI 1018', 'with no shared stock rows the name comes from the material';

  BEGIN
    PERFORM public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000a0a0a',
      'India', 300, 'INR', 'supplier_quote', 'own material');
    RAISE EXCEPTION 'an own material was priced over';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000ffff',
      'India', 300, 'INR', 'supplier_quote', 'missing');
    RAISE EXCEPTION 'an unknown material was priced';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061',
      'Mars', 300, 'INR', 'supplier_quote', 'unknown location');
    RAISE EXCEPTION 'an unknown location was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061',
      'India', 0, 'INR', 'supplier_quote', 'zero');
    RAISE EXCEPTION 'a zero price was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061',
      'India', 400, 'inr', 'supplier_quote', 'lower case');
    RAISE EXCEPTION 'a malformed currency was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061',
      'India', 400, 'INR', 'guess', 'unknown kind');
    RAISE EXCEPTION 'an unknown price kind was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061',
      'India', 400, 'INR', 'supplier_quote', '   ');
    RAISE EXCEPTION 'a price was set without a reason';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_stock_price('aaaaaaaa-0000-4000-8000-000000000001', 'Aluminum, ANSI 6061', 'billet', 'India',
      400, 'INR', 'supplier_quote', 'unknown form');
    RAISE EXCEPTION 'an unknown stock form was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_stock_price('aaaaaaaa-0000-4000-8000-000000000001', 'Unobtainium', 'plate', 'India',
      400, 'INR', 'supplier_quote', 'unknown alloy');
    RAISE EXCEPTION 'an unknown alloy was priced';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_stock_price('aaaaaaaa-0000-4000-8000-000000000001', 'A house alloy', 'plate', 'India',
      400, 'INR', 'supplier_quote', 'own material');
    RAISE EXCEPTION 'an own material was given a stock price over the catalog';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;

  BEGIN
    PERFORM public.set_organization_material_price('bbbbbbbb-0000-4000-8000-000000000002', '00000000-0000-4000-8000-00000000a061',
      'India', 1, 'INR', 'supplier_quote', 'cross-tenant');
    RAISE EXCEPTION 'A priced for B';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.set_organization_stock_price('bbbbbbbb-0000-4000-8000-000000000002', 'Aluminum, ANSI 6061', 'plate', 'India',
      1, 'INR', 'supplier_quote', 'cross-tenant');
    RAISE EXCEPTION 'A set a stock price for B';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.organization_material_prices (organization_id, raw_material_id, location, price_per_kg, currency_code, price_kind, set_by, reason)
    VALUES ('bbbbbbbb-0000-4000-8000-000000000002', '00000000-0000-4000-8000-00000000a061', 'India', 1, 'INR', 'supplier_quote',
            '11111111-0000-4000-8000-00000000000a', 'direct');
    RAISE EXCEPTION 'A inserted a price for B';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.organization_stock_prices (organization_id, reference_material, raw_material_name, stock_form, location, price_per_kg, currency_code, price_kind, set_by, reason)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000001', 'Aluminum, ANSI 6061', 'Generic Aluminum, ANSI 6061', 'plate', 'India', 1, 'INR',
            'supplier_quote', '11111111-0000-4000-8000-00000000000b', 'set in another person''s name');
    RAISE EXCEPTION 'a price was recorded as set by someone else';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.organization_material_prices SET price_per_kg = 1;
    RAISE EXCEPTION 'a stored price was rewritten';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.organization_stock_prices;
    RAISE EXCEPTION 'history was deleted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000c', false);
DO $$
DECLARE n integer;
BEGIN
  ASSERT (SELECT count(*) FROM public.organization_material_prices WHERE is_active) = 2, 'a member reads the organization''s prices';
  ASSERT (SELECT count(*) FROM public.organization_stock_prices WHERE is_active) = 3, 'and its stock prices';
  BEGIN
    PERFORM public.set_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061',
      'India', 1, 'INR', 'supplier_quote', 'not an admin');
    RAISE EXCEPTION 'a member set a price';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.clear_organization_stock_price('aaaaaaaa-0000-4000-8000-000000000001', 'Aluminum, ANSI 6061', 'round_bar', 'India');
    RAISE EXCEPTION 'a member cleared a stock price';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.organization_material_prices SET is_active = false;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'a member retires nothing directly';
END $$;

SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000b', false);
SELECT set_config('test.org_ids', 'bbbbbbbb-0000-4000-8000-000000000002', false);
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM public.organization_material_prices) = 0, 'B sees none of A''s prices, active or history';
  ASSERT (SELECT count(*) FROM public.organization_stock_prices) = 0, 'nor A''s stock prices';
  ASSERT (SELECT cost_india FROM public.raw_materials WHERE id = '00000000-0000-4000-8000-00000000a061') = 4.6392,
    'B reads the shared price';
  ASSERT (SELECT price_per_kg FROM public.material_stock_prices WHERE stock_form = 'round_bar' AND location = 'India') = 4.095,
    'and the shared stock price';
  ASSERT public.clear_organization_material_price('bbbbbbbb-0000-4000-8000-000000000002', '00000000-0000-4000-8000-00000000a061', 'India') = 0,
    'B''s clear reaches none of A''s rows';
END $$;

SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000a', false);
SELECT set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', false);
DO $$
BEGIN
  ASSERT public.clear_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061', 'India') = 1,
    'the active price is retired';
  ASSERT public.clear_organization_material_price('aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-4000-8000-00000000a061', 'India') = 0,
    'nothing left to retire';
  ASSERT public.clear_organization_stock_price('aaaaaaaa-0000-4000-8000-000000000001', 'Aluminum, ANSI 6061', 'round_bar', ' India ') = 1,
    'the stock price is retired';
  ASSERT (SELECT count(*) FROM public.organization_material_prices WHERE raw_material_id = '00000000-0000-4000-8000-00000000a061') = 2,
    'the history stays';
  ASSERT (SELECT count(*) FROM public.organization_stock_prices WHERE stock_form = 'round_bar' AND NOT is_active) = 1,
    'the stock price history stays';
END $$;
RESET ROLE;

DO $$
BEGIN
  ASSERT (SELECT cost_india FROM public.raw_materials WHERE id = '00000000-0000-4000-8000-00000000a061') = 4.6392, 'the shared price never changed';
  ASSERT (SELECT count(*) FROM public.material_stock_prices) = 3, 'nor the shared stock prices';
  ASSERT (SELECT count(*) FROM pg_policies WHERE tablename = 'raw_materials' AND policyname LIKE 'master\_%') = 0,
    'the loose policies are gone';
  DELETE FROM public.raw_materials WHERE id = '00000000-0000-4000-8000-00000000a061';
  ASSERT (SELECT count(*) FROM public.organization_material_prices WHERE raw_material_id = '00000000-0000-4000-8000-00000000a061') = 0,
    'a removed material takes its organization prices with it';
  DELETE FROM public.raw_materials WHERE organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
  DELETE FROM public.organizations WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  ASSERT (SELECT count(*) FROM public.organization_stock_prices) = 0, 'a removed organization takes its prices with it';
  ASSERT NOT has_table_privilege('anon', 'public.organization_material_prices', 'SELECT'), 'anon cannot read prices';
  ASSERT NOT has_table_privilege('anon', 'public.organization_stock_prices', 'SELECT'), 'anon cannot read stock prices';
  ASSERT NOT has_function_privilege('anon', 'public.set_organization_material_price(uuid, uuid, text, numeric, text, text, text)', 'EXECUTE'),
    'anon cannot set prices';
  ASSERT NOT has_function_privilege('anon', 'public.set_organization_stock_price(uuid, text, text, text, numeric, text, text, text)', 'EXECUTE'),
    'anon cannot set stock prices';
END $$;

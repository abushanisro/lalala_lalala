-- 1192: the rates of an ex-works quote, by company and by factory. Every factory has default rates; an organization's admin sets
-- its own for a factory, which that organization only sees and uses; a replaced row is kept as history; the defaults are not
-- writable by a member.
\i /migrations/1192_factory_quote_rates.sql

INSERT INTO auth.users (id) VALUES
  ('11111111-0000-4000-8000-00000000000a'), ('11111111-0000-4000-8000-00000000000b'), ('11111111-0000-4000-8000-00000000000c');
INSERT INTO public.organizations (id) VALUES ('aaaaaaaa-0000-4000-8000-000000000001'), ('bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-0000-4000-8000-00000000000a', 'admin'),
  ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-0000-4000-8000-00000000000c', 'member'),
  ('bbbbbbbb-0000-4000-8000-000000000002', '11111111-0000-4000-8000-00000000000b', 'admin');

DO $$
BEGIN
  -- Applying the migration twice (above, and by the runner) leaves one default per factory, with the six rates on file.
  ASSERT (SELECT count(*) FROM public.factory_quote_rates) = 11, 'one default row per Digital Factory location';
  ASSERT (SELECT count(*) FROM public.factory_quote_rates WHERE organization_id IS NOT NULL) = 0, 'the migration writes defaults only';
  ASSERT (SELECT (material_overhead_pct, process_overhead_pct, rejection_pct, sga_pct, profit_pct, packing_pct) = (2, 3, 2, 10, 10, 3)
            FROM public.factory_quote_rates WHERE location = 'India'), 'the default rates';
END $$;

-- The admin of organization A sets India twice: the first row is kept as history.
SET ROLE authenticated;
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000a', false);
SELECT set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', false);
SELECT public.set_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', ' India ', 2, 3, 2, 10, 12, 3, 'FY budget');
SELECT public.set_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', 'India', 2.5, 3, 2, 10, 15, 3, 'second edit');

DO $$
BEGIN
  ASSERT (SELECT count(*) FROM public.factory_quote_rates WHERE organization_id IS NOT NULL) = 2, 'the replaced rates are kept as history';
  ASSERT (SELECT (profit_pct, material_overhead_pct, set_by, reason) = (15, 2.5, '11111111-0000-4000-8000-00000000000a'::uuid, 'second edit')
            FROM public.factory_quote_rates WHERE organization_id IS NOT NULL AND is_active), 'the active row holds the last rates, who set them and why';
  ASSERT (SELECT profit_pct FROM public.factory_quote_rates WHERE organization_id IS NULL AND location = 'India') = 10, 'the default is untouched';
  -- A cannot write B's rates, by the function or directly
  BEGIN
    PERFORM public.set_factory_quote_rates('bbbbbbbb-0000-4000-8000-000000000002', 'India', 2, 3, 2, 10, 10, 3, 'cross-tenant');
    RAISE EXCEPTION 'A set B''s rates';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.factory_quote_rates (organization_id, location, material_overhead_pct, process_overhead_pct, rejection_pct, sga_pct, profit_pct, packing_pct, set_by, reason)
    VALUES ('bbbbbbbb-0000-4000-8000-000000000002', 'India', 2, 3, 2, 10, 10, 3, '11111111-0000-4000-8000-00000000000a', 'direct');
    RAISE EXCEPTION 'A inserted rates for B';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- nor a default (a row with no organization), directly
  BEGIN
    INSERT INTO public.factory_quote_rates (organization_id, location, material_overhead_pct, process_overhead_pct, rejection_pct, sga_pct, profit_pct, packing_pct, set_by, reason)
    VALUES (NULL, 'Mars', 2, 3, 2, 10, 10, 3, '11111111-0000-4000-8000-00000000000a', 'a new default');
    RAISE EXCEPTION 'a member inserted a default';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.factory_quote_rates SET is_active = false WHERE organization_id IS NULL;
  ASSERT (SELECT count(*) FROM public.factory_quote_rates WHERE organization_id IS NULL AND is_active) = 11, 'a member cannot retire a default';
  -- no rewriting the rates of a stored row (only is_active may change)
  BEGIN
    UPDATE public.factory_quote_rates SET profit_pct = 1;
    RAISE EXCEPTION 'stored rates were rewritten';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- only a factory that has default rates, only percentages, and a reason
  BEGIN
    PERFORM public.set_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', 'Atlantis', 2, 3, 2, 10, 10, 3, 'unknown factory');
    RAISE EXCEPTION 'an unknown factory was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', 'India', 2, 3, 2, 10, 140, 3, 'typo');
    RAISE EXCEPTION 'a rate above 100 was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', 'India', 2, 3, NULL, 10, 10, 3, 'missing');
    RAISE EXCEPTION 'a missing rate was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.set_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', 'India', 2, 3, 2, 10, 10, 3, '  ');
    RAISE EXCEPTION 'rates were set without a reason';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;

-- A member of A who is not an admin reads A's rates and the defaults, and changes neither.
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000c', false);
DO $$
BEGIN
  ASSERT (SELECT profit_pct FROM public.factory_quote_rates WHERE organization_id IS NOT NULL AND is_active) = 15, 'a member reads the organization''s rates';
  ASSERT (SELECT count(*) FROM public.factory_quote_rates WHERE organization_id IS NULL) = 11, 'and every default';
  BEGIN
    PERFORM public.set_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', 'India', 2, 3, 2, 10, 10, 3, 'not an admin');
    RAISE EXCEPTION 'a member set the rates';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.clear_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', 'India');
    RAISE EXCEPTION 'a member cleared the rates';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.factory_quote_rates SET is_active = false;
  ASSERT (SELECT count(*) FROM public.factory_quote_rates WHERE is_active) = 12, 'a member retires nothing directly';
END $$;

-- The admin of organization B sees none of A's rows: for B, India is the default.
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000b', false);
SELECT set_config('test.org_ids', 'bbbbbbbb-0000-4000-8000-000000000002', false);
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM public.factory_quote_rates WHERE organization_id IS NOT NULL) = 0, 'B sees none of A''s rows, active or history';
  ASSERT (SELECT profit_pct FROM public.factory_quote_rates WHERE location = 'India' AND is_active) = 10, 'B''s India is the default';
END $$;

-- A's admin returns India to the default: the row is retired, kept as history, and a second call retires nothing.
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000a', false);
SELECT set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', false);
DO $$
BEGIN
  ASSERT public.clear_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', 'India') = 1, 'the active row is retired';
  ASSERT public.clear_factory_quote_rates('aaaaaaaa-0000-4000-8000-000000000001', 'India') = 0, 'nothing left to retire';
  ASSERT (SELECT count(*) FROM public.factory_quote_rates WHERE organization_id IS NOT NULL AND is_active) = 0, 'A is back on the default';
  ASSERT (SELECT count(*) FROM public.factory_quote_rates WHERE organization_id IS NOT NULL) = 2, 'the history stays';
END $$;
RESET ROLE;

-- Nobody without a sign-in reaches the table or the functions.
DO $$
BEGIN
  ASSERT NOT has_table_privilege('anon', 'public.factory_quote_rates', 'SELECT'), 'anon cannot read the rates';
  ASSERT NOT has_function_privilege('anon', 'public.set_factory_quote_rates(uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, text)', 'EXECUTE'), 'anon cannot set rates';
  ASSERT NOT has_function_privilege('anon', 'public.clear_factory_quote_rates(uuid, text)', 'EXECUTE'), 'anon cannot clear rates';
END $$;

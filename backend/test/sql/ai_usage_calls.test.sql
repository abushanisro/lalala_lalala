-- 1175: every AI call is kept with its price and what it was spent on; a chat's calls go to the BOM the chat makes; a project is
-- shown its own spend and no other organization's; the budget check reads the deployment's dollars for the UTC month.
-- The stand-in tables hold ids only: the columns the functions read are added as the real tables have them.
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS organization_id uuid;
ALTER TABLE public.boms ADD COLUMN IF NOT EXISTS project_id uuid, ADD COLUMN IF NOT EXISTS organization_id uuid;

\i /migrations/1175_ai_usage_calls.sql
\i /migrations/1175_ai_usage_calls.sql

-- People A and B work in organization A, C in organization B.
INSERT INTO auth.users (id) VALUES ('11111111-0000-4000-8000-00000000000a'), ('11111111-0000-4000-8000-00000000000b'), ('11111111-0000-4000-8000-00000000000c');
INSERT INTO public.organizations (id) VALUES ('aaaaaaaa-0000-4000-8000-000000000001'), ('bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.projects (id, organization_id) VALUES
  ('a0000000-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.boms (id, project_id, organization_id) VALUES
  ('a0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-0000000000a3', 'a0000000-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-0000000000b2', 'b0000000-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.bom_items (id, bom_id, organization_id) VALUES
  ('a0000000-0000-4000-8000-0000000000a4', 'a0000000-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-000000000001');

-- A call of last month, by C: money spent, but not this month's.
INSERT INTO public.ai_usage_calls (called_at, user_id, organization_id, feature, use_case, model, uncached_input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_usd)
VALUES (date_trunc('month', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc' - interval '1 second',
        '11111111-0000-4000-8000-00000000000c', 'bbbbbbbb-0000-4000-8000-000000000002', 'copilot', 'copilot', 'claude-sonnet-5-5', 1, 1, 1, 1, 7.5);

-- ---------------------------------------------------------------------------------------------------------------------------
-- A, in organization A
-- ---------------------------------------------------------------------------------------------------------------------------
SET ROLE authenticated;
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000a', false);
SELECT set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', false);

-- The chat beside a part: the part is named, its BOM and project are looked up.
SELECT public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'copilot', 'copilot_studio', 'claude-sonnet-5-5',
  1000, 5000, 200, 300, 0, 0.006, NULL, NULL, 'a0000000-0000-4000-8000-0000000000a4', NULL);
-- The New page: a drawing is read and a question asked in chat 1 before anything exists; one search was run.
SELECT public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'drawing_reading', 'drawing_extraction', 'claude-opus-5-5',
  9000, 0, 0, 1500, 0, 0.066, NULL, NULL, NULL, 'c0000000-0000-4000-8000-0000000000c1');
SELECT public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'drawing_reading', 'drawing_plan', 'claude-opus-5-5',
  2000, 6000, 0, 400, 1, 0.0272, NULL, NULL, NULL, 'c0000000-0000-4000-8000-0000000000c1');
-- A request that names another organization's BOM and project: the call is kept (it was paid for), spent on nothing.
SELECT public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'copilot', 'copilot', 'claude-sonnet-5-5',
  10, 0, 0, 5, 0, 0.00007, 'b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000b2', NULL, NULL);

DO $$
DECLARE t record; c record;
BEGIN
  SELECT * INTO t FROM public.ai_usage_today('aaaaaaaa-0000-4000-8000-000000000001');
  ASSERT t.user_tokens = 6500 + 10500 + 8400 + 15, format('the day''s counters still count every token of every kind: %s', t);
  ASSERT (SELECT calls FROM public.ai_usage_daily WHERE feature = 'drawing_reading') = 2, 'and every call, under its feature';

  SELECT * INTO c FROM public.ai_usage_calls WHERE use_case = 'copilot_studio';
  ASSERT c.project_id = 'a0000000-0000-4000-8000-0000000000a1' AND c.bom_id = 'a0000000-0000-4000-8000-0000000000a2'
     AND c.bom_item_id = 'a0000000-0000-4000-8000-0000000000a4', format('a part''s call belongs to its BOM and its project: %s', c);
  ASSERT c.model = 'claude-sonnet-5-5' AND c.uncached_input_tokens = 1000 AND c.cache_read_tokens = 5000 AND c.cache_write_tokens = 200
     AND c.output_tokens = 300 AND c.cost_usd = 0.006 AND c.user_id = '11111111-0000-4000-8000-00000000000a', format('with its tokens and its price: %s', c);
  ASSERT (SELECT web_searches FROM public.ai_usage_calls WHERE use_case = 'drawing_plan') = 1, 'the searches are kept';
  ASSERT (SELECT count(*) FROM public.ai_usage_calls WHERE chat_id = 'c0000000-0000-4000-8000-0000000000c1' AND project_id IS NULL AND bom_id IS NULL) = 2,
    'a chat''s calls belong to nothing until the chat has made its BOM';
  SELECT * INTO c FROM public.ai_usage_calls WHERE use_case = 'copilot';
  ASSERT c.project_id IS NULL AND c.bom_id IS NULL AND c.cost_usd = 0.00007, format('another organization''s BOM is left out, the call is kept: %s', c);

  BEGIN
    PERFORM public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'copilot', 'copilot', 'm', -1, 0, 0, 0, 0, 0, NULL, NULL, NULL, NULL);
    RAISE EXCEPTION 'a negative token count was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'copilot', 'copilot', 'm', 1, 0, 0, 0, 0, NULL, NULL, NULL, NULL, NULL);
    RAISE EXCEPTION 'a call with no price was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'copilot', 'copilot', NULL, 1, 0, 0, 0, 0, 0, NULL, NULL, NULL, NULL);
    RAISE EXCEPTION 'a call with no model was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.ai_usage_record('bbbbbbbb-0000-4000-8000-000000000002', 'copilot', 'copilot', 'm', 1, 0, 0, 0, 0, 0, NULL, NULL, NULL, NULL);
    RAISE EXCEPTION 'a call was recorded for an organization the caller is not in';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  ASSERT (SELECT count(*) FROM public.ai_usage_calls) = 4, 'a refused call writes nothing';

  -- Chat 1 has made BOM a2: its two calls are that BOM's and its project's. Said twice, nothing more moves.
  BEGIN
    PERFORM public.ai_usage_link_chat('aaaaaaaa-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-0000000000c1', 'b0000000-0000-4000-8000-0000000000b2');
    RAISE EXCEPTION 'a chat was given another organization''s BOM';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  ASSERT public.ai_usage_link_chat('aaaaaaaa-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-0000000000c1', 'a0000000-0000-4000-8000-0000000000a2') = 2, 'both calls of the chat are linked';
  ASSERT public.ai_usage_link_chat('aaaaaaaa-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-0000000000c1', 'a0000000-0000-4000-8000-0000000000a3') = 0, 'and they stay where they are';
  ASSERT (SELECT count(*) FROM public.ai_usage_calls WHERE chat_id = 'c0000000-0000-4000-8000-0000000000c1'
            AND project_id = 'a0000000-0000-4000-8000-0000000000a1' AND bom_id = 'a0000000-0000-4000-8000-0000000000a2') = 2, 'under the BOM the chat made';
END $$;

-- The same chat goes on and makes a second BOM (a3): a call before it, then one that names it. Both are the second BOM's; the
-- calls of the first stay the first's.
SELECT public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'drawing_reading', 'drawing_pick', 'claude-sonnet-5-5',
  500, 0, 0, 100, 0, 0.002, NULL, NULL, NULL, 'c0000000-0000-4000-8000-0000000000c1');
SELECT public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'drawing_reading', 'drawing_pick', 'claude-sonnet-5-5',
  500, 0, 0, 100, 0, 0.002, NULL, 'a0000000-0000-4000-8000-0000000000a3', NULL, 'c0000000-0000-4000-8000-0000000000c1');
-- Chat 2 has spent and made nothing yet.
SELECT public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'drawing_reading', 'drawing_title', 'claude-sonnet-5-5',
  100, 0, 0, 10, 0, 0.0003, NULL, NULL, NULL, 'c0000000-0000-4000-8000-0000000000c2');

DO $$
BEGIN
  ASSERT (SELECT count(*) FROM public.ai_usage_calls WHERE chat_id = 'c0000000-0000-4000-8000-0000000000c1' AND bom_id = 'a0000000-0000-4000-8000-0000000000a3') = 2,
    'a call that names the BOM takes the chat''s calls made since the first BOM with it';
  ASSERT (SELECT count(*) FROM public.ai_usage_calls WHERE chat_id = 'c0000000-0000-4000-8000-0000000000c1' AND bom_id = 'a0000000-0000-4000-8000-0000000000a2') = 2,
    'and leaves the first BOM its own';
END $$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- B, in the same organization: sees the project's spend, A's included; cannot move A's chat; reads none of A's rows
-- ---------------------------------------------------------------------------------------------------------------------------
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000b', false);
SELECT public.ai_usage_record('aaaaaaaa-0000-4000-8000-000000000001', 'copilot', 'copilot', 'claude-sonnet-5-5',
  100, 0, 0, 50, 0, 0.0007, 'a0000000-0000-4000-8000-0000000000a1', NULL, NULL, NULL);

DO $$
DECLARE r record; n integer;
BEGIN
  ASSERT public.ai_usage_link_chat('aaaaaaaa-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-0000000000c2', 'a0000000-0000-4000-8000-0000000000a2') = 0,
    'one member cannot say what another member''s chat made';
  ASSERT (SELECT count(*) FROM public.ai_usage_calls) = 1, 'a member reads only their own calls from the table';

  SELECT count(*) INTO n FROM public.ai_usage_project('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1');
  ASSERT n = 3, format('one row for each BOM AI was spent on, and one for the project itself: %s', n);
  SELECT * INTO r FROM public.ai_usage_project('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1') WHERE bom_id = 'a0000000-0000-4000-8000-0000000000a2';
  ASSERT r.calls = 3 AND r.uncached_input_tokens = 12000 AND r.cache_read_tokens = 11000 AND r.cache_write_tokens = 200 AND r.output_tokens = 2200
     AND r.cost_usd = 0.0992, format('the first BOM: the part''s chat and the chat that made it: %s', r);
  SELECT * INTO r FROM public.ai_usage_project('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1') WHERE bom_id = 'a0000000-0000-4000-8000-0000000000a3';
  ASSERT r.calls = 2 AND r.cost_usd = 0.004, format('the second BOM: %s', r);
  ASSERT public.ai_usage_calls_since() < date_trunc('month', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc', 'the calls are counted from the first one kept, whoever made it';
  SELECT * INTO r FROM public.ai_usage_project('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1') WHERE bom_id IS NULL;
  ASSERT r.calls = 1 AND r.cost_usd = 0.0007, format('what was spent on the project alone: %s', r);

  BEGIN
    PERFORM * FROM public.ai_usage_project('aaaaaaaa-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-0000000000b1');
    RAISE EXCEPTION 'another organization''s project was found';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
END $$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- C, in organization B: no way into organization A's spend
-- ---------------------------------------------------------------------------------------------------------------------------
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000c', false);
SELECT set_config('test.org_ids', 'bbbbbbbb-0000-4000-8000-000000000002', false);
SELECT public.ai_usage_record('bbbbbbbb-0000-4000-8000-000000000002', 'vave', 'vave_ideation', 'claude-sonnet-5-5',
  1000, 0, 0, 1000, 0, 0.012, 'a0000000-0000-4000-8000-0000000000a1', NULL, NULL, NULL);

DO $$
DECLARE s record; noon timestamptz := now();
BEGIN
  BEGIN
    PERFORM * FROM public.ai_usage_project('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1');
    RAISE EXCEPTION 'a stranger read an organization''s spend';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.ai_usage_project('bbbbbbbb-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-0000000000a1');
    RAISE EXCEPTION 'a project was read through another organization';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  BEGIN
    PERFORM public.ai_usage_link_chat('aaaaaaaa-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-0000000000c2', 'a0000000-0000-4000-8000-0000000000a2');
    RAISE EXCEPTION 'a stranger linked a chat';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.ai_budget_state('aaaaaaaa-0000-4000-8000-000000000001', NULL);
    RAISE EXCEPTION 'a stranger read an organization''s budget state';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.ai_usage_subject('aaaaaaaa-0000-4000-8000-000000000001', NULL, NULL, NULL);
    RAISE EXCEPTION 'the lookup is not for callers';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- The budget check: the deployment's dollars this UTC month, every organization together; last month's 7.50 is not in it.
  SELECT * INTO s FROM public.ai_budget_state('bbbbbbbb-0000-4000-8000-000000000002', NULL);
  ASSERT s.month_cost_usd = 0.006 + 0.066 + 0.0272 + 0.00007 + 0.002 + 0.002 + 0.0003 + 0.0007 + 0.012, format('the month so far: %s', s);
  ASSERT s.cost_since_usd IS NULL, 'with no moment given there is no "since"';
  ASSERT s.user_tokens = 2000 AND s.organization_tokens = 2000 AND s.global_tokens > 2000, format('today''s tokens are read with it: %s', s);
  SELECT * INTO s FROM public.ai_budget_state('bbbbbbbb-0000-4000-8000-000000000002', noon - interval '1 hour');
  ASSERT s.cost_since_usd = s.month_cost_usd, format('everything of this test was spent in the last hour: %s', s);
  SELECT * INTO s FROM public.ai_budget_state('bbbbbbbb-0000-4000-8000-000000000002', noon + interval '1 hour');
  ASSERT s.cost_since_usd = 0 AND s.month_cost_usd > 0, format('and nothing since a moment still to come: %s', s);
END $$;

RESET ROLE;

DO $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM public.ai_usage_calls WHERE use_case = 'vave_ideation';
  ASSERT c.project_id IS NULL, 'a project of another organization is left out of a call';

  -- Money spent stays counted when what it was spent on, or who spent it, is deleted.
  DELETE FROM public.bom_items WHERE id = 'a0000000-0000-4000-8000-0000000000a4';
  DELETE FROM public.boms WHERE id IN ('a0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-0000000000a3');
  DELETE FROM public.projects WHERE id = 'a0000000-0000-4000-8000-0000000000a1';
  DELETE FROM auth.users WHERE id = '11111111-0000-4000-8000-00000000000a';
  ASSERT (SELECT count(*) FROM public.ai_usage_calls) = 10, 'no call is lost';
  ASSERT (SELECT count(*) FROM public.ai_usage_calls WHERE project_id IS NOT NULL OR bom_id IS NOT NULL OR bom_item_id IS NOT NULL) = 0, 'they belong to nothing now';
  ASSERT (SELECT sum(cost_usd) FROM public.ai_usage_calls WHERE user_id IS NULL) = 0.006 + 0.066 + 0.0272 + 0.00007 + 0.002 + 0.002 + 0.0003, 'and keep their price';

  ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ai_usage_calls'::regclass), 'row-level security is on';
  ASSERT NOT has_table_privilege('authenticated', 'public.ai_usage_calls', 'INSERT, UPDATE, DELETE'), 'a signed-in user writes only through the functions';
  ASSERT NOT has_table_privilege('anon', 'public.ai_usage_calls', 'SELECT'), 'and nobody reads it without signing in';
  ASSERT NOT has_function_privilege('anon', 'public.ai_usage_project(uuid, uuid)', 'EXECUTE'), 'nor calls the functions';
  ASSERT (SELECT count(*) = 5 AND bool_and(p.prosecdef AND p.proconfig::text LIKE '%search_path=public, pg_temp%') FROM pg_proc p
           WHERE p.proname IN ('ai_usage_subject', 'ai_usage_link_chat', 'ai_budget_state', 'ai_usage_project', 'ai_usage_calls_since')), 'the new definer functions pin search_path';
END $$;

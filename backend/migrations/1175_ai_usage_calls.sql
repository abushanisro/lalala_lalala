-- ============================================================================
-- Migration 1175: every AI call with its price, and what it was spent on
-- ============================================================================
-- Before: ai_usage_daily (949, 1166) counted tokens per UTC day, user, organization and feature. It could not say what a project
-- or a BOM had cost in AI, and it held no money: input tokens read from the prompt cache cost a twentieth of new ones and output
-- five times as much, so a token count is not a price. The only limits were daily token counts, and nothing stopped the
-- deployment before the Anthropic account's own monthly spend limit did (which stops every customer at once, mid-request).
--
-- Now:
--   * ai_usage_calls: one row for each model call, written once and never changed in what it counts: the model, the four kinds of
--     token, the web searches, the price in US dollars (worked out by the backend from the model's published prices), and what
--     the call was spent on: a project, a BOM, a part, or a chat of the New page that has not made its project yet.
--   * ai_usage_record(...14 arguments): what the backend calls after each model call. It adds the call to the day's counters as
--     before (the daily allowances do not change) and writes the call's row. What it was spent on is taken only when it belongs
--     to the organization: an id that does not is left out, never refused, because the call has been paid for either way.
--   * ai_usage_link_chat(org, chat, bom): the New page's chat has made its project and BOM, so the calls of that chat that belong
--     to nothing yet belong to them (the reading of the drawing, the questions asked before anything was created).
--   * ai_budget_state(org, since): what the budget check reads before each call: today's tokens (as ai_usage_today), the
--     deployment's dollars this UTC month, and the part of them spent since a moment (the moment Anthropic's own cost report is
--     complete to; null when no moment is given).
--   * ai_usage_project(org, project): what a project has cost in AI, for each of its BOMs and for the project itself.
--   * ai_usage_calls_since(): the moment the first call was kept. Calls made before this migration were counted by the day only,
--     so a project older than that moment has spent AI these rows do not hold, and the app says from when it counts.
-- The functions act for auth.uid() only and refuse an organization the caller is not an active member of (42501). They are
-- SECURITY DEFINER because their sums cover other members' calls; they return totals, never another member's own rows.
-- Apply before the backend that calls them. The four-argument ai_usage_record (1166) stays for a backend one release behind.
-- Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ai_usage_calls (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  called_at             timestamptz NOT NULL DEFAULT now(),
  -- Money already spent stays counted when the person, the organization or the thing it was spent on is deleted.
  user_id               uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  organization_id       uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  feature               text NOT NULL CHECK (feature ~ '^[a-z][a-z_]{0,39}$'),
  use_case              text NOT NULL CHECK (use_case ~ '^[a-z][a-z_]{0,39}$'),
  model                 text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
  uncached_input_tokens bigint NOT NULL CHECK (uncached_input_tokens >= 0),
  cache_read_tokens     bigint NOT NULL CHECK (cache_read_tokens >= 0),
  cache_write_tokens    bigint NOT NULL CHECK (cache_write_tokens >= 0),
  output_tokens         bigint NOT NULL CHECK (output_tokens >= 0),
  web_searches          integer NOT NULL DEFAULT 0 CHECK (web_searches >= 0),
  cost_usd              numeric(14, 8) NOT NULL CHECK (cost_usd >= 0),
  project_id            uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  bom_id                uuid REFERENCES public.boms(id) ON DELETE SET NULL,
  bom_item_id           uuid REFERENCES public.bom_items(id) ON DELETE SET NULL,
  -- A chat of the New page. No reference: a chat spends AI before it is kept, and its spend outlives it.
  chat_id               uuid
);
COMMENT ON TABLE public.ai_usage_calls IS
  'One row for each AI model call: its tokens, its price in US dollars and what it was spent on. Written only by ai_usage_record().';
COMMENT ON COLUMN public.ai_usage_calls.cost_usd IS
  'The price of the call at the model''s published prices on the day it was made (backend: common/ai/ai-pricing.ts).';
COMMENT ON COLUMN public.ai_usage_calls.chat_id IS
  'The New page chat the call was made in. ai_usage_link_chat() gives the chat''s calls the project and BOM it made.';

CREATE INDEX IF NOT EXISTS idx_ai_usage_calls_called_at ON public.ai_usage_calls (called_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_calls_project ON public.ai_usage_calls (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_usage_calls_chat ON public.ai_usage_calls (chat_id) WHERE chat_id IS NOT NULL AND project_id IS NULL;

ALTER TABLE public.ai_usage_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_usage_calls FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_usage_calls TO authenticated;
GRANT ALL ON public.ai_usage_calls TO service_role;

DROP POLICY IF EXISTS ai_usage_calls_own_select ON public.ai_usage_calls;
CREATE POLICY ai_usage_calls_own_select ON public.ai_usage_calls FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- What a call was spent on, as far as it belongs to the organization: the part's BOM and the BOM's project are looked up, so a
-- part alone is enough. Anything that is not the organization's comes back empty.
CREATE OR REPLACE FUNCTION public.ai_usage_subject(p_organization_id uuid, p_project_id uuid, p_bom_id uuid, p_bom_item_id uuid)
RETURNS TABLE (project_id uuid, bom_id uuid, bom_item_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_project uuid;
  v_bom uuid;
  v_item uuid;
BEGIN
  IF p_bom_item_id IS NOT NULL THEN
    SELECT i.id, i.bom_id INTO v_item, v_bom FROM public.bom_items i
     WHERE i.id = p_bom_item_id AND i.organization_id = p_organization_id;
  END IF;
  v_bom := coalesce(v_bom, p_bom_id);
  IF v_bom IS NOT NULL THEN
    SELECT b.id, b.project_id INTO v_bom, v_project FROM public.boms b
     WHERE b.id = v_bom AND b.organization_id = p_organization_id;
    IF v_bom IS NULL THEN v_item := NULL; END IF;
  END IF;
  v_project := coalesce(v_project, p_project_id);
  IF v_project IS NOT NULL THEN
    SELECT p.id INTO v_project FROM public.projects p WHERE p.id = v_project AND p.organization_id = p_organization_id;
    IF v_project IS NULL THEN v_bom := NULL; v_item := NULL; END IF;
  END IF;
  RETURN QUERY SELECT v_project, v_bom, v_item;
END
$fn$;

CREATE OR REPLACE FUNCTION public.ai_usage_record(
  p_organization_id uuid, p_feature text, p_use_case text, p_model text,
  p_uncached_input_tokens bigint, p_cache_read_tokens bigint, p_cache_write_tokens bigint, p_output_tokens bigint,
  p_web_searches integer, p_cost_usd numeric,
  p_project_id uuid, p_bom_id uuid, p_bom_item_id uuid, p_chat_id uuid
)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_subject record;
BEGIN
  IF p_uncached_input_tokens IS NULL OR p_cache_read_tokens IS NULL OR p_cache_write_tokens IS NULL OR p_output_tokens IS NULL
     OR p_uncached_input_tokens < 0 OR p_cache_read_tokens < 0 OR p_cache_write_tokens < 0 OR p_output_tokens < 0 THEN
    RAISE EXCEPTION 'token counts must be non-negative' USING ERRCODE = '22023';
  END IF;
  IF p_cost_usd IS NULL OR p_cost_usd < 0 OR coalesce(p_web_searches, 0) < 0 THEN
    RAISE EXCEPTION 'the price and the searches must be non-negative' USING ERRCODE = '22023';
  END IF;
  IF p_use_case IS NULL OR p_use_case !~ '^[a-z][a-z_]{0,39}$' OR p_model IS NULL OR char_length(p_model) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'the use and the model must be named' USING ERRCODE = '22023';
  END IF;
  -- The day's counters, as before: the membership check and the feature's format are that function's.
  PERFORM public.ai_usage_record(
    p_organization_id, p_uncached_input_tokens + p_cache_read_tokens + p_cache_write_tokens, p_output_tokens, p_feature);

  SELECT * INTO v_subject FROM public.ai_usage_subject(p_organization_id, p_project_id, p_bom_id, p_bom_item_id);
  INSERT INTO public.ai_usage_calls (
    user_id, organization_id, feature, use_case, model,
    uncached_input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, web_searches, cost_usd,
    project_id, bom_id, bom_item_id, chat_id)
  VALUES (
    v_uid, p_organization_id, p_feature, p_use_case, p_model,
    p_uncached_input_tokens, p_cache_read_tokens, p_cache_write_tokens, p_output_tokens, coalesce(p_web_searches, 0), p_cost_usd,
    v_subject.project_id, v_subject.bom_id, v_subject.bom_item_id, p_chat_id);

  -- A chat's call that names the BOM the chat has made: the chat's earlier calls belong to it too.
  IF p_chat_id IS NOT NULL AND v_subject.bom_id IS NOT NULL THEN
    UPDATE public.ai_usage_calls c
       SET project_id = v_subject.project_id, bom_id = v_subject.bom_id
     WHERE c.chat_id = p_chat_id AND c.user_id = v_uid AND c.organization_id = p_organization_id AND c.project_id IS NULL;
  END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION public.ai_usage_link_chat(p_organization_id uuid, p_chat_id uuid, p_bom_id uuid)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_subject record;
  v_linked integer;
BEGIN
  IF v_uid IS NULL OR p_organization_id IS NULL OR p_organization_id NOT IN (SELECT public.current_user_org_ids()) THEN
    RAISE EXCEPTION 'not a member of organization %', p_organization_id USING ERRCODE = '42501';
  END IF;
  IF p_chat_id IS NULL OR p_bom_id IS NULL THEN
    RAISE EXCEPTION 'the chat and the BOM must be named' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_subject FROM public.ai_usage_subject(p_organization_id, NULL, p_bom_id, NULL);
  IF v_subject.bom_id IS NULL THEN
    RAISE EXCEPTION 'BOM % is not in organization %', p_bom_id, p_organization_id USING ERRCODE = 'P0002';
  END IF;
  -- The caller's own calls of that chat, and only those that belong to nothing yet: a chat that makes a second project later
  -- gives it the calls made since the first.
  UPDATE public.ai_usage_calls c
     SET project_id = v_subject.project_id, bom_id = v_subject.bom_id
   WHERE c.chat_id = p_chat_id AND c.user_id = v_uid AND c.organization_id = p_organization_id AND c.project_id IS NULL;
  GET DIAGNOSTICS v_linked = ROW_COUNT;
  RETURN v_linked;
END
$fn$;

CREATE OR REPLACE FUNCTION public.ai_budget_state(p_organization_id uuid, p_since timestamptz)
RETURNS TABLE (user_tokens bigint, organization_tokens bigint, global_tokens bigint, month_cost_usd numeric, cost_since_usd numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_today record;
  v_month timestamptz := date_trunc('month', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc';
BEGIN
  -- Today's tokens and the membership check are ai_usage_today()'s.
  SELECT * INTO v_today FROM public.ai_usage_today(p_organization_id);
  RETURN QUERY
    SELECT v_today.user_tokens, v_today.organization_tokens, v_today.global_tokens,
           coalesce(sum(c.cost_usd) FILTER (WHERE c.called_at >= v_month), 0)::numeric,
           CASE WHEN p_since IS NULL THEN NULL ELSE coalesce(sum(c.cost_usd) FILTER (WHERE c.called_at >= p_since), 0)::numeric END
      FROM public.ai_usage_calls c
     WHERE c.called_at >= v_month;
END
$fn$;

CREATE OR REPLACE FUNCTION public.ai_usage_project(p_organization_id uuid, p_project_id uuid)
RETURNS TABLE (
  bom_id uuid, calls bigint,
  uncached_input_tokens bigint, cache_read_tokens bigint, cache_write_tokens bigint, output_tokens bigint, cost_usd numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_organization_id IS NULL OR p_organization_id NOT IN (SELECT public.current_user_org_ids()) THEN
    RAISE EXCEPTION 'not a member of organization %', p_organization_id USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.id = p_project_id AND p.organization_id = p_organization_id) THEN
    RAISE EXCEPTION 'project % is not in organization %', p_project_id, p_organization_id USING ERRCODE = 'P0002';
  END IF;
  -- One row for each BOM AI was spent on, and one with no BOM for what was spent on the project itself.
  RETURN QUERY
    SELECT c.bom_id, count(*)::bigint,
           sum(c.uncached_input_tokens)::bigint, sum(c.cache_read_tokens)::bigint, sum(c.cache_write_tokens)::bigint,
           sum(c.output_tokens)::bigint, sum(c.cost_usd)::numeric
      FROM public.ai_usage_calls c
     WHERE c.project_id = p_project_id AND c.organization_id = p_organization_id
     GROUP BY c.bom_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.ai_usage_calls_since()
RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT min(c.called_at) FROM public.ai_usage_calls c;
$fn$;

REVOKE ALL ON FUNCTION public.ai_usage_subject(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_usage_calls_since() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_usage_calls_since() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ai_usage_record(uuid, text, text, text, bigint, bigint, bigint, bigint, integer, numeric, uuid, uuid, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ai_usage_link_chat(uuid, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ai_budget_state(uuid, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ai_usage_project(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_usage_subject(uuid, uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_usage_record(uuid, text, text, text, bigint, bigint, bigint, bigint, integer, numeric, uuid, uuid, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ai_usage_link_chat(uuid, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ai_budget_state(uuid, timestamptz) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ai_usage_project(uuid, uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- Migration 1276: an AI call says whether it was a test run or production, and a BOM's AI spend by step
-- ============================================================================
-- ai_usage_calls held every call as spent, with no way to tell the calls of a test run (a person trying a pack of drawings, an
-- engineer checking a change) from the calls of the work itself, so a report could not show the two apart.
--
-- Now:
--   * ai_usage_calls.run_kind: 'production' (every call so far, and the default) or 'test'.
--   * ai_usage_record(...15 arguments): the 14-argument call of 1175 with the run kind last. The 14-argument one stays for a
--     backend one release behind and records 'production'.
--   * ai_usage_bom_steps(org, bom): what a BOM has cost in AI for each step (use case), run kind and model: calls, the four kinds
--     of token, web searches and US dollars. Same membership check as ai_usage_project (42501, P0002).
-- Apply before the backend that sends the run kind. Idempotent.
-- ============================================================================

ALTER TABLE public.ai_usage_calls ADD COLUMN IF NOT EXISTS run_kind text NOT NULL DEFAULT 'production';

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_usage_calls_run_kind_check') THEN
    ALTER TABLE public.ai_usage_calls
      ADD CONSTRAINT ai_usage_calls_run_kind_check CHECK (run_kind IN ('production', 'test'));
  END IF;
END
$do$;

CREATE OR REPLACE FUNCTION public.ai_usage_record(
  p_organization_id uuid, p_feature text, p_use_case text, p_model text,
  p_uncached_input_tokens bigint, p_cache_read_tokens bigint, p_cache_write_tokens bigint, p_output_tokens bigint,
  p_web_searches integer, p_cost_usd numeric,
  p_project_id uuid, p_bom_id uuid, p_bom_item_id uuid, p_chat_id uuid, p_run_kind text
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
  IF p_run_kind IS NULL OR p_run_kind NOT IN ('production', 'test') THEN
    RAISE EXCEPTION 'the run kind is production or test' USING ERRCODE = '22023';
  END IF;
  PERFORM public.ai_usage_record(
    p_organization_id, p_uncached_input_tokens + p_cache_read_tokens + p_cache_write_tokens, p_output_tokens, p_feature);

  SELECT * INTO v_subject FROM public.ai_usage_subject(p_organization_id, p_project_id, p_bom_id, p_bom_item_id);
  INSERT INTO public.ai_usage_calls (
    user_id, organization_id, feature, use_case, model,
    uncached_input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, web_searches, cost_usd,
    project_id, bom_id, bom_item_id, chat_id, run_kind)
  VALUES (
    v_uid, p_organization_id, p_feature, p_use_case, p_model,
    p_uncached_input_tokens, p_cache_read_tokens, p_cache_write_tokens, p_output_tokens, coalesce(p_web_searches, 0), p_cost_usd,
    v_subject.project_id, v_subject.bom_id, v_subject.bom_item_id, p_chat_id, p_run_kind);

  IF p_chat_id IS NOT NULL AND v_subject.bom_id IS NOT NULL THEN
    UPDATE public.ai_usage_calls c
       SET project_id = v_subject.project_id, bom_id = v_subject.bom_id
     WHERE c.chat_id = p_chat_id AND c.user_id = v_uid AND c.organization_id = p_organization_id AND c.project_id IS NULL;
  END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION public.ai_usage_record(
  p_organization_id uuid, p_feature text, p_use_case text, p_model text,
  p_uncached_input_tokens bigint, p_cache_read_tokens bigint, p_cache_write_tokens bigint, p_output_tokens bigint,
  p_web_searches integer, p_cost_usd numeric,
  p_project_id uuid, p_bom_id uuid, p_bom_item_id uuid, p_chat_id uuid
)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT public.ai_usage_record(
    p_organization_id, p_feature, p_use_case, p_model,
    p_uncached_input_tokens, p_cache_read_tokens, p_cache_write_tokens, p_output_tokens,
    p_web_searches, p_cost_usd, p_project_id, p_bom_id, p_bom_item_id, p_chat_id, 'production');
$fn$;

CREATE OR REPLACE FUNCTION public.ai_usage_bom_steps(p_organization_id uuid, p_bom_id uuid)
RETURNS TABLE (
  use_case text, run_kind text, model text, calls bigint,
  uncached_input_tokens bigint, cache_read_tokens bigint, cache_write_tokens bigint, output_tokens bigint,
  web_searches bigint, cost_usd numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_organization_id IS NULL OR p_organization_id NOT IN (SELECT public.current_user_org_ids()) THEN
    RAISE EXCEPTION 'not a member of organization %', p_organization_id USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.boms b JOIN public.projects p ON p.id = b.project_id
     WHERE b.id = p_bom_id AND p.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'BOM % is not in organization %', p_bom_id, p_organization_id USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY
    SELECT c.use_case, c.run_kind, c.model, count(*)::bigint,
           sum(c.uncached_input_tokens)::bigint, sum(c.cache_read_tokens)::bigint, sum(c.cache_write_tokens)::bigint,
           sum(c.output_tokens)::bigint, sum(c.web_searches)::bigint, sum(c.cost_usd)::numeric
      FROM public.ai_usage_calls c
     WHERE c.bom_id = p_bom_id AND c.organization_id = p_organization_id
     GROUP BY c.use_case, c.run_kind, c.model
     ORDER BY c.run_kind, c.use_case, c.model;
END
$fn$;

REVOKE ALL ON FUNCTION public.ai_usage_record(uuid, text, text, text, bigint, bigint, bigint, bigint, integer, numeric, uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_usage_record(uuid, text, text, text, bigint, bigint, bigint, bigint, integer, numeric, uuid, uuid, uuid, uuid, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ai_usage_record(uuid, text, text, text, bigint, bigint, bigint, bigint, integer, numeric, uuid, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_usage_record(uuid, text, text, text, bigint, bigint, bigint, bigint, integer, numeric, uuid, uuid, uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ai_usage_bom_steps(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_usage_bom_steps(uuid, uuid) TO authenticated, service_role;

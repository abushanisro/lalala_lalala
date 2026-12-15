-- ===================================================================================
-- Migration 1262: a per-organization daily quota on RFQ emails
-- ===================================================================================
-- Sending an RFQ mails every vendor of it from the platform's one SMTP account. Nothing limited how many RFQs an organization could
-- create and send, so one member could use that sender as a spam relay and cost every tenant its reputation. The count has to be
-- durable (the backend runs more than one process and restarts), so it lives here:
--   rfq_email_quota(organization_id, day, sent)   one row per organization and UTC day; no API role can read or write it
--   reserve_rfq_emails(org, count, limit)         adds `count` to today's row only if the total stays within `limit`; true or false.
--                                                  One atomic statement, so two sends at once cannot both pass the last slot.
--   release_rfq_emails(org, count)                gives a reservation back when the send did not go ahead
-- Both functions are for an active member of the organization (checked here, as 942 does); the limit is the caller's (the backend's
-- RFQ_EMAILS_PER_ORG_PER_DAY). Rows older than a week are deleted on the way.
-- Idempotent: IF NOT EXISTS and CREATE OR REPLACE. Not applied to any database by the agent that wrote it.
-- ===================================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.rfq_email_quota (
  organization_id uuid    NOT NULL,
  day             date    NOT NULL,
  sent            integer NOT NULL DEFAULT 0 CHECK (sent >= 0),
  PRIMARY KEY (organization_id, day)
);
ALTER TABLE public.rfq_email_quota ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rfq_email_quota FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.rfq_email_quota TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_rfq_emails(p_organization_id uuid, p_count integer, p_limit integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_today date := (now() AT TIME ZONE 'UTC')::date; v_sent integer;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.organization_members m
        WHERE m.organization_id = p_organization_id AND m.user_id = auth.uid() AND m.status = 'active'
     ) THEN
    RAISE EXCEPTION 'not a member of this organization' USING ERRCODE = '42501';
  END IF;
  IF p_count IS NULL OR p_count < 1 OR p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'count and limit must be positive' USING ERRCODE = '22023';
  END IF;
  IF p_count > p_limit THEN RETURN false; END IF;
  DELETE FROM public.rfq_email_quota WHERE day < v_today - 7;
  INSERT INTO public.rfq_email_quota AS q (organization_id, day, sent) VALUES (p_organization_id, v_today, p_count)
  ON CONFLICT (organization_id, day) DO UPDATE SET sent = q.sent + p_count WHERE q.sent + p_count <= p_limit
  RETURNING q.sent INTO v_sent;
  RETURN v_sent IS NOT NULL;
END
$$;

CREATE OR REPLACE FUNCTION public.release_rfq_emails(p_organization_id uuid, p_count integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.organization_members m
        WHERE m.organization_id = p_organization_id AND m.user_id = auth.uid() AND m.status = 'active'
     ) THEN
    RAISE EXCEPTION 'not a member of this organization' USING ERRCODE = '42501';
  END IF;
  UPDATE public.rfq_email_quota SET sent = greatest(sent - greatest(coalesce(p_count, 0), 0), 0)
   WHERE organization_id = p_organization_id AND day = (now() AT TIME ZONE 'UTC')::date;
END
$$;

REVOKE ALL ON FUNCTION public.reserve_rfq_emails(uuid, integer, integer), public.release_rfq_emails(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reserve_rfq_emails(uuid, integer, integer), public.release_rfq_emails(uuid, integer)
  TO authenticated, service_role;

COMMIT;

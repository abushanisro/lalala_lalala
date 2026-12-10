-- 1244: a view a signed-in user can read runs as that user, so the base table's row-level security applies through it (QA-003).
-- The hole is rebuilt here as the old migrations left it (rfq_tracking_summary, migration 058: a plain view owned by postgres over a
-- table with organization policies), shown open, closed by 1244 (applied twice: idempotent), and then 1244's own check is shown to
-- refuse a view it does not list.

CREATE TABLE public.rfq_tracking (id uuid PRIMARY KEY, organization_id uuid NOT NULL, rfq_name text NOT NULL);
ALTER TABLE public.rfq_tracking ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_select_rfq_tracking ON public.rfq_tracking FOR SELECT USING (organization_id IN (SELECT current_user_org_ids()));
GRANT SELECT ON public.rfq_tracking TO authenticated;
CREATE VIEW public.rfq_tracking_summary AS SELECT id, organization_id, rfq_name FROM public.rfq_tracking;
GRANT SELECT ON public.rfq_tracking_summary TO authenticated;
INSERT INTO public.rfq_tracking VALUES
  ('10000000-0000-4000-8000-00000000000a', 'aaaaaaaa-0000-4000-8000-000000000001', 'A''s RFQ'),
  ('10000000-0000-4000-8000-00000000000b', 'bbbbbbbb-0000-4000-8000-000000000001', 'B''s RFQ');

-- the hole: a member of A reads B's RFQ through the view, though the table itself refuses it
SET ROLE authenticated;
SET test.uid = 'a0000000-0000-4000-8000-0000000000a0'; SET test.org_ids = 'aaaaaaaa-0000-4000-8000-000000000001';
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.rfq_tracking) = 1, 'the table shows A only its own RFQ';
  ASSERT (SELECT count(*) FROM public.rfq_tracking_summary) = 2, 'before 1244 the view shows A both organizations'' RFQs';
END $$;
RESET ROLE;

\i /migrations/1244_views_run_as_the_caller.sql
\i /migrations/1244_views_run_as_the_caller.sql

DO $$ BEGIN
  ASSERT (SELECT 'security_invoker=true' = ANY (reloptions) FROM pg_class WHERE oid = 'public.rfq_tracking_summary'::regclass),
    'rfq_tracking_summary runs as the caller';
END $$;

SET ROLE authenticated;
SET test.uid = 'a0000000-0000-4000-8000-0000000000a0'; SET test.org_ids = 'aaaaaaaa-0000-4000-8000-000000000001';
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.rfq_tracking_summary) = 1, 'A reads one RFQ through the view';
  ASSERT (SELECT rfq_name FROM public.rfq_tracking_summary) = 'A''s RFQ', 'and it is A''s own';
  ASSERT NOT EXISTS (SELECT 1 FROM public.rfq_tracking_summary WHERE id = '10000000-0000-4000-8000-00000000000b'), 'B''s RFQ is not found by id';
END $$;
SET test.uid = 'b0000000-0000-4000-8000-0000000000b0'; SET test.org_ids = 'bbbbbbbb-0000-4000-8000-000000000001';
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.rfq_tracking_summary) = 1, 'B still reads its own RFQ';
  ASSERT (SELECT rfq_name FROM public.rfq_tracking_summary) = 'B''s RFQ', 'and only its own';
END $$;
RESET ROLE;

-- the check: a view signed-in users can read that still runs as its owner stops the migration, naming it, and is left as it was
CREATE VIEW public.some_new_summary AS SELECT id FROM public.rfq_tracking;
GRANT SELECT ON public.some_new_summary TO authenticated;
DO $$ BEGIN
  BEGIN
    EXECUTE pg_read_file('/migrations/1244_views_run_as_the_caller.sql');
    RAISE EXCEPTION 'the migration finished with an open view';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%still bypass row-level security: some_new_summary%' THEN RAISE; END IF;
  END;
  ASSERT (SELECT reloptions IS NULL FROM pg_class WHERE oid = 'public.some_new_summary'::regclass), 'the unlisted view is not changed by the migration';
END $$;

-- revoking it from signed-in users is the other accepted answer: then the migration finishes
REVOKE SELECT ON public.some_new_summary FROM authenticated;
\i /migrations/1244_views_run_as_the_caller.sql

-- 1258: a process cost line or RFQ tracking a person created is reachable through the owner-only rules only while they are an
-- active member of its organization. A removed member (membership row gone) reads, adds, changes and deletes nothing; an active
-- member keeps their rows; a row with no organization stays with its creator. Running the migration twice changes nothing.
-- migrations: 1258_owner_policies_need_membership_cost_and_rfq
INSERT INTO public.process_cost_records (id, operation, user_id, organization_id) VALUES
  ('c0000000-0000-4000-8000-000000000001', 'member',   '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('c0000000-0000-4000-8000-000000000002', 'removed',  '22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('c0000000-0000-4000-8000-000000000003', 'personal', '22222222-2222-4222-8222-222222222222', NULL);
INSERT INTO public.rfq_tracking (id, name, user_id, organization_id) VALUES
  ('d0000000-0000-4000-8000-000000000001', 'member',  '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('d0000000-0000-4000-8000-000000000002', 'removed', '22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000001');
\i /migrations/1258_owner_policies_need_membership_cost_and_rfq.sql

SET ROLE authenticated;
DO $$
DECLARE n int;
BEGIN
  -- the second user was removed: no organization at all
  PERFORM set_config('test.uid', '22222222-2222-4222-8222-222222222222', true); PERFORM set_config('test.org_ids', '', true);
  SELECT count(*) INTO n FROM public.process_cost_records WHERE id = 'c0000000-0000-4000-8000-000000000002';
  ASSERT n = 0, 'a removed member reads no process cost line of the organization';
  UPDATE public.process_cost_records SET operation = 'x' WHERE id = 'c0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member updates no process cost line';
  DELETE FROM public.process_cost_records WHERE id = 'c0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member deletes no process cost line';
  BEGIN
    INSERT INTO public.process_cost_records (id, operation, user_id, organization_id)
      VALUES ('c0000000-0000-4000-8000-000000000009', 'new', '22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000001');
    ASSERT false, 'a removed member adds no process cost line to the organization';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  DELETE FROM public.rfq_tracking WHERE id = 'd0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member deletes no RFQ tracking';
  SELECT count(*) INTO n FROM public.process_cost_records WHERE id = 'c0000000-0000-4000-8000-000000000003';
  ASSERT n = 1, 'a row with no organization stays with its creator';

  PERFORM set_config('test.uid', '11111111-1111-4111-8111-111111111111', true); PERFORM set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', true);
  SELECT count(*) INTO n FROM public.process_cost_records WHERE id = 'c0000000-0000-4000-8000-000000000001';
  ASSERT n = 1, 'an active member reads their own process cost line';
  UPDATE public.process_cost_records SET operation = 'y' WHERE id = 'c0000000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'an active member updates their own process cost line';
  DELETE FROM public.process_cost_records WHERE id = 'c0000000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'an active member deletes their own process cost line';
  DELETE FROM public.rfq_tracking WHERE id = 'd0000000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'an active member deletes their own RFQ tracking';
END
$$;
RESET ROLE;
-- idempotent: a second run raises nothing
\i /migrations/1258_owner_policies_need_membership_cost_and_rfq.sql

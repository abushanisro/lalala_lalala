-- 1262: RFQ emails are counted per organization and UTC day; a reservation over the limit is refused and changes nothing.
-- migrations: 1262_rfq_email_daily_quota
INSERT INTO public.organization_members (organization_id, user_id, role, status) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a0', 'member', 'active'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-0000000000e0', 'member', 'removed'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-0000000000b0', 'member', 'active');
\i /migrations/1262_rfq_email_daily_quota.sql
-- an old row is cleaned up on the way
INSERT INTO public.rfq_email_quota VALUES ('aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 5);

SET ROLE authenticated;
SET test.uid = 'a0000000-0000-4000-8000-0000000000a0';
DO $$ BEGIN
  ASSERT public.reserve_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 6, 10), 'the first six fit';
  ASSERT public.reserve_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 4, 10), 'the last four fit exactly';
  ASSERT NOT public.reserve_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 1, 10), 'the eleventh is refused';
  ASSERT NOT public.reserve_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 11, 10), 'more than a whole day is refused outright';
  PERFORM public.release_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 3);
  ASSERT public.reserve_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 3, 10), 'a released reservation can be used again';
  ASSERT NOT public.reserve_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 1, 10), 'and then the day is full again';
  PERFORM public.release_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 1000);
  -- another organization is not touched, and a caller cannot spend or give back another organization's quota
  BEGIN
    PERFORM public.reserve_rfq_emails('bbbbbbbb-0000-4000-8000-000000000002', 1, 10);
    RAISE EXCEPTION 'spent the quota of another organization';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.release_rfq_emails('bbbbbbbb-0000-4000-8000-000000000002', 1);
    RAISE EXCEPTION 'released the quota of another organization';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.reserve_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 0, 10);
    RAISE EXCEPTION 'reserved nothing';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  -- no API role reads or writes the table itself
  BEGIN
    PERFORM count(*) FROM public.rfq_email_quota;
    RAISE EXCEPTION 'read the table';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET test.uid = 'e0000000-0000-4000-8000-0000000000e0';
DO $$ BEGIN
  BEGIN
    PERFORM public.reserve_rfq_emails('aaaaaaaa-0000-4000-8000-000000000001', 1, 10);
    RAISE EXCEPTION 'a removed member reserved';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET test.uid = 'b0000000-0000-4000-8000-0000000000b0';
DO $$ BEGIN
  ASSERT public.reserve_rfq_emails('bbbbbbbb-0000-4000-8000-000000000002', 10, 10), 'B has its own count';
END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT sent FROM public.rfq_email_quota WHERE organization_id = 'aaaaaaaa-0000-4000-8000-000000000001' AND day = (now() AT TIME ZONE 'UTC')::date) = 0, 'A is back at zero';
  ASSERT (SELECT count(*) FROM public.rfq_email_quota WHERE day < current_date - 7) = 0, 'old days are deleted';
END $$;

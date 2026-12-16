-- 1259: lookup tables follow their process (own or shared to read, own to write); labour rates are shared, the caller's
-- organization's, or their own. An outsider and a removed member read, change and delete nothing of another tenant, and the
-- shared rows stay readable by everyone. Running the migration twice changes nothing.
-- uids: 1 = member of org A, 2 = member of org B, 3 = removed (no organization)
INSERT INTO public.organizations (id) VALUES ('aaaaaaaa-0000-4000-8000-000000000001'), ('bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.organization_members (organization_id, user_id) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222');
INSERT INTO public.lhr_records (id, user_id, labour_code, lhr) VALUES
  ('10000000-0000-4000-8000-000000000001', NULL, 'SHARED', 1),
  ('10000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'A-ROW', 2),
  ('10000000-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', 'B-ROW', 3),
  ('10000000-0000-4000-8000-000000000004', '33333333-3333-4333-8333-333333333333', 'REMOVED', 4);
INSERT INTO public.processes (id, user_id, process_name) VALUES
  ('20000000-0000-4000-8000-000000000001', NULL, 'shared'),
  ('20000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'a-own'),
  ('20000000-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', 'b-own');
INSERT INTO public.process_reference_tables (id, process_id, table_name) VALUES
  ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'shared'),
  ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'a-own'),
  ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003', 'b-own');
INSERT INTO public.process_table_rows (id, table_id) VALUES
  ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001'),
  ('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002'),
  ('40000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000003');
\i /migrations/1259_reference_tables_and_labour_rates_tenant_rls.sql

-- the backfill gave each single-organization creator's row its organization; the unknown creator's row stays private
DO $$ BEGIN
  ASSERT (SELECT organization_id FROM public.lhr_records WHERE labour_code = 'A-ROW') = 'aaaaaaaa-0000-4000-8000-000000000001', 'backfill A';
  ASSERT (SELECT organization_id FROM public.lhr_records WHERE labour_code = 'B-ROW') = 'bbbbbbbb-0000-4000-8000-000000000002', 'backfill B';
  ASSERT (SELECT organization_id FROM public.lhr_records WHERE labour_code = 'REMOVED') IS NULL, 'no membership, no organization';
END $$;

SET ROLE authenticated;
DO $$
DECLARE n int;
BEGIN
  -- user 1, organization A
  PERFORM set_config('test.uid', '11111111-1111-4111-8111-111111111111', true); PERFORM set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', true);
  SELECT count(*) INTO n FROM public.lhr_records; ASSERT n = 2, 'organization A reads the shared row and its own, not B''s or the removed member''s';
  SELECT count(*) INTO n FROM public.lhr_records WHERE labour_code IN ('B-ROW', 'REMOVED'); ASSERT n = 0, 'no other tenant''s labour rate is readable';
  UPDATE public.lhr_records SET lhr = 9 WHERE labour_code = 'B-ROW'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'another organization''s rate is not updatable';
  DELETE FROM public.lhr_records WHERE labour_code = 'B-ROW'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'another organization''s rate is not deletable';
  UPDATE public.lhr_records SET lhr = 9 WHERE labour_code = 'SHARED'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a shared rate is not updatable through the API';
  DELETE FROM public.lhr_records WHERE labour_code = 'SHARED'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a shared rate is not deletable through the API';
  UPDATE public.lhr_records SET lhr = 9 WHERE labour_code = 'A-ROW'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'a member updates their organization''s rate';
  INSERT INTO public.lhr_records (user_id, labour_code, lhr) VALUES ('11111111-1111-4111-8111-111111111111', 'A-NEW', 5);
  ASSERT (SELECT organization_id FROM public.lhr_records WHERE labour_code = 'A-NEW') = 'aaaaaaaa-0000-4000-8000-000000000001', 'a new row takes the member''s only organization';
  BEGIN
    INSERT INTO public.lhr_records (user_id, labour_code, organization_id) VALUES ('11111111-1111-4111-8111-111111111111', 'X', 'bbbbbbbb-0000-4000-8000-000000000002');
    ASSERT false, 'a member adds no rate to another organization';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.lhr_records (user_id, labour_code) VALUES ('22222222-2222-4222-8222-222222222222', 'Y');
    ASSERT false, 'a rate is not added in someone else''s name';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  DELETE FROM public.lhr_records WHERE labour_code = 'A-NEW'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'a member deletes their organization''s rate';

  -- the removed member: no organization, keeps only what has no organization and is theirs
  PERFORM set_config('test.uid', '33333333-3333-4333-8333-333333333333', true); PERFORM set_config('test.org_ids', '', true);
  SELECT count(*) INTO n FROM public.lhr_records; ASSERT n = 2, 'a removed member reads the shared row and their own organization-less row only';
  SELECT count(*) INTO n FROM public.lhr_records WHERE organization_id IS NOT NULL; ASSERT n = 0, 'a removed member reads no organization''s rate';
  UPDATE public.lhr_records SET lhr = 9 WHERE labour_code = 'A-ROW'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member updates nothing of the organization';

  -- lookup tables, user 1
  PERFORM set_config('test.uid', '11111111-1111-4111-8111-111111111111', true); PERFORM set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', true);
  SELECT count(*) INTO n FROM public.process_reference_tables; ASSERT n = 2, 'lookup tables: shared and own, not another tenant''s';
  SELECT count(*) INTO n FROM public.process_table_rows; ASSERT n = 2, 'lookup rows: shared and own, not another tenant''s';
  UPDATE public.process_reference_tables SET table_name = 'x' WHERE id = '30000000-0000-4000-8000-000000000003'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'another tenant''s lookup table is not updatable';
  DELETE FROM public.process_reference_tables WHERE id = '30000000-0000-4000-8000-000000000003'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'another tenant''s lookup table is not deletable';
  UPDATE public.process_table_rows SET row_data = '{"x":1}' WHERE id = '40000000-0000-4000-8000-000000000003'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'another tenant''s lookup row is not updatable';
  DELETE FROM public.process_table_rows WHERE id = '40000000-0000-4000-8000-000000000003'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'another tenant''s lookup row is not deletable';
  UPDATE public.process_reference_tables SET table_name = 'x' WHERE id = '30000000-0000-4000-8000-000000000001'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a shared lookup table is not updatable through the API';
  DELETE FROM public.process_table_rows WHERE id = '40000000-0000-4000-8000-000000000001'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a shared lookup row is not deletable through the API';
  BEGIN
    INSERT INTO public.process_reference_tables (process_id, table_name) VALUES ('20000000-0000-4000-8000-000000000003', 'plant');
    ASSERT false, 'no lookup table is added to another tenant''s process';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.process_table_rows (table_id) VALUES ('30000000-0000-4000-8000-000000000003');
    ASSERT false, 'no lookup row is added to another tenant''s table';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.process_reference_tables SET process_id = '20000000-0000-4000-8000-000000000003' WHERE id = '30000000-0000-4000-8000-000000000002';
    ASSERT false, 'a lookup table is not moved to another tenant''s process';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  -- the owner keeps full use
  INSERT INTO public.process_reference_tables (id, process_id, table_name) VALUES ('30000000-0000-4000-8000-000000000009', '20000000-0000-4000-8000-000000000002', 'new');
  INSERT INTO public.process_table_rows (id, table_id) VALUES ('40000000-0000-4000-8000-000000000009', '30000000-0000-4000-8000-000000000009');
  UPDATE public.process_table_rows SET row_data = '{"x":1}' WHERE id = '40000000-0000-4000-8000-000000000009'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'the owner updates their lookup row';
  DELETE FROM public.process_reference_tables WHERE id = '30000000-0000-4000-8000-000000000009'; GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'the owner deletes their lookup table (rows cascade)';

  -- an outsider (user 2) reads user 1's table nowhere
  PERFORM set_config('test.uid', '22222222-2222-4222-8222-222222222222', true); PERFORM set_config('test.org_ids', 'bbbbbbbb-0000-4000-8000-000000000002', true);
  SELECT count(*) INTO n FROM public.process_reference_tables WHERE id = '30000000-0000-4000-8000-000000000002'; ASSERT n = 0, 'an outsider reads no other tenant''s lookup table';
  SELECT count(*) INTO n FROM public.process_table_rows WHERE id = '40000000-0000-4000-8000-000000000002'; ASSERT n = 0, 'an outsider reads no other tenant''s lookup row';
END
$$;
RESET ROLE;
-- idempotent: a second run raises nothing
\i /migrations/1259_reference_tables_and_labour_rates_tenant_rls.sql

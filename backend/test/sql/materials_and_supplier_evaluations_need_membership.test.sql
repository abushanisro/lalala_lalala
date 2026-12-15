-- 1260: a material or supplier evaluation a person created is reachable through the owner-only rules only while they are an active
-- member of the row's organization (materials) or can still see the row's BOM item (evaluations). A removed member reads, adds,
-- changes and deletes nothing of the organization's; an active member keeps their rows; a row with no link stays with its creator;
-- nobody else reads another person's row. Running the migration twice changes nothing.
-- migrations: 1260_materials_and_supplier_evaluations_need_membership
INSERT INTO public.bom_items (id, organization_id) VALUES ('b0000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001');
INSERT INTO public.materials (id, name, user_id, organization_id) VALUES
  ('e0000000-0000-4000-8000-000000000001', 'member',   '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('e0000000-0000-4000-8000-000000000002', 'removed',  '22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('e0000000-0000-4000-8000-000000000003', 'personal', '22222222-2222-4222-8222-222222222222', NULL);
INSERT INTO public.supplier_evaluation_records (id, note, user_id, bom_item_id) VALUES
  ('f0000000-0000-4000-8000-000000000001', 'member',   '11111111-1111-4111-8111-111111111111', 'b0000000-0000-4000-8000-000000000001'),
  ('f0000000-0000-4000-8000-000000000002', 'removed',  '22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-000000000001'),
  ('f0000000-0000-4000-8000-000000000003', 'personal', '22222222-2222-4222-8222-222222222222', NULL);
\i /migrations/1260_materials_and_supplier_evaluations_need_membership.sql

SET ROLE authenticated;
DO $$
DECLARE n int;
BEGIN
  -- the second user was removed: no organization at all
  PERFORM set_config('test.uid', '22222222-2222-4222-8222-222222222222', true); PERFORM set_config('test.org_ids', '', true);
  SELECT count(*) INTO n FROM public.materials WHERE id = 'e0000000-0000-4000-8000-000000000002';
  ASSERT n = 0, 'a removed member reads no material of the organization';
  UPDATE public.materials SET name = 'x' WHERE id = 'e0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member updates no material';
  DELETE FROM public.materials WHERE id = 'e0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member deletes no material';
  BEGIN
    INSERT INTO public.materials (id, name, user_id, organization_id)
      VALUES ('e0000000-0000-4000-8000-000000000009', 'new', '22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000001');
    ASSERT false, 'a removed member adds no material to the organization';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SELECT count(*) INTO n FROM public.materials WHERE id = 'e0000000-0000-4000-8000-000000000003';
  ASSERT n = 1, 'a material with no organization stays with its creator';

  SELECT count(*) INTO n FROM public.supplier_evaluation_records WHERE id = 'f0000000-0000-4000-8000-000000000002';
  ASSERT n = 0, 'a removed member reads no evaluation of the organization''s BOM item';
  UPDATE public.supplier_evaluation_records SET note = 'x' WHERE id = 'f0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member updates no evaluation';
  DELETE FROM public.supplier_evaluation_records WHERE id = 'f0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member deletes no evaluation';
  BEGIN
    INSERT INTO public.supplier_evaluation_records (id, note, user_id, bom_item_id)
      VALUES ('f0000000-0000-4000-8000-000000000009', 'new', '22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-000000000001');
    ASSERT false, 'a removed member adds no evaluation to the organization''s BOM item';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SELECT count(*) INTO n FROM public.supplier_evaluation_records WHERE id = 'f0000000-0000-4000-8000-000000000003';
  ASSERT n = 1, 'an evaluation with no BOM item stays with its creator';

  -- a colleague who is a member never reads the first user's rows (owner-only stays owner-only)
  PERFORM set_config('test.uid', '33333333-3333-4333-8333-333333333333', true); PERFORM set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', true);
  SELECT count(*) INTO n FROM public.materials;
  ASSERT n = 0, 'a colleague reads no one else''s material';
  SELECT count(*) INTO n FROM public.supplier_evaluation_records;
  ASSERT n = 0, 'a colleague reads no one else''s evaluation';

  PERFORM set_config('test.uid', '11111111-1111-4111-8111-111111111111', true); PERFORM set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', true);
  SELECT count(*) INTO n FROM public.materials WHERE id = 'e0000000-0000-4000-8000-000000000001';
  ASSERT n = 1, 'an active member reads their own material';
  UPDATE public.materials SET name = 'y' WHERE id = 'e0000000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'an active member updates their own material';
  SELECT count(*) INTO n FROM public.supplier_evaluation_records WHERE id = 'f0000000-0000-4000-8000-000000000001';
  ASSERT n = 1, 'an active member reads their own evaluation';
  UPDATE public.supplier_evaluation_records SET note = 'y' WHERE id = 'f0000000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'an active member updates their own evaluation';
  DELETE FROM public.supplier_evaluation_records WHERE id = 'f0000000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'an active member deletes their own evaluation';
  DELETE FROM public.materials WHERE id = 'e0000000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'an active member deletes their own material';
END
$$;
RESET ROLE;
-- idempotent: a second run raises nothing
\i /migrations/1260_materials_and_supplier_evaluations_need_membership.sql

-- 1256: a project or BOM a person created is reachable through the owner-only rules only while they are an active member of its
-- organization. A removed member (membership row gone) reads, changes and deletes nothing; an active member keeps their rows;
-- a row with no organization stays with its creator. Running the migration twice changes nothing.
-- migrations: 1256_owner_policies_need_membership
INSERT INTO public.projects (id, name, user_id, organization_id) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'member', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-000000000002', 'removed', '22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-000000000003', 'personal', '22222222-2222-4222-8222-222222222222', NULL);
INSERT INTO public.boms (id, name, user_id, organization_id) VALUES
  ('b0000000-0000-4000-8000-000000000001', 'member', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-000000000002', 'removed', '22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000001');
-- the stand-ins take the caller from test.uid and the caller's organizations from test.org_ids: the first user is an active
-- member of the organization, the second was removed (no organization at all)

SET ROLE authenticated;
DO $$
DECLARE n int;
BEGIN
  PERFORM set_config('test.uid', '22222222-2222-4222-8222-222222222222', true); PERFORM set_config('test.org_ids', '', true);
  SELECT count(*) INTO n FROM public.projects WHERE id = 'a0000000-0000-4000-8000-000000000002';
  ASSERT n = 0, 'a removed member reads no project of the organization';
  SELECT count(*) INTO n FROM public.boms WHERE id = 'b0000000-0000-4000-8000-000000000002';
  ASSERT n = 0, 'a removed member reads no BOM of the organization';
  UPDATE public.projects SET name = 'x' WHERE id = 'a0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member updates no project';
  UPDATE public.boms SET name = 'x' WHERE id = 'b0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member updates no BOM';
  DELETE FROM public.projects WHERE id = 'a0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member deletes no project';
  DELETE FROM public.boms WHERE id = 'b0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'a removed member deletes no BOM';
  SELECT count(*) INTO n FROM public.projects WHERE id = 'a0000000-0000-4000-8000-000000000003';
  ASSERT n = 1, 'a row with no organization stays with its creator';

  PERFORM set_config('test.uid', '11111111-1111-4111-8111-111111111111', true); PERFORM set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', true);
  SELECT count(*) INTO n FROM public.projects WHERE id = 'a0000000-0000-4000-8000-000000000001';
  ASSERT n = 1, 'an active member reads their own project';
  UPDATE public.projects SET name = 'y' WHERE id = 'a0000000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'an active member updates their own project';
  DELETE FROM public.boms WHERE id = 'b0000000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'an active member deletes their own BOM';
END
$$;
RESET ROLE;
\i /migrations/1256_owner_policies_need_membership.sql

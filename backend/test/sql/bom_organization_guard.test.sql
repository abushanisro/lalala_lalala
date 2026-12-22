-- 1283: a BOM is written only under a project of its own organization, an item only under a BOM of its own organization, and nobody
-- stamps an item with an organization they are not in. A member's own work still saves.
-- migrations: 1283_bom_organization_guard 1283_bom_organization_guard
INSERT INTO public.projects (id, name, user_id, organization_id) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'A project', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-000000000001', 'B project', '22222222-2222-4222-8222-222222222222', 'bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.boms (id, name, project_id, user_id, organization_id) VALUES
  ('a0000000-0000-4000-8000-000000000002', 'A bom', 'a0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-000000000002', 'B bom', 'b0000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.bom_items (id, bom_id, name, organization_id) VALUES
  ('b0000000-0000-4000-8000-000000000004', 'b0000000-0000-4000-8000-000000000002', 'B part', 'bbbbbbbb-0000-4000-8000-000000000002');

CREATE FUNCTION public.refused(stmt text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE stmt;
  RETURN false;
EXCEPTION WHEN insufficient_privilege OR raise_exception THEN RETURN true;
END $$;

SET ROLE authenticated;
DO $$
DECLARE n int;
BEGIN
  PERFORM set_config('test.uid', '22222222-2222-4222-8222-222222222222', true);
  PERFORM set_config('test.org_ids', 'bbbbbbbb-0000-4000-8000-000000000002', true);

  ASSERT public.refused($q$INSERT INTO public.boms (name, project_id, user_id, organization_id) VALUES ('x', 'a0000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'bbbbbbbb-0000-4000-8000-000000000002')$q$),
    'a BOM under another organization''s project is refused';
  ASSERT public.refused($q$UPDATE public.boms SET project_id = 'a0000000-0000-4000-8000-000000000001' WHERE id = 'b0000000-0000-4000-8000-000000000002'$q$),
    'moving a BOM under another organization''s project is refused';
  ASSERT public.refused($q$INSERT INTO public.bom_items (bom_id, name, organization_id) VALUES ('a0000000-0000-4000-8000-000000000002', 'x', 'bbbbbbbb-0000-4000-8000-000000000002')$q$),
    'an item under another organization''s BOM is refused';
  ASSERT public.refused($q$INSERT INTO public.bom_items (bom_id, name, organization_id) VALUES ('b0000000-0000-4000-8000-000000000002', 'x', 'aaaaaaaa-0000-4000-8000-000000000001')$q$),
    'an item of the own BOM stamped with another organization is refused';
  ASSERT public.refused($q$UPDATE public.bom_items SET organization_id = 'aaaaaaaa-0000-4000-8000-000000000001' WHERE id = 'b0000000-0000-4000-8000-000000000004'$q$),
    'moving an item into another organization is refused';
  ASSERT public.refused($q$UPDATE public.bom_items SET bom_id = 'a0000000-0000-4000-8000-000000000002' WHERE id = 'b0000000-0000-4000-8000-000000000004'$q$),
    'moving an item under another organization''s BOM is refused';

  INSERT INTO public.boms (name, project_id, user_id, organization_id) VALUES ('B second', 'b0000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'bbbbbbbb-0000-4000-8000-000000000002');
  INSERT INTO public.bom_items (bom_id, name, organization_id) VALUES ('b0000000-0000-4000-8000-000000000002', 'B second part', 'bbbbbbbb-0000-4000-8000-000000000002');
  UPDATE public.boms SET name = 'B bom v2' WHERE id = 'b0000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'a member renames their BOM';
  UPDATE public.bom_items SET name = 'B part v2' WHERE id = 'b0000000-0000-4000-8000-000000000004';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 1, 'a member renames their item';
END
$$;
RESET ROLE;

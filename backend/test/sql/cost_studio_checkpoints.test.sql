-- 1167 + 1168: a part's checkpoints (the inputs its cost was applied with before a change made from the chat) are read and written by the
-- part's own organization only, under row-level security (no service role), and go with the part.
-- bom_items stands in for the real table's row-level security: a signed-in user sees the parts of their own organizations.
GRANT SELECT ON public.bom_items TO authenticated;
ALTER TABLE public.bom_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY test_org_bom_items ON public.bom_items FOR SELECT USING (organization_id IN (SELECT current_user_org_ids()));

INSERT INTO public.bom_items (id, organization_id) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000a2');
INSERT INTO public.cost_studio_checkpoints (id, bom_item_id, organization_id, created_by, summary, revision_before, snapshot) VALUES
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'more parts', 3, '{"annualVolume": 10000, "scenario": {"location": "USA"}}'),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'made in India', 4, '{}'),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c2', 'another organization', 0, '{}');

DO $$
BEGIN
  ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.cost_studio_checkpoints'::regclass), 'row-level security is on';
  ASSERT has_table_privilege('authenticated', 'public.cost_studio_checkpoints', 'SELECT'), 'signed-in users read';
  ASSERT has_table_privilege('authenticated', 'public.cost_studio_checkpoints', 'INSERT'), 'and keep a checkpoint, as themselves (1168)';
  ASSERT has_table_privilege('authenticated', 'public.cost_studio_checkpoints', 'DELETE'), 'and drop one';
  ASSERT has_column_privilege('authenticated', 'public.cost_studio_checkpoints', 'revision_after', 'UPDATE'), 'a change finishes its checkpoint';
  ASSERT has_column_privilege('authenticated', 'public.cost_studio_checkpoints', 'restored_at', 'UPDATE'), 'an undo marks it restored';
  ASSERT NOT has_column_privilege('authenticated', 'public.cost_studio_checkpoints', 'snapshot', 'UPDATE'), 'the kept inputs never change';
  ASSERT NOT has_column_privilege('authenticated', 'public.cost_studio_checkpoints', 'organization_id', 'UPDATE'), 'nor the organization';
  ASSERT NOT has_column_privilege('authenticated', 'public.cost_studio_checkpoints', 'bom_item_id', 'UPDATE'), 'nor the part';
  ASSERT NOT has_table_privilege('anon', 'public.cost_studio_checkpoints', 'SELECT'), 'anonymous callers read nothing';
  -- a checkpoint says why, and its revisions are counts
  BEGIN
    INSERT INTO public.cost_studio_checkpoints (bom_item_id, organization_id, created_by, summary, revision_before, snapshot)
    VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', '  ', 0, '{}');
    ASSERT false, 'a checkpoint with no summary must be refused';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.cost_studio_checkpoints (bom_item_id, organization_id, created_by, summary, revision_before, snapshot)
    VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'x', -1, '{}');
    ASSERT false, 'a negative revision must be refused';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$$;

SET ROLE authenticated;
SET test.org_ids = '00000000-0000-0000-0000-0000000000a1';
SET test.uid = '00000000-0000-0000-0000-0000000000c1';
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.cost_studio_checkpoints;
  ASSERT n = 2, 'a user sees the checkpoints of their own organization only';

  INSERT INTO public.cost_studio_checkpoints (id, bom_item_id, organization_id, created_by, summary, revision_before, snapshot)
  VALUES ('00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'mine', 0, '{}');
  BEGIN
    INSERT INTO public.cost_studio_checkpoints (bom_item_id, organization_id, created_by, summary, revision_before, snapshot)
    VALUES ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'their part', 0, '{}');
    ASSERT false, 'a user cannot keep a checkpoint of another organization''s part';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.cost_studio_checkpoints (bom_item_id, organization_id, created_by, summary, revision_before, snapshot)
    VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c1', 'their org', 0, '{}');
    ASSERT false, 'nor file one under another organization';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.cost_studio_checkpoints (bom_item_id, organization_id, created_by, summary, revision_before, snapshot)
    VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c9', 'not me', 0, '{}');
    ASSERT false, 'nor in another person''s name';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE public.cost_studio_checkpoints SET revision_after = 1 WHERE id = '00000000-0000-0000-0000-000000000004';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'a change finishes its own checkpoint';
  BEGIN
    UPDATE public.cost_studio_checkpoints SET snapshot = '{"x": 1}' WHERE id = '00000000-0000-0000-0000-000000000004';
    ASSERT false, 'the kept inputs cannot be rewritten';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.cost_studio_checkpoints SET restored_at = now() WHERE id = '00000000-0000-0000-0000-000000000003';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'another organization''s checkpoint is not marked';
  DELETE FROM public.cost_studio_checkpoints WHERE id = '00000000-0000-0000-0000-000000000003';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'nor deleted';
END
$$;

-- another member of the organization undoes and prunes checkpoints of the part that someone else made
SET test.uid = '00000000-0000-0000-0000-0000000000c3';
DO $$
DECLARE n integer;
BEGIN
  UPDATE public.cost_studio_checkpoints SET restored_at = now(), restored_by = '00000000-0000-0000-0000-0000000000c3'
   WHERE bom_item_id = '00000000-0000-0000-0000-0000000000d1' AND restored_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 3, 'an undo marks every later checkpoint of the part, whoever made it';
  DELETE FROM public.cost_studio_checkpoints WHERE id = '00000000-0000-0000-0000-000000000004';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'pruning drops an old checkpoint of the part, whoever made it';
END
$$;
RESET ROLE;

-- the checkpoints go with the part
DELETE FROM public.bom_items WHERE id = '00000000-0000-0000-0000-0000000000d1';
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.cost_studio_checkpoints;
  ASSERT n = 1, 'deleting a part deletes its checkpoints, and no other part''s';
END
$$;

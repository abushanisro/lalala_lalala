-- 1167: a part's checkpoints (the inputs its cost was applied with before a change made from the chat) are read by the part's own
-- organization only, written by the service role alone, and go with the part.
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
  ASSERT NOT has_table_privilege('authenticated', 'public.cost_studio_checkpoints', 'INSERT'), 'signed-in users do not add a checkpoint';
  ASSERT NOT has_table_privilege('authenticated', 'public.cost_studio_checkpoints', 'UPDATE'), 'nor change one';
  ASSERT NOT has_table_privilege('authenticated', 'public.cost_studio_checkpoints', 'DELETE'), 'nor delete one';
  ASSERT NOT has_table_privilege('anon', 'public.cost_studio_checkpoints', 'SELECT'), 'anonymous callers read nothing';
  ASSERT has_table_privilege('service_role', 'public.cost_studio_checkpoints', 'INSERT'), 'the service role keeps the checkpoints';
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
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.cost_studio_checkpoints;
  ASSERT n = 2, 'a user sees the checkpoints of their own organization only';
  SELECT count(*) INTO n FROM public.cost_studio_checkpoints WHERE organization_id = '00000000-0000-0000-0000-0000000000a2';
  ASSERT n = 0, 'and none of another organization';
  BEGIN
    INSERT INTO public.cost_studio_checkpoints (bom_item_id, organization_id, created_by, summary, revision_before, snapshot)
    VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'mine', 0, '{}');
    ASSERT false, 'a user cannot add a checkpoint';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.cost_studio_checkpoints SET restored_at = now() WHERE id = '00000000-0000-0000-0000-000000000001';
    ASSERT false, 'a user cannot mark a checkpoint restored';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.cost_studio_checkpoints WHERE id = '00000000-0000-0000-0000-000000000001';
    ASSERT false, 'a user cannot delete a checkpoint';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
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

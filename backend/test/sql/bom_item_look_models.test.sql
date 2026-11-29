-- 1169: a part's look models (a mesh an image-to-3D generator made from the part's picture) are read, asked for and finished by the
-- part's own organization only, under row-level security (no service role); nobody deletes a row, and a row outlives its part so the
-- looks of a day stay counted and the stored mesh of a deleted part can still be found and removed.
-- bom_items stands in for the real table's row-level security: a signed-in user sees the parts of their own organizations.
GRANT SELECT ON public.bom_items TO authenticated;
ALTER TABLE public.bom_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY test_org_bom_items ON public.bom_items FOR SELECT USING (organization_id IN (SELECT current_user_org_ids()));

INSERT INTO public.bom_items (id, organization_id) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000a2');
INSERT INTO public.bom_item_look_models (id, bom_item_id, organization_id, created_by, status, provider, model, request_id, picture_path, picture_sha256, file_path, file_bytes) VALUES
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'ready', 'fal', 'm', 'r1', 'u/p/bom-items/00000000-0000-0000-0000-0000000000d1/2d/1_a.png', repeat('a', 64), 'u/p/bom-items/00000000-0000-0000-0000-0000000000d1/look/1_look.glb', 1200),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c2', 'generating', 'fal', 'm', 'r3', 'u/p/bom-items/00000000-0000-0000-0000-0000000000d3/2d/1_c.png', repeat('c', 64), NULL, NULL);

DO $$
BEGIN
  ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.bom_item_look_models'::regclass), 'row-level security is on';
  ASSERT has_table_privilege('authenticated', 'public.bom_item_look_models', 'SELECT'), 'signed-in users read';
  ASSERT has_table_privilege('authenticated', 'public.bom_item_look_models', 'INSERT'), 'and ask for a look, as themselves';
  ASSERT NOT has_table_privilege('authenticated', 'public.bom_item_look_models', 'DELETE'), 'nobody deletes a row: the looks of a day are counted from them';
  ASSERT has_column_privilege('authenticated', 'public.bom_item_look_models', 'status', 'UPDATE'), 'a look is finished';
  ASSERT has_column_privilege('authenticated', 'public.bom_item_look_models', 'file_path', 'UPDATE'), 'with its stored mesh';
  ASSERT NOT has_column_privilege('authenticated', 'public.bom_item_look_models', 'organization_id', 'UPDATE'), 'the organization never changes';
  ASSERT NOT has_column_privilege('authenticated', 'public.bom_item_look_models', 'bom_item_id', 'UPDATE'), 'nor the part';
  ASSERT NOT has_column_privilege('authenticated', 'public.bom_item_look_models', 'created_at', 'UPDATE'), 'nor the day it counts in';
  ASSERT NOT has_column_privilege('authenticated', 'public.bom_item_look_models', 'picture_sha256', 'UPDATE'), 'nor the picture it was made from';
  ASSERT NOT has_table_privilege('anon', 'public.bom_item_look_models', 'SELECT'), 'anonymous callers read nothing';

  BEGIN
    INSERT INTO public.bom_item_look_models (bom_item_id, organization_id, created_by, status, provider, model, picture_path, picture_sha256)
    VALUES ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'ready', 'fal', 'm', 'p', repeat('b', 64));
    ASSERT false, 'a ready look with no stored mesh must be refused';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.bom_item_look_models (bom_item_id, organization_id, created_by, status, provider, model, picture_path, picture_sha256, file_path)
    VALUES ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'failed', 'fal', 'm', 'p', repeat('b', 64), 'u/p/bom-items/00000000-0000-0000-0000-0000000000d2/look/1_look.glb');
    ASSERT false, 'a look that is not ready keeps no mesh';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.bom_item_look_models (bom_item_id, organization_id, created_by, status, provider, model, picture_path, picture_sha256, file_path)
    VALUES ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'ready', 'fal', 'm', 'p', repeat('b', 64), 'u/p/bom-items/00000000-0000-0000-0000-0000000000d3/3d/1_their_model.step');
    ASSERT false, 'a mesh outside the part''s own look folder must be refused';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.bom_item_look_models (bom_item_id, organization_id, created_by, provider, model, picture_path, picture_sha256)
    VALUES ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'fal', 'm', 'p', 'not-a-hash');
    ASSERT false, 'the picture is named by its SHA-256';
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
  SELECT count(*) INTO n FROM public.bom_item_look_models;
  ASSERT n = 1, 'a user sees the looks of their own organization only';

  INSERT INTO public.bom_item_look_models (id, bom_item_id, organization_id, created_by, provider, model, picture_path, picture_sha256)
  VALUES ('00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'fal', 'm', 'u/p/bom-items/00000000-0000-0000-0000-0000000000d2/2d/1_b.png', repeat('b', 64));
  BEGIN
    INSERT INTO public.bom_item_look_models (bom_item_id, organization_id, created_by, provider, model, picture_path, picture_sha256)
    VALUES ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'fal', 'm', 'p', repeat('b', 64));
    ASSERT false, 'a second look cannot be asked for while one is being made for the part';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.bom_item_look_models (bom_item_id, organization_id, created_by, provider, model, picture_path, picture_sha256)
    VALUES ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'fal', 'm', 'p', repeat('b', 64));
    ASSERT false, 'a user cannot ask for a look of another organization''s part';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.bom_item_look_models (bom_item_id, organization_id, created_by, provider, model, picture_path, picture_sha256)
    VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c1', 'fal', 'm', 'p', repeat('b', 64));
    ASSERT false, 'nor file one under another organization';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.bom_item_look_models (bom_item_id, organization_id, created_by, provider, model, picture_path, picture_sha256)
    VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c9', 'fal', 'm', 'p', repeat('b', 64));
    ASSERT false, 'nor in another person''s name';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.bom_item_look_models (bom_item_id, organization_id, created_by, status, provider, model, picture_path, picture_sha256, file_path)
    VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'ready', 'fal', 'm', 'p', repeat('b', 64), 'u/p/bom-items/00000000-0000-0000-0000-0000000000d1/look/9_forged.glb');
    ASSERT false, 'a look starts with no mesh: a ready one cannot be inserted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE public.bom_item_look_models SET request_id = 'r4' WHERE id = '00000000-0000-0000-0000-000000000004';
  UPDATE public.bom_item_look_models SET status = 'ready', file_path = 'u/p/bom-items/00000000-0000-0000-0000-0000000000d2/look/2_look.glb', file_bytes = 900, finished_at = now()
   WHERE id = '00000000-0000-0000-0000-000000000004';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'a look is finished with its stored mesh';
  BEGIN
    UPDATE public.bom_item_look_models SET file_path = 'u/p/bom-items/00000000-0000-0000-0000-0000000000d1/look/1_look.glb' WHERE id = '00000000-0000-0000-0000-000000000004';
    ASSERT false, 'the mesh of one part cannot be filed under another';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.bom_item_look_models SET created_at = now() - interval '2 days' WHERE id = '00000000-0000-0000-0000-000000000004';
    ASSERT false, 'the day a look counts in cannot be rewritten';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.bom_item_look_models WHERE id = '00000000-0000-0000-0000-000000000004';
    ASSERT false, 'a row cannot be deleted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.bom_item_look_models SET status = 'failed', failure = 'x' WHERE id = '00000000-0000-0000-0000-000000000003';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'another organization''s look is not touched';
END
$$;

-- another member of the organization replaces a look someone else asked for
SET test.uid = '00000000-0000-0000-0000-0000000000c3';
DO $$
DECLARE n integer;
BEGIN
  UPDATE public.bom_item_look_models SET status = 'removed', file_path = NULL WHERE id = '00000000-0000-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'a replaced look is closed by whoever replaces it';
END
$$;
RESET ROLE;

-- a row outlives its part: the day's count keeps it, and its mesh can still be found and removed
DELETE FROM public.bom_items WHERE id = '00000000-0000-0000-0000-0000000000d2';
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.bom_item_look_models WHERE organization_id = '00000000-0000-0000-0000-0000000000a1';
  ASSERT n = 2, 'deleting a part keeps its looks'' rows';
  SELECT count(*) INTO n FROM public.bom_item_look_models WHERE id = '00000000-0000-0000-0000-000000000004' AND bom_item_id IS NULL AND file_path IS NOT NULL;
  ASSERT n = 1, 'with the part unset and the mesh still named';
END
$$;

SET ROLE authenticated;
SET test.uid = '00000000-0000-0000-0000-0000000000c1';
DO $$
DECLARE n integer;
BEGIN
  BEGIN
    UPDATE public.bom_item_look_models SET request_id = 'again' WHERE id = '00000000-0000-0000-0000-000000000004';
    ASSERT false, 'the look of a part that is gone can only be closed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.bom_item_look_models SET status = 'removed', file_path = NULL WHERE id = '00000000-0000-0000-0000-000000000004';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'its mesh removed, the row is closed';
END
$$;
RESET ROLE;

-- 1176: the drawings of an uploaded pack. Members of the organization read them; only the backend writes; they go with their upload.
INSERT INTO public.organizations (id) VALUES ('aaaaaaaa-0000-4000-8000-000000000001'), ('bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.boms (id) VALUES ('00000000-0000-0000-0000-0000000000b1');
INSERT INTO public.bom_items (id, bom_id) VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1');
INSERT INTO public.cad_uploads (id, organization_id, created_by, bom_id, file_name, sha256, size_bytes, storage_path) VALUES
  ('00000000-0000-0000-0000-000000000011', 'aaaaaaaa-0000-4000-8000-000000000001', '11111111-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-0000000000b1', 'pack.zip', 'h1', 1, 'p/h1'),
  ('00000000-0000-0000-0000-000000000012', 'bbbbbbbb-0000-4000-8000-000000000002', '11111111-0000-4000-8000-00000000000c', '00000000-0000-0000-0000-0000000000b1', 'other.zip', 'h2', 1, 'p/h2');

INSERT INTO public.cad_upload_drawings (upload_id, organization_id, path, sha256, size_bytes, storage_path, paired_by, paired_file, paired_definition, paired_name, bom_item_id) VALUES
  ('00000000-0000-0000-0000-000000000011', 'aaaaaaaa-0000-4000-8000-000000000001', 'Pack/cover.pdf', repeat('a', 64), 1200, 'u/p/bom-items/i/2d/1_cover.pdf', 'same_name', 'Pack/cover.step', '0:1', 'cover', '00000000-0000-0000-0000-0000000000d1');
INSERT INTO public.cad_upload_drawings (upload_id, organization_id, path, reason) VALUES
  ('00000000-0000-0000-0000-000000000011', 'aaaaaaaa-0000-4000-8000-000000000001', 'Pack/locked.pdf', 'encrypted: not read'),
  ('00000000-0000-0000-0000-000000000012', 'bbbbbbbb-0000-4000-8000-000000000002', 'Other/x.pdf', 'no part or model file of the pack shares its name');

-- A member reads the drawings of their own organization's uploads, and no other's.
SET ROLE authenticated;
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000a', false);
SELECT set_config('test.org_ids', 'aaaaaaaa-0000-4000-8000-000000000001', false);
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.cad_upload_drawings;
  ASSERT n = 2, format('a member sees the %s drawings of their organization, not 2', n);
  SELECT count(*) INTO n FROM public.cad_upload_drawings WHERE upload_id = '00000000-0000-0000-0000-000000000012';
  ASSERT n = 0, 'a member sees a drawing of another organization';

  -- and writes none: the runner does, after it has read the pack
  BEGIN
    INSERT INTO public.cad_upload_drawings (upload_id, organization_id, path, reason)
      VALUES ('00000000-0000-0000-0000-000000000011', 'aaaaaaaa-0000-4000-8000-000000000001', 'Pack/mine.pdf', 'x');
    RAISE EXCEPTION 'a member inserted a drawing';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.cad_upload_drawings SET paired_name = 'another part';
    RAISE EXCEPTION 'a member changed a drawing';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.cad_upload_drawings;
    RAISE EXCEPTION 'a member deleted a drawing';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;
RESET ROLE;

DO $$
DECLARE n integer; got public.cad_upload_drawings;
BEGIN
  -- A drawing is in a pack once.
  BEGIN
    INSERT INTO public.cad_upload_drawings (upload_id, organization_id, path, reason)
      VALUES ('00000000-0000-0000-0000-000000000011', 'aaaaaaaa-0000-4000-8000-000000000001', 'Pack/cover.pdf', 'again');
    RAISE EXCEPTION 'the same path was accepted twice for one upload';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- Bytes are kept only for a drawing that is paired; a drawing with no part says why; a rule is one of the three.
  BEGIN
    INSERT INTO public.cad_upload_drawings (upload_id, organization_id, path, storage_path, reason)
      VALUES ('00000000-0000-0000-0000-000000000011', 'aaaaaaaa-0000-4000-8000-000000000001', 'Pack/kept.pdf', 'somewhere', 'not paired');
    RAISE EXCEPTION 'bytes were kept for a drawing paired with nothing';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.cad_upload_drawings (upload_id, organization_id, path) VALUES ('00000000-0000-0000-0000-000000000011', 'aaaaaaaa-0000-4000-8000-000000000001', 'Pack/silent.pdf');
    RAISE EXCEPTION 'a drawing with no part and no reason was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.cad_upload_drawings (upload_id, organization_id, path, paired_by) VALUES ('00000000-0000-0000-0000-000000000011', 'aaaaaaaa-0000-4000-8000-000000000001', 'Pack/guess.pdf', 'a_guess');
    RAISE EXCEPTION 'a rule that does not exist was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- The part is deleted: the drawing's row stays and names no part. The upload is deleted: its drawings go with it.
  DELETE FROM public.bom_items WHERE id = '00000000-0000-0000-0000-0000000000d1';
  SELECT * INTO got FROM public.cad_upload_drawings WHERE path = 'Pack/cover.pdf';
  ASSERT got.id IS NOT NULL AND got.bom_item_id IS NULL, 'a deleted part took its drawing''s row with it, or is still named';
  DELETE FROM public.cad_uploads WHERE id = '00000000-0000-0000-0000-000000000011';
  SELECT count(*) INTO n FROM public.cad_upload_drawings;
  ASSERT n = 1, format('%s drawings left after their upload was deleted, not the 1 of the other upload', n);
END
$$;

-- 1180: a drawing's reading is kept with it. A reading names its reader; a row holds a reading or why it has none, never both.
DO $$
DECLARE n integer;
BEGIN
  UPDATE public.cad_upload_drawings SET reading = '{"isDrawing": true, "material": "POLY CARBONATE (PC 2805)", "weightG": 39}'::jsonb,
    reader = 'claude-opus-5-5:2', read_at = now(), read_by = '11111111-0000-4000-8000-00000000000c' WHERE path = 'Other/x.pdf';
  SELECT count(*) INTO n FROM public.cad_upload_drawings WHERE reading->>'material' = 'POLY CARBONATE (PC 2805)' AND reader = 'claude-opus-5-5:2';
  ASSERT n = 1, 'the reading was not kept on its drawing';
  BEGIN
    UPDATE public.cad_upload_drawings SET reading = '{"isDrawing": true}'::jsonb, reader = NULL WHERE path = 'Other/x.pdf';
    RAISE EXCEPTION 'a reading with no reader was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.cad_upload_drawings SET reading = '["not", "an", "object"]'::jsonb WHERE path = 'Other/x.pdf';
    RAISE EXCEPTION 'a reading that is not an object was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.cad_upload_drawings SET read_error = 'The AI budget of this month is used up.' WHERE path = 'Other/x.pdf';
    RAISE EXCEPTION 'a row was given a reading and the reason it has none';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE public.cad_upload_drawings SET reading = NULL, reader = NULL, read_at = NULL, read_error = 'The AI budget of this month is used up.' WHERE path = 'Other/x.pdf';
END
$$;

-- A member reads the reading with the row, and still writes nothing.
SET ROLE authenticated;
SELECT set_config('test.uid', '11111111-0000-4000-8000-00000000000c', false);
SELECT set_config('test.org_ids', 'bbbbbbbb-0000-4000-8000-000000000002', false);
DO $$
DECLARE why text;
BEGIN
  SELECT read_error INTO why FROM public.cad_upload_drawings WHERE path = 'Other/x.pdf';
  ASSERT why = 'The AI budget of this month is used up.', 'a member does not see why their drawing has no reading';
  BEGIN
    UPDATE public.cad_upload_drawings SET read_error = NULL;
    RAISE EXCEPTION 'a member changed a reading';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;
RESET ROLE;

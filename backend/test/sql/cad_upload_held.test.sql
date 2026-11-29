-- 1170: a held upload has no BOM until it is approved, and is analysed but never materialized before approval.
INSERT INTO public.boms (id) VALUES ('00000000-0000-0000-0000-0000000000b2');
INSERT INTO public.cad_uploads (id, organization_id, created_by, bom_id, held, file_name, sha256, size_bytes, storage_path, status) VALUES
  ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', NULL, true, 'liner.zip', 'h1', 1, 'p/h1', 'queued');

DO $$
DECLARE got public.cad_uploads; n integer;
BEGIN
  -- analysed like any other: the analysis runner claims it with no BOM
  SELECT * INTO got FROM claim_next_cad_upload();
  ASSERT got.id = '00000000-0000-0000-0000-000000000011' AND got.bom_id IS NULL, 'a held upload is analysed before it has a BOM';
  UPDATE cad_uploads SET status = 'analysed' WHERE id = got.id;

  -- waiting for approval: the materializer leaves it alone
  SELECT count(*) INTO n FROM claim_next_analysed_upload();
  ASSERT n = 0, 'a held upload is not materialized before it is approved';

  -- approved with its BOM: claimed once
  UPDATE cad_uploads SET bom_id = '00000000-0000-0000-0000-0000000000b2', approved_at = now() WHERE id = got.id;
  SELECT * INTO got FROM claim_next_analysed_upload();
  ASSERT got.id = '00000000-0000-0000-0000-000000000011' AND got.status = 'materializing', 'an approved held upload is materialized';
END
$$;

-- Only a held upload that is not approved may lack a BOM.
DO $$
BEGIN
  BEGIN
    INSERT INTO public.cad_uploads (organization_id, created_by, bom_id, held, file_name, sha256, size_bytes, storage_path)
      VALUES ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', NULL, false, 'x.zip', 'h2', 1, 'p/h2');
    RAISE EXCEPTION 'an upload that is not held was accepted without a BOM';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.cad_uploads (organization_id, created_by, bom_id, held, approved_at, file_name, sha256, size_bytes, storage_path)
      VALUES ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', NULL, true, now(), 'y.zip', 'h3', 1, 'p/h3');
    RAISE EXCEPTION 'an approved upload was accepted without a BOM';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$$;

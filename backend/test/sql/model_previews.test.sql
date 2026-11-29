-- 1171: every stored 3D model is prepared for viewing by itself. The work is derived from the parts (no upload path queues it), a
-- file shared by several parts is prepared once, a part is pointed at its mesh and given its picture when the preview is ready, a
-- runner takes what a person is looking at first and then the organization served least recently, and a failure is retried or closed.
-- The stub bom_items has only the columns older tests need; these are the two more this migration reads and writes.
ALTER TABLE public.bom_items ADD COLUMN IF NOT EXISTS thumbnail_url text, ADD COLUMN IF NOT EXISTS file_step_path text;
\i /migrations/1171_model_previews.sql
-- applying it twice changes nothing
\i /migrations/1171_model_previews.sql

INSERT INTO public.bom_items (id, organization_id, file_3d_path, file_step_path, thumbnail_url) VALUES
  -- two parts of one assembly share a stored STEP file
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', 'u/p/bom-items/d1/3d/1_bracket.step', NULL, NULL),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1', 'u/p/bom-items/d1/3d/1_bracket.step', 'u/p/old/3d/0_previous_model.step', NULL),
  -- another organization's part, an upper-case extension
  ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000a2', 'u/p/bom-items/d3/3d/2_shaft.STP', NULL, NULL),
  -- a mesh uploaded as it is, with no picture yet
  ('00000000-0000-0000-0000-0000000000d4', '00000000-0000-0000-0000-0000000000a1', 'u/p/bom-items/d4/3d/3_cover.stl', NULL, NULL),
  -- a mesh that has its picture: nothing to do
  ('00000000-0000-0000-0000-0000000000d5', '00000000-0000-0000-0000-0000000000a1', 'u/p/bom-items/d5/3d/4_plate.stl', NULL, 'data:image/png;base64,AAAA'),
  -- no model, and a file that is not previewed
  ('00000000-0000-0000-0000-0000000000d6', '00000000-0000-0000-0000-0000000000a1', NULL, NULL, NULL),
  ('00000000-0000-0000-0000-0000000000d7', '00000000-0000-0000-0000-0000000000a1', 'u/p/bom-items/d7/3d/5_legacy.sldprt', NULL, NULL);

DO $$
DECLARE
  n integer;
  job public.model_previews;
  finished boolean;
BEGIN
  ASSERT model_preview_kind('a/b/1_x.step') = 'cad' AND model_preview_kind('a/b/1_x.STP') = 'cad' AND model_preview_kind('a/1_x.igs') = 'cad', 'STEP and IGES need a mesh';
  ASSERT model_preview_kind('a/b/1_x.stl') = 'mesh' AND model_preview_kind('a/b/1_x.obj') = 'mesh', 'a mesh is drawn as it is';
  ASSERT model_preview_kind('a/b/1_x.sldprt') IS NULL AND model_preview_kind('a/b/no_extension') IS NULL AND model_preview_kind(NULL) IS NULL, 'anything else is not previewed';

  -- the work is derived from the parts
  n := sync_model_previews();
  ASSERT n = 3, format('three stored files are queued (the shared STEP once), got %s', n);
  ASSERT (SELECT count(*) FROM model_previews WHERE status = 'queued') = 3, 'all waiting';
  ASSERT (SELECT kind FROM model_previews WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl') = 'mesh', 'the uploaded mesh waits for its picture';
  ASSERT (SELECT organization_id FROM model_previews WHERE source_path = 'u/p/bom-items/d3/3d/2_shaft.STP') = '00000000-0000-0000-0000-0000000000a2', 'a preview belongs to its part''s organization';
  ASSERT NOT EXISTS (SELECT 1 FROM model_previews WHERE source_path LIKE '%plate.stl' OR source_path LIKE '%sldprt'), 'a mesh with its picture and an unknown file are left alone';
  ASSERT sync_model_previews() = 0, 'asking again queues nothing new';

  -- a runner takes one row; nobody else can take it while it runs
  SELECT * INTO job FROM claim_next_model_preview(900, 3);
  ASSERT job.status = 'running' AND job.attempts = 1 AND job.started_at IS NOT NULL, 'a claimed row is running, its attempt counted';
  ASSERT (SELECT count(*) FROM model_previews WHERE status = 'running') = 1, 'one row per claim';

  -- the next claim goes to the organization that has not been served yet
  IF job.organization_id = '00000000-0000-0000-0000-0000000000a1' THEN
    ASSERT (SELECT organization_id FROM claim_next_model_preview(900, 3)) = '00000000-0000-0000-0000-0000000000a2', 'the other organization is served next, though it queued later';
  ELSE
    ASSERT (SELECT organization_id FROM claim_next_model_preview(900, 3)) = '00000000-0000-0000-0000-0000000000a1', 'the other organization is served next';
  END IF;

  -- finishing the shared STEP points both parts at the mesh, keeps the STEP as what the analysis reads, and gives them the picture
  UPDATE model_previews SET status = 'running', started_at = now() WHERE source_path = 'u/p/bom-items/d1/3d/1_bracket.step';
  finished := finish_model_preview('u/p/bom-items/d1/3d/1_bracket.step', 'u/p/bom-items/d1/3d/1_bracket.stl', 'u/p/bom-items/d1/3d/1_bracket.poster.webp', 'data:image/png;base64,QUJD', 120);
  ASSERT finished, 'the runner''s own row is finished';
  ASSERT (SELECT count(*) FROM bom_items WHERE file_3d_path = 'u/p/bom-items/d1/3d/1_bracket.stl' AND file_step_path = 'u/p/bom-items/d1/3d/1_bracket.step' AND thumbnail_url = 'data:image/png;base64,QUJD') = 2,
    'both parts show the mesh, read the STEP (not an earlier model''s), and have the picture';
  ASSERT (SELECT status = 'ready' AND finished_at IS NOT NULL AND triangles = 120 FROM model_previews WHERE source_path = 'u/p/bom-items/d1/3d/1_bracket.step'), 'the row records what was made';
  ASSERT NOT finish_model_preview('u/p/bom-items/d1/3d/1_bracket.step', 'x.stl'), 'a row that is not running is not finished again';

  -- a part pointed back at the STEP later (a stale save, an Undo, a new part sharing the file) is pointed at the mesh again
  UPDATE bom_items SET file_3d_path = 'u/p/bom-items/d1/3d/1_bracket.step', thumbnail_url = NULL WHERE id = '00000000-0000-0000-0000-0000000000d1';
  ASSERT sync_model_previews() = 0, 'nothing new is queued for a file that is prepared';
  ASSERT (SELECT file_3d_path = 'u/p/bom-items/d1/3d/1_bracket.stl' AND thumbnail_url = 'data:image/png;base64,QUJD' FROM bom_items WHERE id = '00000000-0000-0000-0000-0000000000d1'), 'and the part shows the mesh and its picture again';
  -- a picture cleared on a part whose mesh is prepared comes back
  UPDATE bom_items SET thumbnail_url = NULL WHERE id = '00000000-0000-0000-0000-0000000000d2';
  PERFORM sync_model_previews();
  ASSERT (SELECT thumbnail_url FROM bom_items WHERE id = '00000000-0000-0000-0000-0000000000d2') = 'data:image/png;base64,QUJD', 'a cleared picture is put back';
  ASSERT (SELECT count(*) FROM model_previews) = 3, 'the mesh a preview made is never queued as a file of its own';

  -- a failed attempt waits and is tried again; a final failure is closed with its reason
  UPDATE model_previews SET status = 'running', started_at = now(), attempts = 1 WHERE source_path = 'u/p/bom-items/d3/3d/2_shaft.STP';
  PERFORM fail_model_preview('u/p/bom-items/d3/3d/2_shaft.STP', 'service_unavailable', 'The CAD engine did not answer.', 60);
  ASSERT (SELECT status = 'queued' AND run_after > now() + interval '50 seconds' AND error_code = 'service_unavailable' FROM model_previews WHERE source_path = 'u/p/bom-items/d3/3d/2_shaft.STP'), 'a retry waits its delay';
  UPDATE model_previews SET status = 'failed', finished_at = now() WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl';
  ASSERT (SELECT count(*) FROM claim_next_model_preview(900, 3)) = 0, 'a row that is waiting out its delay is not claimed, nor one given up on';

  -- a person opens the part: its preview jumps the delay and the backlog
  SELECT * INTO job FROM request_model_preview('u/p/bom-items/d3/3d/2_shaft.STP', '00000000-0000-0000-0000-0000000000a2');
  ASSERT job.requested_at IS NOT NULL AND job.run_after <= now() + interval '5 seconds', 'an opened part is prepared next';
  -- the mesh path finds the same row, and a prepared one is returned as it is
  SELECT * INTO job FROM request_model_preview('u/p/bom-items/d1/3d/1_bracket.stl', '00000000-0000-0000-0000-0000000000a1');
  ASSERT job.source_path = 'u/p/bom-items/d1/3d/1_bracket.step' AND job.status = 'ready', 'a part showing the mesh finds the preview it came from';
  -- a mesh that never had a poster gets one when somebody opens it
  SELECT * INTO job FROM request_model_preview('u/p/bom-items/d5/3d/4_plate.stl', '00000000-0000-0000-0000-0000000000a1');
  ASSERT job.status = 'queued' AND job.kind = 'mesh' AND job.requested_at IS NOT NULL, 'an older mesh is queued on first view';
  ASSERT (SELECT count(*) FROM request_model_preview('u/p/bom-items/d7/3d/5_legacy.sldprt', '00000000-0000-0000-0000-0000000000a1')) = 0, 'a file that is not previewed has no row';

  -- a final failure stays closed until the person asks; one that was the service's fault reopens by itself
  PERFORM fail_model_preview('u/p/bom-items/d3/3d/2_shaft.STP', 'x', 'y', NULL); -- not running: no change
  ASSERT (SELECT status FROM model_previews WHERE source_path = 'u/p/bom-items/d3/3d/2_shaft.STP') = 'queued', 'only the runner''s own row is failed';
  UPDATE model_previews SET status = 'failed', error_code = 'engine_rejected', error_detail = 'The file is not a readable STEP file.', finished_at = now() - interval '1 day'
   WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl';
  SELECT * INTO job FROM request_model_preview('u/p/bom-items/d4/3d/3_cover.stl', '00000000-0000-0000-0000-0000000000a1');
  ASSERT job.status = 'failed', 'a file that cannot be prepared is not tried again just because it is opened';
  PERFORM sync_model_previews();
  ASSERT (SELECT status FROM model_previews WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl') = 'failed', 'nor by the sweep';
  SELECT * INTO job FROM request_model_preview('u/p/bom-items/d4/3d/3_cover.stl', '00000000-0000-0000-0000-0000000000a1', true);
  ASSERT job.status = 'queued' AND job.attempts = 0 AND job.error_code IS NULL, 'it is tried again when the person asks';
  UPDATE model_previews SET status = 'failed', error_code = 'service_unavailable', finished_at = now() - interval '6 minutes' WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl';
  SELECT * INTO job FROM request_model_preview('u/p/bom-items/d4/3d/3_cover.stl', '00000000-0000-0000-0000-0000000000a1');
  ASSERT job.status = 'queued', 'a failure that was the service''s is tried again when the part is opened';
  UPDATE model_previews SET status = 'failed', error_code = 'service_unavailable', finished_at = now() - interval '7 hours' WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl';
  PERFORM sync_model_previews();
  ASSERT (SELECT status FROM model_previews WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl') = 'queued', 'and by itself after six hours';

  -- a runner that died: its row is taken again, and closed once it has died too often
  UPDATE model_previews SET status = 'running', attempts = 1, started_at = now() - interval '1 hour' WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl';
  UPDATE model_previews SET status = 'ready', mesh_path = source_path WHERE source_path <> 'u/p/bom-items/d4/3d/3_cover.stl' AND status <> 'ready';
  SELECT * INTO job FROM claim_next_model_preview(900, 3);
  ASSERT job.source_path = 'u/p/bom-items/d4/3d/3_cover.stl' AND job.attempts = 2, 'a stale row is taken again';
  UPDATE model_previews SET attempts = 3, started_at = now() - interval '1 hour' WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl';
  ASSERT (SELECT count(*) FROM claim_next_model_preview(900, 3)) = 0, 'not a fourth time';
  ASSERT (SELECT status = 'failed' AND error_code = 'worker_crashed' FROM model_previews WHERE source_path = 'u/p/bom-items/d4/3d/3_cover.stl'), 'it is closed as crashed';

  BEGIN
    INSERT INTO model_previews (source_path, kind, status) VALUES ('u/p/x.step', 'cad', 'ready');
    ASSERT false, 'a ready preview without a mesh must be refused';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.model_previews'::regclass), 'row-level security is on';
  ASSERT has_table_privilege('authenticated', 'public.model_previews', 'SELECT'), 'signed-in users read';
  ASSERT NOT has_table_privilege('authenticated', 'public.model_previews', 'INSERT') AND NOT has_table_privilege('authenticated', 'public.model_previews', 'UPDATE')
     AND NOT has_table_privilege('authenticated', 'public.model_previews', 'DELETE'), 'and never write: the backend does';
  ASSERT NOT has_table_privilege('anon', 'public.model_previews', 'SELECT'), 'anonymous callers read nothing';
  ASSERT NOT has_function_privilege('authenticated', 'public.claim_next_model_preview(integer, integer)', 'EXECUTE')
     AND NOT has_function_privilege('authenticated', 'public.finish_model_preview(text, text, text, text, integer)', 'EXECUTE')
     AND NOT has_function_privilege('authenticated', 'public.request_model_preview(text, uuid, boolean)', 'EXECUTE')
     AND NOT has_function_privilege('authenticated', 'public.sync_model_previews()', 'EXECUTE'), 'the queue''s functions are the backend''s';
  ASSERT has_function_privilege('service_role', 'public.claim_next_model_preview(integer, integer)', 'EXECUTE'), 'which may call them';
END
$$;

SET ROLE authenticated;
SET test.org_ids = '00000000-0000-0000-0000-0000000000a2';
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM public.model_previews) = 1, 'a user sees the previews of their own organization only';
  BEGIN
    PERFORM public.sync_model_previews();
    ASSERT false, 'a signed-in user cannot run the sweep';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;
RESET ROLE;

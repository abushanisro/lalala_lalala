-- ===================================================================================
-- Migration 1256: a removed organization member no longer reaches the projects and BOMs they created
-- ===================================================================================
-- The baseline (001) gave projects and boms four owner-only rules each ("Users can view / update / delete their own ...",
-- USING auth.uid() = user_id). Migration 555 added the organization rules beside them and 985 gave the INSERT and UPDATE
-- WITH CHECK an organization condition, but the SELECT and DELETE rules, and the USING side of UPDATE, still say only "you
-- created this row". Permissive policies are OR-ed, so remove_organization_member (942) deleted the membership row and the
-- former member still read, changed and deleted the projects and BOMs they had created, with everything under them.
--
-- Each of those six rules now also requires an active membership of the row's organization. A row with no organization
-- (a legacy personal project) stays with its creator, as 985 already allows. The projects themselves stay with the
-- organization: they carry its organization_id, so the owner, the admins and the other members keep their access through the
-- organization rules; nothing needs to be transferred.
--
-- Idempotent: ALTER POLICY sets the same text again, and a policy that does not exist on this database is skipped.
-- ===================================================================================

DO $m1256$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('projects', 'Users can view their own projects'),
      ('projects', 'Users can delete their own projects'),
      ('boms',     'Users can view their own boms'),
      ('boms',     'Users can delete their own boms')
    ) AS v(tbl, pol)
  LOOP
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tbl AND policyname = r.pol) THEN
      EXECUTE format(
        'ALTER POLICY %I ON public.%I USING (auth.uid() = user_id AND (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids())))',
        r.pol, r.tbl);
    END IF;
  END LOOP;

  -- UPDATE: 985 set the WITH CHECK; the USING side (which rows can be updated at all) gets the same condition
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'projects' AND policyname = 'Users can update their own projects') THEN
    ALTER POLICY "Users can update their own projects" ON public.projects
      USING (auth.uid() = user_id AND (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids())));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'boms' AND policyname = 'Users can update their own boms') THEN
    ALTER POLICY "Users can update their own boms" ON public.boms
      USING (auth.uid() = user_id AND (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids())));
  END IF;
END
$m1256$;

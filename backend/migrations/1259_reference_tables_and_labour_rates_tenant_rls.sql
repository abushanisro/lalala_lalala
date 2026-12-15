-- ===================================================================================
-- Migration 1259: row-level security for process_reference_tables, process_table_rows and lhr_records
-- ===================================================================================
-- Proof (from the migrations and the backend code):
--   * process_reference_tables / process_table_rows are created by 022 with no owner or organization column and no policy. 021
--     asked for RLS on them, but it runs before 022 and 022 drops and recreates both tables, and the 021 rule reads a user_id
--     column the tables never had. 022 ends with GRANT ALL TO authenticated. Result: every signed-in user reads, changes and
--     deletes every tenant's lookup tables. The backend reaches them only with the caller's own token (processes.service.ts).
--   * lhr_records (labour rates) has no CREATE TABLE, ENABLE ROW LEVEL SECURITY or CREATE POLICY in any migration. The service
--     reads and writes it with the caller's token and never filters by owner or organization (lhr.service.ts), so the database
--     is the only boundary, and the repo defines none (backend/docs/rls-bypass-inventory.md lists it as OPEN). Shared benchmark
--     rows are seeded with user_id NULL (376).
--
-- Model (least breaking; the shape of mhr_records, 544/632):
--   Lookup tables belong to the process they describe. A process is the caller's own (processes.user_id) or shared
--   (user_id NULL), see 045. Reading a lookup table or its rows follows that: any signed-in user reads the shared processes'
--   tables (the "global fallback" in getReferenceTables) and their own; writing needs the parent process to be the caller's own.
--   The shared templates are no longer editable by a tenant through the API; the service role (seeds, migrations) is unaffected.
--
--   lhr_records gets an organization_id, like mhr_records (542). A row is readable when it is shared (no user, no organization),
--   when it belongs to one of the caller's organizations, or when it is the caller's own with no organization. Writes need the
--   caller's organization or their own organization-less row; a shared row is not writable through the API. The column is
--   backfilled from the creator's membership only when they belong to exactly one organization, and a trigger fills it on insert
--   the same way, so the app needs no change. A creator of several organizations (or none) keeps the row private to them.
--
-- Idempotent: policies are rebuilt from pg_policies, the column, trigger and backfill are guarded. Does nothing for a table that
-- does not exist on this database.
-- ===================================================================================

BEGIN;

-- ── lhr_records ───────────────────────────────────────────────────────────────────
DO $m1259$
DECLARE
  pol record;
  mine constant text := 'organization_id IN (SELECT public.current_user_org_ids())';
  own  constant text := '(organization_id IS NULL AND user_id = auth.uid())';
BEGIN
  IF to_regclass('public.lhr_records') IS NULL THEN RETURN; END IF;

  ALTER TABLE public.lhr_records ADD COLUMN IF NOT EXISTS organization_id uuid;
  IF to_regclass('public.organizations') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'public.lhr_records'::regclass AND conname = 'lhr_records_organization_id_fkey'
  ) THEN
    ALTER TABLE public.lhr_records
      ADD CONSTRAINT lhr_records_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);
  END IF;
  CREATE INDEX IF NOT EXISTS idx_lhr_records_organization_id ON public.lhr_records(organization_id) WHERE organization_id IS NOT NULL;

  -- creators with exactly one active organization: their rows become that organization's
  IF to_regclass('public.organization_members') IS NOT NULL THEN
    UPDATE public.lhr_records l
       SET organization_id = o.organization_id
      FROM (
        SELECT user_id, min(organization_id::text)::uuid AS organization_id
          FROM public.organization_members
         WHERE status = 'active'
         GROUP BY user_id
        HAVING count(DISTINCT organization_id) = 1
      ) o
     WHERE l.organization_id IS NULL AND l.user_id IS NOT NULL AND l.user_id = o.user_id;
  END IF;

  -- every existing policy goes (they are OR-ed, and the live ones are not in the repo), then the four below
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'lhr_records' LOOP
    EXECUTE format('DROP POLICY %I ON public.lhr_records', pol.policyname);
  END LOOP;
  ALTER TABLE public.lhr_records ENABLE ROW LEVEL SECURITY;

  EXECUTE format('CREATE POLICY "lhr_select_shared_org_own" ON public.lhr_records FOR SELECT
    USING ((user_id IS NULL AND organization_id IS NULL) OR %s OR %s)', mine, own);
  EXECUTE format('CREATE POLICY "lhr_insert_org_or_own" ON public.lhr_records FOR INSERT
    WITH CHECK (user_id = auth.uid() AND (organization_id IS NULL OR %s))', mine);
  EXECUTE format('CREATE POLICY "lhr_update_org_or_own" ON public.lhr_records FOR UPDATE
    USING (%s OR %s) WITH CHECK (%s OR %s)', mine, own, mine, own);
  EXECUTE format('CREATE POLICY "lhr_delete_org_or_own" ON public.lhr_records FOR DELETE
    USING (%s OR %s)', mine, own);
END
$m1259$;

-- a row added by a member of exactly one organization belongs to it, so the app needs no change
CREATE OR REPLACE FUNCTION public.lhr_records_default_organization() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
DECLARE only_org uuid;
BEGIN
  IF NEW.organization_id IS NULL AND NEW.user_id IS NOT NULL THEN
    SELECT min(o::text)::uuid INTO only_org FROM public.current_user_org_ids() AS o HAVING count(DISTINCT o) = 1;
    NEW.organization_id := only_org;
  END IF;
  RETURN NEW;
END
$f$;

DO $m1259t$
BEGIN
  IF to_regclass('public.lhr_records') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS lhr_records_default_organization ON public.lhr_records;
    CREATE TRIGGER lhr_records_default_organization BEFORE INSERT ON public.lhr_records
      FOR EACH ROW EXECUTE FUNCTION public.lhr_records_default_organization();
  END IF;
END
$m1259t$;

-- ── process_reference_tables and process_table_rows ───────────────────────────────
DO $m1259r$
DECLARE
  pol record;
  t text;
  -- the parent process is the caller's own; reading the process goes through its own policy (045): own or shared
  own_process constant text := 'EXISTS (SELECT 1 FROM public.processes p WHERE p.id = process_reference_tables.process_id AND p.user_id = auth.uid())';
  own_table   constant text := 'EXISTS (SELECT 1 FROM public.process_reference_tables t JOIN public.processes p ON p.id = t.process_id
                                 WHERE t.id = process_table_rows.table_id AND p.user_id = auth.uid())';
BEGIN
  IF to_regclass('public.process_reference_tables') IS NULL OR to_regclass('public.process_table_rows') IS NULL
     OR to_regclass('public.processes') IS NULL THEN RETURN; END IF;

  FOREACH t IN ARRAY ARRAY['process_reference_tables', 'process_table_rows'] LOOP
    FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', pol.policyname, t);
    END LOOP;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;

  CREATE POLICY "ref_tables_select_visible_process" ON public.process_reference_tables FOR SELECT
    USING (EXISTS (SELECT 1 FROM public.processes p WHERE p.id = process_reference_tables.process_id));
  EXECUTE format('CREATE POLICY "ref_tables_insert_own_process" ON public.process_reference_tables FOR INSERT WITH CHECK (%s)', own_process);
  EXECUTE format('CREATE POLICY "ref_tables_update_own_process" ON public.process_reference_tables FOR UPDATE USING (%s) WITH CHECK (%s)', own_process, own_process);
  EXECUTE format('CREATE POLICY "ref_tables_delete_own_process" ON public.process_reference_tables FOR DELETE USING (%s)', own_process);

  CREATE POLICY "ref_rows_select_visible_table" ON public.process_table_rows FOR SELECT
    USING (EXISTS (SELECT 1 FROM public.process_reference_tables t WHERE t.id = process_table_rows.table_id));
  EXECUTE format('CREATE POLICY "ref_rows_insert_own_table" ON public.process_table_rows FOR INSERT WITH CHECK (%s)', own_table);
  EXECUTE format('CREATE POLICY "ref_rows_update_own_table" ON public.process_table_rows FOR UPDATE USING (%s) WITH CHECK (%s)', own_table, own_table);
  EXECUTE format('CREATE POLICY "ref_rows_delete_own_table" ON public.process_table_rows FOR DELETE USING (%s)', own_table);
END
$m1259r$;

NOTIFY pgrst, 'reload schema';

COMMIT;

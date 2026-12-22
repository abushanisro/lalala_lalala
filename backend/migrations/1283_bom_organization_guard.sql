-- ============================================================================
-- Migration 1283: the organization guard on projects, BOMs and BOM items is held by a migration
-- ============================================================================
-- The baseline Stage and production are built from guards these tables twice: strict org_insert / org_update policies (the parent
-- project or BOM is of the same organization) and five triggers that refuse a mismatched parent or a changed organization_id.
-- No migration defined any of it, so a database could lose it unnoticed: the local development database had only the weaker
-- policies of 544 and none of the triggers. There a user could hang a BOM under another organization's project, put an item under
-- its BOM, or stamp an item of their own BOM with its id, which that organization then saw.
--
-- Now:
--   * the three functions, five triggers and four org_ policies are set here exactly as the baseline has them.
--   * "Users can insert / update bom_items for their boms" (001, 005) also check the item's organization. They checked only who
--     created the BOM, and permissive policies are OR-ed, so the triggers were the only thing stopping a foreign organization_id.
-- No row is changed. Idempotent; a policy that does not exist on this database is skipped.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.check_bom_item_bom_org_alignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  parent_org UUID;
BEGIN
  IF NEW.bom_id IS NOT NULL THEN
    SELECT organization_id INTO parent_org
    FROM public.boms
    WHERE id = NEW.bom_id;

    IF parent_org IS NULL THEN
      RAISE EXCEPTION 'Referenced BOM (%) does not exist', NEW.bom_id;
    END IF;

    IF parent_org IS DISTINCT FROM NEW.organization_id THEN
      RAISE EXCEPTION 'Cross-tenant violation: BOM item organization (%) does not match BOM organization (%)',
        NEW.organization_id, parent_org;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.check_bom_project_org_alignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  parent_org UUID;
BEGIN
  IF NEW.project_id IS NOT NULL THEN
    SELECT organization_id INTO parent_org
    FROM public.projects
    WHERE id = NEW.project_id;

    IF parent_org IS NULL THEN
      RAISE EXCEPTION 'Referenced project (%) does not exist', NEW.project_id;
    END IF;

    IF parent_org IS DISTINCT FROM NEW.organization_id THEN
      RAISE EXCEPTION 'Cross-tenant violation: BOM organization (%) does not match project organization (%)',
        NEW.organization_id, parent_org;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.prevent_organization_reassignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.organization_id IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'Tenant boundary violation: organization_id is immutable and cannot be changed';
  END IF;
  RETURN NEW;
END;
$function$
;

DROP TRIGGER IF EXISTS trg_check_bom_org_alignment ON public.boms;
CREATE TRIGGER trg_check_bom_org_alignment BEFORE INSERT OR UPDATE OF project_id, organization_id ON public.boms
  FOR EACH ROW EXECUTE FUNCTION public.check_bom_project_org_alignment();
DROP TRIGGER IF EXISTS trg_check_bom_item_org_alignment ON public.bom_items;
CREATE TRIGGER trg_check_bom_item_org_alignment BEFORE INSERT OR UPDATE OF bom_id, organization_id ON public.bom_items
  FOR EACH ROW EXECUTE FUNCTION public.check_bom_item_bom_org_alignment();
DROP TRIGGER IF EXISTS trg_prevent_project_org_reassign ON public.projects;
CREATE TRIGGER trg_prevent_project_org_reassign BEFORE UPDATE OF organization_id ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.prevent_organization_reassignment();
DROP TRIGGER IF EXISTS trg_prevent_bom_org_reassign ON public.boms;
CREATE TRIGGER trg_prevent_bom_org_reassign BEFORE UPDATE OF organization_id ON public.boms
  FOR EACH ROW EXECUTE FUNCTION public.prevent_organization_reassignment();
DROP TRIGGER IF EXISTS trg_prevent_bom_item_org_reassign ON public.bom_items;
CREATE TRIGGER trg_prevent_bom_item_org_reassign BEFORE UPDATE OF organization_id ON public.bom_items
  FOR EACH ROW EXECUTE FUNCTION public.prevent_organization_reassignment();

DO $m1283$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'boms' AND policyname = 'org_insert_boms') THEN
    ALTER POLICY org_insert_boms ON public.boms
      WITH CHECK (public.is_user_authorized()
        AND organization_id IN (SELECT public.current_user_org_ids())
        AND (project_id IS NULL OR EXISTS (
          SELECT 1 FROM public.projects p WHERE p.id = boms.project_id AND p.organization_id = boms.organization_id)));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'boms' AND policyname = 'org_update_boms') THEN
    ALTER POLICY org_update_boms ON public.boms
      WITH CHECK (public.is_user_authorized()
        AND organization_id IN (SELECT public.current_user_org_ids())
        AND (project_id IS NULL OR EXISTS (
          SELECT 1 FROM public.projects p WHERE p.id = boms.project_id AND p.organization_id = boms.organization_id)));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bom_items' AND policyname = 'org_insert_bom_items') THEN
    ALTER POLICY org_insert_bom_items ON public.bom_items
      WITH CHECK (public.is_user_authorized()
        AND organization_id IN (SELECT public.current_user_org_ids())
        AND EXISTS (
          SELECT 1 FROM public.boms b WHERE b.id = bom_items.bom_id AND b.organization_id = bom_items.organization_id));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bom_items' AND policyname = 'org_update_bom_items') THEN
    ALTER POLICY org_update_bom_items ON public.bom_items
      WITH CHECK (public.is_user_authorized()
        AND organization_id IN (SELECT public.current_user_org_ids())
        AND EXISTS (
          SELECT 1 FROM public.boms b WHERE b.id = bom_items.bom_id AND b.organization_id = bom_items.organization_id));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bom_items' AND policyname = 'Users can insert bom_items for their boms') THEN
    ALTER POLICY "Users can insert bom_items for their boms" ON public.bom_items
      WITH CHECK ((organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids()))
        AND EXISTS (SELECT 1 FROM public.boms b WHERE b.id = bom_items.bom_id AND b.user_id = auth.uid()));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bom_items' AND policyname = 'Users can update bom_items for their boms') THEN
    ALTER POLICY "Users can update bom_items for their boms" ON public.bom_items
      WITH CHECK ((organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids()))
        AND EXISTS (SELECT 1 FROM public.boms b WHERE b.id = bom_items.bom_id AND b.user_id = auth.uid()));
  END IF;
END
$m1283$;

-- ===================================================================================
-- Migration 1258: a removed organization member no longer reaches the process cost lines and RFQ trackings they created
-- ===================================================================================
-- 1256 closed this for projects and boms. The same hole remained on every other tenant table that carries organization_id and
-- still has an owner-only rule next to its organization rules. Permissive policies are OR-ed, so after remove_organization_member
-- (942) deleted the membership row, the former member still read, changed and deleted what they had created:
--   process_cost_records  the four rules of migration 034 ("Users can view / insert / update / delete own process cost records",
--                         auth.uid() = user_id); 549 replaced only the older "Authorized users ..." rules of 021 and left these.
--   rfq_tracking          the DELETE rule of migration 059 ("Users can delete their own RFQ tracking", user_id = auth.uid()).
--
-- Each rule now also requires an active membership of the row's organization. A row with no organization stays with its creator
-- (as 985 and 1256 allow). The rows stay with the organization: they carry its organization_id, so the owner, the admins and the
-- other members keep their access through the organization rules.
--
-- Tables checked and left alone (no owner-only rule beside an organization rule, or the rule reads through a parent that is
-- already membership-gated): bom_items, bom_item_costs, raw_material_cost_records, packaging_logistics_cost_records,
-- procured_parts_cost_records, tooling_cost_records, process_plan_generations, rfq_records, vendors and the vendor child tables,
-- supplier evaluation groups and their child tables (organization rules only); rfq_tracking_parts and rfq_tracking_vendors
-- (their DELETE rule reads rfq_tracking, whose SELECT rules are organization-only); rfq_email_logs (reads rfq_records, same);
-- process_routes and production_lots (read boms, gated by 1256). materials, supplier_evaluation_records and others have no
-- organization rule at all, so changing them is a design decision, not this fix.
--
-- Idempotent: ALTER POLICY sets the same text again, and a policy that does not exist on this database is skipped.
-- ===================================================================================

BEGIN;

DO $m1258$
DECLARE
  cond constant text := '(organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids()))';
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('process_cost_records', 'Users can view own process cost records',   'USING'),
      ('process_cost_records', 'Users can delete own process cost records', 'USING'),
      ('process_cost_records', 'Users can insert own process cost records', 'WITH CHECK'),
      ('rfq_tracking',         'Users can delete their own RFQ tracking',   'USING')
    ) AS v(tbl, pol, clause)
  LOOP
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tbl AND policyname = r.pol) THEN
      EXECUTE format('ALTER POLICY %I ON public.%I %s (auth.uid() = user_id AND %s)', r.pol, r.tbl, r.clause, cond);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'process_cost_records' AND policyname = 'Users can update own process cost records') THEN
    EXECUTE format('ALTER POLICY "Users can update own process cost records" ON public.process_cost_records USING (auth.uid() = user_id AND %s) WITH CHECK (auth.uid() = user_id AND %s)', cond, cond);
  END IF;
END
$m1258$;

COMMIT;

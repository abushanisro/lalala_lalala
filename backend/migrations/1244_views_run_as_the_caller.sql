-- ============================================================================
-- Migration 1244: every view a signed-in user can read runs as that user, so row-level security applies through it
-- ============================================================================
-- A Postgres view runs as its owner unless it is created with security_invoker. These views are owned by postgres, which bypasses
-- row-level security, and `authenticated` may select from them, so reading one returned every organization's rows. QA (2026-12-09,
-- QA-003) read another organization's part CAD analysis (GET /bom-items/:id/cad-analysis, bom_items_with_cad_analysis) and its
-- RFQ tracking with vendor names (GET /rfq-trackings/:id, rfq_tracking_summary) as the owner of an unrelated organization. As that
-- owner, with no data of its own, five of these views returned another organization's rows; after this migration they return none,
-- and the organization that owns the rows still reads every one of them.
--
-- Migration 620 fixed vendor_summary the same way; these fifteen were missed. With security_invoker the base tables' own policies
-- decide what each caller sees, exactly as a direct read of those tables would. Three of them (material_lookup_view,
-- metal_materials_summary, plastic_materials_summary) then show a person only their own materials, as the materials table does;
-- nothing in the application reads them.
--
-- The check at the end refuses the migration while any public view `authenticated` can read still runs as its owner, so a view
-- that exists only on one environment is found here rather than left open. A view replaced later must keep the option:
-- CREATE OR REPLACE VIEW ... WITH (security_invoker = true) (src/test/migrations/views-run-as-the-caller.spec.ts checks new ones).
--
-- Idempotent. Verify:
--   SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
--   WHERE n.nspname = 'public' AND c.relkind = 'v' AND has_table_privilege('authenticated', c.oid, 'SELECT')
--     AND NOT coalesce('security_invoker=true' = ANY (c.reloptions), false);      -- no rows (on, 1 and yes are accepted too)
-- ============================================================================

ALTER VIEW IF EXISTS public.bom_items_with_cad_analysis SET (security_invoker = true);
ALTER VIEW IF EXISTS public.child_part_cost_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.manufactured_parts_costs SET (security_invoker = true);
ALTER VIEW IF EXISTS public.manufacturing_insights_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.material_lookup_view SET (security_invoker = true);
ALTER VIEW IF EXISTS public.metal_materials_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.plastic_materials_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.process_planning_with_bom_details SET (security_invoker = true);
ALTER VIEW IF EXISTS public.purchased_parts_costs SET (security_invoker = true);
ALTER VIEW IF EXISTS public.rfq_email_stats SET (security_invoker = true);
ALTER VIEW IF EXISTS public.rfq_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.rfq_tracking_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.sm_material_usage_reference SET (security_invoker = true);
ALTER VIEW IF EXISTS public.supplier_evaluation_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.vendor_quote_comparison SET (security_invoker = true);

DO $$
DECLARE
  open_views text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RETURN;
  END IF;
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO open_views
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind = 'v'
    AND has_table_privilege('authenticated', c.oid, 'SELECT')
    AND NOT EXISTS (SELECT 1 FROM unnest(c.reloptions) o WHERE lower(o) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1', 'security_invoker=yes'));
  IF open_views IS NOT NULL THEN
    RAISE EXCEPTION 'views readable by authenticated still bypass row-level security: %', open_views
      USING HINT = 'ALTER VIEW public.<name> SET (security_invoker = true), or REVOKE SELECT from authenticated if the view must see every row';
  END IF;
END $$;

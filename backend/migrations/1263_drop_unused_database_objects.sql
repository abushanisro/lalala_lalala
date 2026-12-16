-- ============================================================================
-- Migration 1263: drop database objects that no code, view, function, trigger or policy uses
-- ============================================================================
-- Found by a read-only audit and re-checked one by one (git grep -w over backend/src, app, lib, components, cad-engine, workers,
-- scripts, infra and tests, then every later migration, policy, trigger, view and function body). Every object below was created
-- by a migration in this folder and is read by nothing.
--
--   * Types, views and functions hold no data. None is dropped with CASCADE: if something unseen still uses one, the statement
--     fails and the whole migration rolls back, which is the wanted outcome.
--   * A TABLE is dropped only when it exists, is empty, and no other table points a foreign key at it. Otherwise a NOTICE names it
--     and the table is left as it is, so this migration cannot destroy data on any installation. The tables are checked in an order
--     that lets a child go before its parent.
--   * Left alone on purpose: the *_backup_* tables (the only rollback copies), tables that exist only in the baseline, columns.
--
-- Idempotent: every DROP is guarded, so a second run finds nothing and changes nothing.
-- Undo: re-run the CREATE statements of the migrations named in the comments (none held data worth keeping, or the table is kept).
-- ============================================================================

BEGIN;

-- Views (no data). Base tables stay.
DROP VIEW IF EXISTS
  public.material_lookup_view,           -- 080
  public.metal_materials_summary,        -- 081
  public.plastic_materials_summary,      -- 081
  public.child_part_cost_summary,        -- 036
  public.manufactured_parts_costs,       -- 036
  public.purchased_parts_costs,          -- 036
  public.manufacturing_insights_summary, -- 076
  public.rfq_summary,                    -- 043
  public.rfq_email_stats,                -- 056
  public.vendor_quote_comparison;        -- 068

-- The trigger 004 created on bom_items for update_bom_total_items. Migrations 061 and 062 drop it, but databases created from the
-- baseline (QA, production, the local stack) still carry it, so its function could not be dropped there and this migration failed
-- and rolled back. It kept boms.total_items, which nothing reads: the BOM list and detail count their items live (boms.service.ts).
DROP TRIGGER IF EXISTS trigger_update_bom_total_items ON public.bom_items;

-- Functions, every overload, no CASCADE.
DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND p.proname IN (
        'refresh_delivery_quality_metrics',        -- 201
        'update_bom_total_items',                  -- 004
        'migrate_usd_to_inr',                      -- 061
        'validate_bom_data_integrity',             -- 062
        'calculate_bom_item_total_cost',           -- 035, 037
        'get_bom_child_parts_total_cost',          -- 036
        'get_bom_manufactured_parts_summary',      -- 036
        'get_bom_purchased_parts_summary',         -- 036
        'get_material_current_cost',               -- 012
        'get_material_readiness_percentage',       -- 067
        'calculate_vendor_competitiveness_scores', -- 068
        'validate_vendor_rating',                  -- 055
        'trigger_update_vendor_rating_scores',     -- 064
        'update_vendor_rating_timestamp',          -- 064
        'get_vendors_by_process_fallback',         -- 051
        'update_bom_items_sort_order',             -- 006
        'upsert_lookup_coverage_gap',              -- 431
        'initialize_cost_competency_analysis',     -- 306
        'get_vendor_assessment_metrics',           -- 306
        'initialize_vendor_assessment_criteria'    -- 306
      )
  LOOP
    EXECUTE format('DROP FUNCTION %s', fn);
  END LOOP;
END $$;

-- Enum types of the removed delivery module (200). Its tables and functions went in 934.
DROP TYPE IF EXISTS public.delivery_status, public.delivery_priority, public.invoice_status;

-- Tables: dropped only when empty and not referenced by a foreign key of another table.
DO $$
DECLARE
  t text;
  has_rows boolean;
  referenced_by text;
BEGIN
  -- Rows hidden by row-level security must not read as "empty": with this off, a role that cannot bypass it errors instead.
  SET LOCAL row_security = off;
  FOREACH t IN ARRAY ARRAY[
    'machine_tool_matrix',            -- 324 (child of tool_library)
    'tool_library',                   -- 324
    'vendor_assessment_criteria',     -- 306
    'capability_vendor_scores',       -- 306
    'calculator_executions',          -- 100
    'process_taxonomy_lookup_tables', -- 609
    'machining_rule_results',         -- 324 (manufacturing-rules module)
    'machining_parameters',           -- 324
    'machining_material_groups',      -- 324
    'laser_cutting_parameters',       -- 324
    'injection_molding_materials'     -- 324
  ] LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', t) INTO has_rows;
    IF has_rows THEN
      RAISE NOTICE 'migration 1263: public.% holds rows, left as it is', t;
      CONTINUE;
    END IF;
    SELECT string_agg(DISTINCT c.conrelid::regclass::text, ', ') INTO referenced_by
    FROM pg_constraint c
    WHERE c.contype = 'f' AND c.confrelid = to_regclass(format('public.%I', t)) AND c.conrelid <> c.confrelid;
    IF referenced_by IS NOT NULL THEN
      RAISE NOTICE 'migration 1263: public.% is referenced by %, left as it is', t, referenced_by;
      CONTINUE;
    END IF;
    EXECUTE format('DROP TABLE public.%I', t);
  END LOOP;
END $$;

COMMIT;

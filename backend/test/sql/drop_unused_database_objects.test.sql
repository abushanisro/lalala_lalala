-- 1263: unused objects are dropped, a table is dropped only when empty and unreferenced, and a second run changes nothing.
-- migrations: 1263_drop_unused_database_objects
DO $$
BEGIN
  ASSERT to_regtype('public.delivery_status') IS NULL AND to_regtype('public.delivery_priority') IS NULL
     AND to_regtype('public.invoice_status') IS NULL, 'the delivery enum types are dropped';
  ASSERT to_regclass('public.rfq_summary') IS NULL AND to_regclass('public.material_lookup_view') IS NULL, 'the views are dropped';
  ASSERT to_regclass('public.rfq_records_stub') IS NOT NULL, 'the base table of a dropped view stays';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                     WHERE n.nspname = 'public' AND p.proname IN ('update_bom_items_sort_order', 'upsert_lookup_coverage_gap', 'get_bom_child_parts_total_cost')),
    'every overload of a listed function is dropped';
  ASSERT to_regprocedure('public.update_bom_items_sort_order_keep()') IS NOT NULL, 'a function that is not listed stays';
  ASSERT to_regprocedure('public.update_bom_total_items()') IS NULL
     AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trigger_update_bom_total_items'),
    'the leftover bom_items trigger of the baseline goes first, so its function can be dropped';
  ASSERT to_regclass('public.bom_items') IS NOT NULL, 'the table the trigger was on stays';
  ASSERT to_regclass('public.calculator_executions') IS NULL AND to_regclass('public.capability_vendor_scores') IS NULL
     AND to_regclass('public.machining_parameters') IS NULL AND to_regclass('public.laser_cutting_parameters') IS NULL, 'empty tables are dropped';
  ASSERT to_regclass('public.machine_tool_matrix') IS NULL, 'an empty child table is dropped';
  ASSERT to_regclass('public.tool_library') IS NOT NULL AND (SELECT count(*) FROM public.tool_library) = 1, 'a table with rows is kept, with its rows';
  ASSERT to_regclass('public.vendor_assessment_criteria') IS NOT NULL AND (SELECT count(*) FROM public.vendor_assessment_criteria) = 1, 'a non-empty table is kept';
  ASSERT to_regclass('public.process_taxonomy_lookup_tables') IS NOT NULL, 'an empty table that another table references is kept';
  ASSERT (SELECT count(*) FROM public.unrelated_table) = 1, 'other tables are untouched';
END $$;

-- a second run is a no-op: the same state, no error
\i /migrations/1263_drop_unused_database_objects.sql

DO $$
BEGIN
  ASSERT to_regclass('public.calculator_executions') IS NULL AND to_regclass('public.rfq_summary') IS NULL, 'still gone after the second run';
  ASSERT (SELECT count(*) FROM public.tool_library) = 1 AND (SELECT count(*) FROM public.vendor_assessment_criteria) = 1, 'the kept tables are unchanged';
END $$;

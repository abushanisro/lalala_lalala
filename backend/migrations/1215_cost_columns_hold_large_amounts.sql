-- ============================================================================
-- Migration 1215: the saved costs hold the amounts large parts come to in rupees
-- ============================================================================
-- A part's process costs and its tooling are saved in the factory's currency. NUMERIC(12,6) holds no more than 999,999.999999: a large
-- machined part costed in India (a 1060 x 910 mm aluminium structure, about 18,700 USD a part, so about 16 lakh rupees) could not be
-- applied ("Failed to apply the route: numeric field overflow"), and neither could a mould or die over 10 lakh rupees. The money
-- columns of both tables go to NUMERIC(18,6): up to 999,999,999,999 with the same six decimals. NUMERIC(14,6) batch and line columns
-- go to NUMERIC(20,6). Widening keeps every value as it is.
--
-- No view depends on these columns; replace_active_process_cost_records writes them from JSON, so it takes the wider type as it is.
-- Idempotent: a column already as wide is altered to the same type.
-- ============================================================================

-- Only the columns a database has are widened: a database built by the stand-in schema (test/local-data) lacks some of them.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT t.tbl, t.col, t.typ
    FROM (VALUES
      ('process_cost_records', 'direct_rate', 'numeric(18,6)'),
      ('process_cost_records', 'indirect_rate', 'numeric(18,6)'),
      ('process_cost_records', 'fringe_rate', 'numeric(18,6)'),
      ('process_cost_records', 'labor_rate', 'numeric(18,6)'),
      ('process_cost_records', 'machine_rate', 'numeric(18,6)'),
      ('process_cost_records', 'scrap_adjustment', 'numeric(18,6)'),
      ('process_cost_records', 'setup_cost_per_part', 'numeric(18,6)'),
      ('process_cost_records', 'total_cost_before_scrap', 'numeric(18,6)'),
      ('process_cost_records', 'total_cost_per_part', 'numeric(18,6)'),
      ('process_cost_records', 'total_cycle_cost_per_part', 'numeric(18,6)'),
      ('process_cost_records', 'line_hourly_rate', 'numeric(20,6)'),
      ('process_cost_records', 'line_labour_rate', 'numeric(20,6)'),
      ('process_cost_records', 'total_batch_cost', 'numeric(20,6)'),
      ('tooling_cost_records', 'unit_cost', 'numeric(18,6)'),
      ('tooling_cost_records', 'total_cost', 'numeric(18,6)'),
      ('tooling_cost_records', 'total_tooling_investment', 'numeric(18,6)')
    ) AS t(tbl, col, typ)
    JOIN information_schema.columns ic
      ON ic.table_schema = 'public' AND ic.table_name = t.tbl AND ic.column_name = t.col AND ic.data_type = 'numeric'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I TYPE %s', c.tbl, c.col, c.typ);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

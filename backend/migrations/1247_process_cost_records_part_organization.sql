-- ============================================================================
-- Migration 1247: a part's applied operations belong to the part's organization
-- ============================================================================
-- process_cost_records has been organization-scoped since migrations 547 to 549: a member of the organization reads, replaces and
-- deletes its rows. replace_active_process_cost_records, which writes every applied route, never set organization_id, so each row it
-- wrote was reachable only through the older owner policy (user_id = auth.uid()): by the one person who applied the route.
--
-- What that broke: a colleague in the same organization did not see the part's applied operations, and when they applied the part
-- again (or the analysis run did it for them after a new analysis) the function's DELETE, under their row-level security, removed
-- nothing, and its INSERT then met the first person's rows at the same op numbers:
--   duplicate key value violates unique constraint "uq_process_cost_records_active_op"
-- Found on a part whose operations another member had applied.
--
-- The fix is in the one writer: the function gives each row the organization of the part it is written for, read from bom_items
-- inside the function, so a caller cannot state another. The rows written before are given their part's organization once.
-- replace_active_process_cost_records is the migration 1097 body with organization_id added and nothing else altered.
-- ============================================================================

UPDATE process_cost_records p
   SET organization_id = b.organization_id
  FROM bom_items b
 WHERE p.bom_item_id = b.id
   AND p.organization_id IS NULL
   AND b.organization_id IS NOT NULL;

CREATE OR REPLACE FUNCTION replace_active_process_cost_records(
  p_bom_item_id uuid,
  p_rows        jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_inserted integer;
BEGIN
  IF p_bom_item_id IS NULL THEN
    RAISE EXCEPTION 'replace_active_process_cost_records: bom item id is required';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'replace_active_process_cost_records: rows must be a json array, got %',
      COALESCE(jsonb_typeof(p_rows), 'null');
  END IF;

  IF jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'replace_active_process_cost_records: refusing to replace with an empty generation';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_bom_item_id::text, 0));

  DELETE FROM process_cost_records
   WHERE bom_item_id = p_bom_item_id
     AND is_active = true;

  INSERT INTO process_cost_records (
    bom_item_id, organization_id, user_id, op_nbr, operation, process_group, process_route,
    location, machine_class, machine_name, mhr_id, benchmark_mhr_id,
    machine_rate, labor_rate, lhr_id, direct_rate,
    setup_manning, setup_time, batch_size, heads, cycle_time,
    parts_per_cycle, scrap, currency, is_active, notes,
    setup_cost_per_part, total_cycle_cost_per_part, total_cost_per_part,
    cost_currency_basis, cost_currency_local, cost_fx_rate_from_local,
    line_hourly_rate, line_labour_rate, engine_version, setup_time_source,
    charge_basis, machine_cost_per_part, labor_cost_per_part, calculation_breakdown, other_cost_per_part, cycle_phases,
    calculator_id, calculator_version, calculator_run
  )
  SELECT
    p_bom_item_id, (SELECT b.organization_id FROM bom_items b WHERE b.id = p_bom_item_id), r.user_id, r.op_nbr, r.operation, r.process_group, r.process_route,
    r.location, r.machine_class, r.machine_name, r.mhr_id, r.benchmark_mhr_id,
    r.machine_rate, r.labor_rate, r.lhr_id, r.direct_rate,
    r.setup_manning, r.setup_time, r.batch_size, r.heads, r.cycle_time,
    r.parts_per_cycle, r.scrap, r.currency, true, r.notes,
    r.setup_cost_per_part, r.total_cycle_cost_per_part, r.total_cost_per_part,
    COALESCE(r.cost_currency_basis, 'legacy_unverified'),
    r.cost_currency_local, r.cost_fx_rate_from_local,
    r.line_hourly_rate, r.line_labour_rate, r.engine_version, r.setup_time_source,
    COALESCE(r.charge_basis, 'time'), r.machine_cost_per_part, r.labor_cost_per_part, r.calculation_breakdown, r.other_cost_per_part, r.cycle_phases,
    r.calculator_id, r.calculator_version, r.calculator_run
  FROM jsonb_to_recordset(p_rows) AS r(
    user_id                  uuid,
    op_nbr                   integer,
    operation                varchar,
    process_group            varchar,
    process_route            varchar,
    location                 text,
    machine_class            varchar,
    machine_name             varchar,
    mhr_id                   uuid,
    benchmark_mhr_id         text,
    machine_rate             numeric,
    labor_rate               numeric,
    lhr_id                   uuid,
    direct_rate              numeric,
    setup_manning            numeric,
    setup_time               numeric,
    batch_size               numeric,
    heads                    numeric,
    cycle_time               numeric,
    parts_per_cycle          numeric,
    scrap                    numeric,
    currency                 varchar,
    notes                    text,
    setup_cost_per_part      numeric,
    total_cycle_cost_per_part numeric,
    total_cost_per_part      numeric,
    cost_currency_basis      text,
    cost_currency_local      varchar,
    cost_fx_rate_from_local  numeric,
    line_hourly_rate         numeric,
    line_labour_rate         numeric,
    engine_version           text,
    setup_time_source        text,
    charge_basis             text,
    -- Added by migration 970.
    machine_cost_per_part    numeric,
    labor_cost_per_part      numeric,
    -- Added by migration 972.
    calculation_breakdown    jsonb,
    -- Added by migration 1005.
    other_cost_per_part      numeric,
    -- Added by migration 1009.
    cycle_phases             jsonb,
    -- Added by migration 1097 (calculator_id and calculator_version exist since migration 428; this function never wrote them).
    calculator_id            uuid,
    calculator_version       integer,
    calculator_run           jsonb
  );

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted <> jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'replace_active_process_cost_records: expected % rows, inserted %',
      jsonb_array_length(p_rows), v_inserted;
  END IF;

  RETURN v_inserted;
END;
$$;

COMMENT ON FUNCTION replace_active_process_cost_records(uuid, jsonb) IS
  'Atomically replaces the active process_cost_records generation for a BOM item, including the engine per-line costs (706), the explicit currency contract columns (707), the costed-operation provenance columns (718), the charge basis (890/891) the machine / labour split (970), the calculation snapshot (972), the cost beyond time (1005), the cycle phases (1009) and the calculator that computed the cycle with its run (1097). Delete and insert share one transaction, so a failure leaves the previous generation untouched and no partial generation can ever be active.';

GRANT EXECUTE ON FUNCTION replace_active_process_cost_records(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION replace_active_process_cost_records(uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';

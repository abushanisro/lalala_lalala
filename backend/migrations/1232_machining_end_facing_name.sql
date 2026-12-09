-- ════════════════════════════════════════════════════════════════════════════════
-- Migration 1232: the machining operation "End Machining" is named "End Facing"
--
-- The reference catalog (memory/Machining/operations_full__operations.csv) calls the
-- squaring of each end of a turned part "End Machining" ("3 Axis Lathe:End Machining//End").
-- The app names it "End Facing" everywhere (user decision 2026-12-09): it is what the
-- operation does, and its calculator is already "Machining - End Facing". Not plain
-- "Facing": the catalog has a different "Facing" operation (a flat face, //PlanarFace,
-- calculator "Machining - Facing") on the same lathes and mills.
--
-- Renamed here, in every row that names it:
--   1. process_calculator_mappings.operation, the operation the calculator is wired to
--      and the engine looks the calculator up by (migration 1233 re-issues the calculator
--      under the new name and checks its mappings);
--   2. process_taxonomy_operations, the operation category and the catalog string;
--   3. machining_reference_data, the staged catalog rows ("<Process>:End Facing//End")
--      and the operation names inside the staged lookup tables that list them
--      (tblOpLookupTable, tblMultiPassOperations: "<Process>End Machining//End");
--   4. process_cost_records, the operation of lines already saved (including the
--      "End Machining: Not priced ..." label of an unpriced line) and the names in their
--      calculation trace ("End Machining cycle time"). Costs do not change.
-- The raw catalog file is not edited: cad-engine/scripts/build_reference_features.py
-- renames it when it builds the feature vocabulary (OPERATION_NAMES).
--
-- Running it again changes nothing.
-- ════════════════════════════════════════════════════════════════════════════════

BEGIN;

-- 1. The calculator's wiring. A route that somehow already has an "End Facing" row keeps it
--    and loses the old one, so the unique (process_group, process_route, operation) holds.
DELETE FROM public.process_calculator_mappings old
 WHERE old.operation = 'End Machining'
   AND EXISTS (SELECT 1 FROM public.process_calculator_mappings n
                WHERE n.process_group = old.process_group AND n.process_route = old.process_route AND n.operation = 'End Facing');
UPDATE public.process_calculator_mappings
   SET operation = 'End Facing', updated_at = now()
 WHERE operation = 'End Machining';

-- 2. The process taxonomy.
UPDATE public.process_taxonomy_operations
   SET operation_category = 'End Facing'
 WHERE operation_category = 'End Machining';
UPDATE public.process_taxonomy_operations
   SET raw_compound_string = replace(raw_compound_string, 'End Machining//', 'End Facing//')
 WHERE raw_compound_string LIKE '%End Machining//%';

-- 3. The staged reference catalog and the lookup tables that list its operations.
UPDATE public.machining_reference_data
   SET key = replace(key, 'End Machining//', 'End Facing//'),
       raw = replace(raw::text, 'End Machining//', 'End Facing//')::jsonb
 WHERE category = 'operation' AND key LIKE '%End Machining//%';
UPDATE public.machining_reference_data
   SET raw = replace(raw::text, 'End Machining//', 'End Facing//')::jsonb
 WHERE category = 'lookup_table' AND raw::text LIKE '%End Machining//%';

-- 4. Lines already saved.
UPDATE public.process_cost_records
   SET operation = replace(operation, 'End Machining', 'End Facing')
 WHERE operation LIKE 'End Machining%';
UPDATE public.process_cost_records
   SET calculator_run = replace(calculator_run::text, 'End Machining', 'End Facing')::jsonb
 WHERE calculator_run IS NOT NULL AND calculator_run::text LIKE '%End Machining%';

-- Post-check: no row names the old operation.
DO $post$
DECLARE left_over TEXT;
BEGIN
  SELECT string_agg(t, ', ') INTO left_over FROM (
    SELECT 'process_calculator_mappings' AS t WHERE EXISTS (SELECT 1 FROM public.process_calculator_mappings WHERE operation = 'End Machining')
    UNION ALL SELECT 'process_taxonomy_operations' WHERE EXISTS (SELECT 1 FROM public.process_taxonomy_operations
                                                                  WHERE operation_category = 'End Machining' OR raw_compound_string LIKE '%End Machining//%')
    UNION ALL SELECT 'machining_reference_data' WHERE EXISTS (SELECT 1 FROM public.machining_reference_data
                                                               WHERE key LIKE '%End Machining//%' OR raw::text LIKE '%End Machining//%')
    UNION ALL SELECT 'process_cost_records' WHERE EXISTS (SELECT 1 FROM public.process_cost_records
                                                           WHERE operation LIKE 'End Machining%' OR calculator_run::text LIKE '%End Machining%')
  ) s;
  IF left_over IS NOT NULL THEN
    RAISE EXCEPTION 'migration 1232: "End Machining" is still named in %', left_over;
  END IF;
END
$post$;

COMMIT;

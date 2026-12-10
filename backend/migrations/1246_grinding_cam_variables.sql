-- ============================================================================
-- Migration 1246: the grinding stock and the grinder's motion, for the grinding CAM time
-- ============================================================================
-- The project owner's decisions of 2026-12-09 ("CAM for every machine", "Mid values, editable"): surface, internal and cylindrical
-- grinding are timed the way the grinder's own cycle runs (backend grinding-time.ts), from the stock the grinding takes and the motion
-- past the part. The reference workbook has one value for all three (finishGrindingDepth, 0.1 mm: the stock a finish pass removes) and
-- no motion. Five machining variables, read with the capability variables (capability-rules.ts GRINDING_CAM_VARIABLE_KEYS); a part can
-- set its own stock on the grinding calculator's Grinding Allowance:
--
--   surfaceGrindingStock      0.2   stock a side surface grinding takes (mm): mid of 0.1-0.3 commonly left after milling
--   internalGrindingStock     0.2   stock a side internal grinding takes (mm)
--   cylindricalGrindingStock  0.15  stock a side cylindrical grinding takes (mm): 0.3 mm on diameter (Hashimoto 2020 grinds 0.33 mm
--                                   on diameter in its worked example)
--   grindingOvertravel        10    how far the table runs past each end of a face (mm; published guidance 5-10 mm, a machine value)
--   grindingSparkOutPasses    2     passes at zero infeed after the last finish pass (published 1-3; MachMotion's cycles take a count)
--
-- Research digest ~/emithran-backups/research/cam-edm-grinding-2026-12-09.md (Machinery's Handbook 31st ed. Table 3, Uddeholm 2022,
-- Hashimoto 2020). Written at the workbook's source version (2026-03), which the capability read is pinned to; notes say each is the
-- project's value, not the workbook's.
--
-- Idempotent: ON CONFLICT re-sets the values.
-- Verify: SELECT key, value, notes FROM machining_reference_data WHERE category = 'variable' AND source_version = '2026-03'
--           AND key IN ('surfaceGrindingStock', 'internalGrindingStock', 'cylindricalGrindingStock', 'grindingOvertravel', 'grindingSparkOutPasses');
-- ============================================================================

INSERT INTO machining_reference_data (category, source_region, source_version, key, value, unit_type, notes, raw)
SELECT 'variable', 'USA', '2026-03', v.key, v.value, v.unit_type, v.notes,
       jsonb_build_object('variableName', v.key, 'stringValue', v.value, 'unitTypeName', v.unit_type, 'notes', v.notes)
FROM (VALUES
  ($str$surfaceGrindingStock$str$,     $str$0.2$str$,  $str$Length$str$, $str$eMithran value 2026-12-09 (not in the workbook): stock a side surface grinding takes, mm$str$),
  ($str$internalGrindingStock$str$,    $str$0.2$str$,  $str$Length$str$, $str$eMithran value 2026-12-09 (not in the workbook): stock a side internal grinding takes, mm$str$),
  ($str$cylindricalGrindingStock$str$, $str$0.15$str$, $str$Length$str$, $str$eMithran value 2026-12-09 (not in the workbook): stock a side cylindrical grinding takes, mm (0.3 on diameter)$str$),
  ($str$grindingOvertravel$str$,       $str$10$str$,   $str$Length$str$, $str$eMithran value 2026-12-09 (not in the workbook): table run past each end of a ground face, mm$str$),
  ($str$grindingSparkOutPasses$str$,   $str$2$str$,    $str$$str$,       $str$eMithran value 2026-12-09 (not in the workbook): passes at zero infeed after the last finish pass$str$)
) AS v(key, value, unit_type, notes)
ON CONFLICT (category, source_region, source_version, key) DO UPDATE
  SET value = EXCLUDED.value, unit_type = EXCLUDED.unit_type, notes = EXCLUDED.notes, raw = EXCLUDED.raw;

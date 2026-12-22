-- ============================================================================
-- Migration 1280: the stock left round a machined part, by the project owner's rule
-- ============================================================================
-- The stock a machined part is cut from was sized on memory/Stock Maching's allowance (source version 2026-Stock-Machining, migration
-- 816): percentStockAllowance 5 % of the part's largest cross-section, within minStockAllowance 0.79375 and maxStockAllowance 3.175 mm,
-- the same on every side and each end. A 50.9 x 33.5 x 32.5 mm part then needs 36.85 mm a side and is cut from a 40 mm square bar, which
-- leaves too little to machine its sawn faces clean.
--
-- The project owner set the rule on 2026-12-21 (Blank Stock: market sizes, Block, allowance rule):
--
--   stockLengthWidthAllowance  5    on each end of the part's length and each side of its width: 10 mm on each of those sizes
--   stockThicknessAllowance    2.5  on each face of the part's thinnest side, and each side of a round bar's or tube's diameter: 5 mm
--
-- A hex bar keeps the data's own rule on its flats (hexPercentStockAllowance and hexMinStockWidthAllowance 0: the flats as supplied).
-- Every size is then the next preferred size at or above it (tblPreferredSizes): the Stock Size and Bar Stock calculators, version 2,
-- are migration 1281. Staged under the reference's source_region USA, which every location reads where it has no row of its own
-- (sand-reference.service.ts rowsForRegion), so India takes the same rule.
--
-- Idempotent: the rows are upserted on (category, source_region, source_version, key).
-- ============================================================================

INSERT INTO machining_reference_data (category, source_region, source_version, key, value, unit_type, notes, raw) VALUES
  ('variable', 'USA', $str$2026-Stock-Machining$str$, $str$stockLengthWidthAllowance$str$, $str$5$str$, $str$Length$str$, $str$Stock left on each end of the part's length and on each side of its width (the project owner's rule of 2026-12-21)$str$,
    $jsonb${"Variable Name":"stockLengthWidthAllowance","String Value":5,"Unit Type Name":"Length","Notes":"Stock left on each end of the part's length and on each side of its width (the project owner's rule of 2026-12-21)"}$jsonb$),
  ('variable', 'USA', $str$2026-Stock-Machining$str$, $str$stockThicknessAllowance$str$, $str$2.5$str$, $str$Length$str$, $str$Stock left on each face of the part's thinnest side and on each side of a round bar's diameter (the project owner's rule of 2026-12-21)$str$,
    $jsonb${"Variable Name":"stockThicknessAllowance","String Value":2.5,"Unit Type Name":"Length","Notes":"Stock left on each face of the part's thinnest side and on each side of a round bar's diameter (the project owner's rule of 2026-12-21)"}$jsonb$)
ON CONFLICT (category, source_region, source_version, key) DO UPDATE
  SET value = EXCLUDED.value, unit_type = EXCLUDED.unit_type, notes = EXCLUDED.notes, raw = EXCLUDED.raw;

DO $allowance_check$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM machining_reference_data
   WHERE category = 'variable' AND source_region = 'USA' AND source_version = '2026-Stock-Machining'
     AND key IN ('stockLengthWidthAllowance', 'stockThicknessAllowance');
  IF n <> 2 THEN RAISE EXCEPTION 'stock allowance rule: % of 2 rows staged', n; END IF;
END $allowance_check$;

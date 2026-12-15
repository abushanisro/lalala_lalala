-- ===================================================================================
-- Migration 1257: a cut code for two materials that had none, from their own alloy (2026-12-15)
--
-- A part in "Generic Aluminum, ANSI 6101" had no Band Saw line: "bandSawCutting lists no cut-code family for the material
-- (cut code none)". The general catalog (Ferrous & Non-Ferrous) holds five materials with no cut_code, each added by hand
-- after the catalog was loaded. Two of them have a code that follows from the catalog itself:
--
--   Generic Aluminum, ANSI 6101   every other wrought 6xxx alloy of the group (6012, 6060, 6061, 6082) has one and the same
--                                 code. 6101 takes it, and only if they do all share one.
--   SS304                         the same alloy as "Generic Stainless Steel, AISI 304" of the group: it takes that row's code.
--
-- The other three are left as they are, because the catalog does not settle theirs: cold worked AISI 1012 (its neighbours
-- 1008, 1010, 1018 and 1020 carry three different codes), electrogalvanized SECC and "Stainless Steel Hardened" (no row of
-- the same alloy). Nothing is written where the catalog is absent, where the row already has a code, or where the rows a
-- code would be taken from disagree.
-- ===================================================================================

BEGIN;

DO $$
DECLARE
  series_code numeric;
  series_codes integer;
BEGIN
  IF to_regclass('public.raw_materials') IS NULL THEN
    RAISE NOTICE 'migration 1257: no material catalog here; nothing changed';
    RETURN;
  END IF;

  SELECT count(DISTINCT cut_code), min(cut_code) INTO series_codes, series_code
    FROM public.raw_materials
   WHERE material_group = 'Ferrous & Non-Ferrous' AND grade ~ '^Generic Aluminum, ANSI 6\d{3}' AND cut_code IS NOT NULL;
  IF series_codes = 1 THEN
    UPDATE public.raw_materials SET cut_code = series_code
     WHERE material_group = 'Ferrous & Non-Ferrous' AND grade = 'Generic Aluminum, ANSI 6101' AND cut_code IS NULL;
  END IF;

  UPDATE public.raw_materials AS short SET cut_code = named.cut_code
    FROM public.raw_materials AS named
   WHERE short.material_group = 'Ferrous & Non-Ferrous' AND short.grade = 'SS304' AND short.cut_code IS NULL
     AND named.material_group = 'Ferrous & Non-Ferrous' AND named.grade = 'Generic Stainless Steel, AISI 304' AND named.cut_code IS NOT NULL;
END $$;

COMMIT;

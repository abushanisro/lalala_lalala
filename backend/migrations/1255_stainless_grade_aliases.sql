-- ===================================================================================
-- Migration 1255: stainless steel grade aliases (2026-12-15)
--
-- A part whose grade is written "SS416" matched no material: the table names it
-- "Generic Stainless Steel, 416", and "SS416" is no part of that name. Migration 383
-- closed the same gap for aluminium ("AL5052", "AA5052"); material_aliases has held
-- no stainless shorthand except "AISI304".
--
-- As in 383, each alias is derived from the row's own designation, never from another
-- alloy's: for a row named "Generic Stainless Steel, <grade>" or "... AISI <grade>",
-- where <grade> is a three digit AISI number with its own suffix (304, 304L, 316Ti,
-- 440B) or a precipitation hardening grade (17-4PH), the aliases are "SS<grade>",
-- "AISI<grade>" and "AISI <grade>" (the alias key drops spaces and hyphens, so "SS 416"
-- and "SS-416" are the same alias). A row whose designation is something else (an EN
-- number, a cast grade, "A240") gets none.
--
-- The shorthand goes to one row: the general one (Ferrous & Non-Ferrous) where the
-- grade has rows in several groups, then the lowest id, so the choice is the same on
-- every database. An alias already on file is left as it is, and so is a shorthand that
-- is itself the name of a material.
--
-- A database that holds no catalog (the local development stack's stand-in, a fresh
-- install before its reference data is loaded) is left as it is.
-- ===================================================================================

DO $$
BEGIN
  IF to_regclass('public.material_aliases') IS NULL OR to_regclass('public.raw_materials') IS NULL THEN
    RAISE NOTICE 'migration 1255: no material catalog here; nothing changed';
    RETURN;
  END IF;

  WITH graded AS (
      SELECT
          id,
          material_group,
          substring(grade from '^Generic Stainless Steel, (?:AISI )?(\d{3}[A-Za-z]{0,2}|\d{2}-\dPH)$') AS designation
      FROM raw_materials
  ),
  chosen AS (
      SELECT DISTINCT ON (designation) id, designation
      FROM graded
      WHERE designation IS NOT NULL
      ORDER BY designation, (material_group = 'Ferrous & Non-Ferrous') DESC, id
  )
  INSERT INTO material_aliases (raw_material_id, alias)
  SELECT c.id, v.alias_value
  FROM chosen c
  CROSS JOIN LATERAL (VALUES ('SS' || c.designation), ('AISI' || c.designation)) AS v(alias_value)
  -- A material that is itself named by the shorthand (a row whose grade is "SS304") keeps it: the alias is looked up before the
  -- names are, and would take the grade away from its own row.
  WHERE NOT EXISTS (
      SELECT 1 FROM raw_materials r
      WHERE upper(regexp_replace(r.grade, '[\s\-]', '', 'g')) = upper(regexp_replace(v.alias_value, '[\s\-]', '', 'g'))
         OR upper(regexp_replace(r.name, '[\s\-]', '', 'g')) = upper(regexp_replace(v.alias_value, '[\s\-]', '', 'g'))
  )
  ON CONFLICT DO NOTHING;
END $$;

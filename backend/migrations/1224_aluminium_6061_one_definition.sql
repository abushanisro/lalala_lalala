-- ════════════════════════════════════════════════════════════════════════════════
-- Migration 1224: one definition for aluminium 6061
--
-- The general catalog (Ferrous & Non-Ferrous) holds the alloy twice:
--   "Generic Aluminum, ANSI 6061 (LD30)"  an early import (2026-07-18)
--   "Generic Aluminum, ANSI 6061"         the reference data's row (2026-08-28)
-- The short names "6061", "AA6061" and "AL6061" (migration 383) were made when the
-- first was the only one, so a search or a part's material reading "6061" landed on
-- it: no properties, no stock-form price, a density of 2,770 kg/m3 where the alloy is
-- 2,700. Neither row was complete: the reference row has the properties, the
-- stock-form prices, the density and the forming coefficients; the early row has the
-- prices of seven regions and the verified sheet-metal strengths.
--
-- Both names stay (parts carry the early one, and materials are found by name in
-- many places), and both now say the same thing:
--   1. the short names point at the reference row, and "LD30" is one of them;
--   2. every numeric figure is merged: the reference row's where it has one, else the
--      early row's (a zero there is a blank, not a figure), written to both rows.
--      Text columns (names, standards, descriptions) stay each row's own;
--   3. the early row gets the reference row's properties and stock-form prices, under
--      its own name. Its India rows follow the same price family (migration 1223).
--
-- Rows are found by process group and grade among the catalog's own (organization_id
-- IS NULL); where either is missing nothing is changed. Running it again changes
-- nothing. A part already costed keeps its cost until it is applied again.
-- ════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  early_id   uuid;
  full_id    uuid;
  early_name text;
  full_name  text;
  early_grade text;
  fill       text;
  mirror     text;
BEGIN
  SELECT id, grade, coalesce(nullif(name, ''), grade) INTO early_id, early_grade, early_name
    FROM public.raw_materials
   WHERE organization_id IS NULL AND material_group = 'Ferrous & Non-Ferrous' AND grade = 'Generic Aluminum, ANSI 6061 (LD30)'
   ORDER BY id LIMIT 1;
  SELECT id, coalesce(nullif(name, ''), grade) INTO full_id, full_name
    FROM public.raw_materials
   WHERE organization_id IS NULL AND material_group = 'Ferrous & Non-Ferrous' AND grade = 'Generic Aluminum, ANSI 6061'
   ORDER BY id LIMIT 1;
  IF early_id IS NULL OR full_id IS NULL THEN
    RAISE NOTICE 'migration 1224: the catalog does not hold both 6061 rows here; nothing changed';
    RETURN;
  END IF;

  -- 1. The short names are the alloy's, and the alloy is the reference row.
  UPDATE public.material_aliases SET raw_material_id = full_id WHERE raw_material_id = early_id;
  INSERT INTO public.material_aliases (raw_material_id, alias) VALUES (full_id, 'LD30') ON CONFLICT DO NOTHING;

  -- 2. One figure per numeric column, on both rows.
  SELECT string_agg(format('%1$I = coalesce(f.%1$I, nullif(e.%1$I, 0))', column_name), ', '),
         string_agg(format('%1$I = f.%1$I', column_name), ', ')
    INTO fill, mirror
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'raw_materials' AND is_generated = 'NEVER'
     AND data_type IN ('numeric', 'integer', 'smallint', 'bigint', 'real', 'double precision');
  EXECUTE format('UPDATE public.raw_materials f SET %s FROM public.raw_materials e WHERE f.id = $1 AND e.id = $2', fill) USING full_id, early_id;
  EXECUTE format('UPDATE public.raw_materials e SET %s FROM public.raw_materials f WHERE e.id = $2 AND f.id = $1', mirror) USING full_id, early_id;

  -- 3. The reference row's properties and stock-form prices, under the early row's name as well.
  INSERT INTO public.raw_material_properties (raw_material_id, property_key, value_num, value_text, unit, source_version)
  SELECT early_id, p.property_key, p.value_num, p.value_text, p.unit, p.source_version
    FROM public.raw_material_properties p
   WHERE p.raw_material_id = full_id
  ON CONFLICT (raw_material_id, property_key) DO NOTHING;

  INSERT INTO public.material_stock_prices
    (reference_material, raw_material_name, stock_form, location, price_per_kg, currency_code, source, price_family, family_factor, price_as_of, stale_since)
  SELECT early_name, early_grade, s.stock_form, s.location, s.price_per_kg, s.currency_code, s.source, s.price_family, s.family_factor, s.price_as_of, s.stale_since
    FROM public.material_stock_prices s
   WHERE s.reference_material = full_name
  ON CONFLICT (reference_material, stock_form, location) DO NOTHING;
END;
$$;

-- ============================================================================
-- Migration 1250: isostatic (isotropic) graphite is a material of the database
-- ============================================================================
-- The materials database had no graphite. A part asked for in isotropic graphite could only be costed as another material: the
-- nearest name on the list was a carbon-fibre laminate, a different material with another density, price and cut code, and the
-- part's Band Saw step then had no rate (the saw table lists no rate for a laminate).
--
-- The reference data has known graphite all along, by its cut code:
--   cut code 34 "Graphite"                 bandSawCutting (staged by migration 816): 2 580.64 mm2/min at every width
--   cut code 34.0 "Graphite: Mechanical Grade"   the turning, drilling and dovetail milling tool tables
-- What it lacked is the material itself. This migration adds it:
--
-- 1. One row of raw_materials, in the group Machining and Stock Machining read ("Ferrous & Non-Ferrous"), with cut code 34.
--      density   1.83 g/cm3    SGL Carbon, SIGRAFINE R6510 data sheet (isostatic graphite, 10 um grain): typical bulk density.
--                              Other makers' fine-grain isostatic grades are 1.75 to 1.90.
--      price     INR 1 450 / kg in India: the middle of three Indian listings for isostatic graphite block read on 13 Dec 2026
--                (INR 1 200, 1 450 and 1 500 a kg; listings without a grade or density run from INR 200 to 3 200 and are left
--                out). Kept in USD per kg like every price of the table, at the active USD -> INR budget rate. It is a listed
--                price, not a quote: cost_india_kind 'estimated_regional', confidence 'listed'. No price was found for another
--                country, so the same figure is the row's base cost and the other countries' columns stay empty.
--    It has no price family: no index moves a graphite price, so the daily index run leaves it as it is.
--
-- 2. One row of material_machining_class: the type Graphite has no machining class of its own yet. Its sawing and tool wear use
--    its own cut code; the cutting speeds and feeds of the class-keyed tables have no graphite row, so a graphite part is timed
--    with the cutting data of mild steel, and the cost says so (the same rule the nickel alloys, zinc and the composites have).
--
-- Idempotent: the material is added only while no shared material has its name; the rule only while Graphite has none.
-- Listed in REFERENCE_DATA.json's exceptions.
-- ============================================================================

DO $graphite$
DECLARE
  material_name constant text := 'Graphite, Isostatic (Isotropic), Fine Grain';
  india_inr_per_kg constant numeric := 1450;
  inr_per_usd numeric;
  usd_per_kg numeric;
  n integer;
BEGIN
  SELECT rate INTO inr_per_usd FROM exchange_rates
   WHERE from_currency = 'USD' AND to_currency = 'INR' AND is_active ORDER BY effective_date DESC LIMIT 1;
  IF inr_per_usd IS NULL OR inr_per_usd <= 0 THEN RAISE EXCEPTION 'Migration 1250: no active USD -> INR rate in exchange_rates'; END IF;
  usd_per_kg := round(india_inr_per_kg / inr_per_usd, 4);

  IF NOT EXISTS (SELECT 1 FROM raw_materials WHERE name = material_name AND organization_id IS NULL) THEN
    INSERT INTO raw_materials (name, grade, material_group, material_type, stock_form, density, density_kg_m3, cut_code,
                               cost, currency, cost_india, purchase_uom, price_source, price_version, country_code,
                               cost_india_kind, cost_india_confidence, cost_india_as_of, cost_india_source, description, data_source)
    VALUES (material_name, material_name, 'Ferrous & Non-Ferrous', 'Graphite', 'Block / Rod / Plate', 1.83, 1830, 34.00,
            usd_per_kg, 'USD', usd_per_kg, 'kg', 'RESEARCH', '2026-12', 'GL',
            'estimated_regional', 'listed', DATE '2026-12-13',
            'Middle of three Indian listings for isostatic graphite block, INR 1 200 to 1 500 a kg (IndiaMART, read 13 Dec 2026)',
            'Isostatically pressed fine-grain graphite (isotropic): machined from block, rod or plate. Density of SGL SIGRAFINE R6510; grades run 1.75 to 1.90 g/cm3.',
            'https://www.sglcarbon.com/en/markets-solutions/material/sigrafine-isostatic-graphite/');
  END IF;

  UPDATE machining_reference_data m
  SET raw = jsonb_set(m.raw, '{rows}', (m.raw->'rows') || '[
        {"Material Type": "Graphite", "Machining Class": null, "Basis": "graphite (cut code 34): its sawing and tool data are on file by cut code, and no class reaches cutting speeds for it yet"}
      ]'::jsonb),
      notes = concat_ws('; ', m.notes, 'graphite named as a type without a class by migration 1250')
  WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'material_machining_class'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(m.raw->'rows') r WHERE r->>'Material Type' = 'Graphite');

  UPDATE machining_reference_data m SET value = jsonb_array_length(m.raw->'rows')::text
  WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'material_machining_class';

  -- The check: the material is there once with what a cost needs, and its type is named in the class rules once.
  SELECT count(*) INTO n FROM raw_materials
   WHERE name = material_name AND organization_id IS NULL AND density = 1.83 AND cut_code = 34 AND cost_india > 0 AND material_type = 'Graphite';
  IF n <> 1 THEN RAISE EXCEPTION 'Migration 1250 failed: % shared rows of % with its density, cut code and price (expected 1)', n, material_name; END IF;
  SELECT count(*) INTO n FROM machining_reference_data m, jsonb_array_elements(m.raw->'rows') r
   WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'material_machining_class' AND r->>'Material Type' = 'Graphite';
  IF n <> 1 THEN RAISE EXCEPTION 'Migration 1250 failed: % rules of material_machining_class name Graphite (expected 1)', n; END IF;
END
$graphite$;

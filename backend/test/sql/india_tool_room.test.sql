-- 1227: India's tool room is staged beside the reference's (USA) tool shop, under keys of its own: the researched Indian figures in
-- USD, every other field the reference's. india_tool_room.setup.sql holds the reference's two tables.
-- migrations: 1227_india_tool_room

DO $$
DECLARE s jsonb; o jsonb; m record;
BEGIN
  ASSERT (SELECT count(*) FROM machining_reference_data WHERE source_region = 'India' AND key LIKE 'digital\_factory\_%') = 2, 'India''s two tables';
  SELECT * INTO m FROM machining_reference_data WHERE key = 'digital_factory_settings_india';
  ASSERT m.category = 'lookup_table' AND m.source_version = '2026-Plastic' AND m.notes LIKE 'India''s tool room (Pune base), researched 2026-12-09%', 'staged as a lookup table of the same reference, saying what it is';
  ASSERT m.raw -> 'columns' = '["name"]'::jsonb AND jsonb_array_length(m.raw -> 'rows') = 2, 'the table as the reference has it';
  SELECT r INTO s FROM jsonb_array_elements(m.raw -> 'rows') r WHERE r ->> 'name' = 'Default';
  -- Rupees an hour at 92.6882 to the dollar: 600, 750, 350, 1,500, 650, 625, 1,000; 18 and 10 a kg.
  ASSERT (s ->> 'designRateUsdPerHr')::numeric = 6.4733 AND (s ->> 'machiningRateUsdPerHr')::numeric = 8.0916 AND (s ->> 'assemblyRateUsdPerHr')::numeric = 3.7761
     AND (s ->> 'tryoutRateUsdPerHr')::numeric = 16.1833, format('the four rates (%s)', s);
  ASSERT (s ->> 'edmRateUsdPerHr')::numeric = 7.0128 AND (s ->> 'gunDrillRateUsdPerHr')::numeric = 6.7430 AND (s ->> 'cmMrateUsdPerHr')::numeric = 10.7889
     AND (s ->> 'heatTreatRateUsdPerKg')::numeric = 0.1942 AND (s ->> 'stressReliefRateUsdPerKg')::numeric = 0.1079, format('the other researched figures (%s)', s);
  -- A field with no researched figure is the reference's.
  ASSERT (s ->> 'markUpRate')::numeric = 6 AND (s ->> 'sGandARate')::numeric = 12.77 AND (s ->> 'edmMaterialCostCopperUsdPerIn3')::numeric = 3.81 AND s ->> 'defaultToolMaterialName' = 'AISI P20', 'the reference''s where none is researched';
  SELECT r INTO o FROM jsonb_array_elements(m.raw -> 'rows') r WHERE r ->> 'name' = 'Other';
  ASSERT (o ->> 'machiningRateUsdPerHr')::numeric = 80, 'another profile of the shop is as the reference has it';

  SELECT * INTO m FROM machining_reference_data WHERE key = 'digital_factory_tool_materials_india';
  ASSERT (SELECT jsonb_object_agg(r ->> 'name', (r ->> 'materialCostUsdPerKg')::numeric) FROM jsonb_array_elements(m.raw -> 'rows') r)
       = '{"AISI 1020": 0.5934, "AISI 4140": 1.72, "AISI H13": 2.4275, "AISI P20": 1.9420}'::jsonb, format('the steel prices (%s)', m.raw);
  ASSERT (SELECT array_agg(r ->> 'name') FROM jsonb_array_elements(m.raw -> 'rows') r) = ARRAY['AISI 1020', 'AISI 4140', 'AISI H13', 'AISI P20'], 'in the reference''s order';
  ASSERT (SELECT (r ->> 'densityKgPerM3')::numeric FROM jsonb_array_elements(m.raw -> 'rows') r WHERE r ->> 'name' = 'AISI H13') = 7800, 'with the reference''s other figures';
END $$;

-- The reference's own rows, and every other key, are as they were.
DO $$
BEGIN
  ASSERT (SELECT (r ->> 'machiningRateUsdPerHr')::numeric FROM machining_reference_data m, jsonb_array_elements(m.raw -> 'rows') r
           WHERE m.key = 'digital_factory_settings_usa' AND r ->> 'name' = 'Default') = 100.55, 'the reference''s tool shop';
  ASSERT (SELECT (r ->> 'materialCostUsdPerKg')::numeric FROM machining_reference_data m, jsonb_array_elements(m.raw -> 'rows') r
           WHERE m.key = 'digital_factory_tool_materials_usa' AND r ->> 'name' = 'AISI P20') = 1.86, 'the reference''s steel';
  ASSERT (SELECT count(*) FROM machining_reference_data) = 5, 'three rows before, two added';
  ASSERT (SELECT count(*) FROM machining_reference_data WHERE key = 'tblToolLife') = 1, 'no other table has an India copy';
END $$;

-- Running it again adds nothing and follows the reference: a field the reference corrects is corrected in India's copy, the
-- researched figures stay.
UPDATE public.machining_reference_data SET raw = jsonb_set(raw, '{rows,1,markUpRate}', '7') WHERE key = 'digital_factory_settings_usa';
\i /migrations/1227_india_tool_room.sql
DO $$
DECLARE s jsonb;
BEGIN
  ASSERT (SELECT count(*) FROM machining_reference_data) = 5, 'no second copy';
  SELECT r INTO s FROM machining_reference_data m, jsonb_array_elements(m.raw -> 'rows') r WHERE m.key = 'digital_factory_settings_india' AND r ->> 'name' = 'Default';
  ASSERT (s ->> 'markUpRate')::numeric = 7 AND (s ->> 'machiningRateUsdPerHr')::numeric = 8.0916, format('the reference''s correction, India''s rate (%s)', s);
END $$;

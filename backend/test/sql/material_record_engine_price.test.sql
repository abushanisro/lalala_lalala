-- 1244: a material cost record remembers the price the cost engine set it at; records written before are filled from their note,
-- only where the unit cost is still that price.
-- migrations: 1244_material_record_engine_price
DO $$
DECLARE
  price numeric;
BEGIN
  SELECT engine_unit_cost_usd INTO price FROM public.raw_material_cost_records WHERE id = '00000000-0000-0000-0000-00000000a001';
  ASSERT price = 14.079882, format('a record at the engine''s price takes its unit cost, got %s', price);
  SELECT engine_unit_cost_usd INTO price FROM public.raw_material_cost_records WHERE id = '00000000-0000-0000-0000-00000000a002';
  ASSERT price = 7.011, format('the note''s first price is the engine''s, not the catalog''s, got %s', price);
  ASSERT (SELECT engine_unit_cost_usd FROM public.raw_material_cost_records WHERE id = '00000000-0000-0000-0000-00000000a003') IS NULL,
    'a unit cost changed since the note is a person''s own';
  ASSERT (SELECT engine_unit_cost_usd FROM public.raw_material_cost_records WHERE id = '00000000-0000-0000-0000-00000000a004') IS NULL,
    'a record with no note is not the engine''s';
  ASSERT (SELECT engine_unit_cost_usd FROM public.raw_material_cost_records WHERE id = '00000000-0000-0000-0000-00000000a005') IS NULL,
    'a person''s own note is left alone';
END $$;

-- Running it again changes nothing, and never takes a price a person set after the first run.
UPDATE public.raw_material_cost_records SET engine_unit_cost_usd = NULL, unit_cost = 20 WHERE id = '00000000-0000-0000-0000-00000000a001';
\i /migrations/1244_material_record_engine_price.sql
DO $$
BEGIN
  ASSERT (SELECT engine_unit_cost_usd FROM public.raw_material_cost_records WHERE id = '00000000-0000-0000-0000-00000000a001') IS NULL,
    'a unit cost that no longer equals the note''s price is not filled';
  ASSERT (SELECT engine_unit_cost_usd FROM public.raw_material_cost_records WHERE id = '00000000-0000-0000-0000-00000000a002') = 7.011,
    'a second run keeps what the first filled';
END $$;

-- 1173: the table of generated 3D looks is gone with its indexes and policies, and dropping it twice is harmless.
DO $$
BEGIN
  ASSERT to_regclass('public.bom_item_look_models') IS NULL, 'bom_item_look_models is dropped';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'bom\_item\_look\_models\_%'), 'its indexes are gone';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bom_item_look_models'), 'its policies are gone';
END $$;
\i /migrations/1173_drop_bom_item_look_models.sql
\i /migrations/1173_drop_bom_item_look_models.sql
DO $$
BEGIN
  ASSERT to_regclass('public.bom_item_look_models') IS NULL, 'still dropped after a second and a third run';
  -- the parts the looks were of are untouched: the table of parts is as it was
  ASSERT to_regclass('public.bom_items') IS NOT NULL, 'bom_items is left alone';
END $$;

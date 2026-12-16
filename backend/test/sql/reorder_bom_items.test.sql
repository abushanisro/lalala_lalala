-- 1251: reorder_bom_items places BOM items as the caller: all of the list or none, the list read as data and never as SQL.
ALTER TABLE public.bom_items ADD COLUMN sort_order integer DEFAULT 0;
ALTER TABLE public.bom_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_org ON public.bom_items FOR ALL TO authenticated
  USING (organization_id = nullif(current_setting('test.org', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('test.org', true), '')::uuid);
GRANT SELECT, UPDATE ON public.bom_items TO authenticated;

INSERT INTO public.bom_items (id, organization_id) VALUES
  ('cccccccc-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('cccccccc-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('cccccccc-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('cccccccc-0000-4000-8000-000000000009', 'bbbbbbbb-0000-4000-8000-000000000002');

\i /migrations/1251_reorder_bom_items.sql
\i /migrations/1251_reorder_bom_items.sql

DO $$
BEGIN
  ASSERT NOT has_function_privilege('anon', 'public.reorder_bom_items(jsonb)', 'EXECUTE'), 'anon may run reorder_bom_items';
  ASSERT has_function_privilege('authenticated', 'public.reorder_bom_items(jsonb)', 'EXECUTE'), 'a signed-in caller may not run reorder_bom_items';
  ASSERT NOT (SELECT prosecdef FROM pg_proc WHERE proname = 'reorder_bom_items'), 'reorder_bom_items runs as its owner: row level security would not apply';
  ASSERT to_regprocedure('public.batch_update_sort_order(text, text)') IS NULL, 'the function that took SQL text exists';
END $$;

SET ROLE authenticated;
SELECT set_config('test.org', 'aaaaaaaa-0000-4000-8000-000000000001', false);
DO $$
DECLARE
  placed integer;
  bad jsonb;
BEGIN
  placed := public.reorder_bom_items('[{"id": "cccccccc-0000-4000-8000-000000000001", "sort_order": 2},
    {"id": "cccccccc-0000-4000-8000-000000000002", "sort_order": 0}, {"id": "cccccccc-0000-4000-8000-000000000003", "sort_order": 1}]');
  ASSERT placed = 3, format('placed %s of 3', placed);
  ASSERT (SELECT array_agg(right(id::text, 1) ORDER BY sort_order) FROM public.bom_items) = ARRAY['2', '3', '1'], 'the items are not in the order asked';

  -- a list that is not a list of {id, whole place from 0}, or names an item twice, is refused whole
  FOREACH bad IN ARRAY ARRAY[
    'null'::jsonb, '{}', '[]', '["x"]', '[{"id": "cccccccc-0000-4000-8000-000000000001"}]',
    '[{"id": "x'' OR ''1''=''1", "sort_order": 0}]',
    '[{"id": "cccccccc-0000-4000-8000-000000000001", "sort_order": "0; DROP TABLE bom_items"}]',
    '[{"id": "cccccccc-0000-4000-8000-000000000001", "sort_order": -1}]',
    '[{"id": "cccccccc-0000-4000-8000-000000000001", "sort_order": 1.5}]',
    '[{"id": "cccccccc-0000-4000-8000-000000000001", "sort_order": 99999999999}]',
    '[{"id": "cccccccc-0000-4000-8000-000000000001", "sort_order": 7}, {"id": "cccccccc-0000-4000-8000-000000000001", "sort_order": 8}]'
  ] LOOP
    BEGIN
      PERFORM public.reorder_bom_items(bad);
      RAISE EXCEPTION 'accepted %', bad;
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;

  -- an item that is not there, and another organization's item, refuse the whole list: the caller's own item keeps its place
  FOREACH bad IN ARRAY ARRAY[
    '[{"id": "cccccccc-0000-4000-8000-000000000001", "sort_order": 50}, {"id": "cccccccc-0000-4000-8000-0000000000ff", "sort_order": 51}]'::jsonb,
    '[{"id": "cccccccc-0000-4000-8000-000000000001", "sort_order": 50}, {"id": "cccccccc-0000-4000-8000-000000000009", "sort_order": 51}]'
  ] LOOP
    BEGIN
      PERFORM public.reorder_bom_items(bad);
      RAISE EXCEPTION 'placed part of %', bad;
    EXCEPTION WHEN no_data_found THEN NULL;
    END;
  END LOOP;
  ASSERT (SELECT sort_order FROM public.bom_items WHERE id = 'cccccccc-0000-4000-8000-000000000001') = 2, 'a refused list moved an item';
END $$;
RESET ROLE;

DO $$
BEGIN
  ASSERT (SELECT sort_order FROM public.bom_items WHERE id = 'cccccccc-0000-4000-8000-000000000009') = 0, 'another organization''s item was moved';
  ASSERT (SELECT count(*) FROM public.bom_items) = 4, 'items are missing';
END $$;

-- 1223: a catalog material's India price is a researched base price that follows public price indices, with its kind, date, source
-- and stale date beside it; the India stock-form prices follow the same families. material_price_indices.setup.sql holds one
-- catalog row of each kind, a customer's own copy of one, and four stock-form rows.
-- migrations: 1223_material_price_indices

-- Nobody reads or writes the index tables but the backend's own refresh.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['price_indices', 'price_index_observations', 'material_price_families', 'material_price_family_indices',
                           'material_family_price_history', 'material_price_refresh'] LOOP
    ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass), t || ': row-level security is on';
    ASSERT NOT has_table_privilege('authenticated', 'public.' || t, 'SELECT'), t || ': a signed-in user reads nothing';
    ASSERT NOT has_table_privilege('anon', 'public.' || t, 'SELECT'), t || ': an anonymous caller reads nothing';
    ASSERT has_table_privilege('service_role', 'public.' || t, 'UPDATE'), t || ': the service role maintains it';
  END LOOP;
  ASSERT NOT has_function_privilege('authenticated', 'public.apply_material_index_prices()', 'EXECUTE'), 'a user cannot reprice the catalog';
  ASSERT NOT has_function_privilege('authenticated', 'public.claim_material_price_refresh()', 'EXECUTE'), 'a user cannot take the refresh turn';
  ASSERT has_function_privilege('service_role', 'public.apply_material_index_prices()', 'EXECUTE'), 'the service role reprices';
END $$;

-- What the migration itself priced.
DO $$
DECLARE m record; n int;
BEGIN
  ASSERT (SELECT count(*) FROM material_price_families WHERE location = 'India') > 100, 'the researched families are there';
  ASSERT NOT EXISTS (SELECT 1 FROM material_price_family_indices l GROUP BY l.family, l.location HAVING sum(l.weight) > 1),
    'no family moves by more than its whole price';
  ASSERT NOT EXISTS (SELECT 1 FROM material_price_family_indices l
                      WHERE NOT EXISTS (SELECT 1 FROM price_index_observations o WHERE o.index_code = l.index_code AND o.period = l.base_period)),
    'every index has its value at the base date on file';

  SELECT * INTO m FROM raw_materials WHERE grade = 'Generic Stainless Steel, AISI 304';
  ASSERT m.price_family = 'ss_304' AND m.cost_india = 2.3520, format('304 is priced from its family (%s, %s)', m.price_family, m.cost_india);
  ASSERT m.cost_india_kind = 'estimated_regional' AND m.cost_india_confidence = 'listed', 'and says what kind of price it is';
  ASSERT m.cost_india_as_of = date '2026-10-01', format('dated by its oldest index (%s)', m.cost_india_as_of);
  ASSERT m.cost_india_source LIKE 'Researched 8 Dec 2026, moved by Nickel, LME (World Bank) to Nov 2026; Steel mill products%', m.cost_india_source;

  SELECT * INTO m FROM raw_materials WHERE grade = 'Generic Aluminum, ANSI 6061' AND organization_id IS NULL;
  ASSERT m.cost_india = 4.6392, 'a catalog row with no India price gets one';
  SELECT * INTO m FROM raw_materials WHERE grade = 'Generic Aluminum, ANSI 6061' AND organization_id IS NOT NULL;
  ASSERT m.cost_india = 3.10 AND m.price_family IS NULL AND m.cost_india_kind IS NULL, 'a customer''s own material is never touched';

  SELECT * INTO m FROM raw_materials WHERE grade = 'Generic Titanium, Ti-6Al-4V';
  ASSERT m.cost_india = 30.2088 AND m.cost_india_as_of = date '2026-12-08', 'a family no index follows keeps its researched price and date';
  ASSERT m.cost_india_source LIKE '%no public index follows this material%', m.cost_india_source;
  ASSERT m.cost_india_stale_since IS NULL OR current_date > date '2027-12-08', 'and is not stale within a year of the research';

  SELECT * INTO m FROM raw_materials WHERE grade = 'Generic Default';
  ASSERT m.price_family IS NULL AND m.cost_india = 62.88, 'a row with no reliable price has no family and keeps its value';

  -- Stock forms: a metal is its family's price times the form's premium; a plastic keeps today's value; another location is not touched.
  SELECT * INTO m FROM material_stock_prices WHERE reference_material = 'Aluminum, ANSI 6061' AND stock_form = 'round_bar' AND location = 'India';
  ASSERT m.price_per_kg = 4.095 AND m.price_family = 'al_6xxx' AND m.price_as_of = date '2026-11-01', format('6061 round bar (%s)', m.price_per_kg);
  SELECT * INTO m FROM material_stock_prices WHERE reference_material = 'Aluminum, ANSI 6061' AND stock_form = 'plate' AND location = 'India';
  ASSERT m.price_per_kg = 5.184, format('6061 plate (%s)', m.price_per_kg);
  SELECT * INTO m FROM material_stock_prices WHERE reference_material = 'Polycarbonate' AND location = 'India';
  ASSERT m.price_per_kg = 2.846, format('a plastic''s rod or plate price stays (%s)', m.price_per_kg);
  SELECT * INTO m FROM material_stock_prices WHERE location = 'USA';
  ASSERT m.price_per_kg = 7.438 AND m.price_family IS NULL AND m.source = 'reference file', 'the USA row is as it was';

  SELECT public.apply_material_index_prices() INTO n;
  ASSERT n = 0, format('pricing again changes nothing (%s)', n);
END $$;

-- A new month: nickel up 10%, steel up 5%. 304 moves by its weights (0.45 and 0.35), aluminium does not move.
INSERT INTO price_index_observations (index_code, period, value) VALUES ('WB_NICKEL', '2026-12-01', 15646 * 1.10), ('BLS_STEEL_MILL', '2026-11-01', 399.645 * 1.05);
DO $$
DECLARE m record; n int;
BEGIN
  SELECT public.apply_material_index_prices() INTO n;
  ASSERT n >= 1, 'the materials of the moved families change';
  SELECT * INTO m FROM raw_materials WHERE grade = 'Generic Stainless Steel, AISI 304';
  ASSERT m.cost_india = 2.4990, format('304 = 2.3520 x (1 + 0.45 x 0.10 + 0.35 x 0.05) (%s)', m.cost_india);
  ASSERT m.cost_india_as_of = date '2026-11-01', format('dated by its oldest index again (%s)', m.cost_india_as_of);
  ASSERT (SELECT cost_india FROM raw_materials WHERE grade = 'Generic Aluminum, ANSI 6061' AND organization_id IS NULL) = 4.6392, 'aluminium did not move';
  ASSERT (SELECT base_usd_per_kg FROM material_price_families WHERE family = 'ss_304') = 2.3520, 'the researched base price is never changed';
  ASSERT (SELECT array_agg(usd_per_kg ORDER BY as_of) FROM material_family_price_history WHERE family = 'ss_304') = ARRAY[2.3520, 2.4990]::numeric[],
    'the price at each index date is kept';
END $$;

-- The source corrects the base month afterwards: the corrected value is what later months are compared with.
UPDATE price_index_observations SET value = 15646 * 1.10 WHERE index_code = 'WB_NICKEL' AND period = '2026-11-01';
DO $$
BEGIN
  PERFORM public.apply_material_index_prices();
  ASSERT (SELECT cost_india FROM raw_materials WHERE grade = 'Generic Stainless Steel, AISI 304') = 2.3932,
    format('nickel no longer moved since the base month: 2.3520 x (1 + 0.35 x 0.05) (%s)', (SELECT cost_india FROM raw_materials WHERE grade = 'Generic Stainless Steel, AISI 304'));
END $$;

-- An index that stopped being published on time: its materials and stock rows keep their price and say since when it is stale.
UPDATE price_indices SET max_age_days = 1 WHERE code = 'WB_ALUMINIUM';
DO $$
DECLARE m record;
BEGIN
  PERFORM public.apply_material_index_prices();
  SELECT * INTO m FROM raw_materials WHERE grade = 'Generic Aluminum, ANSI 6061' AND organization_id IS NULL;
  ASSERT m.cost_india = 4.6392 AND m.cost_india_stale_since = date '2026-11-02', format('stale since the day its index was due (%s)', m.cost_india_stale_since);
  ASSERT (SELECT stale_since FROM material_stock_prices WHERE reference_material = 'Aluminum, ANSI 6061' AND stock_form = 'plate' AND location = 'India') = date '2026-11-02',
    'the stock-form row says so too';
  -- A new value arrives: no longer stale.
  INSERT INTO price_index_observations (index_code, period, value) VALUES ('WB_ALUMINIUM', date_trunc('month', current_date)::date, 3093);
  UPDATE price_indices SET max_age_days = 75 WHERE code = 'WB_ALUMINIUM';
  PERFORM public.apply_material_index_prices();
  ASSERT (SELECT cost_india_stale_since FROM raw_materials WHERE grade = 'Generic Aluminum, ANSI 6061' AND organization_id IS NULL) IS NULL, 'fresh again';
END $$;

-- The refresh turn: one caller at a time, a day after a good refresh, three hours after a failed one.
DO $$
BEGIN
  ASSERT public.claim_material_price_refresh(), 'the first refresh is due at once';
  ASSERT NOT public.claim_material_price_refresh(), 'a second instance does not get the turn';
  PERFORM public.finish_material_price_refresh(true, '13 indices read');
  ASSERT NOT public.claim_material_price_refresh(), 'not due again right after a good refresh';
  ASSERT (SELECT next_run_at > now() + interval '23 hours' AND outcome = '13 indices read' FROM material_price_refresh), 'due a day later';
  PERFORM public.finish_material_price_refresh(false, 'not read: WB_COPPER');
  ASSERT (SELECT next_run_at < now() + interval '4 hours' FROM material_price_refresh), 'a failed refresh is tried again in three hours';
  UPDATE material_price_refresh SET next_run_at = now() - interval '1 second';
  ASSERT public.claim_material_price_refresh(), 'and is claimed again when due';
END $$;

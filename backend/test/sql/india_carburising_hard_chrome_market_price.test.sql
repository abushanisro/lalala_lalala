-- 1243: India's gas carburising and hard chrome plating rows carry a researched market price (per kg, per m2) in rupees, with its span
-- and source; the prices the rows held stay, and no other row is touched.
-- india_carburising_hard_chrome_market_price.setup.sql holds the two India rows, their USA rows, another India service, a customer's
-- own carburising row and India's zinc plating.
-- migrations: 1243_india_carburising_hard_chrome_market_price

DO $$
DECLARE s jsonb;
BEGIN
  SELECT specs INTO s FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000d1001';
  ASSERT (s ->> 'market_floor_price_per_kg')::numeric = 35 AND s ->> 'market_floor_currency' = 'INR' AND (s ->> 'market_floor_low_per_kg')::numeric = 32
     AND (s ->> 'market_floor_high_per_kg')::numeric = 40 AND s ->> 'market_floor_source' LIKE 'Job-work listings for gas carburising in India read on 2026-12-09%', format('carburising (%s)', s);
  ASSERT (s ->> 'unit_weight_cost_usd_per_kg')::numeric = 0.1346 AND (s ->> 'min_batch_cost_usd')::numeric = 8.0546 AND NOT (s ? 'market_floor_price_per_m2'), 'its own prices stay; no price per area';
  SELECT specs INTO s FROM mhr_records WHERE id = '00000000-0000-0000-0000-0000000d1002';
  ASSERT (s ->> 'market_floor_price_per_m2')::numeric = 5425 AND s ->> 'market_floor_currency' = 'INR' AND (s ->> 'market_floor_low_per_m2')::numeric = 3100
     AND (s ->> 'market_floor_high_per_m2')::numeric = 10850 AND s ->> 'market_floor_source' LIKE 'Job-work listings for hard chrome plating in India read on 2026-12-09%', format('hard chrome (%s)', s);
  ASSERT (s ->> 'application_cost_per_area_usd_per_m2')::numeric = 5.0438 AND NOT (s ? 'market_floor_price_per_kg'), 'its own price stays; no price per kg';
  ASSERT (SELECT count(*) FROM mhr_records WHERE specs::text LIKE '%market_floor%') = 2, 'no other row carries a market price';
END $$;

-- Applying it again changes nothing.
CREATE TEMP TABLE before_second AS SELECT id, specs, updated_at FROM mhr_records;
\i /migrations/1243_india_carburising_hard_chrome_market_price.sql
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM mhr_records m JOIN before_second b USING (id) WHERE (m.specs, m.updated_at) IS DISTINCT FROM (b.specs, b.updated_at)), 'a second run writes nothing';
END $$;

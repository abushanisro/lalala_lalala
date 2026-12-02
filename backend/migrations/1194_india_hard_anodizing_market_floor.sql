-- ============================================================================
-- Migration 1194: India's hard anodizing lines carry a researched market price per area, as a floor
-- ============================================================================
-- The reference prices an anodizing line by its time (one loadbar per load window) and its minimum batch cost. For Type III (hard
-- anodizing) in India that comes out far below what job shops quote: 2.83 INR for a 1.25 dm2 part in a batch of 2,500, where listings
-- of 1 to 2 INR per square inch make it 19 to 39 INR. The project owner's decision of 2026-12-03: a Type III line in India charges a part
-- at least 1.50 INR per square inch of its surface (2,325 INR per m2), the figure two listings state and the middle of the common range.
--
-- It is not reference data (memory/ has no price per area for anodizing): the line that uses it is marked provisional and names the
-- source (surface-treatment-engine.ts marketFloor). The price is kept in rupees and converted at the rate the result is shown with, so it
-- reads as stated whatever exchange rate an organization budgets with. Type II and the other types are not changed (the reference's
-- figure for them is in line with the listed rates per area), nor is any other country.
--
-- Writes five keys into specs of the three India Type III lines (Small, Medium, Large). Idempotent.
-- Verify: SELECT machine_name, specs->>'market_floor_price_per_m2', specs->>'market_floor_currency' FROM mhr_records
--   WHERE location = 'India' AND machine_class = 'surface_anodize' ORDER BY 1;  -- 2325 / INR on the three Type III lines, null on the others.
-- ============================================================================

UPDATE mhr_records m
SET specs = m.specs || $patch${"market_floor_price_per_m2": 2325, "market_floor_currency": "INR", "market_floor_low_per_m2": 1550, "market_floor_high_per_m2": 3100, "market_floor_source": "Job-work listings for hard anodizing in India read on 2026-12-02: 1.50 INR per square inch for Type III and hard anodizing (IndiaMART seller listings, https://m.indiamart.com/a1-anodizers/anodizing-services.html and https://m.indiamart.com/city/thane/anodizing-services.html); hard coat anodizing listed at 1 to 2 INR per square inch (https://m.indiamart.com/impcat/hard-coat-anodizing.html), with single listings up to 5 to 8.50 for thick films. 1.50 INR per square inch = 2,325 INR per m2. Marketplace listings, not quotes: the project owner's decision of 2026-12-03."}$patch$::jsonb,
    updated_at = now()
WHERE m.location = 'India'
  AND m.process_group = 'Surface Treatment'
  AND m.machine_class = 'surface_anodize'
  AND m.specs->>'anodizing_type' = 'Type III'
  AND m.specs IS DISTINCT FROM (m.specs || $patch${"market_floor_price_per_m2": 2325, "market_floor_currency": "INR", "market_floor_low_per_m2": 1550, "market_floor_high_per_m2": 3100, "market_floor_source": "Job-work listings for hard anodizing in India read on 2026-12-02: 1.50 INR per square inch for Type III and hard anodizing (IndiaMART seller listings, https://m.indiamart.com/a1-anodizers/anodizing-services.html and https://m.indiamart.com/city/thane/anodizing-services.html); hard coat anodizing listed at 1 to 2 INR per square inch (https://m.indiamart.com/impcat/hard-coat-anodizing.html), with single listings up to 5 to 8.50 for thick films. 1.50 INR per square inch = 2,325 INR per m2. Marketplace listings, not quotes: the project owner's decision of 2026-12-03."}$patch$::jsonb);

NOTIFY pgrst, 'reload schema';

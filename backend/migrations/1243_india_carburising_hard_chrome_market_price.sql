-- ============================================================================
-- Migration 1243: India's gas carburising and hard chrome plating carry a researched market price, as a floor
-- ============================================================================
-- Heat treatment and plating are priced from prices held on the service's row (migration 1193 gave India its own, from the
-- reference export). Held against what Indian job shops ask (listings read on 2026-12-09), two of them are far below:
--   * gas carburising: 0.1346 USD per kg on the India row (about 12.6 INR) where heat treaters ask 32 to 40 INR per kg;
--   * hard chrome plating: 5.04 USD per m2 (about 474 INR) where platers ask 2 to 7 INR per square inch (3,100 to 10,850 INR per m2).
-- The project owner's decision of 2026-12-09: India's gas carburising charges a part at least 35 INR per kg and hard chrome
-- plating at least 3.50 INR per square inch of plated area (5,425 INR per m2), shown as researched prices with their source, as
-- hard anodizing is since migration 1194. Vacuum hardening and cryogenic treatment are also low but rest on an estimate and on one
-- ask, and are not changed.
--
-- These are not reference data: a line priced by one is marked provisional and names the source (surface-treatment-engine.ts
-- marketFloor, heat-treatment-engine.ts weightFloor). The prices are kept in rupees and converted at the rate the result is shown
-- with. The reference's own figure stands when it is the higher one. No other country and no customer's own row is touched.
--
-- Writes five keys into specs of the India reference rows of the two classes. Idempotent.
-- Verify: SELECT machine_class, specs->>'market_floor_price_per_kg', specs->>'market_floor_price_per_m2', specs->>'market_floor_currency'
--   FROM mhr_records WHERE location = 'India' AND machine_class IN ('heat_treat_carburize', 'surface_hard_chrome_plating');
-- ============================================================================

UPDATE mhr_records m
SET specs = coalesce(m.specs, '{}'::jsonb) || $patch${"market_floor_price_per_kg": 35, "market_floor_currency": "INR", "market_floor_low_per_kg": 32, "market_floor_high_per_kg": 40, "market_floor_source": "Job-work listings for gas carburising in India read on 2026-12-09: 32 to 38 INR per kg, gas carburising at 35 from two heat treaters (Pune and Ahmedabad; minimum lots of 300 kg)"}$patch$::jsonb,
    updated_at = now()
WHERE m.location = 'India'
  AND m.organization_id IS NULL
  AND m.process_group = 'Heat Treatment'
  AND m.machine_class = 'heat_treat_carburize'
  AND m.specs IS DISTINCT FROM (coalesce(m.specs, '{}'::jsonb) || $patch${"market_floor_price_per_kg": 35, "market_floor_currency": "INR", "market_floor_low_per_kg": 32, "market_floor_high_per_kg": 40, "market_floor_source": "Job-work listings for gas carburising in India read on 2026-12-09: 32 to 38 INR per kg, gas carburising at 35 from two heat treaters (Pune and Ahmedabad; minimum lots of 300 kg)"}$patch$::jsonb);

UPDATE mhr_records m
SET specs = coalesce(m.specs, '{}'::jsonb) || $patch${"market_floor_price_per_m2": 5425, "market_floor_currency": "INR", "market_floor_low_per_m2": 3100, "market_floor_high_per_m2": 10850, "market_floor_source": "Job-work listings for hard chrome plating in India read on 2026-12-09: 2 to 7 INR per square inch, most at 3 to 4 (IndiaMART sellers in Ahmedabad, Pune and New Delhi; 25 to 50 micron); 3.50 INR per square inch is 5,425 INR per m2"}$patch$::jsonb,
    updated_at = now()
WHERE m.location = 'India'
  AND m.organization_id IS NULL
  AND m.process_group = 'Surface Treatment'
  AND m.machine_class = 'surface_hard_chrome_plating'
  AND m.specs IS DISTINCT FROM (coalesce(m.specs, '{}'::jsonb) || $patch${"market_floor_price_per_m2": 5425, "market_floor_currency": "INR", "market_floor_low_per_m2": 3100, "market_floor_high_per_m2": 10850, "market_floor_source": "Job-work listings for hard chrome plating in India read on 2026-12-09: 2 to 7 INR per square inch, most at 3 to 4 (IndiaMART sellers in Ahmedabad, Pune and New Delhi; 25 to 50 micron); 3.50 INR per square inch is 5,425 INR per m2"}$patch$::jsonb);

NOTIFY pgrst, 'reload schema';

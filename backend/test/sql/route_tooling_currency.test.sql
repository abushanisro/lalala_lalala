-- 1172: the tooling records the cost engines wrote are declared as US dollars; no other record is touched, and no amount changes.
-- The columns and the two rules migration 708 gave the table, which the stand-in has not got.
ALTER TABLE public.tooling_cost_records
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS total_cost numeric,
  ADD COLUMN IF NOT EXISTS currency varchar(3) DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS cost_currency_basis text NOT NULL DEFAULT 'legacy_unverified',
  ADD COLUMN IF NOT EXISTS cost_currency_local varchar(3),
  ADD COLUMN IF NOT EXISTS cost_fx_rate_from_local numeric(18, 8);
ALTER TABLE public.tooling_cost_records
  ADD CONSTRAINT ck_tcr_cost_currency_basis CHECK (cost_currency_basis IN ('legacy_unverified', 'converted', 'local')),
  ADD CONSTRAINT ck_tcr_currency_traceable CHECK (
    (cost_currency_basis <> 'converted' OR (cost_currency_local IS NOT NULL AND cost_fx_rate_from_local IS NOT NULL))
    AND (cost_currency_basis <> 'local' OR (cost_currency_local IS NOT NULL AND currency = cost_currency_local)));

INSERT INTO public.tooling_cost_records (id, notes, total_cost, currency, cost_currency_basis, cost_currency_local, cost_fx_rate_from_local, is_custom) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'auto_fill_from_scenario:mold', 0.5021, 'USD', 'legacy_unverified', NULL, NULL, true),      -- the engine's mold
  ('00000000-0000-0000-0000-0000000000a2', 'auto_fill_from_scenario:forging-dies', 1.25, 'USD', 'legacy_unverified', NULL, NULL, true),
  ('00000000-0000-0000-0000-0000000000a3', 'my own fixture', 12.5, 'USD', 'legacy_unverified', NULL, NULL, true),                        -- typed in by a person
  ('00000000-0000-0000-0000-0000000000a4', NULL, 3.0, 'USD', 'legacy_unverified', NULL, NULL, true),                                     -- typed in, with no note
  ('00000000-0000-0000-0000-0000000000a5', 'auto_fill_from_scenario:die', 80.0, 'INR', 'legacy_unverified', NULL, NULL, true),           -- not stored as US dollars
  ('00000000-0000-0000-0000-0000000000a6', 'auto_fill_from_scenario:mold', 0.4, 'USD', 'converted', 'INR', 0.012, true),                 -- declared already
  ('00000000-0000-0000-0000-0000000000a7', 'note: auto_fill_from_scenario:mold', 9.0, 'USD', 'legacy_unverified', NULL, NULL, true),     -- the words, but not the engine's mark
  ('00000000-0000-0000-0000-0000000000a8', 'autoXfillXfromXscenario:mold', 9.0, 'USD', 'legacy_unverified', NULL, NULL, true);           -- an underscore is not "any character"

\i /migrations/1172_route_tooling_declares_usd.sql
\i /migrations/1172_route_tooling_declares_usd.sql

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM public.tooling_cost_records WHERE id IN ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a2') LOOP
    ASSERT r.cost_currency_basis = 'local' AND r.cost_currency_local = 'USD' AND r.currency = 'USD' AND r.cost_fx_rate_from_local IS NULL,
      'a record the engines wrote is declared as US dollars';
  END LOOP;
  ASSERT (SELECT total_cost FROM public.tooling_cost_records WHERE id = '00000000-0000-0000-0000-0000000000a1') = 0.5021, 'no amount changes';
  ASSERT (SELECT count(*) FROM public.tooling_cost_records
           WHERE id IN ('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000a5',
                        '00000000-0000-0000-0000-0000000000a7', '00000000-0000-0000-0000-0000000000a8')
             AND cost_currency_basis = 'legacy_unverified' AND cost_currency_local IS NULL) = 5,
    'a tool a person typed in, and one not stored as US dollars, stay unverified';
  ASSERT (SELECT cost_currency_basis || ' ' || cost_currency_local || ' ' || cost_fx_rate_from_local FROM public.tooling_cost_records
           WHERE id = '00000000-0000-0000-0000-0000000000a6') = 'converted INR 0.01200000', 'a record declared already is left as it is';
END
$$;

-- ============================================================================
-- Migration 1172: the tooling records the cost engines wrote say what currency they are in
-- ============================================================================
-- A tool an applied route needs (an injection mold, a casting die, forging dies, a hydroform tool and the rest) is priced by the cost
-- engine in US dollars and written as a tooling record marked 'auto_fill_from_scenario:<tool>' in its notes. Until now that record was
-- stored with no declared currency (cost_currency_basis 'legacy_unverified', migration 708), because the service that writes tooling
-- records could not be told one. A part's total is refused whole when any of its inputs is in a currency nobody declared, so every part
-- with a mold or a die had no total written: its BOM showed an older, partial figure, or none.
--
-- The writer now declares the currency (ToolingCostSnapshotService). This does the same for the records it wrote before:
--   every record the engines wrote (notes beginning 'auto_fill_from_scenario:'), stored as US dollars and not yet declared, is declared
--   as what it is: cost_currency_basis 'local', cost_currency_local 'USD'.
-- No amount changes. A tool a person typed in is not touched: its currency was never stated, and it stays unverified. A record of the
-- engines' that is not stored as USD (there is none) is not touched either: it is not what this can vouch for.
-- The parts' totals are computed again when their BOM is next recalculated; nothing is computed here.
-- Idempotent.
-- ============================================================================

UPDATE public.tooling_cost_records
   SET cost_currency_basis     = 'local',
       cost_currency_local     = 'USD',
       cost_fx_rate_from_local = NULL
 WHERE starts_with(notes, 'auto_fill_from_scenario:')
   AND cost_currency_basis = 'legacy_unverified'
   AND currency = 'USD';

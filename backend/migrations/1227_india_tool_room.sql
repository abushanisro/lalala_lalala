-- ============================================================================
-- Migration 1227: India's tool room, for dies and moulds made in India
-- ============================================================================
-- A die-casting die, a forging die, a hydroforming tool, a roll-forming press die and an injection mould are priced from toolmaker
-- hours at a tool shop's rates. The only tool shop on file was the reference's (USA): a die-casting die or a mould made in India
-- was left unpriced, and a forging die, a hydroforming tool and a roll-forming die were priced at the USA rates.
--
-- This stages India's tool room beside the reference's, under keys of its own (digital_factory_settings_india and
-- digital_factory_tool_materials_india), so no reader of the reference's keys can pick it up by accident. The engines choose a
-- location's own tool shop where one is staged (casting/tool-shop.ts: toolShopRowsFor; plastic-reference.ts: toolroomRatesFor).
--
-- The rule for the figures (the user's, set for India tooling prices): a researched Indian figure with its source; where none is
-- published, the reference's figure, and the row says which is which. Every figure is in USD, as the field names say: the rupee
-- figures below at Rs 92.6882 to the dollar (the rate the India inputs were researched at, RBI reference rate of 7 Dec 2026).
--
--   Researched 2026-12-09 (listings and rate charts; Pune as the base):
--     design      Rs 600 an hour   (die and mould design listings Rs 500-650, mould flow Rs 800; a Pune tool designer's loaded cost about Rs 660)
--     machining   Rs 750 an hour   (a blend of tool-room machine rates: die milling, 5-axis, sinker and wire EDM, grinding; one Pune "tool room hour" at Rs 500-650)
--     assembly    Rs 350 an hour   (a Pune tool and die maker's loaded cost; tool-room bench work Rs 110 in 2021)
--     try-out     Rs 1,500 an hour (moulding machine trial listings Rs 700-3,000; machine, setter and toolmaker)
--     EDM         Rs 650 an hour   (tool-room charts: sinker EDM Rs 550-800)
--     gun drill   Rs 625 an hour   (a deep-hole drilling shop's Rs 5,000 a day)
--     CMM         Rs 1,000 an hour (Pune and Chennai inspection listings Rs 800-1,500)
--     hardening and tempering Rs 18 a kg (listings Rs 12-30); stress relief Rs 10 a kg (normalising listings Rs 6-15)
--     tool steel: P20 Rs 180 a kg (listings Rs 105-290), H13 Rs 225 a kg (Rs 170-330), mild steel (AISI 1020) Rs 55 a kg
--   The reference's figure, none researched: the EDM electrode material prices, the mark-up and overhead rates, the tolerance
--   factors, and the prices of AISI 4140, aluminium 7075, epoxy and UNS S42000.
--
-- Checked against whole-tool prices in India: at these rates a 250 kg single-cavity P20 mould comes to about Rs 2.8 lakh; listed
-- prices for such moulds run Rs 2-4 lakh.
--
-- Idempotent: running it again rewrites the two rows from the reference's as they then are.
-- ============================================================================

INSERT INTO public.machining_reference_data (category, source_region, source_version, key, value, unit_type, notes, raw)
SELECT u.category, 'India', u.source_version, 'digital_factory_settings_india', u.value, u.unit_type,
       'India''s tool room (Pune base), researched 2026-12-09: design, machining, assembly, try-out, EDM, gun drilling, CMM, heat treatment and stress relief are Indian figures in USD at Rs 92.6882; every other field is the reference tool shop''s (USA). See migration 1227.',
       u.raw || jsonb_build_object('rows', (
         SELECT jsonb_agg(CASE WHEN r ->> 'name' = 'Default' THEN r || jsonb_build_object(
                    'designRateUsdPerHr',       round(600  / 92.6882, 4),
                    'machiningRateUsdPerHr',    round(750  / 92.6882, 4),
                    'assemblyRateUsdPerHr',     round(350  / 92.6882, 4),
                    'tryoutRateUsdPerHr',       round(1500 / 92.6882, 4),
                    'edmRateUsdPerHr',          round(650  / 92.6882, 4),
                    'gunDrillRateUsdPerHr',     round(625  / 92.6882, 4),
                    'cmMrateUsdPerHr',          round(1000 / 92.6882, 4),
                    'heatTreatRateUsdPerKg',    round(18   / 92.6882, 4),
                    'stressReliefRateUsdPerKg', round(10   / 92.6882, 4),
                    'description',              'India tool room, researched 2026-12-09')
                  ELSE r END ORDER BY ord)
           FROM jsonb_array_elements(u.raw -> 'rows') WITH ORDINALITY AS t(r, ord)))
  FROM public.machining_reference_data u
 WHERE u.category = 'lookup_table' AND u.source_region = 'USA' AND u.source_version = '2026-Plastic' AND u.key = 'digital_factory_settings_usa'
ON CONFLICT (category, source_region, source_version, key) DO UPDATE SET raw = EXCLUDED.raw, notes = EXCLUDED.notes, value = EXCLUDED.value, unit_type = EXCLUDED.unit_type;

INSERT INTO public.machining_reference_data (category, source_region, source_version, key, value, unit_type, notes, raw)
SELECT u.category, 'India', u.source_version, 'digital_factory_tool_materials_india', u.value, u.unit_type,
       'India''s tool steel prices, researched 2026-12-09 (stockholder listings): AISI P20, AISI H13 and AISI 1020 are Indian prices in USD at Rs 92.6882; every other material and field is the reference tool shop''s (USA). See migration 1227.',
       u.raw || jsonb_build_object('rows', (
         SELECT jsonb_agg(CASE r ->> 'name'
                    WHEN 'AISI P20'  THEN r || jsonb_build_object('materialCostUsdPerKg', round(180 / 92.6882, 4))
                    WHEN 'AISI H13'  THEN r || jsonb_build_object('materialCostUsdPerKg', round(225 / 92.6882, 4))
                    WHEN 'AISI 1020' THEN r || jsonb_build_object('materialCostUsdPerKg', round(55  / 92.6882, 4))
                    ELSE r END ORDER BY ord)
           FROM jsonb_array_elements(u.raw -> 'rows') WITH ORDINALITY AS t(r, ord)))
  FROM public.machining_reference_data u
 WHERE u.category = 'lookup_table' AND u.source_region = 'USA' AND u.source_version = '2026-Plastic' AND u.key = 'digital_factory_tool_materials_usa'
ON CONFLICT (category, source_region, source_version, key) DO UPDATE SET raw = EXCLUDED.raw, notes = EXCLUDED.notes, value = EXCLUDED.value, unit_type = EXCLUDED.unit_type;

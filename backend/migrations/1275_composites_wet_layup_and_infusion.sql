-- ============================================================================
-- Migration 1275: wet layup and resin infusion: dry fabrics, epoxies, their process rates and the infusion consumables
-- ============================================================================
-- Every composite part gets a wet layup and a resin infusion route (the user's choice, 2026-12-18), laid with the same fibre's dry
-- fabric and an epoxy and cured in an oven. memory/Composites holds prepregs only. Researched, each figure with its source:
--   Raw Materials   carbon and E-glass dry woven fabric (form Fabric, fibre density) and an infusion and a laminating epoxy (form Resin)
--   tblWetLayupInfusion   wet layup 3.45 m2/h (Skramstad 1999); dry layup, infusion preparation and debag rates (WISDEM blade cost model);
--                         fibre volume fraction 0.32 wet, 0.51 infused; flow medium permeability 1.7e-9 m2 (Lionetto 2020) for the
--                         Darcy fill time
--   tblBagConsumablePrices  flow medium and spiral tube, India (IndiaMART) and USA
-- Idempotent: each row added only while it is absent. Listed in REFERENCE_DATA.json.
-- ============================================================================

WITH src(name, grade, cost, cost_usa, cost_units, base_cost, cost_india, density_kg_m3, basis) AS (VALUES
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$Generic Carbon - Dry Woven Fabric - Plain 193gsm$str$, 127.15, 127.15, $str$Cost per Sq Meter$str$, 24.54, 70.07, NULL, $str$USA: US Composites 5.7 oz carbon plain 50 in, 28.50 USD/yd at 20+ yd = 24.54 USD/m2 (uscomposites.com/carbonpage.html); India: Funique 3K twill 200 gsm Rs 1299/m2 (IndiaMART), per kg at 92.6882 INR/USD; fibre density 1.76 g/cm3 Toray T300 data sheet; accessed 2026-12-18$str$),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$Generic Glass - Dry Woven Fabric - 7781 302gsm$str$, 48.34, 48.34, $str$Cost per Sq Meter$str$, 14.5987, 1.02, NULL, $str$USA: Fiberglass Supply E-glass 7781 8.9 oz 50 in, 16.93 USD per linear yd = 14.6 USD/m2; India: Prisha E-glass woven roving 400 gsm Rs 95/kg (IndiaMART, a coarser weave: derived); fibre density 2.55 g/cm3 (Owens Corning, from a search snippet); accessed 2026-12-18$str$),
  ($str$Epoxy - Infusion Resin$str$, $str$Generic Epoxy - Infusion Resin$str$, 32.96, 32.96, $str$Cost per KG$str$, 32.96, 5.12, 1140, $str$USA: PRO-SET INF-114 4.2 gal 559.99 USD + INF-211 1.4 gal 199.99 USD (Rock West) over their mass at 1.14 and 0.93 g/cm3 = 32.96 USD/kg; India: no infusion epoxy listed, laminating epoxy Rs 450-500/kg (IndiaMART), Rs 475; viscosity 245 cP at 25 C, cured density 1.14 (Gougeon INF-114/211 TDS); cure 8 h at 49 C after room-temperature gel (TDS, search snippet), ramp 2 C/min as the other composites materials; accessed 2026-12-18$str$),
  ($str$Epoxy - Laminating Resin$str$, $str$Generic Epoxy - Laminating Resin$str$, 23.52, 23.52, $str$Cost per KG$str$, 23.52, 5.12, 1160, $str$USA: PRO-SET LAM-125 4.2 gal 429.99 USD (Rock West) over its mass at 1.15 g/cm3 = 23.51 USD/kg, the hardener's price not found; India: laminating epoxy Rs 450-500/kg (IndiaMART), Rs 475; viscosity 475 mPa.s at 25 C, cured density 1.16 (Wessex LAM-125/226 TDS); cure as the infusion resin; accessed 2026-12-18$str$)
)
INSERT INTO raw_materials (id, name, grade, material_group, material_type, cut_code, cost, cost_usa, cost_units, base_cost_per_unit_usd,
                           cost_india, density_kg_m3, currency, purchase_uom, price_source, data_source, is_global, country_code,
                           regrinding, yield_factor, scrap_factor)
SELECT gen_random_uuid(), s.name, s.grade, 'Composites', 'Composites', 60, s.cost, s.cost_usa, s.cost_units, s.base_cost,
       s.cost_india, s.density_kg_m3, 'USD', 'kg', 'RESEARCHED', s.basis, false, 'GL', false, 0.85, 0.05
FROM src s
WHERE NOT EXISTS (SELECT 1 FROM raw_materials r WHERE r.name = s.name AND r.material_group = 'Composites');

WITH props(name, key, num, txt, unit) AS (VALUES
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$material_form$str$, NULL, $str$Fabric$str$, NULL),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$material_utilization$str$, 85, NULL, $str$%$str$),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$deformation_average_angle$str$, 22.5, NULL, $str$deg$str$),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$deformation_limit_angle$str$, 30, NULL, $str$deg$str$),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$deformation_warning_angle$str$, 15, NULL, $str$deg$str$),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$can_hlu$str$, NULL, $str$true$str$, NULL),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$can_atl$str$, NULL, $str$false$str$, NULL),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$can_afp$str$, NULL, $str$false$str$, NULL),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$areal_weight$str$, 193, NULL, $str$g / m^2$str$),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$material_width$str$, 1270, NULL, $str$mm$str$),
  ($str$Carbon - Dry Woven Fabric - Plain 193gsm$str$, $str$fibre_density$str$, 1.76, NULL, $str$g / cm^3$str$),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$material_form$str$, NULL, $str$Fabric$str$, NULL),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$material_utilization$str$, 85, NULL, $str$%$str$),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$deformation_average_angle$str$, 22.5, NULL, $str$deg$str$),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$deformation_limit_angle$str$, 30, NULL, $str$deg$str$),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$deformation_warning_angle$str$, 15, NULL, $str$deg$str$),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$can_hlu$str$, NULL, $str$true$str$, NULL),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$can_atl$str$, NULL, $str$false$str$, NULL),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$can_afp$str$, NULL, $str$false$str$, NULL),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$areal_weight$str$, 302, NULL, $str$g / m^2$str$),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$material_width$str$, 1270, NULL, $str$mm$str$),
  ($str$Glass - Dry Woven Fabric - 7781 302gsm$str$, $str$fibre_density$str$, 2.55, NULL, $str$g / cm^3$str$),
  ($str$Epoxy - Infusion Resin$str$, $str$material_form$str$, NULL, $str$Resin$str$, NULL),
  ($str$Epoxy - Infusion Resin$str$, $str$resin_use$str$, NULL, $str$infusion$str$, NULL),
  ($str$Epoxy - Infusion Resin$str$, $str$viscosity_mpas$str$, 245, NULL, $str$mPa.s$str$),
  ($str$Epoxy - Infusion Resin$str$, $str$cure_hold_temperature$str$, 49, NULL, $str$°C$str$),
  ($str$Epoxy - Infusion Resin$str$, $str$cure_dwell_time$str$, 480, NULL, $str$min$str$),
  ($str$Epoxy - Infusion Resin$str$, $str$cure_temperature_ramp_up_rate$str$, 2, NULL, $str$°C / min$str$),
  ($str$Epoxy - Infusion Resin$str$, $str$cure_temperature_ramp_down_rate$str$, 2, NULL, $str$°C / min$str$),
  ($str$Epoxy - Laminating Resin$str$, $str$material_form$str$, NULL, $str$Resin$str$, NULL),
  ($str$Epoxy - Laminating Resin$str$, $str$resin_use$str$, NULL, $str$laminating$str$, NULL),
  ($str$Epoxy - Laminating Resin$str$, $str$viscosity_mpas$str$, 475, NULL, $str$mPa.s$str$),
  ($str$Epoxy - Laminating Resin$str$, $str$cure_hold_temperature$str$, 49, NULL, $str$°C$str$),
  ($str$Epoxy - Laminating Resin$str$, $str$cure_dwell_time$str$, 480, NULL, $str$min$str$),
  ($str$Epoxy - Laminating Resin$str$, $str$cure_temperature_ramp_up_rate$str$, 2, NULL, $str$°C / min$str$),
  ($str$Epoxy - Laminating Resin$str$, $str$cure_temperature_ramp_down_rate$str$, 2, NULL, $str$°C / min$str$)
)
INSERT INTO raw_material_properties (raw_material_id, property_key, value_num, value_text, unit, source_version)
SELECT r.id, p.key, p.num, p.txt, p.unit, '2026-Composites'
FROM props p
JOIN raw_materials r ON r.name = p.name AND r.material_group = 'Composites'
ON CONFLICT (raw_material_id, property_key) DO NOTHING;

INSERT INTO machining_reference_data (category, source_region, source_version, key, value, unit_type, notes, raw)
SELECT 'lookup_table', 'USA', '2026-Composites', 'tblWetLayupInfusion', '16', NULL,
       'Wet layup and resin infusion rates and the Darcy fill inputs, each with its source (migration 1275)', '{"rows": [{"Key": "Wet Layup Rate", "Value": 3.45, "Unit": "m2/h", "Source": "Skramstad, MSU 1999 / SAND2000-1425, Table 16: a 510 x 810 mm plate wet laid in 44 min for 6 layers and 57 min for 8, about 3.4-3.5 m2 of fabric per hour", "URL": "https://www.montana.edu/composites/documents/Jon%20Skramstad%20thesis.pdf", "Accessed": "2026-12-18"}, {"Key": "Dry Fabric Layup Rate", "Value": 8, "Unit": "m2/h", "Source": "WISDEM blade cost model (NREL/TP-5000-73585), dry fabric layup, root, per person", "URL": "https://github.com/WISDEM/WISDEM/blob/master/wisdem/rotorse/blade_cost.py", "Accessed": "2026-12-18"}, {"Key": "Peel Ply Rate", "Value": 20, "Unit": "m2/h", "Source": "WISDEM, peel ply per person", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Flow Medium Rate", "Value": 10, "Unit": "m2/h", "Source": "WISDEM, flow medium per person", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Flow Medium Coverage", "Value": 0.85, "Unit": "", "Source": "WISDEM, flow medium coverage of the area", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Feed Line Rate", "Value": 7.5, "Unit": "m/h", "Source": "WISDEM, feed line per person", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Vacuum Line Rate", "Value": 20, "Unit": "m/h", "Source": "WISDEM, vacuum line per person", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Tack Tape Rate", "Value": 90, "Unit": "m/h", "Source": "WISDEM, tack tape per person", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Vacuum Bag Rate", "Value": 7.5, "Unit": "m2/h", "Source": "WISDEM, vacuum bag per person", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Pull Vacuum Rate", "Value": 45, "Unit": "m2/h", "Source": "WISDEM, pull vacuum", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Leak Check Rate", "Value": 30, "Unit": "m/h", "Source": "WISDEM, leak check", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Debag Rate", "Value": 20, "Unit": "m2/h", "Source": "WISDEM, debag", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Wet Layup Fibre Volume Fraction", "Value": 0.32, "Unit": "", "Source": "Skramstad Table 15: hand layup Vf 30.5-34.3%", "URL": "", "Accessed": "2026-12-18"}, {"Key": "Infusion Fibre Volume Fraction", "Value": 0.51, "Unit": "", "Source": "Materials 15(15):5279 (2022): T300 vacuum infusion with Resinflow, Vf set at 51% +/- 3%", "URL": "https://www.mdpi.com/1996-1944/15/15/5279", "Accessed": "2026-12-18"}, {"Key": "Flow Medium Permeability", "Value": 1.7e-09, "Unit": "m2", "Source": "Lionetto et al., Materials 13(21):4800 (2020), Table 1: Airtech Resinflow 90 HT, K1 = K2 = 1700 um2", "URL": "https://www.mdpi.com/1996-1944/13/21/4800", "Accessed": "2026-12-18"}, {"Key": "Infusion Pressure", "Value": 100000, "Unit": "Pa", "Source": "full vacuum, about 1 bar of driving pressure", "URL": "", "Accessed": "2026-12-18"}]}'::jsonb
WHERE NOT EXISTS (
  SELECT 1 FROM machining_reference_data WHERE source_version = '2026-Composites' AND key = 'tblWetLayupInfusion'
);

UPDATE machining_reference_data m
SET raw = jsonb_set(m.raw, '{rows}', (m.raw->'rows') || added.rows), value = (jsonb_array_length(m.raw->'rows') + jsonb_array_length(added.rows))::text,
    notes = concat_ws('; ', m.notes, 'flow medium and spiral tube added by migration 1275')
FROM (
  SELECT jsonb_agg(n.r) AS rows
  FROM machining_reference_data t, jsonb_array_elements('[{"Location": "India", "Item": "Flow Medium", "Unit": "m2", "Price": 60, "Currency": "INR", "Seller": "Hayael Aerospace India (IndiaMART)", "Product": "HDPE infusion mesh, 160 gsm, 1500 mm", "URL": "https://m.indiamart.com/impcat/plastic-mesh.html", "Accessed": "2026-12-18", "Note": ""}, {"Location": "India", "Item": "Spiral Tube", "Unit": "m", "Price": 65, "Currency": "INR", "Seller": "Hayael Aerospace India (IndiaMART)", "Product": "PP spiral tube, 10/12 mm", "URL": "https://m.indiamart.com/impcat/spiral-tube.html", "Accessed": "2026-12-18", "Note": ""}, {"Location": "USA", "Item": "Flow Medium", "Unit": "m2", "Price": 6.93, "Currency": "USD", "Seller": "Fiberglass Supply", "Product": "Resinflow 60 flow media, 60 in", "URL": "https://fiberglasssupply.com/vacuum-bagging-supplies/breather-and-flow-media/", "Accessed": "2026-12-18", "Note": "9.66 USD per linear yard of 60 in"}, {"Location": "USA", "Item": "Spiral Tube", "Unit": "m", "Price": 1.94, "Currency": "USD", "Seller": "Rock West Composites", "Product": "Spiral wrap 0.375 in ID (SPIRAL-375)", "URL": "https://www.rockwestcomposites.com/spiral-375.html", "Accessed": "2026-12-18", "Note": "0.59 USD/ft at 100+ ft"}]'::jsonb) AS n(r)
  WHERE t.source_version = '2026-Composites' AND t.key = 'tblBagConsumablePrices'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.raw->'rows') e WHERE e->>'Item' = n.r->>'Item' AND e->>'Location' = n.r->>'Location')
) added
WHERE m.source_version = '2026-Composites' AND m.key = 'tblBagConsumablePrices' AND added.rows IS NOT NULL;

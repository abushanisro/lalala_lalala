-- ============================================================================
-- Migration 1179: vacuum casting reference data, every row with its source
-- ============================================================================
-- Vacuum casting (polyurethane cast under vacuum in a silicone mould made around a master pattern) is how a few tens of plastic
-- parts are made without an injection mould. The reference export (memory/) has no data for it at all: its "Casting" is metal
-- only. A pack sent for quotation as vacuum castings therefore had nothing to be costed from, and was costed as a metal casting.
-- The project owner's decision of 2026-12-01: vacuum casting becomes a costed process of Plastic Molding, its reference data
-- researched from published sources, every figure with its source on its row, for the USA and India.
--
-- This migration stages what is PUBLISHED, and nothing else. Each value was read from the page or data sheet named on its row on
-- 2026-12-01. What no source publishes (the minutes of each manual step, the silicone wall around the master, the machines' prices
-- in the USA) is not here: it arrives with the calculators that use it, marked as an estimate with how it was reached.
--
--   1. Six casting resins, one of each kind a thermoplastic part is imitated with (raw_materials, material class Plastic & Rubber,
--      read by every organization): the cured density, the time in the mould at 70 °C (longer for a wall under 3 mm where the
--      sheet says so), the pot life, the largest casting thickness and the flame rating, from each product's own data sheet; with
--      the flag process_compatibility_can_vc and the three moulding flags false (raw_material_properties), so a casting resin is
--      offered for vacuum casting and for nothing else.
--        Price, India: 3,000 INR/kg, one seller's list price for five vacuum casting resins of different kinds (Aad Solutech,
--          Noida, on IndiaMART), converted at the active USD -> INR rate of exchange_rates when the migration runs.
--        Price, USA: 68.50 USD/kg. No list price of a vacuum casting resin is published in the USA. This is the middle of the one
--          published range, 42 to 95 USD/kg for engineering polyurethane casting resins (XC Machining, cost guide 2026). It is an
--          estimate and each row says so; a supplier's quotation replaces it.
--   2. The process figures (machining_reference_data, source version 2026-VacuumCasting): the mould temperature, the wall under
--      which a casting stays longer in the mould, degassing and mixing times, the silicone's density, cure time and price in the
--      USA and India, and the largest mould and casting.
--   3. Three lookup tables: how many castings a silicone mould gives by the part's complexity; which resin imitates which
--      thermoplastic; and the published cost ranges a result can be checked against.
--
-- Machines and the process catalogue rows are not here: they belong to the calculators that read them.
--
-- Idempotent: every row is matched by its key (a resin by its name among the rows no organization owns) and set again.
-- Post-checked. Requires exchange_rates (migration 803) with an active USD -> INR rate.
-- ============================================================================

DO $vc$
DECLARE
  inr_per_usd numeric;
  item jsonb;
  resin_id uuid;
  prop record;
  -- The one published range of resin prices in the USA, and its middle.
  usa_resin_usd_per_kg constant numeric := 68.50;
  india_resin_inr_per_kg constant numeric := 3000;
  version constant text := '2026-VacuumCasting';
  n integer;
BEGIN
  SELECT rate INTO inr_per_usd FROM exchange_rates
   WHERE from_currency = 'USD' AND to_currency = 'INR' AND is_active ORDER BY effective_date DESC LIMIT 1;
  IF inr_per_usd IS NULL OR inr_per_usd <= 0 THEN RAISE EXCEPTION 'vacuum casting reference data: no active USD -> INR rate in exchange_rates'; END IF;

  -- --------------------------------------------------------------------------
  -- 1. The process figures.
  -- --------------------------------------------------------------------------
  FOR item IN SELECT * FROM jsonb_array_elements($json$[
    {"region": "USA", "key": "vcMouldTempC", "value": "70", "unit": "°C",
     "notes": "Temperature of the silicone mould when the resin is cast and while it cures.",
     "source": "Sika PX 223 HT technical data sheet (Feb 19 2021): \"Cast in a mold pre-heated at 158°F (70°C) minimum.\" Renishaw, Vacuum casting systems brochure: \"the casting is cured at 70 °C\".",
     "url": "https://usa.sika.com/dam/media/us/industry/resins/advanced-resins-sds-tds/casting-systems-polyurethanes-silicones/TDS%20-%20PX%20223%20HT_US_REV_01_11_13_2022.pdf"},
    {"region": "USA", "key": "vcThinWallMm", "value": "3", "unit": "mm",
     "notes": "A casting whose wall is thinner than this stays in the mould for the resin's longer time (it holds less of its own heat).",
     "source": "SikaBiresin PX331 product data sheet (08-2026): demolding time \"thickness > 3 mm at 70 °C 45 minutes\", \"thickness < 3 mm at 70 °C 75 minutes\".",
     "url": "https://deu.sika.com/dms/getdocument.get/52ae7769-caa0-4f6e-ae52-ec8f4115c2d4/sikabiresin-px331.pdf"},
    {"region": "USA", "key": "vcDegasMin", "value": "10", "unit": "min",
     "notes": "Time the two resin components are held under vacuum, apart, before they are mixed. Machine time: nobody attends it.",
     "source": "SikaBiresin PX331 product data sheet (08-2026): \"Both components shall be evacuated separately for 10 minutes.\" SikaBiresin PX840 (08-2026): 5 to 10 minutes.",
     "url": "https://deu.sika.com/dms/getdocument.get/52ae7769-caa0-4f6e-ae52-ec8f4115c2d4/sikabiresin-px331.pdf"},
    {"region": "USA", "key": "vcMixMin", "value": "2", "unit": "min",
     "notes": "Time the two components are mixed under vacuum before the pour, within the resin's pot life.",
     "source": "SikaBiresin PX840 product data sheet (08-2026): mixed in the vacuum machine for at least 2 minutes; PX331: \"at least for 1 minute, considering the pot life\".",
     "url": "https://deu.sika.com/dms/getdocument.get/ecc5ec63-3e5f-43a3-abbe-49754a3df643/sikabiresin-px840.pdf"},
    {"region": "USA", "key": "vcSiliconeDensityKgM3", "value": "1120", "unit": "kg/m³",
     "notes": "Density of the platinum-cure silicone a mould is made of.",
     "source": "Smooth-On Mold Star 30 (platinum silicone, 30 Shore A): specific gravity 1.12 g/cc.",
     "url": "https://smooth-on.com/products/mold-star-30"},
    {"region": "USA", "key": "vcSiliconeCureHr", "value": "6", "unit": "h",
     "notes": "Time a poured mould cures before it is cut open, at room temperature. Nobody attends it.",
     "source": "Smooth-On Mold Star 30: pot life 45 minutes, cure time 6 hours.",
     "url": "https://smooth-on.com/products/mold-star-30"},
    {"region": "USA", "key": "vcSiliconePricePerKg", "value": "28.89", "unit": "USD/kg",
     "notes": "List price of mould silicone in the USA: 230.56 USD for the gallon unit of 17.6 lb (7.98 kg).",
     "source": "Smooth-On Mold Star 30, gallon unit 230.56 USD (shop.smooth-on.com, read 2026-12-01); unit weight 17.6 lbs / 7.98 kg (smooth-on.com).",
     "url": "https://shop.smooth-on.com/platinum-cure-silicone-rubber/mold-star-trade-series/mold-star-trade-15-16-and-30"},
    {"region": "India", "key": "vcSiliconePricePerKg", "value": "1300", "unit": "INR/kg",
     "notes": "List price of mould silicone in India: a clear, low-viscosity platinum-cure RTV-2. Other platinum mould grades on the same listing: 950 to 1,400 INR/kg.",
     "source": "Fortisil 20A Clear LV Platinum Cure Liquid Silicone Rubber RTV2, Fortius Marketing LLP, Pune, 1,300 INR/kg (IndiaMART, read 2026-12-01).",
     "url": "https://m.indiamart.com/impcat/liquid-silicone-rubber.html"},
    {"region": "USA", "key": "vcMaxMouldLengthMm", "value": "500", "unit": "mm",
     "notes": "Longest side of a silicone mould a vacuum casting machine usually takes.",
     "source": "Formlabs, Guide to Vacuum Casting (2023): \"mold sizes of roughly 50 cm (20 inches) for the longest dimension, and casting weight up to 1.5kg\".",
     "url": "https://formlabs.com/blog/vacuum-casting-urethane-casting-polyurethane-casting/"},
    {"region": "USA", "key": "vcMaxCastingKg", "value": "1.5", "unit": "kg",
     "notes": "Heaviest casting a vacuum casting machine usually pours.",
     "source": "Formlabs, Guide to Vacuum Casting (2023): \"casting weight up to 1.5kg (3.3 lbs)\".",
     "url": "https://formlabs.com/blog/vacuum-casting-urethane-casting-polyurethane-casting/"},
    {"region": "USA", "key": "vcMinWallMm", "value": "1", "unit": "mm",
     "notes": "Thinnest wall a vacuum casting fills. The usual range is 1.5 to 4 mm.",
     "source": "Formlabs, Guide to Vacuum Casting (2023): wall thickness \"1.5 mm - 4 mm\", absolute minimum 1 mm. XC Machining (2026): \"1.5–6 mm preferred\".",
     "url": "https://formlabs.com/blog/vacuum-casting-urethane-casting-polyurethane-casting/"},
    {"region": "USA", "key": "vcToleranceMm", "value": "0.15", "unit": "mm",
     "notes": "Dimensional accuracy a vacuum casting usually holds.",
     "source": "XC Machining, Vacuum casting cost guide 2026: \"±0.15 mm is typical, not ±0.02 mm\".",
     "url": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"}
  ]$json$::jsonb) LOOP
    INSERT INTO machining_reference_data (category, source_region, source_version, key, value, unit_type, notes, raw)
    VALUES ('variable', item->>'region', version, item->>'key', item->>'value', item->>'unit', item->>'notes',
      jsonb_build_object('variableName', item->>'key', 'stringValue', item->>'value', 'unitTypeName', item->>'unit', 'notes', item->>'notes',
        'source', item->>'source', 'sourceUrl', item->>'url', 'basis', 'published', 'readOn', '2026-12-01'))
    ON CONFLICT (category, source_region, source_version, key)
    DO UPDATE SET value = EXCLUDED.value, unit_type = EXCLUDED.unit_type, notes = EXCLUDED.notes, raw = EXCLUDED.raw, imported_at = now();
  END LOOP;

  -- --------------------------------------------------------------------------
  -- 2. The lookup tables.
  -- --------------------------------------------------------------------------
  FOR item IN SELECT * FROM jsonb_array_elements($json$[
    {"key": "vcMouldLife", "notes": "Castings one silicone mould gives before it is replaced, by the part's complexity.", "rows": [
      {"Complexity": "Simple", "Castings Per Mould": 30, "Low": 25, "High": 35,
       "Applies To": "A shallow part with no deep undercut and no sharp inside corner.",
       "source": "XC Machining, Vacuum casting cost guide 2026: simple shallow parts reach 25–35 parts a mould.", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"},
      {"Complexity": "Average", "Castings Per Mould": 25, "Low": 15, "High": 35,
       "Applies To": "A part between the two.",
       "source": "XC Machining 2026: \"silicone mold life is 15–35 parts before degradation\". LKprototype (2026): RTV moulds \"usually last for 20 to 25 casts\".", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"},
      {"Complexity": "Complex", "Castings Per Mould": 18, "Low": 15, "High": 22,
       "Applies To": "Deep undercuts, sharp corners or thin walls; and a resin that is hard on silicone (flame retardant, clear).",
       "source": "XC Machining 2026: complex parts with deep undercuts or sharp corners, or aggressive resins, 15–22 parts a mould. LKprototype (2026): complex parts \"often get only 15 to 25 parts\".", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"}
    ]},
    {"key": "vcResinForThermoplastic", "notes": "The casting resin that imitates a thermoplastic, by the material type of the part's drawing or grade. A part that must be UL 94 V-0 takes the flame retardant resin whatever its plastic.", "rows": [
      {"Material Type": "ABS", "Resin": "Vacuum Casting PU, ABS-like Heat Resistant (Sika PX 223 HT)", "basis": "Sika: properties \"close to those of thermoplastics\"; listed as PC-ABS-like by Xometry."},
      {"Material Type": "SAN", "Resin": "Vacuum Casting PU, ABS-like Heat Resistant (Sika PX 223 HT)", "basis": "A styrenic, as ABS."},
      {"Material Type": "Polystyrene", "Resin": "Vacuum Casting PU, ABS-like Heat Resistant (Sika PX 223 HT)", "basis": "A styrenic, as ABS."},
      {"Material Type": "Nylon", "Resin": "Vacuum Casting PU, ABS-like Heat Resistant (Sika PX 223 HT)", "basis": "HLH Rapid material list: PX223 \"Similar to PA\"."},
      {"Material Type": "Polyamide", "Resin": "Vacuum Casting PU, ABS-like Heat Resistant (Sika PX 223 HT)", "basis": "HLH Rapid material list: PX223 \"Similar to PA\"."},
      {"Material Type": "Polycarbonate", "Resin": "Vacuum Casting PU, PC-like (PX 520)", "basis": "HLH Rapid material list: PX520 \"Similar to PC\"."},
      {"Material Type": "Polypropylene", "Resin": "Vacuum Casting PU, PP-like (SikaBiresin PX205)", "basis": "Sika: \"mechanical properties close to those of thermoplastics like polypropylene and HDPE\"."},
      {"Material Type": "Polyethylene", "Resin": "Vacuum Casting PU, PP-like (SikaBiresin PX205)", "basis": "Sika: \"mechanical properties close to those of thermoplastics like polypropylene and HDPE\"."},
      {"Material Type": "TPO", "Resin": "Vacuum Casting PU, PP-like (SikaBiresin PX205)", "basis": "A polyolefin, as polypropylene."},
      {"Material Type": "Acrylic", "Resin": "Vacuum Casting PU, Clear (SikaBiresin PX522)", "basis": "Sika: \"Vacuum casting polyurethane for transparent prototypes\"."},
      {"Material Type": "TPU", "Resin": "Vacuum Casting PU, Rubber-like 95 Shore A (SikaBiresin PX840)", "basis": "Sika: soft polyurethane, 25 to 95 Shore A by the amount of extender."},
      {"Material Type": "TPE", "Resin": "Vacuum Casting PU, Rubber-like 95 Shore A (SikaBiresin PX840)", "basis": "Sika: soft polyurethane, 25 to 95 Shore A by the amount of extender."},
      {"Material Type": "TPV", "Resin": "Vacuum Casting PU, Rubber-like 95 Shore A (SikaBiresin PX840)", "basis": "Sika: soft polyurethane, 25 to 95 Shore A by the amount of extender."},
      {"Material Type": "*", "Flame Rating": "UL94 V-0", "Resin": "Vacuum Casting PU, Flame Retardant V-0 (SikaBiresin PX331)", "basis": "Sika PX331 product data sheet: \"UL 94 flammability rating: V-0 at 3 mm\"."}
    ]},
    {"key": "vcPublishedRanges", "notes": "What suppliers publish for vacuum casting: a result outside these ranges deserves a second look. Check values only: no cost is computed from them.", "rows": [
      {"What": "Labour a casting (pour, demould, trim, finish)", "Low": 8, "High": 22, "Unit": "USD/part", "source": "XC Machining, Vacuum casting cost guide 2026.", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"},
      {"What": "Silicone mould", "Low": 200, "High": 1000, "Unit": "USD/mould", "source": "Formlabs, Guide to Vacuum Casting (2023); HLH Rapid. XC Machining 2026 gives 680 to 2,800 USD for the mould setup.", "sourceUrl": "https://formlabs.com/blog/vacuum-casting-urethane-casting-polyurethane-casting/"},
      {"What": "Master pattern", "Low": 80, "High": 650, "Unit": "USD", "source": "XC Machining, Vacuum casting cost guide 2026.", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"},
      {"What": "Casting of a 50 g housing", "Low": 35, "High": 85, "Unit": "USD/part", "source": "XC Machining, Vacuum casting cost guide 2026.", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"},
      {"What": "Engineering polyurethane casting resin", "Low": 42, "High": 95, "Unit": "USD/kg", "source": "XC Machining, Vacuum casting cost guide 2026.", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"},
      {"What": "Castings a mould a day", "Low": 4, "High": 8, "Unit": "parts/day", "source": "XC Machining, Vacuum casting cost guide 2026: \"typically 4–8 parts per day per mold\".", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"},
      {"What": "Time a casting", "Low": 2, "High": 4, "Unit": "h", "source": "XC Machining 2026: \"typical 2–4 hours per casting (most of which is unattended cure time)\".", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"},
      {"What": "Quantity above which an aluminium injection mould is cheaper", "Low": 60, "High": 100, "Unit": "parts", "source": "XC Machining, Vacuum casting cost guide 2026.", "sourceUrl": "https://xcmachining.com/vacuum-casting-cost-guide-2026/"}
    ]}
  ]$json$::jsonb) LOOP
    INSERT INTO machining_reference_data (category, source_region, source_version, key, value, unit_type, notes, raw)
    VALUES ('lookup_table', 'USA', version, item->>'key', NULL, NULL, item->>'notes', jsonb_build_object('rows', item->'rows', 'basis', 'published', 'readOn', '2026-12-01'))
    ON CONFLICT (category, source_region, source_version, key)
    DO UPDATE SET notes = EXCLUDED.notes, raw = EXCLUDED.raw, imported_at = now();
  END LOOP;

  -- --------------------------------------------------------------------------
  -- 3. The casting resins. A stock form with none of the words "resin", "powder" or "wax": those mark 3D-printing feedstock
  --    (raw-materials/material-moldability.ts), which a casting resin is not.
  -- --------------------------------------------------------------------------
  FOR item IN SELECT * FROM jsonb_array_elements($json$[
    {"name": "Vacuum Casting PU, Flame Retardant V-0 (SikaBiresin PX331)", "product": "SikaBiresin PX331", "imitates": "Filled ABS, flame retardant",
     "density": 1.35, "demould": 45, "demouldThin": 75, "potLife": 6, "maxThickness": 5, "hardness": "86 Shore D", "flame": "UL 94 V-0 at 3 mm",
     "source": "SikaBiresin PX331 product data sheet, version 01.01 (08-2026): density cured 1.35 kg/l; demolding time 45 minutes over 3 mm and 75 minutes under 3 mm at 70 °C; pot life 6 minutes (200 g at 23 °C); maximum casting thickness 5 mm; \"UL 94 flammability rating: V-0 at 3 mm\".",
     "url": "https://deu.sika.com/dms/getdocument.get/52ae7769-caa0-4f6e-ae52-ec8f4115c2d4/sikabiresin-px331.pdf"},
    {"name": "Vacuum Casting PU, ABS-like Heat Resistant (Sika PX 223 HT)", "product": "Sika PX 223 HT", "imitates": "ABS, PC-ABS; heat resistant (Tg 120 °C)",
     "density": 1.14, "demould": 60, "demouldThin": null, "potLife": 6, "maxThickness": 10, "hardness": "80 Shore D", "flame": null,
     "source": "Sika PX 223 HT technical data sheet (Feb 19 2021, version 01/2021): specific gravity cured 1.14; \"Allow to cure 45 to 70 minutes at 158°F (70°C) before demolding\" (the product page: 60 minutes at 3 mm, 70 °C); pot life 6 - 7 minutes (90 gram mass); maximal casting thickness 5 - 10 mm.",
     "url": "https://usa.sika.com/dam/media/us/industry/resins/advanced-resins-sds-tds/casting-systems-polyurethanes-silicones/TDS%20-%20PX%20223%20HT_US_REV_01_11_13_2022.pdf"},
    {"name": "Vacuum Casting PU, PC-like (PX 520)", "product": "PX 520", "imitates": "Polycarbonate (Tg over 120 °C)",
     "density": 1.15, "demould": 70, "demouldThin": null, "potLife": 7, "maxThickness": null, "hardness": "80 Shore D", "flame": null,
     "source": "HLH Rapid, Vacuum Casting Material List and Spec Sheets (2022), PX520 \"Similar to PC\": density of cured mixing at 23 °C 1.15; time before demolding at 70 °C 70 min; pot life (25 °C) 7 min; 80 Shore D; glass transition temperature over 120 °C.",
     "url": "https://hlhrapid.com/wp-content/uploads/2022/07/Vacuum-Casting-Material-List-and-Spec-Sheets.pdf"},
    {"name": "Vacuum Casting PU, Clear (SikaBiresin PX522)", "product": "SikaBiresin PX522", "imitates": "Clear plastics (PMMA, clear PC)",
     "density": 1.06, "demould": 60, "demouldThin": null, "potLife": 8, "maxThickness": null, "hardness": null, "flame": null,
     "source": "SikaBiresin PX522 product page (read 2026-12-01): density 1.07 / 1.05 / cured 1.06 kg/l; \"place the mold in a preheated oven (70 °C) for 60 minutes to cure\"; pot life 8 minutes (150 g at 23 °C); mixing ratio 100 : 50.",
     "url": "https://industry.sika.com/en/home/advanced-resins/epoxy-and-polyurethanecasting/vacuum-casting-resins/transparent-and-specificusesystems/sikabiresin-px522.html"},
    {"name": "Vacuum Casting PU, PP-like (SikaBiresin PX205)", "product": "SikaBiresin PX205", "imitates": "Polypropylene, HDPE",
     "density": 1.08, "demould": 60, "demouldThin": null, "potLife": 12, "maxThickness": 5, "hardness": null, "flame": null,
     "source": "SikaBiresin PX205 product page (read 2026-12-01): \"mechanical properties close to those of thermoplastics like polypropylene and HDPE\"; density cured 1.08 kg/l; \"place the mold in a preheated oven (70 °C) for 60 minutes to cure\"; pot life 12 minutes (150 g at 23 °C); maximum casting thickness 5 mm.",
     "url": "https://industry.sika.com/en/home/advanced-resins/epoxy-and-polyurethanecasting/vacuum-casting-resins/soft-to-semi-rigidsystems/sikabiresin-px205.html"},
    {"name": "Vacuum Casting PU, Rubber-like 95 Shore A (SikaBiresin PX840)", "product": "SikaBiresin PX840", "imitates": "Rubber, TPE, TPU (25 to 95 Shore A by the amount of extender; without extender 95 Shore A)",
     "density": 1.14, "demould": 120, "demouldThin": null, "potLife": 12, "maxThickness": 20, "hardness": "95 Shore A", "flame": null,
     "source": "SikaBiresin PX840 product data sheet (German, 08-2026): Dichte fest 1,14 kg/l; Entformzeit 120 Minuten in an oven preheated to 70 °C; Topfzeit 12 Minuten (100 g bei 23 °C); maximale Schichtstärke 20 mm; Härte Shore A 95 without extender.",
     "url": "https://deu.sika.com/dms/getdocument.get/ecc5ec63-3e5f-43a3-abbe-49754a3df643/sikabiresin-px840.pdf"}
  ]$json$::jsonb) LOOP
    SELECT id INTO resin_id FROM raw_materials WHERE name = item->>'name' AND organization_id IS NULL ORDER BY id LIMIT 1;
    IF resin_id IS NULL THEN
      INSERT INTO raw_materials (name, grade, material_group) VALUES (item->>'name', item->>'name', 'Plastic & Rubber') RETURNING id INTO resin_id;
    END IF;
    UPDATE raw_materials SET
      grade = item->>'name', material_group = 'Plastic & Rubber', material_class = 'Plastic & Rubber', material_type = 'Polyurethane',
      stock_form = 'Liquid, two-component (vacuum casting)', matl_state = 'Thermoset',
      density = (item->>'density')::numeric, density_kg_m3 = (item->>'density')::numeric * 1000,
      mold_temp_c = 70, cure_time_min = (item->>'demould')::numeric,
      cost = usa_resin_usd_per_kg, currency = 'USD', cost_usa = usa_resin_usd_per_kg, cost_india = round(india_resin_inr_per_kg / inr_per_usd, 4),
      purchase_uom = 'kg', price_source = 'RESEARCH', price_version = '2026-12', country_code = 'GL',
      description = 'Polyurethane casting resin for vacuum casting in silicone moulds. Imitates: ' || (item->>'imitates') || '. ' || (item->>'source')
        || ' Price USA: estimate, 68.50 USD/kg, the middle of the published range of 42 to 95 USD/kg (XC Machining, cost guide 2026); no list price is published. Price India: 3,000 INR/kg (Aad Solutech list on IndiaMART, read 2026-12-01).',
      data_source = item->>'url'
    WHERE id = resin_id;

    FOR prop IN SELECT * FROM (VALUES
      ('process_compatibility_can_vc', NULL::numeric, 'True', NULL),
      ('process_compatibility_can_im_sfm', NULL, 'False', NULL),
      ('process_compatibility_can_rim', NULL, 'False', NULL),
      ('process_compatibility_can_cm', NULL, 'False', NULL),
      ('process_compatibility_can_regrind', NULL, 'False', NULL),
      ('process_compatibility_material_form', NULL, 'LIQUID', NULL),
      ('vacuum_casting_product', NULL, item->>'product', NULL),
      ('vacuum_casting_imitates', NULL, item->>'imitates', NULL),
      ('vacuum_casting_demould_min', (item->>'demould')::numeric, NULL, 'min'),
      ('vacuum_casting_demould_thin_wall_min', (item->>'demouldThin')::numeric, NULL, 'min'),
      ('vacuum_casting_pot_life_min', (item->>'potLife')::numeric, NULL, 'min'),
      ('vacuum_casting_max_casting_thickness_mm', (item->>'maxThickness')::numeric, NULL, 'mm'),
      ('vacuum_casting_hardness', NULL, item->>'hardness', NULL),
      ('vacuum_casting_flame_rating', NULL, item->>'flame', NULL),
      ('vacuum_casting_data_source', NULL, (item->>'source') || ' ' || (item->>'url'), NULL),
      ('vacuum_casting_price_usa_basis', usa_resin_usd_per_kg, 'Estimate: the middle of the published range of 42 to 95 USD/kg for engineering polyurethane casting resins (XC Machining, Vacuum casting cost guide 2026, https://xcmachining.com/vacuum-casting-cost-guide-2026/). No list price of this resin is published in the USA.', 'USD/kg'),
      ('vacuum_casting_price_india_basis', india_resin_inr_per_kg, 'List price: Aad Solutech Private Limited, Noida, vacuum casting polyurethane resins (ABS PU, PA-like, rubber PU, clear) at 3,000 INR/kg each (IndiaMART, read 2026-12-01, https://m.indiamart.com/aadsolutech/casting-resin.html). Converted to USD at the active rate of exchange_rates when staged.', 'INR/kg')
    ) AS p(property_key, value_num, value_text, unit) LOOP
      -- A figure the sheet does not give is not staged: no row, never a zero.
      CONTINUE WHEN prop.value_num IS NULL AND prop.value_text IS NULL;
      INSERT INTO raw_material_properties (raw_material_id, property_key, value_num, value_text, unit, source_version)
      VALUES (resin_id, prop.property_key, prop.value_num, prop.value_text, prop.unit, version)
      ON CONFLICT (raw_material_id, property_key)
      DO UPDATE SET value_num = EXCLUDED.value_num, value_text = EXCLUDED.value_text, unit = EXCLUDED.unit, source_version = EXCLUDED.source_version;
    END LOOP;
  END LOOP;

  -- --------------------------------------------------------------------------
  -- Post-checks.
  -- --------------------------------------------------------------------------
  SELECT count(*) INTO n FROM machining_reference_data WHERE source_version = version AND category = 'variable' AND raw->>'sourceUrl' LIKE 'http%' AND value IS NOT NULL;
  IF n <> 12 THEN RAISE EXCEPTION 'vacuum casting reference data: expected 12 figures, each with its source, found %', n; END IF;
  SELECT count(*) INTO n FROM machining_reference_data WHERE source_version = version AND category = 'lookup_table' AND jsonb_array_length(raw->'rows') > 0;
  IF n <> 3 THEN RAISE EXCEPTION 'vacuum casting reference data: expected 3 lookup tables, found %', n; END IF;
  SELECT count(*) INTO n FROM raw_materials m
   WHERE m.organization_id IS NULL AND m.stock_form = 'Liquid, two-component (vacuum casting)' AND m.density_kg_m3 > 0 AND m.cure_time_min > 0
     AND m.cost_usa > 0 AND m.cost_india > 0 AND m.data_source LIKE 'http%'
     AND EXISTS (SELECT 1 FROM raw_material_properties p WHERE p.raw_material_id = m.id AND p.property_key = 'process_compatibility_can_vc' AND p.value_text = 'True')
     AND EXISTS (SELECT 1 FROM raw_material_properties p WHERE p.raw_material_id = m.id AND p.property_key = 'process_compatibility_can_im_sfm' AND p.value_text = 'False');
  IF n <> 6 THEN RAISE EXCEPTION 'vacuum casting reference data: expected 6 casting resins with their figures, prices and flags, found %', n; END IF;
  -- Every resin a thermoplastic is mapped to is one of the six.
  SELECT count(*) INTO n FROM machining_reference_data d, jsonb_array_elements(d.raw->'rows') AS mapped
   WHERE d.source_version = version AND d.key = 'vcResinForThermoplastic'
     AND NOT EXISTS (SELECT 1 FROM raw_materials m WHERE m.name = mapped->>'Resin' AND m.organization_id IS NULL);
  IF n <> 0 THEN RAISE EXCEPTION 'vacuum casting reference data: % mapped resin(s) are not on record', n; END IF;
END $vc$;

NOTIFY pgrst, 'reload schema';

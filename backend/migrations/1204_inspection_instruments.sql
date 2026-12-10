-- ============================================================================
-- Migration 1204: the measuring instruments an inspection plan chooses from, with the accuracy each is published at
-- ============================================================================
-- Before: a part's tolerances changed how it is machined, but nothing said how each one is to be measured. The only inspection data
-- on file (inspection_rules, migration 334) names one of four methods by tolerance threshold, the same for a bore and a boss, and
-- knows no micrometer, no bore gauge and no air gauge. A part held to a few microns had no gauge recommended for it.
--
-- Now: inspection_instruments, staged as a lookup table in machining_reference_data, lists the instruments a plan chooses from:
--   * what each measures ("Measures": outside sizes, inside sizes, lengths, position and form, roundness, roughness);
--   * the accuracy it is published at, as A + B x L micrometres over a size of L mm ("Accuracy A (um)", "Accuracy B (um/mm)");
--   * the sizes that figure holds for ("From (mm)", "Up To (mm)"; absent = not limited by the source);
--   * its order of choice ("Rank": the simpler instrument first, so a caliper is chosen before a coordinate measuring machine
--     where both are fine enough);
--   * the published figure in words and where it is published ("Basis", "Source").
-- The figures are the makers' own catalogue values for a common instrument of each kind. They are a starting catalogue: a shop
-- replaces a row with its own instrument's calibration figure by a new migration, never in code.
--
-- The rule that chooses among them is staged with them (inspection_gauge_rule): an instrument is recommended when its accuracy
-- is at most one tenth of the tolerance it checks (the shop's 10 to 1 rule), and may be used with a gauge study when it is at most
-- one quarter (4 to 1), which the same sources give as the ratio to fall back to when 10 to 1 cannot be had on a tight tolerance.
--
-- Nothing is costed from these rows: they choose and explain, they do not price.
-- Idempotent: each table is inserted once and never overwritten. Listed in REFERENCE_DATA.json's exceptions (memory/ holds no
-- instrument catalogue).
-- Verify: SELECT key, value FROM machining_reference_data WHERE key IN ('inspection_instruments', 'inspection_gauge_rule');  -- 11 and 2
-- ============================================================================

INSERT INTO machining_reference_data (category, source_region, source_version, key, value, notes, raw)
VALUES (
  'lookup_table', 'USA', '2026-03', 'inspection_instruments', '11',
  'Measuring instruments an inspection plan chooses from, each with the accuracy its maker publishes (A + B x L micrometres) and the source. A starting catalogue: a shop replaces a row with its own instrument''s figure by a new migration.',
  '{"table_name": "inspection_instruments", "columns": ["Instrument", "Measures", "Accuracy A (um)", "Accuracy B (um/mm)", "From (mm)", "Up To (mm)", "Rank", "Basis", "Source"], "rows": [
    {"Instrument": "Digital caliper", "Measures": ["outside_size", "inside_size", "length"], "Accuracy A (um)": 20, "Accuracy B (um/mm)": 0, "Up To (mm)": 200, "Rank": 1,
     "Basis": "Mitutoyo Series 500 ABSOLUTE Digimatic caliper: accuracy +/-0.02 mm up to 200 mm, resolution 0.01 mm",
     "Source": "https://www.mitutoyo.com/webfoo/wp-content/uploads/D_section.pdf"},
    {"Instrument": "Height gauge", "Measures": ["length"], "Accuracy A (um)": 30, "Accuracy B (um/mm)": 0, "Up To (mm)": 300, "Rank": 1,
     "Basis": "Mitutoyo Series 570 ABSOLUTE Digimatic height gage: accuracy +/-0.03 mm for the 0 to 300 mm model",
     "Source": "https://res.cloudinary.com/iwh/image/upload/q_auto,g_center/assets/1/26/Mitutoyo570DigimaticHeightGage-Datasheet.pdf"},
    {"Instrument": "Outside micrometer", "Measures": ["outside_size", "length"], "Accuracy A (um)": 1, "Accuracy B (um/mm)": 0, "Up To (mm)": 75, "Rank": 2,
     "Basis": "Mitutoyo Series 293 Digimatic micrometer: accuracy +/-1 um for the 0-25, 25-50 and 50-75 mm models, resolution 0.001 mm",
     "Source": "https://www.mitutoyo.com/webfoo/wp-content/uploads/B_section.pdf"},
    {"Instrument": "Outside micrometer", "Measures": ["outside_size", "length"], "Accuracy A (um)": 2, "Accuracy B (um/mm)": 0, "From (mm)": 75, "Up To (mm)": 100, "Rank": 2,
     "Basis": "Mitutoyo Series 293 Digimatic micrometer: accuracy +/-2 um for the 75-100 mm model, resolution 0.001 mm",
     "Source": "https://www.mitutoyo.com/webfoo/wp-content/uploads/B_section.pdf"},
    {"Instrument": "Three-point internal micrometer", "Measures": ["inside_size"], "Accuracy A (um)": 2, "Accuracy B (um/mm)": 0, "From (mm)": 3, "Up To (mm)": 12, "Rank": 2,
     "Basis": "Mitutoyo Holtest Series 368: accuracy +/-2 um listed for the 3-4, 6-8 and 10-12 mm sizes, resolution 0.001 mm",
     "Source": "https://mitutoyo.eu/uk/holtest"},
    {"Instrument": "Dial bore gauge", "Measures": ["inside_size"], "Accuracy A (um)": 2, "Accuracy B (um/mm)": 0, "From (mm)": 18, "Up To (mm)": 150, "Rank": 2,
     "Basis": "Mitutoyo Series 511 bore gage: accuracy +/-2 um over 18 to 150 mm, repeatability 0.5 um (distributor listing of the maker''s figures)",
     "Source": "https://www.sumipol.com/en/product/bore-gages-series-511-with-micrometer-head/"},
    {"Instrument": "Air gauge", "Measures": ["inside_size", "outside_size"], "Accuracy A (um)": 0.5, "Accuracy B (um/mm)": 0, "Rank": 3,
     "Basis": "Marposs pneumatic gauges for internal diameters: repeatability (+/-2 sigma) under 0.5 um. A gauge made for the one diameter; used for tolerances of 1 to 100 um",
     "Source": "https://www.marposs.com/eng/product/pneumatic-gauges-for-internal-diameters"},
    {"Instrument": "Linear height gauge", "Measures": ["length"], "Accuracy A (um)": 1.1, "Accuracy B (um/mm)": 0.001, "Up To (mm)": 600, "Rank": 3,
     "Basis": "Mitutoyo Linear Height LH-600: indication accuracy (1.1 + 0.6L/600) um, L the measured height in mm, at 20 C",
     "Source": "https://www.mitutoyo.com/webfoo/wp-content/uploads/Linear_Height_LH600F.pdf"},
    {"Instrument": "Surface roughness tester", "Measures": ["roughness"], "Accuracy A (um)": 0.02, "Accuracy B (um/mm)": 0, "Rank": 2,
     "Basis": "Mitutoyo Surftest SJ-210: detector resolution 0.02 um on its widest range (360 um), 0.002 um on its finest (25 um)",
     "Source": "https://www.mitutoyo.com/webfoo/wp-content/uploads/J_section.pdf"},
    {"Instrument": "Coordinate measuring machine", "Measures": ["position_form", "roundness", "length", "outside_size", "inside_size"], "Accuracy A (um)": 1.7, "Accuracy B (um/mm)": 0.003, "Up To (mm)": 900, "Rank": 4,
     "Basis": "Mitutoyo CRYSTA-Apex bridge CMM: length measurement error E0,MPE = (1.7 + 3L/1000) um, ISO 10360-2:2009, L the measured length in mm",
     "Source": "https://www.mitutoyo.com/webfoo/wp-content/uploads/L_section.pdf"},
    {"Instrument": "Roundness measuring machine", "Measures": ["roundness"], "Accuracy A (um)": 0.04, "Accuracy B (um/mm)": 0.0006, "Rank": 5,
     "Basis": "Mitutoyo Roundtest RA-120: rotational accuracy (radial) (0.04 + 6H/10000) um, H the probing height in mm (the feature''s size is taken as H)",
     "Source": "https://www.mitutoyo.com/webfoo/wp-content/uploads/E15008.pdf"}
  ]}'::jsonb
)
ON CONFLICT (category, source_region, source_version, key) DO NOTHING;

INSERT INTO machining_reference_data (category, source_region, source_version, key, value, notes, raw)
VALUES (
  'lookup_table', 'USA', '2026-03', 'inspection_gauge_rule', '2',
  'How fine an instrument must be for the tolerance it checks: the shop rule of ten to one, and the ratio to fall back to on a tight tolerance.',
  '{"table_name": "inspection_gauge_rule", "columns": ["Verdict", "Tolerance To Accuracy", "Basis", "Source"], "rows": [
    {"Verdict": "recommended", "Tolerance To Accuracy": 10,
     "Basis": "The 10 to 1 rule of gauge selection: the instrument resolves and repeats to one tenth of the tolerance it checks",
     "Source": "https://metrology.mahr.com/en-int/gaging-tips/detail/the-ruler-of-thumb-part-1"},
    {"Verdict": "review", "Tolerance To Accuracy": 4,
     "Basis": "Where 10 to 1 cannot be had on a tight tolerance, 5 to 1 or 4 to 1 is accepted, and the gauge is proven by a repeatability and reproducibility study",
     "Source": "https://www.mmsonline.com/columns/the-rule-of-thumb-part-2"}
  ]}'::jsonb
)
ON CONFLICT (category, source_region, source_version, key) DO NOTHING;

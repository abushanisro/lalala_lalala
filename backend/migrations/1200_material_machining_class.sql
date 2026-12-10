-- ============================================================================
-- Migration 1200: which machining class a material is, by what the database says it is
-- ============================================================================
-- The cutting data the machining engines work from is keyed by a material class (aluminum, mild_steel, stainless, titanium,
-- copper_alloy, tool_steel, plastic). The class was read off the grade's NAME by a list of patterns in code, with mild steel for any
-- name the list did not know. So a copper alloy named by its number was machined as mild steel, a stainless named without the word
-- as mild steel, and a grey iron whose name holds "Grade 2" as titanium.
--
-- raw_materials says what a material is: material_type, material_class (Ferrous / Non-Ferrous / Plastic & Rubber, migration 897) and
-- cut_code, whose whole number is the cut-code family. This stages which machining class each of those is, as a table of its own
-- (material_machining_class), read by material-class.ts. It is the application's own mapping, not reference data (memory/ has no such
-- table), and it is changed by a new migration, never in code.
--
-- A row is about a material type, a type within one cut-code family, or a whole material class; the narrowest that fits a material
-- is the one read:
--   type + cut-code family   Steel of family 15 (hardened and tool steels: A-2, O-1, D-2) and of family 3 (maraging) is tool_steel
--   type                     Steel is mild_steel, Stainless Steel stainless, Copper / Brass / Bronze copper_alloy, ...
--   material class           every Plastic & Rubber type is plastic
--
-- A type with "Machining Class" null has no class of its own YET: its cutting data is in the reference (the workbook's cast iron,
-- magnesium, zinc and high-temperature alloy rows) or is not on file at all (composites), and no class reaches it. Such a material
-- is machined as before, by its name, and its cost now says so. Giving these types classes is the next change; nothing is assumed
-- for them here.
--
-- A type the table does not name (Default, Generic, LaserForm, CastForm) is read by its name, as before.
--
-- Idempotent: the table is inserted once and never overwritten. Listed in REFERENCE_DATA.json's exceptions.
-- Verify: SELECT r->>'Material Type', r->>'Material Class', r->>'Cut Code Family', r->>'Machining Class'
--         FROM machining_reference_data m, jsonb_array_elements(m.raw->'rows') r WHERE m.key = 'material_machining_class';
-- ============================================================================

INSERT INTO machining_reference_data (category, source_region, source_version, key, value, notes, raw)
VALUES (
  'lookup_table', 'USA', '2026-03', 'material_machining_class', '40',
  'Which machining class (the key of the cutting data) a material is, by its database type, its material class and its cut-code family. A null class: no cutting data of its own is reached yet',
  '{"table_name": "material_machining_class", "columns": ["Material Type", "Material Class", "Cut Code Family", "Machining Class", "Basis"], "rows": [
    {"Material Type": "Aluminum",             "Machining Class": "aluminum",     "Basis": "wrought and cast aluminium alloys (cut-code family 30)"},
    {"Material Type": "Aluminum Alloy",       "Machining Class": "aluminum",     "Basis": "wrought and cast aluminium alloys (cut-code family 30)"},
    {"Material Type": "Steel",                "Machining Class": "mild_steel",   "Basis": "carbon and low alloy steels (cut-code families 1, 2 and 6)"},
    {"Material Type": "Steel", "Cut Code Family": 15, "Machining Class": "tool_steel", "Basis": "hardened and tool steels (cut-code family 15: A-2, O-1, D-2, hot worked alloy steels)"},
    {"Material Type": "Steel", "Cut Code Family": 3,  "Machining Class": "tool_steel", "Basis": "maraging and high alloy steels (cut-code family 3)"},
    {"Material Type": "Carbon Steel",         "Machining Class": "mild_steel",   "Basis": "carbon steels (cut-code family 1)"},
    {"Material Type": "Low-Alloy Steel",      "Machining Class": "mild_steel",   "Basis": "low alloy steels (cut-code families 1 and 2)"},
    {"Material Type": "Unalloyed Steel",      "Machining Class": "mild_steel",   "Basis": "unalloyed steels (cut-code family 1)"},
    {"Material Type": "Galvanized Steel",     "Machining Class": "mild_steel",   "Basis": "zinc coated carbon steel (cut-code family 1)"},
    {"Material Type": "Galv. Steel",          "Machining Class": "mild_steel",   "Basis": "zinc coated carbon steel (cut-code family 1)"},
    {"Material Type": "Maraging Steel",       "Machining Class": "tool_steel",   "Basis": "maraging steels (cut-code family 3)"},
    {"Material Type": "Maraging Steel Alloy", "Machining Class": "tool_steel",   "Basis": "maraging steels (cut-code family 3)"},
    {"Material Type": "Stainless Steel",      "Machining Class": "stainless",    "Basis": "stainless steels (cut-code families 5 and 15)"},
    {"Material Type": "Stainless Steel Alloy", "Machining Class": "stainless",   "Basis": "stainless steels (cut-code families 3, 5 and 15)"},
    {"Material Type": "Copper",               "Machining Class": "copper_alloy", "Basis": "copper and its alloys (cut-code family 33)"},
    {"Material Type": "Brass",                "Machining Class": "copper_alloy", "Basis": "copper and its alloys (cut-code family 33)"},
    {"Material Type": "Bronze",               "Machining Class": "copper_alloy", "Basis": "copper and its alloys (cut-code family 33)"},
    {"Material Type": "Aluminum Bronze",      "Machining Class": "copper_alloy", "Basis": "copper and its alloys (cut-code family 33)"},
    {"Material Type": "Manganese Bronze",     "Machining Class": "copper_alloy", "Basis": "copper and its alloys (cut-code family 33)"},
    {"Material Type": "Manganese",            "Machining Class": "copper_alloy", "Basis": "the rows of this type are manganese bronzes (cut-code family 33)"},
    {"Material Type": "Silicon Brass",        "Machining Class": "copper_alloy", "Basis": "copper and its alloys (cut-code family 33)"},
    {"Material Type": "Titanium",             "Machining Class": "titanium",     "Basis": "titanium and its alloys (cut-code family 23)"},
    {"Material Type": "Titanium Alloy",       "Machining Class": "titanium",     "Basis": "titanium and its alloys (cut-code family 23)"},
    {"Material Class": "Plastic & Rubber",    "Machining Class": "plastic",      "Basis": "every type of the Plastic & Rubber material class"},
    {"Material Type": "Gray Iron",            "Machining Class": null, "Basis": "cast iron: its cutting data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Ductile Iron",         "Machining Class": null, "Basis": "cast iron: its cutting data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Malleable Cast Iron",  "Machining Class": null, "Basis": "cast iron: its cutting data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Magnesium",            "Machining Class": null, "Basis": "magnesium alloy: its cutting data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Zinc",                 "Machining Class": null, "Basis": "zinc alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Zinc-Aluminum",        "Machining Class": null, "Basis": "zinc alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Heat Resistant",       "Machining Class": null, "Basis": "high temperature alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Heat Resistant Super Alloys", "Machining Class": null, "Basis": "high temperature alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Inconel",              "Machining Class": null, "Basis": "high temperature alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Hastelloy",            "Machining Class": null, "Basis": "high temperature alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Haynes Alloy",         "Machining Class": null, "Basis": "high temperature alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Nickel Alloy",         "Machining Class": null, "Basis": "high temperature alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Cobalt Chrome",        "Machining Class": null, "Basis": "high temperature alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Cobalt Chrome Alloy",  "Machining Class": null, "Basis": "high temperature alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Lead",                 "Machining Class": null, "Basis": "lead alloy: its drilling and milling data is in the workbook, and no class reaches it yet"},
    {"Material Type": "Composites",           "Machining Class": null, "Basis": "fibre composite: no cutting data on file"}
  ]}'::jsonb
)
ON CONFLICT (category, source_region, source_version, key) DO NOTHING;

-- The check: the table is staged, every class it names is one the cutting data is keyed by, and every row says what it is about.
DO $check$
DECLARE
  staged int;
  bad int;
BEGIN
  SELECT jsonb_array_length(raw->'rows') INTO staged FROM machining_reference_data
  WHERE category = 'lookup_table' AND source_version = '2026-03' AND key = 'material_machining_class';
  IF staged IS NULL OR staged = 0 THEN
    RAISE EXCEPTION 'Migration 1200 failed: material_machining_class is not staged';
  END IF;
  SELECT count(*) INTO bad FROM machining_reference_data m, jsonb_array_elements(m.raw->'rows') r
  WHERE m.category = 'lookup_table' AND m.source_version = '2026-03' AND m.key = 'material_machining_class'
    AND ((r->>'Machining Class' IS NOT NULL AND r->>'Machining Class' NOT IN ('aluminum', 'mild_steel', 'stainless', 'titanium', 'copper_alloy', 'tool_steel', 'plastic'))
      OR (r->>'Material Type' IS NULL AND r->>'Material Class' IS NULL));
  IF bad > 0 THEN
    RAISE EXCEPTION 'Migration 1200 failed: % rows of material_machining_class name no material, or a class the cutting data is not keyed by', bad;
  END IF;
  RAISE NOTICE 'Migration 1200 OK: material_machining_class is staged with % rows', staged;
END
$check$;

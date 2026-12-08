-- Loaded before migration 1227 for india_tool_room.test.sql only (test/sql/run.sh): the reference table with the reference's (USA)
-- tool shop as migration 823 stages it, cut down to the fields the test reads, and a row of another key that must stay as it is.
CREATE TABLE IF NOT EXISTS public.machining_reference_data (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), category text NOT NULL, source_region text NOT NULL, source_version text NOT NULL,
  key text NOT NULL, value text, unit_type text, notes text, raw jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS machining_reference_data_key ON public.machining_reference_data (category, source_region, source_version, key);

INSERT INTO public.machining_reference_data (category, source_region, source_version, key, notes, raw) VALUES
  ('lookup_table', 'USA', '2026-Plastic', 'digital_factory_settings_usa', 'Staged from memory', '{"columns": ["name"], "rows": [
     {"name": "Other", "designRateUsdPerHr": 50, "machiningRateUsdPerHr": 80, "markUpRate": 5},
     {"name": "Default", "designRateUsdPerHr": 64.73, "machiningRateUsdPerHr": 100.55, "assemblyRateUsdPerHr": 76.81, "tryoutRateUsdPerHr": 76.81, "edmRateUsdPerHr": 74.3,
      "gunDrillRateUsdPerHr": 65.04, "cmMrateUsdPerHr": 76.81, "heatTreatRateUsdPerKg": 2.11, "stressReliefRateUsdPerKg": 2.11, "markUpRate": 6, "sGandARate": 12.77,
      "edmMaterialCostCopperUsdPerIn3": 3.81, "defaultToolMaterialName": "AISI P20", "description": null}]}'),
  ('lookup_table', 'USA', '2026-Plastic', 'digital_factory_tool_materials_usa', 'Staged from memory', '{"rows": [
     {"name": "AISI 1020", "materialCostUsdPerKg": 0.94, "densityKgPerM3": 7850},
     {"name": "AISI 4140", "materialCostUsdPerKg": 1.72, "densityKgPerM3": 7850},
     {"name": "AISI H13", "materialCostUsdPerKg": 2.88, "densityKgPerM3": 7800},
     {"name": "AISI P20", "materialCostUsdPerKg": 1.86, "densityKgPerM3": 7850}]}'),
  ('lookup_table', 'USA', '2026-Plastic', 'tblToolLife', 'Staged from memory', '{"rows": [{"Material Type": "ABS", "Num Shots Per Tool": 500000}]}')
ON CONFLICT DO NOTHING;

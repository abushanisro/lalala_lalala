/**
 * Writes migration 1191 (the heat treatment and surface treatment machines at India rates) from memory/Countries data/India_XML_Data_.csv:
 *   node scripts/generate-heat-surface-india-machines-migration.js
 * Each India row is its USA twin (migrations 826 and 820, same machine class and exact name) with the India direct and indirect overhead
 * rates of the export and the India rate of its process's wage grade (memory/Heat treatment/wage_grade_associations.csv,
 * memory/SurfaceTreatment/surface_treatment_wage_grades.csv). The method of migrations 1049 (forging) and 1063 (composites).
 */
const { writeFileSync } = require('fs');
const { join } = require('path');
const { readCsv } = require('../migrations/scripts/lib/memory-machine-seed.js');

const MEMORY = join(__dirname, '../../memory');
const OUT = join(__dirname, '../migrations/1191_heat_and_surface_treatment_india_machines.sql');

// The machine class migrations 826 and 820 gave each process.
const HEAT_CLASS = {
  'Additional Temper': 'heat_treat_additional_temper', Age: 'heat_treat_age', 'Atmosphere Oil Harden': 'heat_treat_atmosphere_oil_harden',
  Carbonitride: 'heat_treat_carbonitride', Carburize: 'heat_treat_carburize', Certification: 'heat_treat_certification',
  'Cryogenic Freeze': 'heat_treat_cryogenic_freeze', 'High Speed Steel Harden': 'heat_treat_high_speed_steel_harden',
  'High Temp Vacuum Anneal': 'heat_treat_high_temp_vacuum_anneal', 'Hot Isostatic Pressing': 'heat_treat_hot_isostatic_pressing',
  'Low Temp Vacuum Anneal': 'heat_treat_low_temp_vacuum_anneal', Solution: 'heat_treat_solution', 'Spring Steel Harden': 'heat_treat_spring_steel_harden',
  'Standard Anneal': 'heat_treat_standard_anneal', 'Standard Temper': 'heat_treat_standard_temper', Straighten: 'heat_treat_straighten',
  'Vacuum Air Harden': 'heat_treat_vacuum_air_harden', 'Vacuum Temper': 'heat_treat_vacuum_temper',
};
// Processes of the export with no machine row of their own in the USA either: the heat treatment engine prices each through another
// process's machine (heat-treatment-engine.ts), so there is no USA row to clone and none is needed.
const HEAT_PRICED_THROUGH_ANOTHER = ['Induction Harden', 'Stainless Steel Harden', 'Stress Relief', 'Vacuum Air Harden with High Temper'];
// The India export writes this one name with a capital first letter; the USA row (migration 826) has it in lower case.
const USA_NAME = { DefaultAtmosphericOilHarden: 'defaultAtmosphericOilHarden' };

const SURFACE_CLASS = {
  Anodize: 'surface_anodize', 'Bead Blast': 'surface_bead_blast', 'Black Oxide': 'surface_black_oxide', 'Cadmium Plating': 'surface_cadmium_plating',
  'Conveyor Abrasive Finishing': 'surface_conveyor_abrasive_finishing', 'Conveyor Conversion Coating': 'surface_conveyor_conversion_coating',
  'Conveyor Dry': 'surface_conveyor_dry', 'Conveyor Oven Cure': 'surface_conveyor_oven_cure', 'Conveyor Part Loading': 'surface_conveyor_part_loading',
  'Conveyor Part Unloading': 'surface_conveyor_part_unloading', 'Conveyor Powder Coating': 'surface_conveyor_powder_coating',
  'Conveyor Shot Blast': 'surface_conveyor_shot_blast', 'Decorative Chrome Plating': 'surface_decorative_chrome_plating', Degrease: 'surface_degrease',
  'Dot Peen': 'surface_dot_peen', 'Hard Chrome Plating': 'surface_hard_chrome_plating', 'Laser Engraving': 'surface_laser_engraving',
  'Manual Paint': 'surface_manual_paint', 'Mask-Bench': 'surface_mask_bench', 'Mask-Spray': 'surface_mask_spray', 'Nickel Plating': 'surface_nickel_plating',
  'Oven Cure': 'surface_oven_cure', Paint: 'surface_painting', Passivation: 'surface_passivation', 'Powder Coat Cart': 'surface_powder_coat_cart',
  'Sand Blast': 'surface_sand_blast', 'Screen Printing': 'surface_screen_printing', 'Shot Blast': 'surface_shot_blast', 'Shot Peen': 'surface_shot_peen',
  'Vibratory Finishing': 'surface_vibratory_finishing', 'Wet Coat Line': 'surface_wet_coat_line', 'Zinc Nickel Plating': 'surface_zinc_nickel_plating',
  'Zinc Plating': 'surface_zinc_plating',
};

// The India labour rate of each wage grade (USD/hr): the value every India row of that grade already carries in HR Rates
// (SELECT wage_grade, usd_labor_rate_per_hr FROM mhr_records WHERE location = 'India'), as migrations 1049 and 1063 used.
const INDIA_GRADE_RATE = { '2 - Metal': 1.65, '4 - Metal': 2.3, '5 - Metal': 2.75 };

const india = readCsv(join(MEMORY, 'Countries data/India_XML_Data_.csv')).rows;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
const q = (s) => `$str$${s}$str$`;

function family({ commodity, classOf, gradesFile, skip = [] }) {
  const grades = Object.fromEntries(readCsv(join(MEMORY, gradesFile)).rows.map((r) => [r['Process Name'], r['Wage Grade Name']]));
  const rows = india.filter((r) => r['Commodity'] === commodity && !skip.includes(r['Machine Type'])).map((r) => {
    const process = r['Machine Type'];
    const cls = classOf[process];
    // The export calls the painting line "Paint"; the wage grade file calls the same process "Painting".
    const grade = grades[process] ?? grades[{ Paint: 'Painting' }[process]];
    const labour = INDIA_GRADE_RATE[grade];
    if (!cls) throw new Error(`no machine class for ${commodity} process ${process}`);
    if (labour == null) throw new Error(`no India rate for wage grade ${grade} (${process})`);
    return { cls, name: USA_NAME[r['name']] ?? r['name'], labour, direct: num(r['customWorkCenterDirectOverheadRate']), indirect: num(r['customWorkCenterIndirectOverheadRate']), process };
  }).sort((a, b) => (a.cls + a.name).localeCompare(b.cls + b.name));
  const byProcess = {};
  for (const r of rows) byProcess[r.process] = (byProcess[r.process] ?? 0) + 1;
  return { commodity, rows, byProcess };
}

const heat = family({ commodity: 'Heat Treatment', classOf: HEAT_CLASS, gradesFile: 'Heat treatment/wage_grade_associations.csv', skip: HEAT_PRICED_THROUGH_ANOTHER });
const surface = family({ commodity: 'Surface Treatment', classOf: SURFACE_CLASS, gradesFile: 'SurfaceTreatment/surface_treatment_wage_grades.csv' });

const counts = (f) => Object.entries(f.byProcess).sort().map(([p, n]) => `--   ${p.padEnd(30)}${n} machine(s)`).join('\n');

/** One DO block: every row of the family cloned from its USA twin, at the India rates. */
const block = (f, tag) => `DO $${tag}$
DECLARE
  cols text; sel text; r record; usa_id uuid; n integer := 0; missing text[] := '{}';
BEGIN
  SELECT
    string_agg(quote_ident(c.column_name), ', ' ORDER BY c.ordinal_position),
    string_agg(
      CASE c.column_name
        WHEN 'location'                                THEN '''India'''
        WHEN 'country_code'                            THEN '''IN'''
        WHEN 'direct_overhead_rate'                    THEN '$2'
        WHEN 'indirect_overhead_rate'                  THEN '$3'
        WHEN 'benchmark_direct_overhead_rate_usd_hr'   THEN '$2'
        WHEN 'benchmark_indirect_overhead_rate_usd_hr' THEN '$3'
        WHEN 'total_machine_hour_rate'                 THEN 'ROUND(($2 + $3)::numeric, 2)'
        WHEN 'mhr_usd_per_hour'                        THEN 'ROUND(($2 + $3)::numeric, 2)'
        WHEN 'manual_mhr_value'                        THEN 'ROUND(($2 + $3)::numeric, 2)'
        WHEN 'fully_burdened_local_per_hr'             THEN 'ROUND(($2 + $3)::numeric, 2)'
        WHEN 'usd_labor_rate_per_hr'                   THEN '$4'
        WHEN 'usd_lhr_total'                           THEN '$4'
        WHEN 'benchmark_labor_rate_usd_hr'             THEN '$4'
        WHEN 'benchmark_source_key'                    THEN 'usa_row.benchmark_source_key || '':India'''
        WHEN 'id'                                      THEN 'gen_random_uuid()'
        WHEN 'created_at'                              THEN 'now()'
        WHEN 'updated_at'                              THEN 'now()'
        ELSE 'usa_row.' || quote_ident(c.column_name)
      END, ', ' ORDER BY c.ordinal_position
    )
  INTO cols, sel
  FROM information_schema.columns c
  WHERE c.table_schema = 'public' AND c.table_name = 'mhr_records' AND c.is_generated = 'NEVER';

  FOR r IN SELECT * FROM (VALUES
${f.rows.map((r) => `  (${q(r.cls)}, ${q(r.name)}, ${r.labour}, ${r.direct}, ${r.indirect})`).join(',\n')}
  ) AS v(machine_class, usa_name, labor, direct, indirect)
  LOOP
    SELECT id INTO usa_id FROM mhr_records
    WHERE process_group = '${f.commodity}' AND location = 'USA' AND machine_class = r.machine_class AND machine_name = r.usa_name
    LIMIT 1;
    IF usa_id IS NULL THEN
      missing := array_append(missing, r.machine_class || ':' || r.usa_name);
      CONTINUE;
    END IF;
    IF EXISTS (SELECT 1 FROM mhr_records m WHERE m.location = 'India' AND m.machine_class = r.machine_class AND m.machine_name = r.usa_name) THEN
      CONTINUE;
    END IF;
    EXECUTE format(
      'INSERT INTO mhr_records (%s) SELECT %s FROM mhr_records usa_row WHERE usa_row.id = $1',
      cols, sel
    ) USING usa_id, r.direct, r.indirect, r.labor;
    n := n + 1;
  END LOOP;

  RAISE NOTICE '${f.commodity} India rows inserted: %', n;
  IF array_length(missing, 1) > 0 THEN
    RAISE NOTICE '${f.commodity} India rows with no USA row (not inserted): %', missing;
  END IF;
END $${tag}$;
`;

const sql = `-- ============================================================================
-- Migration 1191: Heat treatment and surface treatment machines, India rates (USA twin cloned at India rates)
-- ============================================================================
-- Generated by scripts/generate-heat-surface-india-machines-migration.js; re-run it and diff instead of editing.
--
-- Migrations 826 (heat treatment) and 820 (surface treatment) seeded their machines for the USA only, so in India every heat treatment
-- and every surface treatment of a part read "not costed": there was no machine to price it on. The other secondary processes
-- (inspection, cleaning, packing) have had their India machines since migration 829.
--
-- Source: memory/Countries data/India_XML_Data_.csv, commodities "Heat Treatment" and "Surface Treatment": each machine's direct and
-- indirect overhead rate (USD/hr, rounded to cents). Labour: the India rate of the process's wage grade
-- (memory/Heat treatment/wage_grade_associations.csv, memory/SurfaceTreatment/surface_treatment_wage_grades.csv), the value every India
-- row of that grade already carries (2 - Metal 1.65, 4 - Metal 2.30, 5 - Metal 2.75 USD/hr), written to usd_labor_rate_per_hr AND
-- usd_lhr_total (the column the secondary processes read; migration 1061 had to repair the twins that kept the USA value there).
-- Every other column (crew, labour time standard, setup time, yield, size limits, specs) is the USA row's: the machine is the same.
--
-- Heat Treatment, ${heat.rows.length} machines, each matched by machine class and exact name to its USA row:
${counts(heat)}
-- The export also lists ${HEAT_PRICED_THROUGH_ANOTHER.join(', ')}: they have no machine row in the USA either
-- (the engine prices each through another process's machine), so there is nothing to clone. The export writes
-- "DefaultAtmosphericOilHarden" with a capital D; the USA row is "defaultAtmosphericOilHarden".
--
-- Surface Treatment, ${surface.rows.length} machines:
${counts(surface)}
--
-- Idempotent: an India row already present for a machine_class + machine_name is skipped.
-- Verify: SELECT process_group, count(DISTINCT machine_class), count(*) FROM mhr_records
--   WHERE location = 'India' AND process_group IN ('Heat Treatment', 'Surface Treatment') GROUP BY 1 ORDER BY 1;
--   -- expect Heat Treatment 18 classes ${heat.rows.length} rows, Surface Treatment 33 classes ${surface.rows.length} rows.
-- ============================================================================

${block(heat, 'india_heat_treatment')}
${block(surface, 'india_surface_treatment')}
NOTIFY pgrst, 'reload schema';
`;
// Run as a script it writes the migration; required, it only gives its maps (generate-heat-surface-india-cost-values-migration.js).
if (require.main === module) {
  writeFileSync(OUT, sql);
  console.log(`wrote ${OUT} (${heat.rows.length} heat treatment + ${surface.rows.length} surface treatment machines)`);
}
module.exports = { HEAT_CLASS, SURFACE_CLASS, HEAT_PRICED_THROUGH_ANOTHER, USA_NAME };

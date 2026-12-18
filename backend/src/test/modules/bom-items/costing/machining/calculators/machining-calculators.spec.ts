import { readFileSync } from 'fs';
import { join } from 'path';
import { runMachiningCalculator, CYCLE_TIME_FIELD, type CalcSeed } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator';
import { loadMachiningCalculatorSpec, specAsCalculators, STATION_OPERATION } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { buildMachiningCalculatorMigrationSql, buildMachiningCalculatorsMigrationSql } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculators-migration';

// Contract between the machining calculator spec, its migration, and the
// engine: one definition of every machining formula, stored in the database,
// evaluated by the engine — never a second copy.
const spec = loadMachiningCalculatorSpec();
const calcs = specAsCalculators(spec);
const ROOT = join(__dirname, '../../../../../../..');

describe('machining calculator spec ↔ migration ↔ engine', () => {
  it('the committed migration is exactly what the spec generates', () => {
    const committed = readFileSync(join(ROOT, 'migrations/804_machining_calculators.sql'), 'utf-8');
    // 804 is built from the whole spec, superseded entries included: an applied migration never changes.
    expect(committed).toBe(buildMachiningCalculatorsMigrationSql());
  });

  it('a calculator replaced later keeps its 804 entry, and the replacement ships in its own migration (Inspection, 1029)', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1029_machining_inspection_from_reference.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1029, spec));
    expect(committed).toContain('tblInspection');
    // The engine sees only the current entry.
    expect(spec.calculators.filter((c) => c.name === 'Machining - Inspection').map((c) => c.fields.map((f) => f.name))).toEqual([
      ['Dimensions on the Drawing', 'Toleranced Characteristics', 'General Check Time', 'Toleranced Check Time', 'Batch Inspection Time', 'Sample Quantity', 'Sample Lot Size', 'Batch Size', 'Sampled Parts', 'Time per Sampled Part', 'First Article Time', 'Tool Price', 'Tool Life', 'Tool Cost per Part', 'Cycle Time'],
    ]);
    expect(buildMachiningCalculatorsMigrationSql()).toContain('Positioning Time');
  });

  it('a calculator added later ships in its own migration, and 804 does not change for it', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1027_machining_milling_calculator.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1027, spec));
    expect(buildMachiningCalculatorsMigrationSql()).not.toContain('Machining - Milling');
  });

  it('the calculators added to the spec after 804 was applied ship again in 1028, so a database that ran the earlier 804 gets them', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1028_machining_calculators_missing_after_804.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1028, spec));
    for (const name of ['Surface Grinding', 'Hobbing', 'Shaving', 'Rotary Broaching']) expect(committed).toContain(`Machining - ${name}`);
  });

  it('the second batch of calculators ships in 1030: ten more reference processes get one', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1030_machining_calculators_batch_2.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1030, spec));
    for (const station of ['Rotary Surface Grinder', 'Shaper', 'Drill Press', 'Stock Prep Mill', 'Stock Prep Lathe', 'Bench Operation', '3 Axis Router', '5 Axis Router']) {
      expect(calcs[station]?.name).toMatch(/^Machining - /);
    }
    expect(calcs['Straight BG Face Milling']?.name).toBe('Machining - Straight Bevel Gear Cutting');
    expect(calcs['Automated Deburring']?.name).toBe('Machining - Automated Deburring');
  });

  it('the milling operations of the sequencer each have a calculator, shipped in 1031', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1031_machining_mill_operation_calculators.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1031, spec));
    for (const op of ['Facing', 'Rough Milling', 'Bulk Milling', 'Fine Finish Milling', 'Contouring', 'Perimeter Milling', 'Slot Milling', 'Center Drilling', 'Chamfering', 'Filleting', 'Groove Milling']) {
      expect(calcs[op]?.name).toBe(`Machining - ${op}`);
    }
  });

  it('the third batch ships in 1032: every reference process with a machine now has a calculator', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1032_machining_calculators_batch_3.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1032, spec));
    for (const station of ['Mask Cure', 'Scribe', 'Etch Cell', 'DeMask', 'Spline Roller', 'Profile Gear Grinder', 'Threaded Wheel Gear Grinder']) {
      expect(calcs[station]?.name).toMatch(/^Machining - /);
    }
  });

  it('countersinking has its own machining calculator, shipped in 1035', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1035_machining_countersinking_calculator.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1035, spec));
    expect(calcs['Countersinking']?.name).toBe('Machining - Countersinking');
  });

  it('part setup (load, unload, reorient) has a calculator, shipped in 1037', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1037_machining_part_setup_calculator.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1037, spec));
    expect(calcs['Part Setup']?.name).toBe('Machining - Part Setup');
  });

  it('deburring is the burr edges travelled and the part handled, shipped in 1268', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1268_machining_deburring_burr_edges_and_handling.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1268, spec));
    const have = <T>(v: T | undefined): T => {
      if (v === undefined) throw new Error('the spec holds the calculator');
      return v;
    };
    const deburring = have(calcs.Deburring), automated = have(calcs['Automated Deburring']);
    const names = deburring.fields.map((f) => f.field_name);
    expect(names).toEqual(['Burr Edge Length', 'Edge Speed', 'Passes', 'Handling Time', 'Deburr Setups', 'Cycle Time']);
    expect(deburring.fields.at(-1)?.default_value).toBe('{Burr Edge Length} * {Passes} / {Edge Speed} + {Deburr Setups} * {Handling Time}');
    // The automated line keeps the calculator it shipped with: the same edges, with no part handled by hand.
    expect(automated.fields.map((f) => f.field_name)).toEqual(['Sharp Edge Length', 'Edge Speed', 'Cycle Time']);
  });

  it('part setup is the setups times the average time of one (handling, clamping, unclamping, blow-down), shipped in 1267', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1267_machining_part_setup_average.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1267, spec));
    const names = calcs['Part Setup']?.fields.map((f) => f.field_name);
    // The reference calculator's load, unload, reorientation, adjustment factor and repetitions are no longer offered.
    expect(names).toEqual(['Setups', 'Handling Time', 'Clamping Time', 'Unclamping Time', 'Blow-down Time', 'Average Time per Setup', 'Cycle Time']);
    expect(calcs['Part Setup']?.fields.at(-1)?.default_value).toBe('{Setups} * {Average Time per Setup}');
  });

  it('the finishing passes as tool paths replace their 1031 entries, shipped in 1038', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1038_machining_finishing_calculators.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1038, spec));
    for (const op of ['Fine Finish Milling', 'Contouring', 'Perimeter Milling']) expect(calcs[op]?.fields.map((f) => f.field_name)).toContain('Feed Rate');
  });

  it('milling a keyway has its own calculator, shipped in 1118 and mapped on the machines the catalog gives the operation', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1118_machining_obround_slot_milling_calculator.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1118, spec));
    expect(calcs['Obround Slot Milling']?.name).toBe('Machining - Obround Slot Milling');
    // The reference catalog's "Obround Slot Milling//Keyway" rows: the mills and the lathes with a live tool, not the 2-axis lathes.
    expect(spec.calculators.find((c) => c.operation === 'Obround Slot Milling')!.machineClasses.map((cls) => spec.stations[cls])).toEqual([
      '3 Axis Lathe', '3 Axis Bar Feed Lathe with Sub Spindle', 'Simultaneous Turning', 'MillTurn', '3 Axis Mill', '4 Axis Mill', '5 Axis Mill',
    ]);
    // The header states where the one default the reference data has no value for comes from; the database keeps it in the description.
    expect(committed).toContain('-- Machining - Obround Slot Milling, Slotting Depth Ratio = 0.2. The engine\'s own value: the');
    expect(committed).toContain('mmc-carbide.com/permanent/courses/70/depth-of-cut.html');
    const shipped1118 = loadMachiningCalculatorSpec({ includeSuperseded: true }).calculators.find((c) => c.name === 'Machining - Obround Slot Milling' && c.migration === 1118)!;
    expect(shipped1118.description).toContain('Mitsubishi Materials');
    // Since 1158 a pass is as deep as the cutter is wide (the Corrax table on the workbook's Slot Milling sheet).
    expect(spec.calculators.find((c) => c.operation === 'Obround Slot Milling')!.description).toContain('ap = 1 x D');
    // The calculators shipped before it are the files they were: the header's new paragraph is written only for a field with a source note.
    expect(readFileSync(join(ROOT, 'migrations/1037_machining_part_setup_calculator.sql'), 'utf-8')).not.toContain('The engine\'s own value');
  });

  it('the turning family follows the workbook (1138); what 1128, 1030 and 804 shipped is kept', () => {
    for (const [n, file] of [[1128, '1128_machining_turning_follows_the_workbook.sql'], [1138, '1138_machining_turning_family_workbook.sql']] as const) {
      expect(readFileSync(join(ROOT, 'migrations', file), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(n, spec));
    }
    const committed = readFileSync(join(ROOT, 'migrations/1138_machining_turning_family_workbook.sql'), 'utf-8');
    for (const name of ['Rough Turning', 'Finish Turning', 'Stock Prep Lathe', 'Parting', 'End Facing', 'Thread Turning', 'Knurling']) {
      expect(committed).toContain(`Machining - ${name}`);
    }
    // 804 still ships the formulas it was applied with; the engine sees only the current entries.
    expect(buildMachiningCalculatorsMigrationSql()).toContain('round({Rough Stock} / {Rough Depth of Cut})');
    expect(calcs['Rough Turning']?.fields.map((f) => f.field_name)).toEqual([
      'Turned Diameter', 'Turned Length', 'Bar Diameter', 'Rough Depth of Cut', 'Finish Depth of Cut',
      'Rough Speed Min', 'Rough Speed Max', 'Rough Feed Min', 'Rough Feed Max', 'Range Position', 'Max Spindle Speed', 'Approach Length',
      'Rough Cutting Speed', 'Rough Feed', 'Finish Start Diameter', 'Rough Passes', 'Spindle Speed', 'Machining Time', CYCLE_TIME_FIELD,
    ]);
    // The lathe's stock preparation is the same cut: it copies the current Rough Turning, and its 1128 entry kept the 1128 fields.
    expect(calcs['Stock Prep Lathe']?.fields).toEqual(calcs['Rough Turning']?.fields);
    expect(readFileSync(join(ROOT, 'migrations/1128_machining_turning_follows_the_workbook.sql'), 'utf-8')).toContain('$q$Time per Pass$q$');
  });

  /** Runs a calculator on the workbook sheet's own inputs (a range given as one value: min = max). */
  const sheet = (operation: string, values: Record<string, number>) => {
    const seeds: Record<string, CalcSeed> = Object.fromEntries(Object.entries({ 'Max Spindle Speed': 100_000, ...values })
      .map(([name, value]) => [name, { value, source: 'workbook sheet' }]));
    const run = runMachiningCalculator(calcs, operation, seeds);
    const value = (field: string) => Number(run.trace.find((step) => step.fieldName === field)?.value);
    return { value, sec: run.sec, missing: run.missing };
  };

  it('Rough Turning reproduces the workbook\'s Turning sheet rows, in whole passes and whole seconds', () => {
    // Turning sheet: n = 1000 v / (pi D1), np = (D1 - D2) / (2 t), Tc = pi D1 (L + 10) / (1000 v s) x np. A row is one cut from D1 to D2,
    // so no finish allowance is left (Finish Depth of Cut 0). pi is exact here (the sheet writes 3.14 and 3.1428).
    const row = (d1: number, d2: number, length: number, v: number, s: number, t: number) => sheet('Rough Turning', {
      'Bar Diameter': d1, 'Turned Diameter': d2, 'Turned Length': length, 'Rough Speed Min': v, 'Rough Speed Max': v,
      'Rough Feed Min': s, 'Rough Feed Max': s, 'Rough Depth of Cut': t, 'Finish Depth of Cut': 0,
    });
    // Row 1: 1 pass, 381.97 rpm, pi x 100 x 210 / (1000 x 120 x 0.2) = 2.749 min = 164.9 s -> 165 s (the sheet: 2.75 min).
    const first = row(100, 96, 200, 120, 0.2, 2);
    expect(first.missing).toEqual([]);
    expect(first.value('Rough Passes')).toBe(1);
    expect(first.value('Spindle Speed')).toBeCloseTo(381.97, 1);
    expect(first.sec).toBe(165);
    // Row 2: the sheet's 11.25 passes are 12 whole passes (correction): 1.4431 min a pass x 12 = 17.318 min = 1039.1 s -> 1040 s
    // (the sheet: 16.24 min on its fraction of a pass).
    const second = row(70, 25, 200, 160, 0.2, 2);
    expect(second.value('Rough Passes')).toBe(12);
    expect(second.sec).toBe(1040);
    // Row 3: 10 passes, 318.31 rpm, 17.279 min = 1036.7 s -> 1037 s (the sheet: 17.29 min).
    const third = row(80, 40, 100, 80, 0.2, 2);
    expect(third.value('Rough Passes')).toBe(10);
    expect(third.sec).toBe(1037);
  });

  it('a cut is capped at the machine\'s spindle limit', () => {
    // Row 1 on a 300 rpm spindle: 2.749 min x 381.97 / 300 = 3.5 min = 210 s.
    const capped = sheet('Rough Turning', {
      'Max Spindle Speed': 300, 'Bar Diameter': 100, 'Turned Diameter': 96, 'Turned Length': 200, 'Rough Speed Min': 120, 'Rough Speed Max': 120,
      'Rough Feed Min': 0.2, 'Rough Feed Max': 0.2, 'Rough Depth of Cut': 2, 'Finish Depth of Cut': 0,
    });
    expect(capped.value('Spindle Speed')).toBe(300);
    expect(capped.sec).toBe(210);
  });

  it('Thread Turning reproduces the workbook\'s Threading sheet', () => {
    // Threading sheet: M27 x 1 (Ø26.35 pitch diameter), 3.5 mm long, 5 m/min, 4 passes, feed = pitch:
    // n = 5000 / (pi x 26.35) = 60.40 rpm; (3.5 + 4) / (1 x 60.40) x 4 = 0.4967 min = 29.80 s -> 30 s, the sheet's own 30 s.
    const run = sheet('Thread Turning', { 'Thread Diameter': 26.35, 'Thread Length': 3.5, 'Pitch': 1 });
    // the calculator prices no tool since migration 1187: the tool's wear is costed by its minutes in cut (Machining - Tool Wear)
    expect(run.missing).toEqual([]);
    const timed = run;
    expect(timed.value('Spindle Speed')).toBeCloseTo(60.40, 1);
    expect(timed.sec).toBe(30);
    expect(timed.value('Tool Cost per Part')).toBeNaN();
  });

  it('Knurling reproduces the workbook\'s Knurling sheet: the feed is the knurl\'s pitch, 25.4 / TPI (1158)', () => {
    const knurl = (values: Record<string, number> = {}) => sheet('Knurling', {
      'Knurl Diameter': 27, 'Knurl Length': 3, 'Tool Price': 100, 'Tool Life': 300, ...values,
    });
    // Knurling sheet: 6 m/min on Ø27 = 70.74 rpm; feed 25.4 / 32 TPI = 0.79375 (G13 =25.4/G11); (3 + 4) / (0.79375 x 70.74) x 4 =
    // 0.4989 min -> 30 s, the sheet's own 30 s. No TPI typed: the calculator's own, the sheet's 32.
    const run = knurl();
    expect(run.value('TPI')).toBe(32);
    expect(run.value('Feed')).toBeCloseTo(0.7938, 4);
    expect(run.sec).toBe(30);
    // A coarser knurl (20 TPI, the drawing's) feeds 1.27 mm a rev: 7 / (1.27 x 70.7355) x 4 = 0.31168 min = 18.70 s -> 19 s.
    expect(knurl({ TPI: 20 }).sec).toBe(19);
    // The turning finishing band it was fed from until 1158 is gone with its inputs.
    expect(spec.calculators.find((c) => c.name === 'Machining - Knurling')!.fields.map((f) => f.name)).not.toEqual(expect.arrayContaining(['Feed Band Depth']));
    expect(spec.calculators.find((c) => c.name === 'Machining - Knurling')!.fields.some((f) => ['Feed Min', 'Feed Max', 'Range Position'].includes(f.name))).toBe(false);
  });

  it('End Facing and Parting: the workbook\'s Facing and Cutoff sheets, with the travel corrected to the bar\'s radius', () => {
    // Facing sheet: Ø50, 50 m/min, 0.15 mm/rev, 1 mm of stock in 2 passes, both ends. The sheet types a 13 mm length of
    // cut: 2 x ceil(pi x 50 x 23 / (1000 x 50 x 0.15) x 2 x 60) = 2 x 58 = 116 s. Across the radius: n = 318.31 rpm;
    // (25 + 10) / (0.15 x 318.31) x 2 = 1.4661 min = 87.96 s -> 88 s a face, 176 s both ends. Since 1210 the two passes are one
    // roughing pass (1 - 0.5 = 0.5 mm, under one 2 mm cut) and the finishing pass: the sheet's own time at the sheet's one speed and feed.
    const sheetConditions = {
      'Rough Speed Min': 50, 'Rough Speed Max': 50, 'Rough Feed Min': 0.15, 'Rough Feed Max': 0.15,
      'Finish Speed Min': 50, 'Finish Speed Max': 50, 'Finish Feed Min': 0.15, 'Finish Feed Max': 0.15,
    };
    const facing = sheet('End Facing', { 'Bar Diameter': 50, 'Facing Stock': 1, 'Faces': 2, ...sheetConditions, 'Tool Price': 732.4, 'Tool Life': 1000 });
    expect(facing.value('Rough Passes')).toBe(1);
    expect(facing.value('Time per Face')).toBe(88);
    expect(facing.sec).toBe(176);
    // the calculator prices no tool since migration 1187: the tool's wear is costed by its minutes in cut (Machining - Tool Wear)
    expect(facing.value('Tool Cost per Part')).toBeNaN();
    // Cutoff sheet: Ø50, 18 m/min, 0.8 mm a rev, 13 mm typed: ceil(15.06 s) = 16 s. Through the radius: n = 114.59 rpm;
    // (25 + 10) / (0.8 x 114.59) = 0.3818 min = 22.9 s -> 23 s. A tube's part-off cuts its wall only: Ø50 x Ø40, (5 + 10) mm -> 10 s.
    const part = (bore: number) => sheet('Parting', { 'Bar Diameter': 50, 'Bore Diameter': bore, 'Cutting Speed': 18, 'Feed': 0.8, 'Tool Price': 732.4, 'Tool Life': 1000 });
    expect(part(0).sec).toBe(23);
    expect(part(40).sec).toBe(10);
  });

  it('Bulk Milling roughs deep stock with a cutter as wide as the stock is deep (1213): thin stock keeps the standard end mill\'s rate', () => {
    expect(readFileSync(join(ROOT, 'migrations/1213_machining_bulk_milling_cutter_follows_stock_depth.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1213, spec));
    // Aluminium, 60 000 mm^3/min for the 10 mm end mill, a quarter of it on average: 15 000 mm^3/min. 60 litres of stock to remove.
    const bulk = (depth: number | null) => sheet('Bulk Milling', { 'Removed Volume': 6e7, 'Material Removal Rate': 60000, ...(depth == null ? {} : { 'Mean Stock Depth': depth }) });
    // Stock no deeper than the cutter, or of a depth not known: the rate as before. (6e7 x 0.9 / 15 000 + 6e7 x 0.1 / 6 000) min = 4600 min.
    for (const depth of [null, 0, 5, 10]) {
      expect(bulk(depth).value('Cutter Rate Factor')).toBe(1);
      expect(bulk(depth).sec).toBeCloseTo(4600 * 60, 6);
    }
    // 25 mm of stock: a 25 mm cutter, (25 / 10)^2 = 6.25 times the rate: 736 min.
    expect(bulk(25).value('Roughing Cutter Diameter')).toBe(25);
    expect(bulk(25).value('Average Removal Rate')).toBe(93750);
    expect(bulk(25).sec).toBeCloseTo(736 * 60, 6);
    // 60 mm and deeper: the workbook's 60 mm face mill, 36 times the rate: 127.78 min.
    for (const depth of [60, 200]) {
      expect(bulk(depth).value('Roughing Cutter Diameter')).toBe(60);
      expect(bulk(depth).value('Average Removal Rate')).toBe(540000);
      expect(bulk(depth).sec).toBeCloseTo((6e7 * 0.9 / 540000 + 6e7 * 0.1 / 216000) * 60, 6);
    }
  });

  it('the operation the catalog calls End Machining is End Facing (1232 renames the rows, 1233 re-issues the calculator under that name)', () => {
    expect(readFileSync(join(ROOT, 'migrations/1233_machining_end_facing_calculator_renamed.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1233, spec));
    const current = spec.calculators.filter((c) => c.name === 'Machining - End Facing');
    expect(current.map((c) => [c.operation, c.migration])).toEqual([['End Facing', 1233]]);
    expect(spec.calculators.some((c) => c.operation === 'End Machining')).toBe(false);
    // 1210 shipped the calculator wired to "End Machining" and stays as it was applied.
    expect(readFileSync(join(ROOT, 'migrations/1210_machining_end_facing_roughs_then_finishes.sql'), 'utf-8')).toContain('$q$End Machining$q$');
    const rename = readFileSync(join(ROOT, 'migrations/1232_machining_end_facing_name.sql'), 'utf-8');
    for (const table of ['process_calculator_mappings', 'process_taxonomy_operations', 'machining_reference_data', 'process_cost_records']) expect(rename).toContain(`UPDATE public.${table}`);
  });

  it('End Facing roughs the stock off and finishes in one pass (1210): 3.175 mm is not seven finishing cuts', () => {
    expect(readFileSync(join(ROOT, 'migrations/1210_machining_end_facing_roughs_then_finishes.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1210, spec));
    // A Ø90 bar with the reference's 3.175 mm on each end. Roughing at 100 m/min and 0.325 mm/rev, finishing at 240 m/min and 0.095 mm/rev.
    // Rough passes = ceil((3.175 - 0.5) / 2) = 2 at n = 1000 x 100 / (pi x 90) = 353.68 rpm: (45 + 10) / (0.325 x 353.68) x 2 = 0.95698 min.
    // The finishing pass at n = 848.83 rpm: 55 / (0.095 x 848.83) = 0.68205 min. A face = 1.63903 min = 98.34 s -> 99 s; both ends 198 s.
    // Until 1210: ceil(3.175 / 0.5) = 7 finishing passes = 4.77435 min = 287 s a face, 574 s both ends.
    const conditions = {
      'Rough Speed Min': 100, 'Rough Speed Max': 100, 'Rough Feed Min': 0.325, 'Rough Feed Max': 0.325,
      'Finish Speed Min': 240, 'Finish Speed Max': 240, 'Finish Feed Min': 0.095, 'Finish Feed Max': 0.095,
    };
    const face = (seeds: Record<string, number>) => sheet('End Facing', { 'Bar Diameter': 90, 'Facing Stock': 3.175, 'Faces': 2, ...conditions, ...seeds });
    const bar = face({});
    expect(bar.missing).toEqual([]);
    expect(bar.value('Rough Passes')).toBe(2);
    expect(bar.value('Length of Cut')).toBe(45);
    expect(bar.value('Rough Machining Time')).toBeCloseTo(0.95698, 4);
    expect(bar.value('Finish Machining Time')).toBeCloseTo(0.68205, 4);
    expect(bar.value('Time per Face')).toBe(99);
    expect(bar.sec).toBe(198);
    // Stock within the finishing cut is not roughed: the one finishing pass, 0.68205 min = 40.9 s -> 41 s a face. So is an end with none (the cleanup pass).
    expect(face({ 'Facing Stock': 0.5 }).value('Rough Passes')).toBe(0);
    expect(face({ 'Facing Stock': 0.5 }).value('Time per Face')).toBe(41);
    expect(face({ 'Facing Stock': 0 }).value('Time per Face')).toBe(41);
    // 0.01 mm past a whole roughing cut is another roughing pass: (4.51 - 0.5) / 2 = 2.005 -> 3.
    expect(face({ 'Facing Stock': 4.5 }).value('Rough Passes')).toBe(2);
    expect(face({ 'Facing Stock': 4.51 }).value('Rough Passes')).toBe(3);
    // A tube is faced across its wall: Ø90 x Ø60, (15 + 10) mm of travel instead of 55: 1.63903 x 25 / 55 = 0.74501 min = 44.7 s -> 45 s.
    const tube = face({ 'Bore Diameter': 60 });
    expect(tube.value('Length of Cut')).toBe(15);
    expect(tube.value('Time per Face')).toBe(45);
    // The spindle cannot turn faster than the machine's: at a 300 rpm limit both speeds are 300 rpm.
    // 55 / (0.325 x 300) x 2 + 55 / (0.095 x 300) = 1.12821 + 1.92982 = 3.05803 min = 183.5 s -> 184 s.
    expect(face({ 'Max Spindle Speed': 300 }).value('Time per Face')).toBe(184);
    // One end only (a near-net blank that already made the other).
    expect(face({ 'Faces': 1 }).sec).toBe(99);
  });

  it('the inspection gauge and the XRF composition check ship in 1146', () => {
    expect(readFileSync(join(ROOT, 'migrations/1146_machining_inspection_gauge_and_xrf.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1146, spec));
  });

  it('Inspection is timed by what there is to measure (1270); what 1151, 1146, 1029 and 804 shipped is kept', () => {
    expect(readFileSync(join(ROOT, 'migrations/1270_machining_inspection_by_dimensions.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1270, spec));
    expect(readFileSync(join(ROOT, 'migrations/1151_machining_inspection_workbook.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1151, spec));
    expect(readFileSync(join(ROOT, 'migrations/1146_machining_inspection_gauge_and_xrf.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1146, spec));
    expect(calcs['Inspection']?.fields.map((f) => f.field_name)).toEqual(['Dimensions on the Drawing', 'Toleranced Characteristics', 'General Check Time', 'Toleranced Check Time', 'Batch Inspection Time', 'Sample Quantity', 'Sample Lot Size', 'Batch Size', 'Sampled Parts', 'Time per Sampled Part', 'First Article Time', 'Tool Price', 'Tool Life', 'Tool Cost per Part', 'Cycle Time']);
  });

  // A part that states nothing to measure: no dimension counted, no tolerance. The workbook's time for a sampled part stands.
  const NOTHING_STATED = { 'Dimensions on the Drawing': 0, 'Toleranced Characteristics': 0, 'General Check Time': 0, 'Toleranced Check Time': 0 };

  it('a drawing of 30 dimensions, 6 of them toleranced: the first part is measured on all 30, each sampled part on the 6', () => {
    // 24 dimensions at 5.76 s with the general instrument and the 6 toleranced checks, 70 s together: 208.24 s for the first article.
    const r = sheet('Inspection', { 'Dimensions on the Drawing': 30, 'Toleranced Characteristics': 6, 'General Check Time': 5.76, 'Toleranced Check Time': 70, 'Batch Size': 50, 'Tool Price': 3500, 'Tool Life': 10000 });
    expect(r.missing).toEqual([]);
    expect(r.value('First Article Time')).toBeCloseTo(24 * 5.76 + 70, 9);
    expect(r.value('Sampled Parts')).toBe(5);
    expect(r.value('Time per Sampled Part')).toBe(70);
    // The first article is one of the 5 sampled parts: 4 more are checked on the toleranced characteristics.
    expect(r.sec).toBeCloseTo((24 * 5.76 + 70 + 4 * 70) / 50, 9);
  });

  it('a batch smaller than its sample is inspected whole, the first article once: 3 parts are 3 inspections, not 4', () => {
    const r = sheet('Inspection', { 'Dimensions on the Drawing': 30, 'Toleranced Characteristics': 6, 'General Check Time': 5.76, 'Toleranced Check Time': 70, 'Batch Size': 3, 'Tool Price': 3500, 'Tool Life': 10000 });
    expect(r.value('Sampled Parts')).toBe(3);
    expect(r.sec).toBeCloseTo((24 * 5.76 + 70 + 2 * 70) / 3, 9);
    const one = sheet('Inspection', { 'Dimensions on the Drawing': 30, 'Toleranced Characteristics': 6, 'General Check Time': 5.76, 'Toleranced Check Time': 70, 'Batch Size': 1, 'Tool Price': 3500, 'Tool Life': 10000 });
    expect(one.sec).toBeCloseTo(24 * 5.76 + 70, 9);
  });

  it('a count below the toleranced characteristics never takes time away: the first article is the toleranced checks', () => {
    const r = sheet('Inspection', { 'Dimensions on the Drawing': 4, 'Toleranced Characteristics': 6, 'General Check Time': 5.76, 'Toleranced Check Time': 70, 'Batch Size': 50, 'Tool Price': 3500, 'Tool Life': 10000 });
    expect(r.value('First Article Time')).toBe(70);
  });

  it('toleranced characteristics none of which has a time: the workbook\'s time for a sampled part stands, never zero', () => {
    const r = sheet('Inspection', { 'Dimensions on the Drawing': 20, 'Toleranced Characteristics': 6, 'General Check Time': 5.76, 'Toleranced Check Time': 0, 'Batch Size': 50, 'Tool Price': 3500, 'Tool Life': 10000 });
    expect(r.value('Time per Sampled Part')).toBe(12);
    expect(r.sec).toBeCloseTo((14 * 5.76 + 5 * 12) / 50, 9);   // the first article: its 14 other dimensions and the workbook's 12 s
  });

  it('a drawing with no tolerance: every dimension on the first article, and the workbook\'s time for a sampled part', () => {
    const r = sheet('Inspection', { ...NOTHING_STATED, 'Dimensions on the Drawing': 20, 'General Check Time': 5.76, 'Batch Size': 50, 'Tool Price': 3500, 'Tool Life': 10000 });
    expect(r.value('First Article Time')).toBeCloseTo(20 * 5.76 + 12, 9);
    expect(r.value('Time per Sampled Part')).toBe(12);
    expect(r.sec).toBeCloseTo((20 * 5.76 + 5 * 12) / 50, 9);
  });

  it('Inspection of a part that states nothing to measure reproduces the workbook\'s Inspection sheet: 60 s a batch for 5 of its 50 parts, 1.2 s a part, the gauge Rs 0.35 a part', () => {
    // The sheet: Part inspection quantity 5, Batch size 50, Time/batch 60 s, Time/part = 60 / 50 = 1.2 s; Tool cost 3500 / 10 000 = 0.35.
    const r = sheet('Inspection', { ...NOTHING_STATED, 'Batch Size': 50, 'Tool Price': 3500, 'Tool Life': 10000 });
    expect(r.missing).toEqual([]);
    expect(r.value('Sampled Parts')).toBe(5);
    expect(r.value('Time per Sampled Part')).toBe(12);
    expect(r.sec).toBeCloseTo(1.2, 9);
    expect(r.value('Tool Cost per Part')).toBeCloseTo(0.35, 9);
  });

  it.each([
    [1, 1, 12], [3, 3, 12], [5, 5, 12], [49, 5, 60 / 49], [50, 5, 1.2], [51, 10, 120 / 51], [100, 10, 1.2], [300, 30, 1.2],
  ])('Inspection of a %i-part batch: %i sampled, %f s a part', (batch, sampled, perPart) => {
    const r = sheet('Inspection', { ...NOTHING_STATED, 'Batch Size': batch, 'Tool Price': 3500, 'Tool Life': 10000 });
    expect(r.value('Sampled Parts')).toBe(sampled);
    expect(r.sec).toBeCloseTo(perPart, 9);
  });

  it('spotting, countersinking and the edges follow the workbook (1152); what 1031 and 1035 shipped is kept', () => {
    expect(readFileSync(join(ROOT, 'migrations/1152_machining_edges_and_spots_workbook.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1152, spec));
    for (const n of [1031, 1035]) {
      const file = n === 1031 ? '1031_machining_mill_operation_calculators.sql' : '1035_machining_countersinking_calculator.sql';
      expect(readFileSync(join(ROOT, `migrations/${file}`), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(n, spec));
    }
    const current = loadMachiningCalculatorSpec().calculators;
    const fields = (name: string) => current.find((c) => c.name === name)!.fields;
    // No set time per hole or per edge is left.
    for (const name of ['Machining - Center Drilling', 'Machining - Countersinking', 'Machining - Chamfering', 'Machining - Filleting', 'Machining - Groove Milling']) {
      expect(fields(name).some((f) => /Time per (Hole|Unsized Edge)/.test(f.name) && f.source === 'default')).toBe(false);
      expect(fields(name).find((f) => f.name === 'Max Spindle Speed')).toMatchObject({ source: 'machine' });
    }
    // 1152 shipped Groove Milling as a copy of its Filleting; 1155 replaced it with the ball nose model, and 1152 still generates as applied.
    const shipped = loadMachiningCalculatorSpec({ includeSuperseded: true }).calculators.find((c) => c.name === 'Machining - Groove Milling' && c.migration === 1152)!;
    expect(shipped.supersededBy).toBe(1155);
    const filleting1152 = loadMachiningCalculatorSpec({ includeSuperseded: true }).calculators.find((c) => c.name === 'Machining - Filleting' && c.migration === 1152)!;
    expect(shipped.fields).toEqual(filleting1152.fields);
    expect(fields('Machining - Groove Milling').map((f) => f.name)).toContain('Path Length');
  });

  it('a ball nose finishes grooves and inside fillets, and a lathe plunges its grooves (1155)', () => {
    expect(readFileSync(join(ROOT, 'migrations/1155_machining_ball_nose_fillets_and_plunging.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1155, spec));
    const current = loadMachiningCalculatorSpec().calculators;
    const byName = (name: string) => current.find((c) => c.name === name)!;
    expect(calcs['Groove Milling']?.name).toBe('Machining - Groove Milling');
    expect(calcs['Concave Fillet Milling']?.name).toBe('Machining - Concave Fillet Milling');
    expect(calcs['Plunging']?.name).toBe('Machining - Plunging');
    // Groove Milling keeps its place and its machines (a live-tool lathe mills a groove in a slot); the new ones are appended.
    expect(current.findIndex((c) => c.name === 'Machining - Groove Milling')).toBeLessThan(current.findIndex((c) => c.name === 'Machining - Mask Cure'));
    // (the Tool Wear calculators of 1185 come after them: they time no operation)
    expect(current.filter((c) => !c.name.startsWith('Machining - Tool Wear')).slice(-2).map((c) => c.name)).toEqual(['Machining - Concave Fillet Milling', 'Machining - Plunging']);
    expect(byName('Machining - Groove Milling').machineClasses).toHaveLength(9);
    expect(byName('Machining - Concave Fillet Milling').machineClasses).toEqual(['3_axis_mill', '4_axis_mill', '5_axis_mill']);
    expect(byName('Machining - Plunging').machineClasses).toHaveLength(6);
    for (const name of ['Machining - Groove Milling', 'Machining - Concave Fillet Milling']) {
      const ballNose = byName(name);
      // Speed, feed and teeth from Haas's ball nose data by the material's milling name and the ball's diameter band.
      for (const field of ['Teeth', 'Cutting Speed', 'Table Cutter Diameter', 'Table Feed per Tooth']) {
        expect(ballNose.fields.find((f) => f.name === field)).toMatchObject({
          source: 'lookup', table: 'tblBallNoseCutData', group: { column: 'MillingMaterial', map: 'MillingMaterial' },
          range: { min: 'DiameterMinMm', max: 'DiameterMaxMm', input: 'Cutter Diameter' },
        });
      }
      expect(ballNose.description).toMatch(/Haas/);
      expect(ballNose.description).toMatch(/not for slotting/);
    }
  });

  /** A ball nose run on the workbook's real rows: Haas's mild steel row for the ball's diameter band. */
  const ballNose = (operation: string, values: Record<string, number>, tableRow: { teeth: number; vc: number; d: number; fz: number }) => sheet(operation, {
    Teeth: tableRow.teeth, 'Cutting Speed': tableRow.vc, 'Table Cutter Diameter': tableRow.d, 'Table Feed per Tooth': tableRow.fz,
    'Tool Price': 1337.5, 'Tool Life': 1000, ...values,
  });
  const STEEL_EIGHTH = { teeth: 4, vc: 161.544, d: 3.175, fz: 0.0254 };

  it('a Ø4 ball in mild steel along a 12.12 mm arc: 12 855 rpm, 1306 mm/min, (12.12 + 10 + 2) / 1306 min = 1.11 s -> 2 s', () => {
    // Haas 4 flute 3D profiling, P1 125 HB: 530 SFM = 161.544 m/min; the 1/8 in row (its band 0-4.7615 mm) .0010 in = 0.0254 mm a tooth.
    // n = 161 544 / (pi x 4) = 12 855.3 rpm; vf = 0.0254 x 4 x 12 855.3 = 1306.1 mm/min; 24.12 / 1306.1 = 0.018467 min = 1.108 s.
    const r = ballNose('Concave Fillet Milling', { 'Path Length': 12.12, Fillets: 3, 'Cutter Diameter': 4 }, STEEL_EIGHTH);
    expect(r.missing).toEqual([]);
    expect(r.value('Feed per Tooth')).toBeCloseTo(0.0254, 9);
    expect(r.value('Spindle Speed')).toBeCloseTo(12855.27, 1);
    expect(r.value('Machining Time')).toBeCloseTo(24.12 / (0.0254 * 4 * (161544 / (Math.PI * 4))), 4);
    expect(r.value('Time per Fillet')).toBe(2);
    expect(r.sec).toBe(6);
    expect(r.value('Tool Cost per Part')).toBeNaN();
    // Held to a 10 000 rpm machine: 24.12 / (0.0254 x 4 x 10 000) = 0.023740 min = 1.42 s -> still 2 s.
    expect(ballNose('Groove Milling', { 'Path Length': 12.12, Grooves: 1, 'Cutter Diameter': 4, 'Max Spindle Speed': 10000 }, STEEL_EIGHTH).sec).toBe(2);
  });

  it('a ball smaller than Haas\'s smallest is fed at the smallest row\'s chip load per diameter: Ø2 in steel = 0.008 x D', () => {
    const r = ballNose('Concave Fillet Milling', { 'Path Length': 50, Fillets: 1, 'Cutter Diameter': 2 }, STEEL_EIGHTH);
    expect(r.value('Feed per Tooth')).toBeCloseTo(0.016, 9);
    // n = 161 544 / (pi x 2) = 25 710.5 rpm; vf = 0.016 x 4 x 25 710.5 = 1645.5 mm/min; (50 + 10 + 1) / 1645.5 = 0.03707 min = 2.22 s -> 3 s.
    expect(r.sec).toBe(3);
  });

  it('Plunging a Ø30 R2 half-round groove in mild steel: a 4 mm insert, 0.1356 mm/rev, 2657 rpm, (2 + 10) / (0.1356 x 2657) = 2.0 s -> 2 s', () => {
    // tblGrooving code 1.0 (125 HB): 250.4 m/min; feed 0.06 at 1.75 mm, 0.27 at 8 mm: at 4 mm 0.06 + (4 - 1.75) / 6.25 x 0.21 = 0.1356.
    // n = 250 400 / (pi x 30) = 2656.8 rpm; (2 + 10) / (0.1356 x 2656.8) = 0.033309 min = 1.9985 s -> 2 s a groove.
    const plunge = (width: number, insert: number) => sheet('Plunging', {
      'Groove Diameter': 30, 'Groove Depth': 2, 'Groove Width': width, Grooves: 2, 'Insert Width': insert, 'Cutting Speed': 250.4, Feed: 0.1356,
      'Tool Price': 732.4, 'Tool Life': 1000,
    });
    const r = plunge(4, 4);
    expect(r.missing).toEqual([]);
    expect(r.value('Spindle Speed')).toBeCloseTo(2656.83, 1);
    expect(r.value('Plunges')).toBe(1);
    expect(r.value('Time per Groove')).toBe(2);
    expect(r.sec).toBe(4);
    // A groove wider than the widest insert (8 mm) takes several plunges: 12 mm / 8 = 2 plunges.
    expect(plunge(12, 8).value('Plunges')).toBe(2);
  });

  it('Center Drilling and Countersinking reproduce the Drilling sheet; an edge the End Milling sheet', () => {
    // Mild steel Ø6 spot: 17 m/min, 0.1 mm/rev, n = 17 000 / (pi x 6) = 901.9 rpm; (3 + 10) / (0.1 x 901.9) = 0.14414 min -> 9 s a hole.
    const spot = sheet('Center Drilling', { 'Hole Diameter': 6, 'Holes': 2, 'Speed Min': 17, 'Speed Max': 17, 'Feed': 0.1 });
    expect(spot.missing).toEqual([]);
    expect(spot.value('Spot Depth')).toBe(3);
    expect(spot.value('Time per Hole')).toBe(9);
    expect(spot.sec).toBe(18);
    // Ø8 countersink over a 4.8 mm hole: 1.6 mm deep; 0.23 mm/rev at 676.4 rpm; (1.6 + 10) / (0.23 x 676.4) = 0.07457 min -> 5 s.
    const csk = sheet('Countersinking', { 'Countersink Diameter': 8, 'Hole Diameter': 4.8, 'Holes': 1, 'Speed Min': 17, 'Speed Max': 17, 'Feed': 0.23 });
    expect(csk.value('Countersink Depth')).toBeCloseTo(1.6, 9);
    expect(csk.sec).toBe(5);
    // A 27 mm edge, 10 mm 3-tooth end mill, 450 m/min, 0.15 mm/tooth, held to a 10 000 rpm machine: (27 + 10 + 5) / (0.15 x 3 x 10 000) min
    // = 0.56 s -> 1 s an edge.
    const edge = sheet('Filleting', { 'Edge Length': 27, 'Edges': 3, 'Cutter Diameter': 10, 'Teeth': 3, 'Speed Min': 450, 'Speed Max': 450,
      'Feed per Tooth Min': 0.15, 'Feed per Tooth Max': 0.15, 'Max Spindle Speed': 10000 });
    expect(edge.value('Time per Edge')).toBe(1);
    expect(edge.sec).toBe(3);
  });

  it('RM Composition Analysis reproduces the workbook\'s sheet: 60 s a lot over its 300 parts, 0.2 s a part', () => {
    // The sheet: Time/part = 60 / (MOQ 0.6256 t x 1000 / part weight 2.0855 kg) = 60 / 300 = 0.2 s.
    expect(sheet('RM Composition Analysis', { 'Lot Size': 300 }).sec).toBeCloseTo(0.2, 9);
  });

  it('the milling line times its moves from data (1142): tool changes and rapids, not a flat 15 %', () => {
    expect(readFileSync(join(ROOT, 'migrations/1142_machining_milling_rapids_tool_changes.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1142, spec));
    const station = loadMachiningCalculatorSpec().calculators.find((c) => c.name === 'Machining - Milling')!;
    expect(station.fields.map((f) => f.name)).not.toContain('Rapids and Tool Change Allowance');
    expect(station.fields.find((f) => f.name === 'Cycle Time')!.formula).toBe('{Cutting Time} + {Tool Change Time Total} + {Rapid Time}');
  });

  it('Stock Prep Mill times its moves as the Milling station does (1149); what 1030 shipped is kept', () => {
    expect(readFileSync(join(ROOT, 'migrations/1149_machining_stock_prep_mill_moves_from_data.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1149, spec));
    expect(readFileSync(join(ROOT, 'migrations/1030_machining_calculators_batch_2.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1030, spec));
    const current = loadMachiningCalculatorSpec().calculators;
    const prep = current.find((c) => c.name === 'Machining - Stock Prep Mill')!;
    const station = current.find((c) => c.name === 'Machining - Milling')!;
    // The same fields and formulas as the Milling station: no flat allowance left.
    expect(prep.fields).toEqual(station.fields);
    expect(prep.fields.map((f) => f.name)).not.toContain('Rapids and Tool Change Allowance');
    expect(prep.fields.find((f) => f.name === 'Cycle Time')!.formula).toBe('{Cutting Time} + {Tool Change Time Total} + {Rapid Time}');
    // The engine sees only the current entry.
    expect(current.filter((c) => c.name === 'Machining - Stock Prep Mill')).toHaveLength(1);
  });

  it('a copied calculator keeps the version it was copied at: the Bulk Milling 1031 shipped stays the removal-rate model Rough Milling was then (a fresh database builds it so)', () => {
    // sameFieldsAs resolves at the copy's own migration, so a database built from the migrations in order and the spec agree: Rough Milling
    // moved to the workbook in 1140, Bulk Milling (the stock around the part, which no workbook sheet times) did not (user decision 2026-11-25).
    const all = loadMachiningCalculatorSpec({ includeSuperseded: true }).calculators;
    const shipped1031 = all.find((c) => c.name === 'Machining - Bulk Milling' && c.migration === 1031)!;
    expect(shipped1031.fields.map((f) => f.name)).toEqual(['Removed Volume', 'Material Removal Rate', 'Roughing Share', 'Finishing Rate Factor', 'Cycle Time']);
    // They are the fields of the Rough Milling 1031 shipped (Roughing Share 0.8), not of the End Milling sheet Rough Milling is now.
    expect(shipped1031.fields).toEqual(all.find((c) => c.name === 'Machining - Rough Milling' && c.migration === 1031)!.fields);
    expect(shipped1031.fields.find((f) => f.name === 'Roughing Share')!.default).toBe(0.8);
    expect(readFileSync(join(ROOT, 'migrations/1031_machining_mill_operation_calculators.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1031, spec));
    // Bulk Milling has had fields of its own since 1158, and 1208 is its current version: the engine sees only that one.
    expect(loadMachiningCalculatorSpec().calculators.filter((c) => c.name === 'Machining - Bulk Milling').map((c) => c.migration)).toEqual([1213]);
  });

  it('the named milling operations follow the workbook (1140); Bulk Milling did not move with them: it is still the removed volume at a removal rate', () => {
    expect(readFileSync(join(ROOT, 'migrations/1140_machining_milling_named_ops_workbook.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1140, spec));
    // Rough Milling is now the End Milling sheet; Bulk Milling (the stock around the part) is still the removed volume at a removal rate:
    // the fields 1031 shipped it with and, since 1206, the share of that rate a shop reaches on average.
    expect(calcs['Bulk Milling']?.fields.map((f) => f.field_name)).toEqual([
      'Removed Volume', 'Material Removal Rate', 'Roughing Share', 'Finishing Rate Factor', 'Average Rate Share',
      // since 1213: the cutter that roughs the stock, by how deep the stock is
      'Mean Stock Depth', 'Standard Cutter Diameter', 'Largest Roughing Cutter', 'Roughing Cutter Diameter', 'Cutter Rate Factor',
      'Average Removal Rate', 'Cycle Time',
    ]);
    expect(calcs['Rough Milling']?.fields.map((f) => f.field_name)).toContain('Width Passes');
  });

  it('Facing reproduces the workbook\'s Face Milling sheet, in whole passes: 4 x 5 passes, 21.99 min (the sheet: 3.62 x 5, 19.91 min)', () => {
    // D 60, 6 teeth, 40 m/min, 0.1 mm/tooth, 240 x 100 face, 10 mm deep at 2 mm a pass: n = 212.21 rpm; width passes ceil((240 - 30) / 58) =
    // 4, depth passes 5; (100 + 10 + 30) / (0.1 x 6 x 212.21) x 4 x 5 = 21.9911 min -> 1320 s.
    const run = sheet('Facing', {
      'Face Length': 100, 'Face Width': 240, 'Stock Depth': 10, 'Faces': 1, 'Cutter Diameter': 60, 'Teeth': 6,
      'Speed Min': 40, 'Speed Max': 40, 'Feed per Tooth Min': 0.1, 'Feed per Tooth Max': 0.1, 'Depth of Cut': 2,
    });
    expect([run.value('Width Passes'), run.value('Depth Passes')]).toEqual([4, 5]);
    expect(run.value('Machining Time')).toBeCloseTo(21.9911, 4);
    expect(run.sec).toBe(1320);
  });

  it('Rough Milling reproduces the workbook\'s End Milling sheet, in whole passes: 32.99 min (the sheet: 29.87 min on 3.62 width passes)', () => {
    // D 60, 4 teeth, 40 m/min, 0.1 mm/tooth, 240 x 100 x 10 at 2 mm a pass: the sheet's stepover D - 2 = 58; 4 x 5 passes;
    // (100 + 10 + 30) / (0.1 x 4 x 212.21) x 20 = 32.9867 min -> 1980 s.
    // The sheet's feed is its own cutter's: the standard cutter is that cutter, so nothing is scaled (1209).
    const run = sheet('Rough Milling', {
      'Cut Length': 100, 'Cut Width': 240, 'Cut Depth': 10, 'Cuts': 1, 'Cutter Diameter': 60, 'Standard Cutter Diameter': 60, 'Teeth': 4,
      'Speed Min': 40, 'Speed Max': 40, 'Feed per Tooth Min': 0.1, 'Feed per Tooth Max': 0.1, 'Depth of Cut': 2, 'Tool Price': 1337.5, 'Tool Life': 1000,
    });
    expect([run.value('Stepover'), run.value('Width Passes'), run.value('Depth Passes')]).toEqual([58, 4, 5]);
    expect(run.value('Machining Time')).toBeCloseTo(32.9867, 4);
    expect(run.sec).toBe(1980);
    expect(run.value('Tool Cost per Part')).toBeNaN();
  });

  it('the End Milling stepover is never less than half the cutter: a 3 mm cutter steps 1.5 mm, not D - 2 = 1 mm', () => {
    const run = sheet('Rough Milling', {
      'Cut Length': 20, 'Cut Width': 10, 'Cut Depth': 2, 'Cuts': 1, 'Cutter Diameter': 3, 'Standard Cutter Diameter': 3, 'Teeth': 2,
      'Speed Min': 100, 'Speed Max': 100, 'Feed per Tooth Min': 0.05, 'Feed per Tooth Max': 0.05, 'Depth of Cut': 2, 'Tool Price': 1337.5, 'Tool Life': 1000,
    });
    // ceil((10 - 1.5) / 1.5) = 6 width passes.
    expect([run.value('Stepover'), run.value('Width Passes')]).toEqual([1.5, 6]);
  });

  it('Slot Milling reproduces the workbook\'s Slot Milling sheet on its own depth rule: 0.35814 min, 22 s (the sheet: 0.35828 min, 22 s)', () => {
    // 16 x 12 x 6.5 with a 12 mm 4-tooth cutter, 50 m/min, 0.02 mm/tooth. A pass is as deep as the cutter is wide (the end milling table
    // pasted on the sheet: slot milling, axial depth of cut 1 x D), so the sheet's 6.5 mm is its one pass; n = 1326.29 rpm;
    // (16 + 10 + 12) / (0.02 x 4 x 1326.29) = 0.35814 min = 21.49 s -> 22 s. No depth is typed here: the calculator's own default.
    const run = sheet('Slot Milling', {
      'Slot Length': 16, 'Slot Width': 12, 'Slot Depth': 6.5, 'Slots': 1, 'Cutter Diameter': 12, 'Standard Cutter Diameter': 12, 'Teeth': 4,
      'Speed Min': 50, 'Speed Max': 50, 'Feed per Tooth Min': 0.02, 'Feed per Tooth Max': 0.02, 'Tool Price': 1337.5, 'Tool Life': 1000,
    });
    expect([run.value('Slotting Depth Ratio'), run.value('Depth of Cut'), run.value('Depth Passes'), run.value('Width Passes')]).toEqual([1, 12, 1, 1]);
    expect(run.value('Machining Time')).toBeCloseTo(0.3581, 4);
    expect(run.sec).toBe(22);
    // A slot deeper than its cutter takes a pass for each cutter diameter of depth: 30 mm with the 12 mm cutter, 3 passes, 65 s.
    const deep = sheet('Slot Milling', {
      'Slot Length': 16, 'Slot Width': 12, 'Slot Depth': 30, 'Slots': 1, 'Cutter Diameter': 12, 'Standard Cutter Diameter': 12, 'Teeth': 4,
      'Speed Min': 50, 'Speed Max': 50, 'Feed per Tooth Min': 0.02, 'Feed per Tooth Max': 0.02, 'Tool Price': 1337.5, 'Tool Life': 1000,
    });
    expect([deep.value('Depth Passes'), deep.sec]).toEqual([3, 65]);
  });

  it('the slot depth rule and the tap\'s cost ship in 1157; what 1140 and 1139 shipped is kept', () => {
    expect(readFileSync(join(ROOT, 'migrations/1157_machining_slot_depth_and_tap_cost.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1157, spec));
    const all = loadMachiningCalculatorSpec({ includeSuperseded: true }).calculators;
    const versions = (name: string) => all.filter((c) => c.name === name).map((c) => [c.migration ?? 804, c.supersededBy ?? null]);
    expect(versions('Machining - Slot Milling')).toEqual([[1031, 1140], [1140, 1157], [1157, 1158], [1158, 1187], [1187, 1209], [1209, null]]);
    expect(versions('Machining - Rigid Tapping')).toEqual([[804, 1139], [1139, 1157], [1157, 1158], [1158, 1187], [1187, null]]);
    // Half the cutter a pass until 1157: the sheet's own example (6.5 mm, a 12 mm cutter) took two passes.
    const ratioOf = (migration: number) => all.find((c) => c.name === 'Machining - Slot Milling' && c.migration === migration)!.fields.find((f) => f.name === 'Slotting Depth Ratio')!.default;
    expect([ratioOf(1140), ratioOf(1157)]).toEqual([0.5, 1]);
    // The tap's price and life are stated in the calculator (the workbook pictures the tap; its tool cost table has no row for one).
    const tapAt = (migration: number) => all.find((c) => c.name === 'Machining - Rigid Tapping' && c.migration === migration)!;
    expect(tapAt(1158).fields.filter((f) => f.name.startsWith('Tool')).map((f) => [f.name, f.source ?? null, f.default ?? f.formula])).toEqual([
      ['Tool Price', 'default', 498.4], ['Tool Life', 'default', 300], ['Tool Cost per Part', null, '{Tool Price} / {Tool Life}'],
    ]);
    // 1187 retires them: the tap's wear is costed by its minutes in cut (Machining - Tool Wear)
    const tap = spec.calculators.find((c) => c.name === 'Machining - Rigid Tapping')!;
    expect(tap.fields.filter((f) => f.name.startsWith('Tool'))).toEqual([]);
    expect(tap.fields.at(-1)!.name).toBe('Cycle Time');
  });

  it('Plunge Milling, corrected: plunges three quarters of a cutter apart along the slot (the sheet copies Slot Milling on 3.7 x 3.142 x 10 mm)', () => {
    // The sheet's 116.254 mm x 10 x 5 deep, a 10 mm 4-tooth cutter, 50 m/min, 0.05 mm/tooth: a step of 0.75 x 10 mm (Sandvik's plunge
    // step, 1158), ceil(116.254 / 7.5) = 16 plunges, each (5 + 10) / (0.05 x 4 x 1591.55) = 0.047124 min; 0.75398 min = 45.24 s -> 46 s.
    // (The sheet: 129 s, the slot formula over 5 passes.)
    const run = sheet('Plunge Milling', {
      'Slot Length': 116.254, 'Slot Width': 10, 'Slot Depth': 5, 'Slots': 1, 'Cutter Diameter': 10, 'Standard Cutter Diameter': 10, 'Teeth': 4,
      'Speed Min': 50, 'Speed Max': 50, 'Feed per Tooth Min': 0.05, 'Feed per Tooth Max': 0.05, 'Tool Price': 1337.5, 'Tool Life': 1000,
    });
    expect([run.value('Plunges'), run.value('Width Passes')]).toEqual([16, 1]);
    expect(run.value('Machining Time')).toBeCloseTo(0.754, 3);
    expect(run.sec).toBe(46);
  });

  it('a cutter narrower than the standard end mill is fed in proportion to its diameter (1209); at the standard cutter and above, the workbook\'s feed', () => {
    expect(readFileSync(join(ROOT, 'migrations/1209_machining_milling_feed_follows_cutter_diameter.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1209, spec));
    for (const name of ['Machining - Rough Milling', 'Machining - Slot Milling', 'Machining - Plunge Milling']) {
      const current = spec.calculators.find((c) => c.name === name);
      expect(current?.migration).toBe(1209);
      expect(current?.fields.filter((f) => /Feed per Tooth$|Standard Cutter/.test(f.name)).map((f) => [f.name, f.source ?? null, f.formula ?? null])).toEqual([
        ['Standard Cutter Diameter', 'engine', null],
        ['Workbook Feed per Tooth', null, '{Feed per Tooth Min} + {Range Position} * ({Feed per Tooth Max} - {Feed per Tooth Min})'],
        ['Feed per Tooth', null, '{Workbook Feed per Tooth} * min(1, {Cutter Diameter} / {Standard Cutter Diameter})'],
      ]);
      // Where the rule comes from is stated with the field: the workbook's own end milling table, by cutter diameter.
      expect(current?.fields.find((f) => f.name === 'Feed per Tooth')?.note).toMatch(/tblCorraxCutData.*0\.006 to 0\.01 mm\/tooth for a 3 to 5 mm cutter/);
    }
    // A slit 26 x 0.8 x 5 with a 0.8 mm 3-tooth cutter, 300 m/min, 0.1 mm/tooth at the 10 mm standard cutter, a 10 000 rpm spindle:
    // feed per tooth 0.1 x 0.8 / 10 = 0.008 mm; n = min(10 000, 119 366) = 10 000 rpm; 5 / 0.8 -> 7 passes;
    // (26 + 10 + 0.8) / (0.008 x 3 x 10 000) x 7 = 1.07333 min = 64.4 s -> 65 s. (Fed as a 10 mm cutter is: 5.15 s -> 6 s.)
    const slit = { 'Slot Length': 26, 'Slot Width': 0.8, 'Slot Depth': 5, 'Slots': 1, 'Cutter Diameter': 0.8, 'Teeth': 3,
      'Speed Min': 300, 'Speed Max': 300, 'Feed per Tooth Min': 0.1, 'Feed per Tooth Max': 0.1, 'Max Spindle Speed': 10_000 };
    const narrow = sheet('Slot Milling', { ...slit, 'Standard Cutter Diameter': 10 });
    expect([narrow.value('Workbook Feed per Tooth'), narrow.value('Spindle Speed'), narrow.value('Depth Passes')]).toEqual([0.1, 10_000, 7]);
    expect(narrow.value('Feed per Tooth')).toBeCloseTo(0.008, 9);
    expect(narrow.value('Machining Time')).toBeCloseTo(1.07333, 4);
    expect(narrow.sec).toBe(65);
    expect(sheet('Slot Milling', { ...slit, 'Standard Cutter Diameter': 0.8 }).sec).toBe(6);
    // A cutter wider than the standard one is not fed more than the workbook says.
    const wide = sheet('Slot Milling', { ...slit, 'Slot Width': 16, 'Cutter Diameter': 16, 'Standard Cutter Diameter': 10 });
    expect(wide.value('Feed per Tooth')).toBeCloseTo(0.1, 9);
    // Plunging and roughing follow the same rule: half the standard cutter, half the feed per tooth.
    const plunged = sheet('Plunge Milling', { 'Slot Length': 20, 'Slot Width': 5, 'Slot Depth': 5, 'Slots': 1, 'Cutter Diameter': 5, 'Standard Cutter Diameter': 10,
      'Teeth': 4, 'Speed Min': 50, 'Speed Max': 50, 'Feed per Tooth Min': 0.05, 'Feed per Tooth Max': 0.05 });
    expect(plunged.value('Feed per Tooth')).toBeCloseTo(0.025, 9);
    const roughed = sheet('Rough Milling', { 'Cut Length': 20, 'Cut Width': 5, 'Cut Depth': 2, 'Cuts': 1, 'Cutter Diameter': 5, 'Standard Cutter Diameter': 10,
      'Teeth': 4, 'Speed Min': 50, 'Speed Max': 50, 'Feed per Tooth Min': 0.05, 'Feed per Tooth Max': 0.05, 'Depth of Cut': 2 });
    expect(roughed.value('Feed per Tooth')).toBeCloseTo(0.025, 9);
    // Without the standard cutter the run names it as a gap: it does not fall back to the unscaled feed.
    expect(sheet('Slot Milling', slit).missing.join(' ')).toContain('Standard Cutter Diameter');
  });

  it('hole making follows the workbook (1139); Drill Press copies the 1139 Drilling, and what 804 and 1030 shipped is kept', () => {
    expect(readFileSync(join(ROOT, 'migrations/1139_machining_hole_making_workbook.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1139, spec));
    expect(calcs['Drill Press']?.fields).toEqual(calcs['Drilling']?.fields);
    expect(calcs['ID Turning']?.name).toBe('Machining - Internal Boring');
    expect(calcs['Boring']?.fields).toEqual(calcs['ID Turning']?.fields);
  });

  it('Drilling reproduces the workbook\'s Drilling sheet: 48 s a hole, 192 s for its 4 uses, the drill\'s Rs 1.0413 a part', () => {
    // Ø6.5 x 95 mm, 18 m/min, 0.15 mm/rev: n = 881.47 rpm; (95 + 10) / (0.15 x 881.47) = 0.7941 min = 47.65 s -> 48 s (the sheet: 48, 192).
    const run = sheet('Drilling', { 'Hole Diameter': 6.5, 'Hole Depth': 95, 'Holes': 4, 'Speed Min': 18, 'Speed Max': 18, 'Feed': 0.15, 'Tool Price': 624.8, 'Tool Life': 600 });
    expect(run.value('Time per Hole')).toBe(48);
    expect(run.sec).toBe(192);
    // the calculator prices no tool since migration 1187: the tool's wear is costed by its minutes in cut (Machining - Tool Wear)
    expect(run.value('Tool Cost per Part')).toBeNaN();
  });

  it('Step Drilling reproduces the workbook\'s Step Drilling sheet: 16 s a step, 64 s for its 4 uses', () => {
    // Ø3 x 6 mm, 6 m/min, 0.1 mm/rev: n = 636.62 rpm; (6 + 10) / (0.1 x 636.62) = 0.2513 min = 15.08 s -> 16 s (the sheet: 16, 64).
    const run = sheet('Step Drilling', { 'Step Diameter': 3, 'Step Depth': 6, 'Holes': 4, 'Speed Min': 6, 'Speed Max': 6, 'Feed': 0.1, 'Tool Price': 113.27, 'Tool Life': 1000 });
    expect(run.sec).toBe(64);
  });

  it('Reaming reproduces the workbook\'s Reaming sheet: the depth + 4 mm + the point length (D / 2) x 0.577', () => {
    // Ø25 x 60 mm, 45 m/min, 0.25 mm/rev: point 7.2125 mm; n = 572.96 rpm; (60 + 4 + 7.2125) / (0.25 x 572.96) = 0.4972 min (the sheet:
    // 0.4973) = 29.83 s -> 30 s.
    const run = sheet('Reaming', { 'Hole Diameter': 25, 'Hole Depth': 60, 'Holes': 1, 'Speed Min': 45, 'Speed Max': 45, 'Feed': 0.25 });
    expect(run.value('Point Length')).toBeCloseTo(7.2125, 4);
    expect(run.sec).toBe(30);
  });

  it('Internal Boring on the workbook\'s Internal Boring sheet row: its 2 passes, each timed at the diameter it cuts (210 s; the sheet: 200 s)', () => {
    expect(readFileSync(join(ROOT, 'migrations/1212_machining_boring_roughs_then_finishes.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1212, spec));
    // Ø30 to Ø32, 102 mm, 30 m/min, 0.2 mm/rev: 1 mm on the radius = one roughing pass (0.5 mm, under one 2 mm cut) and the finishing pass.
    // The sheet turns both at the drilled diameter's speed, n = 318.31 rpm: (102 + 4) / (0.2 x 318.31) x 2 = 199.81 s -> 200 s.
    // Each pass at the diameter it cuts: roughing at the mean Ø31, n = 308.04 rpm, 106 / (0.2 x 308.04) = 1.72055 min;
    // finishing at Ø32, n = 298.42 rpm, 106 / (0.2 x 298.42) = 1.77605 min. 3.4966 min = 209.80 s -> 210 s.
    const run = sheet('ID Turning', {
      'Initial Diameter': 30, 'Final Diameter': 32, 'Bore Length': 102, 'Bores': 1, 'Feed Min': 0.2, 'Feed Max': 0.2,
      'Rough Speed Min': 30, 'Rough Speed Max': 30, 'Finish Speed Min': 30, 'Finish Speed Max': 30,
      'Tool Price': 1585.68, 'Tool Life': 2000,
    });
    expect(run.missing).toEqual([]);
    expect(run.value('Rough Passes')).toBe(1);
    expect(run.value('Rough Spindle Speed')).toBeCloseTo(308.04, 2);
    expect(run.value('Finish Spindle Speed')).toBeCloseTo(298.42, 2);
    expect(run.sec).toBe(210);
    expect(run.value('Tool Cost per Part')).toBeNaN();
  });

  it('Internal Boring roughs a wide bore open and finishes it in one pass (1212): Ø38 to Ø62 is 7 passes, not 24 finishing cuts', () => {
    // Titanium on carbide: roughing 62 m/min, finishing 78 m/min, boring feed 0.333 mm/rev; a 20 mm long bore, 24 mm of travel a pass.
    // 12 mm on the radius: ceil((12 - 0.5) / 2) = 6 roughing passes at the mean Ø50, n = 394.70 rpm: 24 / (0.333 x 394.70) x 6 = 1.09560 min.
    // The finishing pass at Ø62, n = 400.45 rpm: 24 / (0.333 x 400.45) = 0.17998 min. 1.27558 min = 76.5 s -> 77 s.
    // Until 1212: 24 passes of 0.5 mm, all at the Ø38 speed (653.37 rpm): 2.6474 min = 159 s.
    const conditions = { 'Rough Speed Min': 62, 'Rough Speed Max': 62, 'Finish Speed Min': 78, 'Finish Speed Max': 78, 'Feed Min': 0.333, 'Feed Max': 0.333 };
    const bore = (seeds: Record<string, number>) => sheet('ID Turning', { 'Initial Diameter': 38, 'Final Diameter': 62, 'Bore Length': 20, 'Bores': 1, ...conditions, ...seeds });
    const run = bore({});
    expect(run.missing).toEqual([]);
    expect(run.value('Radial Stock')).toBe(12);
    expect(run.value('Rough Passes')).toBe(6);
    expect(run.value('Rough Mean Diameter')).toBe(50);
    expect(run.value('Rough Machining Time')).toBeCloseTo(1.0956, 4);
    expect(run.value('Finish Machining Time')).toBeCloseTo(0.17998, 4);
    expect(run.sec).toBe(77);
    // Two bores of the size: twice the time.
    expect(bore({ 'Bores': 2 }).sec).toBe(154);
    // The spindle cannot turn faster than the machine's: at 300 rpm, 24 / (0.333 x 300) x 7 = 1.68168 min = 100.9 s -> 101 s.
    expect(bore({ 'Max Spindle Speed': 300 }).sec).toBe(101);
    // A blank's own bore 3 mm undersize on the radius (Ø56): ceil(2.5 / 2) = 2 roughing passes at Ø59 (334.49 rpm) and the finishing pass:
    // 24 / (0.333 x 334.49) x 2 + 0.17998 = 0.61092 min = 36.7 s -> 37 s.
    const fromBlank = bore({ 'Initial Diameter': 56 });
    expect(fromBlank.value('Rough Passes')).toBe(2);
    expect(fromBlank.sec).toBe(37);
    // Stock within the finishing cut, none, or a hole already wider than asked: the one finishing pass, 10.8 s -> 11 s.
    expect(bore({ 'Initial Diameter': 61 }).value('Rough Passes')).toBe(0);
    expect(bore({ 'Initial Diameter': 61 }).sec).toBe(11);
    expect(bore({ 'Initial Diameter': 62 }).sec).toBe(11);
    expect(bore({ 'Initial Diameter': 70 }).value('Radial Stock')).toBe(0);
    expect(bore({ 'Initial Diameter': 70 }).sec).toBe(11);
  });

  it('a very wide bore is turned at its own cutting speed: Ø38 to Ø580 in aluminium is 59 minutes, not 31 at ten times the speed', () => {
    // Roughing 198 m/min, finishing 285 m/min, 0.333 mm/rev, a 25 mm long bore (29 mm of travel), a 1500 rpm lathe.
    // 271 mm on the radius: ceil(270.5 / 2) = 136 roughing passes at the mean Ø309, n = 203.97 rpm: 29 / (0.333 x 203.97) x 136 = 58.0666 min.
    // The finishing pass at Ø580, n = 156.41 rpm: 29 / (0.333 x 156.41) = 0.55679 min. 58.6234 min = 3517.4 s -> 3518 s.
    // Until 1212: 542 passes at 1500 rpm (the Ø38 speed, capped): 31.47 min, the edge at Ø580 running at 2733 m/min.
    const run = sheet('ID Turning', {
      'Initial Diameter': 38, 'Final Diameter': 580, 'Bore Length': 25, 'Bores': 1, 'Max Spindle Speed': 1500,
      'Rough Speed Min': 198, 'Rough Speed Max': 198, 'Finish Speed Min': 285, 'Finish Speed Max': 285, 'Feed Min': 0.333, 'Feed Max': 0.333,
    });
    expect(run.value('Rough Passes')).toBe(136);
    expect(run.value('Rough Spindle Speed')).toBeCloseTo(203.97, 2);
    expect(run.value('Finish Spindle Speed')).toBeCloseTo(156.41, 2);
    expect(run.sec).toBe(3518);
  });

  it('Tapping, corrected: the feed is the pitch and the tap goes in and back out (the sheet feeds 0.25 mm/rev, one way)', () => {
    // M25 x 1.5, 60 mm deep, 44 m/min: n = 560.22 rpm; 2 x (60 + 4) / (1.5 x 560.22) = 0.1523 min = 9.14 s -> 10 s.
    // (The sheet: (60 + 4) / (0.25 x 560.22) = 0.457 min, a drilling cut.)
    const run = sheet('Tapping', { 'Thread Diameter': 25, 'Thread Depth': 60, 'Thread Pitch': 1.5, 'Threads': 1, 'Speed Min': 44, 'Speed Max': 44 });
    expect(run.sec).toBe(10);
    // The tap's wear was the workbook's Rs 498.4 over 300 parts from 1157 to 1187; it is now costed by the tap's minutes in cut.
    expect(run.value('Tool Cost per Part')).toBeNaN();
  });

  it('the milling calculator prices the line of every mill station, and of the live-tool turning machines', () => {
    expect(['3 Axis Mill', '4 Axis Mill', '5 Axis Mill', 'MillTurn', '3 Axis Lathe'].map((station) => calcs[station]?.name)).toEqual(Array(5).fill('Machining - Milling'));
  });

  // The Tool Wear calculators (1185) time no operation: they output a cost, Tool Cost per Part, and are checked in tooling/tool-wear-operations.spec.ts.
  const timingCalculators = spec.calculators.filter((c) => !c.name.startsWith('Machining - Tool Wear'));

  it.each(timingCalculators.map((c) => [c.name, c] as const))('%s: every formula references only its own fields, and it outputs Cycle Time', (_name, c) => {
    const names = new Set(c.fields.map((f) => f.name));
    expect(names.has(CYCLE_TIME_FIELD)).toBe(true);
    for (const f of c.fields.filter((x) => x.formula)) {
      const refs = [...f.formula!.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
      expect(refs.filter((r) => !names.has(r))).toEqual([]);
    }
  });

  it.each(timingCalculators.map((c) => [c.name, c] as const))('%s: evaluates to a finite cycle time from its inputs', (_name, c) => {
    const seeds: Record<string, CalcSeed> = Object.fromEntries(
      c.fields.filter((f) => !f.formula && f.source !== 'default').map((f) => [f.name, { value: 2, source: 'test' }]),
    );
    // A station calculator is keyed by each station it prices ("3 Axis Mill", ...).
    const operation = c.operation === STATION_OPERATION ? spec.stations[c.machineClasses[0]!]! : c.operation;
    const run = runMachiningCalculator(calcs, operation, seeds);
    expect(run.missing).toEqual([]);
    expect(Number.isFinite(run.sec)).toBe(true);
    expect(run.sec).toBeGreaterThanOrEqual(0);
  });

  it('every operation the engine evaluates has a calculator in the spec', () => {
    const engine = readFileSync(join(ROOT, 'src/modules/bom-items/costing/machining/process/cost-machining-engine.ts'), 'utf-8');
    const called = new Set([...engine.matchAll(/runMachiningCalculator\([^,]+,\s*'([^']+)'/g)].map((m) => m[1]!));
    // Deep-hole lines pass their process name through a variable.
    called.add('Gun Drilling'); called.add('Deep Bore Machine');
    const specified = new Set(spec.calculators.map((c) => c.operation));
    expect([...called].filter((op) => !specified.has(op))).toEqual([]);
  });

  it('the sourced defaults ship in 1158 (user decisions 2026-11-25): each changed calculator is a new version, and what it replaced is kept', () => {
    expect(readFileSync(join(ROOT, 'migrations/1158_machining_sourced_defaults.sql'), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(1158, spec));
    const all = loadMachiningCalculatorSpec({ includeSuperseded: true }).calculators;
    const shipped = spec.calculators.filter((c) => c.migration === 1158);
    // Every replaced entry stays in the spec right before its replacement, so the display order of the calculators does not move.
    for (const c of shipped) {
      const i = all.findIndex((x) => x === all.find((y) => y.name === c.name && y.migration === 1158));
      expect(all[i - 1]).toMatchObject({ name: c.name, supersededBy: 1158 });
    }
    const value = (name: string, field: string) => spec.calculators.find((c) => c.name === `Machining - ${name}`)!.fields.find((f) => f.name === field)?.default;
    // Range Position 0.3: the median place of the workbook's worked feeds inside its ranges, on every calculator that has one.
    const withRange = spec.calculators.filter((c) => c.fields.some((f) => f.name === 'Range Position'));
    expect(withRange.map((c) => c.name.replace('Machining - ', '')).sort()).toEqual([
      'Boring', 'Center Drilling', 'Chamfering', 'Countersinking', 'Drill Press', 'Drilling', 'End Facing', 'Facing', 'Filleting', 'Finish Turning',
      'Internal Boring', 'Plunge Milling', 'Reaming', 'Rigid Tapping', 'Rough Milling', 'Rough Turning', 'Slot Milling', 'Step Drilling', 'Stock Prep Lathe',
    ]);
    for (const c of withRange) expect(c.fields.find((f) => f.name === 'Range Position')).toMatchObject({ default: 0.3, note: expect.stringContaining('median 0.29') });
    expect([
      value('Milling', 'Tool Change Time'), value('Stock Prep Mill', 'Tool Change Time'), value('Fine Finish Milling', 'Floor Stepover Ratio'),
      value('Fine Finish Milling', 'Wall Step-down Ratio'), value('Contouring', 'Wall Step-down Ratio'), value('Perimeter Milling', 'Wall Step-down Ratio'),
      value('Contouring', 'Scallop Height'), value('Obround Slot Milling', 'Slotting Depth Ratio'), value('Plunge Milling', 'Plunge Step Ratio'),
      value('Bulk Milling', 'Roughing Share'), value('Bulk Milling', 'Finishing Rate Factor'), value('Knurling', 'TPI'),
    ]).toEqual([4.2, 4.2, 0.95, 1.5, 1.5, 1.5, 0.0125, 1, 0.75, 0.9, 0.4, 32]);
    // A value with only a closest published basis says so; one with no source anywhere says that, and keeps its value.
    const note = (name: string, field: string) => spec.calculators.find((c) => c.name === `Machining - ${name}`)!.fields.find((f) => f.name === field)!.note!;
    expect(note('Fine Finish Milling', 'Floor Stepover Ratio')).toMatch(/^Closest published basis: Autodesk Fusion/);
    expect(note('Contouring', 'Scallop Height')).toMatch(/^Closest published basis \(derived\)/);
    expect(note('Bulk Milling', 'Roughing Share')).toMatch(/^Closest published basis: Otsuka/);
    expect(note('Bulk Milling', 'Finishing Rate Factor')).toMatch(/^No published source found/);
    // In 1158 Bulk Milling keeps the removal model it shipped with in 1031, now as fields of its own. 1206 has since replaced that version
    // (the average removal rate), so it is no longer among the current ones above: it is kept as it shipped, after the 1031 entry it replaced.
    const bulk1158 = all.find((c) => c.name === 'Machining - Bulk Milling' && c.migration === 1158)!;
    expect(bulk1158.supersededBy).toBe(1206);
    expect(all[all.indexOf(bulk1158) - 1]).toMatchObject({ name: 'Machining - Bulk Milling', migration: 1031, supersededBy: 1158 });
    expect(bulk1158.fields.map((f) => [f.name, f.default ?? null])).toEqual([
      ['Removed Volume', null], ['Material Removal Rate', null], ['Roughing Share', 0.9], ['Finishing Rate Factor', 0.4], ['Cycle Time', null],
    ]);
    // Every default of a calculator 1158 ships states where it comes from.
    const unsourced = shipped.flatMap((c) => c.fields.filter((f) => f.default != null && !f.note?.trim()).map((f) => `${c.name}: ${f.name}`));
    expect(unsourced).toEqual([]);
  });

  it('Bulk Milling is timed at the rate a shop reaches on average, a quarter of the material\'s removal rate (1208); what 1031, 1158 and 1206 shipped is kept', () => {
    const committed = readFileSync(join(ROOT, 'migrations/1208_machining_bulk_milling_quarter_rate.sql'), 'utf-8');
    expect(committed).toBe(buildMachiningCalculatorMigrationSql(1208, spec));
    // The migrations that shipped the earlier versions are the files they were.
    for (const [n, file] of [
      [1031, '1031_machining_mill_operation_calculators.sql'], [1158, '1158_machining_sourced_defaults.sql'], [1206, '1206_machining_bulk_milling_average_rate.sql'],
    ] as const) {
      expect(readFileSync(join(ROOT, 'migrations', file), 'utf-8')).toBe(buildMachiningCalculatorMigrationSql(n, spec));
    }
    const versions = loadMachiningCalculatorSpec({ includeSuperseded: true }).calculators.filter((c) => c.name === 'Machining - Bulk Milling');
    expect(versions.map((c) => [c.migration ?? 804, c.supersededBy ?? null])).toEqual([[1031, 1158], [1158, 1206], [1206, 1208], [1208, 1213], [1213, null]]);
    // Until 1206 the volume was divided by the material's removal rate itself.
    expect(versions[1]!.fields.at(-1)).toMatchObject({
      name: 'Cycle Time',
      formula: '({Removed Volume} * {Roughing Share} / {Material Removal Rate} + {Removed Volume} * (1 - {Roughing Share}) / ({Material Removal Rate} * {Finishing Rate Factor})) * 60',
    });
    // 1206 brought the share of that rate reached on average, at a fifth: that version is kept with its own default and note.
    const shipped1206 = versions[2];
    const share1206 = shipped1206.fields.find((f) => f.name === 'Average Rate Share');
    expect(share1206?.default).toBe(0.2);
    expect(share1206?.note).toMatch(/^The project owner's figure of 2026-12-03: over a whole roughing operation a shop reaches about a fifth of the material's removal rate\./);
    // The current version: the fields 1206 shipped, with the share at a quarter.
    const bulk = loadMachiningCalculatorSpec({ includeSuperseded: true }).calculators.find((c) => c.name === 'Machining - Bulk Milling' && c.migration === 1208)!;
    expect(bulk.migration).toBe(1208);
    expect(bulk.fields.map((f) => [f.name, f.unit, f.source ?? null, f.default ?? f.formula ?? null])).toEqual([
      ['Removed Volume', 'mm^3', 'cad', null],
      ['Material Removal Rate', 'mm^3/min', 'engine', null],
      ['Roughing Share', null, 'default', 0.9],
      ['Finishing Rate Factor', null, 'default', 0.4],
      ['Average Rate Share', null, 'default', 0.25],
      ['Average Removal Rate', 'mm^3/min', null, '{Material Removal Rate} * {Average Rate Share}'],
      ['Cycle Time', 's', null, '({Removed Volume} * {Roughing Share} / {Average Removal Rate} + {Removed Volume} * (1 - {Roughing Share}) / ({Average Removal Rate} * {Finishing Rate Factor})) * 60'],
    ]);
    // Nothing but the share and its note differs from the version it replaces: the description and every other field are the same.
    const otherFields = (c: typeof bulk) => c.fields.filter((f) => f.name !== 'Average Rate Share');
    expect(otherFields(bulk)).toEqual(otherFields(shipped1206));
    expect(bulk.description).toBe(shipped1206.description);
    // The share is the project owner's figure: its note says so, which share it replaces, why a share is taken at all, and that no
    // published source states it. The two defaults 1158 sourced keep their notes.
    const noteOf = (field: string) => bulk.fields.find((f) => f.name === field)!.note!;
    expect(noteOf('Average Rate Share')).toMatch(/^The project owner's figure of 2026-12-03: over a whole roughing operation a shop reaches a quarter of the rate in the removal-rate table \(tblMillingRemovalRate\)\./);
    expect(noteOf('Average Rate Share')).toContain('It replaces the fifth staged the same day by migration 1206.');
    expect(noteOf('Average Rate Share')).toContain('the table\'s rate is that of a cutter in full engagement');
    expect(noteOf('Average Rate Share')).toContain('No published source states this share');
    expect(noteOf('Roughing Share')).toMatch(/^Closest published basis: Otsuka/);
    expect(noteOf('Finishing Rate Factor')).toMatch(/^No published source found/);
    // The migration's header states it too.
    expect(committed).toContain('-- Machining - Bulk Milling, Average Rate Share = 0.25. The project owner\'s figure of 2026-12-03:');
    // 60 000 mm^3 removed at 60 000 mm^3/min: the average rate is 60 000 x 0.25 = 15 000 mm^3/min; 0.9 x 60 000 / 15 000 = 3.6 min of
    // roughing and 0.1 x 60 000 / (15 000 x 0.4) = 1.0 min at the finishing rate; 4.6 min = 276 s, four times the 69 s of the full rate.
    const run = runMachiningCalculator(calcs, 'Bulk Milling', {
      'Removed Volume': { value: 60000, source: 'test' }, 'Material Removal Rate': { value: 60000, source: 'test' },
    });
    expect(run.missing).toEqual([]);
    expect(run.trace.find((step) => step.fieldName === 'Average Removal Rate')?.value).toBe(15000);
    expect(run.sec).toBeCloseTo(276, 9);
  });

  it('a missing calculator is a named gap, not a number', () => {
    const run = runMachiningCalculator({}, 'Drilling', {});
    expect(run.sec).toBeNull();
    expect(run.missing[0]).toContain('none mapped');
  });
});

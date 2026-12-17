// The map from each machining calculator to the tool its time is cut with (tool-wear-operations.ts), the Tool Wear calculators
// (machining-calculators.json, migration 1185) and the reference tables they read, checked against the calculators and the staged
// tables as they are. And that the library is only a library: no engine reads it yet, so no quote has moved.
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

import { realToolWearReference, stagedTable } from './tool-wear-reference';
import { loadMachiningCalculatorSpec } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { buildMachiningCalculatorMigrationSql } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculators-migration';
import { toolRowsOf } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-tables';
import { specToolWearCalculators } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-wear-calculators';
import {
  NO_CUTTING_TOOL, NO_TOOL_DATA, TOOL_WEAR_CALCULATOR, TOOL_WEAR_CALCULATORS, TOOL_WEAR_OPERATIONS, TOOL_WEAR_TABLES,
} from '../../../../../../modules/bom-items/costing/machining/tooling/tool-wear-operations';

const BACKEND = join(__dirname, '../../../../../../..');
const SRC = join(BACKEND, 'src/modules');
const spec = loadMachiningCalculatorSpec();
const timing = spec.calculators.filter((c) => !c.name.startsWith(TOOL_WEAR_CALCULATOR));
const reference = realToolWearReference();
const FIELD = /\{([^}]+)\}/g;

describe('which tool each machining calculator is cut with', () => {
  it('places every current calculator once: with its tool, as cutting nothing of its own, or as a tool the data cannot cost', () => {
    const placed = [...Object.keys(TOOL_WEAR_OPERATIONS), ...NO_CUTTING_TOOL, ...Object.keys(NO_TOOL_DATA)];
    expect([...placed].sort()).toEqual(timing.map((c) => c.name).sort());
    expect(new Set(placed).size).toBe(placed.length);
  });

  it('states the minutes in cut, and the size of the tool, in the fields of the calculator itself', () => {
    for (const [name, op] of Object.entries(TOOL_WEAR_OPERATIONS)) {
      const fields = new Set(timing.find((c) => c.name === name)?.fields.map((f) => f.name));
      const named = [...op.cutMinutes.matchAll(FIELD)].map((m) => m.at(1) ?? '');
      expect(named.length).toBeGreaterThan(0);
      for (const field of named) if (!fields.has(field)) throw new Error(`${name}: minutes in cut name "${field}", which is not a field of the calculator`);
      if (op.sizeField && !fields.has(op.sizeField)) throw new Error(`${name}: the size field "${op.sizeField}" is not a field of the calculator`);
    }
  });

  it('reads tool rows only from tables that are staged and that hold a tool life or a cost', () => {
    for (const table of TOOL_WEAR_TABLES) {
      const rows = toolRowsOf(table, stagedTable(table));
      if (rows.length === 0) throw new Error(`${table} is not staged, or the reader finds no tool row in it`);
      expect(rows.some((r) => r.toolLifeMin != null || r.toolLifeCostUsd != null)).toBe(true);
    }
  });

  it('names the tool of each operation as its table or the price table does', () => {
    for (const [name, op] of Object.entries(TOOL_WEAR_OPERATIONS)) {
      if (!op.toolType) continue;
      const inTable = op.table ? (reference.tables[op.table] ?? []).some((r) => r.toolType === op.toolType) : false;
      const priced = reference.prices.some((p) => p.ToolType === op.toolType && (op.toolSeries == null || p.ToolSeries === op.toolSeries));
      if (!inTable && !priced) throw new Error(`${name}: no ${op.toolType} row in ${op.table ?? 'any reference table'} and none in tblToolPrice`);
    }
  });
});

describe('the Tool Wear calculators (migration 1185)', () => {
  const file = join(BACKEND, 'migrations/1185_machining_tool_wear_calculators.sql');
  const calculators = specToolWearCalculators();
  const base = Object.entries(calculators).find(([name]) => name === TOOL_WEAR_CALCULATOR)?.[1];

  it('is what the generator writes from the spec', () => {
    expect(readFileSync(file, 'utf8')).toBe(buildMachiningCalculatorMigrationSql(1185));
  });

  it('1187 retires the workbook tool price from the timing calculators, and is what the generator writes from the spec', () => {
    const retired = readFileSync(join(BACKEND, 'migrations/1187_machining_tool_cost_fields_retired.sql'), 'utf8');
    expect(retired).toBe(buildMachiningCalculatorMigrationSql(1187));
    // the thirteen calculators whose tool is costed by its minutes in cut, and the two that copy one of them
    const all = loadMachiningCalculatorSpec({ includeSuperseded: true }).calculators;
    const revised = all.filter((c) => c.migration === 1187).map((c) => c.name).sort();
    expect(revised).toEqual([
      'Machining - Boring', 'Machining - Concave Fillet Milling', 'Machining - Drill Press', 'Machining - Drilling', 'Machining - End Facing',
      'Machining - Groove Milling', 'Machining - Internal Boring', 'Machining - Parting', 'Machining - Plunge Milling', 'Machining - Plunging',
      'Machining - Rigid Tapping', 'Machining - Rough Milling', 'Machining - Slot Milling', 'Machining - Step Drilling', 'Machining - Thread Turning',
    ]);
    for (const c of all.filter((x) => x.migration === 1187)) expect(c.fields.map((f) => f.name).filter((name) => name.startsWith('Tool'))).toEqual([]);
    expect(retired).not.toContain('Tool Price');
  });

  it('holds one calculator for each tool family the operations name, each with the same fields', () => {
    for (const name of TOOL_WEAR_CALCULATORS) expect(Object.keys(calculators)).toContain(name);
    const fields = base?.fields.map((f) => [f.field_name, f.field_type, f.default_value]);
    expect(fields).toHaveLength(16);
    for (const def of Object.values(calculators)) expect(def.fields.map((f) => [f.field_name, f.field_type, f.default_value])).toEqual(fields);
  });

  it('maps to no catalogue operation, so it is never offered as an operation of a process', () => {
    const sql = readFileSync(file, 'utf8');
    expect(sql).not.toContain('INSERT INTO public.process_calculator_mappings');
    for (const c of spec.calculators.filter((x) => x.name.startsWith(TOOL_WEAR_CALCULATOR))) {
      expect(c.machineClasses).toEqual([]);
      expect(sql).toContain(`($q$${c.name}$q$, ${c.fields.length}, 0)`);
    }
    // every calculator that computes an operation still has its catalogue rows
    for (const c of timing) expect(c.machineClasses.length).toBeGreaterThan(0);
  });

  it('computes the wear and the worn-tool changes by the stated formulas', () => {
    const formula = (field: string) => String(base?.fields.find((f) => f.field_name === field)?.default_value);
    expect(formula('Tool Lives per Part')).toBe('{Time in Cut} / ({Tool Life} * {Tool Life Adjustment} * {Series Life Multiplier})');
    expect(formula('Tool Wear Cost per Part')).toBe('{Tool Lives per Part} * {Tool Life Cost} * {Inserts in Cut} * {Tool Cost Adjustment} * {Series Cost Multiplier}');
    expect(formula('Worn Tool Change Time per Part')).toBe('{Tool Lives per Part} * {Worn Tool Change Time} * {Tool Replacement Switch}');
    expect(formula('Worn Tool Change Cost per Part')).toBe('{Worn Tool Change Time per Part} / 3600 * {Machine Hour Rate}');
    expect(formula('Tool Cost per Part')).toBe('{Tool Wear Cost per Part} + {Worn Tool Change Cost per Part}');
  });
});

describe('the reference tool tables, as they are staged', () => {
  it('reads a document table: one life and cost for every material (turning inserts, 35 minutes, 6 USD)', () => {
    const rows = toolRowsOf('tblGeneralTurning', stagedTable('tblGeneralTurning'));
    expect(rows).toHaveLength(91);
    expect(rows.every((r) => r.toolType === 'Turning Insert' && r.toolLifeMin === 35 && r.toolLifeCostUsd === 6 && r.key === null)).toBe(true);
  });

  it('reads a cost stated per diameter breakpoint, with the construction of each (carbide drills)', () => {
    const rows = toolRowsOf('tblDrilling', stagedTable('tblDrilling'));
    const first = rows[0]?.cutCode;
    expect(rows.filter((r) => r.cutCode === first).map((r) => [r.diameterMm, r.construction, r.toolLifeMin, r.toolLifeCostUsd])).toEqual([
      [0.1, 'Solid', 15, 2.32], [19.9, 'Solid', 15, 6.3], [20, 'Insert-Based', 15, 0.9], [60, 'Insert-Based', 15, 2.66],
    ]);
  });

  it('reads flat rows under any of the column spellings of the export, and a tool priced by the minute', () => {
    expect(toolRowsOf('tblReaming', stagedTable('tblReaming'))[0]).toMatchObject({ toolType: 'Ream', toolLifeMin: 15, toolLifeCostUsd: 6, lifeColumn: 'ToolLifeMin', costColumn: 'ToolLifeCostUSD' });
    expect(toolRowsOf('tblGrooving', stagedTable('tblGrooving'))[0]).toMatchObject({ toolType: 'Grooving Insert', toolLifeMin: 15, lifeColumn: 'Tool Life (min)', costColumn: 'Tool Life Cost (USD)' });
    expect(toolRowsOf('tblWireEDMing', stagedTable('tblWireEDMing'))[0]).toMatchObject({ toolType: 'EDM Wire', pricedPerMinute: true, toolLifeMin: 1, toolLifeCostUsd: 0.0675 });
  });

  it('finds no tool figure in a table that states neither a life nor a cost, and no row in one that is not staged', () => {
    expect(toolRowsOf('tblShaving', stagedTable('tblShaving')).every((r) => r.toolLifeMin == null && r.toolLifeCostUsd == null)).toBe(true);
    expect(toolRowsOf('tblNotStaged', null)).toEqual([]);
  });
});

describe('where the library is wired in', () => {
  /** Every TypeScript source file under a folder. */
  const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts') ? [path] : [];
  });

  it('is read by what still needs it: the costing service builds the tooling input, the lookup reads its tables, the catalog lists its calculators', () => {
    const importers = sources(SRC)
      .filter((file) => !file.includes('/costing/machining/tooling/'))
      .filter((file) => /from '[^']*\/tooling\/(tool-|material-key)/.test(readFileSync(file, 'utf8')))
      .map((file) => file.slice(SRC.length + 1))
      .sort();
    expect(importers).toEqual([
      'bom-items/bom-item-costing.service.ts',
      'bom-items/costing/machining/lookup/machining-lookup.service.ts',
      // the type of the tooling input only: no machining line is charged a tool's wear (owner decision 2026-12-17), so nothing times a
      // tool's minutes in cut any more; the input still carries what the workholding items are priced from
      'bom-items/costing/machining/process/cost-machining-engine.ts',
      // the price region only (which rows of a price table a location reads): the workholding items are priced the same way
      'bom-items/costing/machining/workholding/workholding-tooling.ts',
      'bom-items/dto/cost-breakdown.dto.ts',
      'bom-items/services/calculator-catalog.service.ts',
    ]);
  });

  it('retires the workbook tool price over a life in parts from every timing calculator whose tool is now costed by its minutes in cut (migration 1187)', () => {
    const withToolPrice = timing.filter((c) => c.fields.some((f) => f.name === 'Tool Cost per Part' && f.formula === '{Tool Price} / {Tool Life}')).map((c) => c.name);
    // what keeps it: the inspection gauge (no cutting tool) and the knurling wheel (no published tool life: the workbook's figure until one is on file)
    expect(withToolPrice.sort()).toEqual(['Machining - Inspection', 'Machining - Knurling']);
    for (const name of withToolPrice) expect(name in TOOL_WEAR_OPERATIONS).toBe(false);
    for (const c of timing.filter((x) => x.name in TOOL_WEAR_OPERATIONS)) expect(c.fields.map((f) => f.name)).not.toContain('Tool Price');
  });
});

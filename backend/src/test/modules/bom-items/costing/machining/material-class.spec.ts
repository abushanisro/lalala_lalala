import { readFileSync } from 'fs';
import { join } from 'path';

import {
  MACHINING_CLASSES, machiningClassOfRecord, rememberMaterialClass, rememberedMaterialClass, resolveMaterialClassRules, standInNote,
} from '../../../../../modules/bom-items/costing/machining/material-class';
import { detectMaterialClass, materialClassFromName } from '../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { runWithRequestCache } from '../../../../../modules/bom-items/costing/shared/core/request-cache';

// The table as migration 1200 stages it.
const migration = readFileSync(join(__dirname, '../../../../../../migrations/1200_material_machining_class.sql'), 'utf8');
const staged = JSON.parse(migration.slice(migration.indexOf('{"table_name"'), migration.indexOf("}'::jsonb") + 1).replace(/''/g, "'")) as { rows: Array<Record<string, unknown>> };
const rules = resolveMaterialClassRules(staged.rows);
const record = (materialType: string | null, cutCode: number | null = null, materialClass: string | null = null) => ({ materialType, cutCode, materialClass });
const classOf = (...args: Parameters<typeof record>) => machiningClassOfRecord(rules, record(...args))?.matClass;

describe('the machining class of a database material (material_machining_class, migration 1200)', () => {
  it('every row of the migration is a rule, and names a class the cutting data is keyed by, or none yet', () => {
    expect(rules).toHaveLength(staged.rows.length);
    for (const rule of rules) expect(rule.machiningClass === null || MACHINING_CLASSES.includes(rule.machiningClass)).toBe(true);
    // A row that names no material, a class the engines do not know, or a family that is no whole number, is not a rule.
    expect(resolveMaterialClassRules([
      { 'Machining Class': 'aluminum' }, { 'Material Type': 'Steel', 'Machining Class': 'unobtainium' }, { 'Material Type': 'Steel', 'Cut Code Family': 1.5, 'Machining Class': 'mild_steel' },
    ])).toEqual([]);
    expect(resolveMaterialClassRules(null)).toEqual([]);
  });

  it('is the class of its type, whatever the material is named', () => {
    expect(classOf('Copper', 33.1)).toBe('copper_alloy');
    expect(classOf('Brass', 33.2)).toBe('copper_alloy');
    expect(classOf('Aluminum', 30.11)).toBe('aluminum');
    expect(classOf('Stainless Steel', 5.21)).toBe('stainless');
    expect(classOf('Titanium', null)).toBe('titanium');
    expect(classOf('Carbon Steel', 1.1)).toBe('mild_steel');
    // The type is read as the database writes it, whatever its case.
    expect(classOf('stainless steel', 5.1)).toBe('stainless');
  });

  it('a type that holds two kinds is told apart by its cut-code family: a hardened or maraging steel is a tool steel', () => {
    expect(classOf('Steel', 1.1)).toBe('mild_steel');
    expect(classOf('Steel', 2.3)).toBe('mild_steel');
    expect(classOf('Steel', null)).toBe('mild_steel');
    expect(classOf('Steel', 15.12)).toBe('tool_steel');
    expect(classOf('Steel', 3.2)).toBe('tool_steel');
    // A stainless of family 15 (precipitation hardened, martensitic) is a stainless still.
    expect(classOf('Stainless Steel', 15.22)).toBe('stainless');
  });

  it('every type of the Plastic & Rubber material class is plastic, with or without a cut code', () => {
    expect(classOf('Thermoplastic', null, 'Plastic & Rubber')).toBe('plastic');
    expect(classOf('Nylon', 41.1, 'Plastic & Rubber')).toBe('plastic');
    expect(classOf(null, null, 'Plastic & Rubber')).toBe('plastic');
  });

  it('says a type has no class of its own yet, with why, and assumes nothing for it', () => {
    for (const type of ['Gray Iron', 'Ductile Iron', 'Malleable Cast Iron', 'Magnesium', 'Zinc', 'Inconel', 'Heat Resistant', 'Cobalt Chrome', 'Composites', 'Lead']) {
      const said = machiningClassOfRecord(rules, record(type, 8.1, type === 'Composites' ? null : 'Ferrous'));
      expect(said).toMatchObject({ matClass: null });
      expect(said!.basis).not.toBe('');
    }
    expect(standInNote('Gray Iron', 'mild_steel', 'cast iron: its cutting data is in the workbook, and no class reaches it yet'))
      .toBe('Gray Iron has no cutting data of its own yet (cast iron: its cutting data is in the workbook, and no class reaches it yet): it is machined here with the cutting data of mild steel, read from its name.');
  });

  it('says nothing of a type the table does not name', () => {
    expect(machiningClassOfRecord(rules, record('Default', 1.5))).toBeNull();
    expect(machiningClassOfRecord(rules, record('Generic', 1.1))).toBeNull();
    expect(machiningClassOfRecord(rules, record(null, 30.1))).toBeNull();
  });
});

describe('the class a costing resolved is the class every reader of it gets', () => {
  // A copper named by its number. The name list reads the "1100" inside it as the aluminium of that number.
  const GRADE = 'C11000 ETP';

  it('outside a costing, and for a grade a costing did not resolve, the name is read as before', () => {
    expect(materialClassFromName(GRADE)).toBe('aluminum');
    expect(detectMaterialClass(GRADE)).toBe('aluminum');
    rememberMaterialClass(GRADE, 'copper_alloy');                        // no costing in scope: nothing is kept
    expect(rememberedMaterialClass(GRADE)).toBeNull();
    expect(detectMaterialClass(GRADE)).toBe('aluminum');
    runWithRequestCache(() => {
      expect(detectMaterialClass(GRADE)).toBe('aluminum');
      expect(detectMaterialClass(null)).toBe('mild_steel');
    });
  });

  it('inside a costing the resolved class wins over the name, for that grade however it is spaced or cased, and for no other', async () => {
    await runWithRequestCache(async () => {
      rememberMaterialClass(GRADE, 'copper_alloy');
      expect(detectMaterialClass(GRADE)).toBe('copper_alloy');
      await Promise.resolve();
      // It holds across the costing's own awaits.
      expect(detectMaterialClass(`  ${GRADE.toLowerCase()} `)).toBe('copper_alloy');
      expect(detectMaterialClass('C26000')).toBe('copper_alloy');          // by name ("C26"), as before
      expect(detectMaterialClass('AISI 1018')).toBe('mild_steel');
    });
  });

  it('one costing does not see what another resolved', async () => {
    const first = runWithRequestCache(async () => { rememberMaterialClass(GRADE, 'copper_alloy'); await Promise.resolve(); return detectMaterialClass(GRADE); });
    const second = runWithRequestCache(async () => { await Promise.resolve(); return detectMaterialClass(GRADE); });
    await expect(Promise.all([first, second])).resolves.toEqual(['copper_alloy', 'aluminum']);
  });

  it('a costing started inside another shares its scope, as the routes of one comparison do', async () => {
    await runWithRequestCache(async () => {
      await runWithRequestCache(async () => { rememberMaterialClass(GRADE, 'copper_alloy'); await Promise.resolve(); });
      expect(detectMaterialClass(GRADE)).toBe('copper_alloy');
    });
  });
});

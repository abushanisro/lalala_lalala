import { readFileSync } from 'fs';
import { join } from 'path';

import {
  MACHINING_CLASSES,
  machiningClassOfRecord,
  rememberMaterialClass,
  rememberedMaterialClass,
  resolveMaterialClassRules,
  standInNote,
} from '../../../../../modules/bom-items/costing/machining/material-class';
import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { MACHINING_MATERIAL } from '../../../../../modules/bom-items/costing/machining/lookup/machining-material-hardness';
import {
  THREAD_ENGAGEMENT,
  computeDrillCycle,
  computeTapCycle,
  detectMaterialClass,
  largestDrillMm,
  materialClassFromName,
} from '../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { runWithRequestCache } from '../../../../../modules/bom-items/costing/shared/core/request-cache';

import { workbookFixture } from './workbook-fixture';

const migration = readFileSync(
  join(__dirname, '../../../../../../migrations/1200_material_machining_class.sql'),
  'utf8',
);
const staged = JSON.parse(
  migration
    .slice(migration.indexOf('{"table_name"'), migration.indexOf("}'::jsonb") + 1)
    .replace(/''/g, "'"),
) as { rows: Array<Record<string, unknown>> };
const rules = resolveMaterialClassRules(staged.rows);
const record = (
  materialType: string | null,
  cutCode: number | null = null,
  materialClass: string | null = null,
) => ({ materialType, cutCode, materialClass });
const classOf = (...args: Parameters<typeof record>) =>
  machiningClassOfRecord(rules, record(...args))?.matClass;

describe('the machining class of a database material (material_machining_class, migration 1200)', () => {
  it('every row of the migration is a rule, and names a class the cutting data is keyed by, or none yet', () => {
    expect(rules).toHaveLength(staged.rows.length);
    for (const rule of rules)
      expect(
        rule.machiningClass === null || MACHINING_CLASSES.includes(rule.machiningClass),
      ).toBe(true);
    expect(
      resolveMaterialClassRules([
        { 'Machining Class': 'aluminum' },
        { 'Material Type': 'Steel', 'Machining Class': 'unobtainium' },
        {
          'Material Type': 'Steel',
          'Cut Code Family': 1.5,
          'Machining Class': 'mild_steel',
        },
      ]),
    ).toEqual([]);
    expect(resolveMaterialClassRules(null)).toEqual([]);
  });

  it('is the class of its type, whatever the material is named', () => {
    expect(classOf('Copper', 33.1)).toBe('copper_alloy');
    expect(classOf('Brass', 33.2)).toBe('copper_alloy');
    expect(classOf('Aluminum', 30.11)).toBe('aluminum');
    expect(classOf('Stainless Steel', 5.21)).toBe('stainless');
    expect(classOf('Titanium', null)).toBe('titanium');
    expect(classOf('Carbon Steel', 1.1)).toBe('mild_steel');
    expect(classOf('stainless steel', 5.1)).toBe('stainless');
  });

  it('a type that holds two kinds is told apart by its cut-code family: a hardened or maraging steel is a tool steel', () => {
    expect(classOf('Steel', 1.1)).toBe('mild_steel');
    expect(classOf('Steel', 2.3)).toBe('mild_steel');
    expect(classOf('Steel', null)).toBe('mild_steel');
    expect(classOf('Steel', 15.12)).toBe('tool_steel');
    expect(classOf('Steel', 3.2)).toBe('tool_steel');
    expect(classOf('Stainless Steel', 15.22)).toBe('stainless');
  });

  it('every type of the Plastic & Rubber material class is plastic, with or without a cut code', () => {
    expect(classOf('Thermoplastic', null, 'Plastic & Rubber')).toBe('plastic');
    expect(classOf('Nylon', 41.1, 'Plastic & Rubber')).toBe('plastic');
    expect(classOf(null, null, 'Plastic & Rubber')).toBe('plastic');
  });

  it('says a type has no class of its own yet, with why, and assumes nothing for it', () => {
    for (const type of [
      'Gray Iron',
      'Ductile Iron',
      'Malleable Cast Iron',
      'Magnesium',
      'Zinc',
      'Inconel',
      'Heat Resistant',
      'Cobalt Chrome',
      'Composites',
      'Lead',
    ]) {
      const said = machiningClassOfRecord(
        rules,
        record(type, 8.1, type === 'Composites' ? null : 'Ferrous'),
      );
      expect(said).toMatchObject({ matClass: null });
      expect(said!.basis).not.toBe('');
    }
    expect(
      standInNote(
        'Gray Iron',
        'mild_steel',
        'cast iron: its cutting data is in the workbook, and no class reaches it yet',
      ),
    ).toBe(
      'Gray Iron has no cutting data of its own yet (cast iron: its cutting data is in the workbook, and no class reaches it yet): it is machined here with the cutting data of mild steel, read from its name.',
    );
  });

  it('says nothing of a type the table does not name', () => {
    expect(machiningClassOfRecord(rules, record('Default', 1.5))).toBeNull();
    expect(machiningClassOfRecord(rules, record('Generic', 1.1))).toBeNull();
    expect(machiningClassOfRecord(rules, record(null, 30.1))).toBeNull();
  });
});

describe('the class a costing resolved is the class every reader of it gets', () => {
  const GRADE = 'C11000 ETP';

  it('outside a costing, and for a grade a costing did not resolve, the name is read as before', () => {
    expect(materialClassFromName(GRADE)).toBe('aluminum');
    expect(detectMaterialClass(GRADE)).toBe('aluminum');
    rememberMaterialClass(GRADE, 'copper_alloy');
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
      expect(detectMaterialClass(`  ${GRADE.toLowerCase()} `)).toBe('copper_alloy');
      expect(detectMaterialClass('C26000')).toBe('copper_alloy');
      expect(detectMaterialClass('AISI 1018')).toBe('mild_steel');
    });
  });

  it('one costing does not see what another resolved', async () => {
    const first = runWithRequestCache(async () => {
      rememberMaterialClass(GRADE, 'copper_alloy');
      await Promise.resolve();
      return detectMaterialClass(GRADE);
    });
    const second = runWithRequestCache(async () => {
      await Promise.resolve();
      return detectMaterialClass(GRADE);
    });
    await expect(Promise.all([first, second])).resolves.toEqual([
      'copper_alloy',
      'aluminum',
    ]);
  });

  it('a costing started inside another shares its scope, as the routes of one comparison do', async () => {
    await runWithRequestCache(async () => {
      await runWithRequestCache(async () => {
        rememberMaterialClass(GRADE, 'copper_alloy');
        await Promise.resolve();
      });
      expect(detectMaterialClass(GRADE)).toBe('copper_alloy');
    });
  });
});

describe('the cast irons and magnesium have classes of their own (migration 1201)', () => {
  const sql = readFileSync(
    join(
      __dirname,
      '../../../../../../migrations/1201_cast_iron_and_magnesium_machining_classes.sql',
    ),
    'utf8',
  );
  const literal = (n: number): Array<Record<string, unknown>> => {
    const parts = sql.split("'[").slice(1);
    return JSON.parse(
      `[${parts[n]!.slice(0, parts[n]!.indexOf("]'::jsonb"))}]`.replace(/''/g, "'"),
    ) as Array<Record<string, unknown>>;
  };
  const [groups, removal, finishing, typed] = [
    literal(0),
    literal(1),
    literal(2),
    literal(4),
  ];
  const NEW = [
    'gray_iron_ferritic',
    'gray_iron_pearlitic',
    'ductile_iron_ferritic',
    'ductile_iron_martensitic',
    'malleable_iron_ferritic',
    'malleable_iron_martensitic',
    'magnesium',
  ] as const;
  const TYPES = ['Gray Iron', 'Ductile Iron', 'Malleable Cast Iron', 'Magnesium'];
  const after = resolveMaterialClassRules([
    ...staged.rows.filter((row) => !TYPES.includes(String(row['Material Type']))),
    ...typed,
  ]);
  const classAfter = (materialType: string, cutCode: number | null) =>
    machiningClassOfRecord(after, { materialType, cutCode, materialClass: 'Ferrous' })
      ?.matClass;

  it('every class the engines key cutting data by has its hardness and its thread engagement, and the migration stages each new one in every class-keyed table', () => {
    expect(Object.keys(MACHINING_MATERIAL).sort()).toEqual([...MACHINING_CLASSES].sort());
    expect(Object.keys(THREAD_ENGAGEMENT).sort()).toEqual([...MACHINING_CLASSES].sort());
    for (const rows of [groups, removal, finishing])
      expect(rows.map((row) => row['MaterialClass'])).toEqual([...NEW]);
    for (const cls of NEW) expect(sql).toContain(`'${cls}'`);
    expect(NEW.every((cls) => MACHINING_CLASSES.includes(cls))).toBe(true);
  });

  it('a cast iron is the kind its cut code says, as the workbook tabulates the irons', () => {
    expect(classAfter('Gray Iron', 8.1)).toBe('gray_iron_ferritic');
    expect(classAfter('Gray Iron', 8.2)).toBe('gray_iron_pearlitic');
    expect(classAfter('Ductile Iron', 9.1)).toBe('ductile_iron_ferritic');
    expect(classAfter('Ductile Iron', 9.2)).toBe('ductile_iron_martensitic');
    expect(classAfter('Malleable Cast Iron', 7.1)).toBe('malleable_iron_ferritic');
    expect(classAfter('Malleable Cast Iron', 7.2)).toBe('malleable_iron_ferritic');
    expect(classAfter('Malleable Cast Iron', 7.3)).toBe('malleable_iron_martensitic');
    expect(classAfter('Magnesium', 30.21)).toBe('magnesium');
    expect([
      classAfter('Gray Iron', null),
      classAfter('Ductile Iron', 9.9),
      classAfter('Malleable Cast Iron', null),
    ]).toEqual([
      'gray_iron_pearlitic',
      'ductile_iron_ferritic',
      'malleable_iron_ferritic',
    ]);
  });

  it('leaves the types it does not give a class as they were: said to have none yet', () => {
    for (const type of [
      'Zinc',
      'Zinc-Aluminum',
      'Inconel',
      'Heat Resistant',
      'Cobalt Chrome',
      'Lead',
      'Composites',
    ]) {
      expect(
        machiningClassOfRecord(after, {
          materialType: type,
          cutCode: 20.2,
          materialClass: null,
        }),
      ).toMatchObject({ matClass: null });
    }
    expect(classAfter('Steel', 15.12)).toBe('tool_steel');
    expect(classAfter('Copper', 33.3)).toBe('copper_alloy');
  });

  describe('each new class reaches cutting data of its own in the workbook', () => {
    const workbook = workbookFixture();
    workbook.tables['tblCuttingMaterialGroup'] = [
      ...(workbook.tables['tblCuttingMaterialGroup'] as unknown[]).filter(
        (row) => !NEW.includes((row as { MaterialClass: never }).MaterialClass),
      ),
      ...groups,
    ];
    const calculators = specAsCalculators();
    const MILL = { 'Max Spindle Speed': { value: 8000, source: 'test mill' } };
    const column = (table: string, name: string) =>
      new Set(
        (workbook.tables[table] as Array<Record<string, unknown>>).map(
          (row) => row[name],
        ),
      );

    it('every workbook row a class names is one the workbook holds', () => {
      for (const row of groups) {
        expect(column('tblTurningConditions', 'WorkGroup').has(row['TurningGroup'])).toBe(
          true,
        );
        expect(column('tblHssHoleSpeeds', 'WorkGroup').has(row['HssGroup'])).toBe(true);
        expect(
          column('tblDrillReamData', 'WorkMaterial').has(row['DrillReamMaterial']),
        ).toBe(true);
        expect(
          column('tblMillingConditions', 'WorkMaterial').has(row['MillingMaterial']),
        ).toBe(true);
      }
    });

    it("a hole is drilled and a thread tapped on the class's own speeds: timed, with nothing missing", () => {
      for (const cls of NEW) {
        expect(largestDrillMm(workbook, cls)).toBeGreaterThan(0);
        const drilled = runWithRequestCache(() => {
          rememberMaterialClass("the part's grade", cls);
          return computeDrillCycle(
            10,
            "the part's grade",
            20,
            workbook,
            calculators,
            1,
            undefined,
            MILL,
          );
        });
        expect(drilled.missing).toEqual([]);
        expect(drilled.sec).toBeGreaterThan(0);
        const tapped = computeTapCycle(
          { size: 'M8', count: 1, depthMm: 12 },
          cls,
          workbook,
          calculators,
          MILL,
        );
        expect(tapped.missing).toEqual([]);
        expect(tapped.sec).toBeGreaterThan(0);
      }
    });

    it('the harder iron of a type takes longer to drill than the softer, and magnesium less than mild steel', () => {
      const drillSec = (cls: (typeof MACHINING_CLASSES)[number]) =>
        runWithRequestCache(() => {
          rememberMaterialClass('g', cls);
          return computeDrillCycle(10, 'g', 20, workbook, calculators, 1, undefined, MILL)
            .sec!;
        });
      expect(drillSec('gray_iron_pearlitic')).toBeGreaterThan(
        drillSec('gray_iron_ferritic'),
      );
      expect(drillSec('ductile_iron_martensitic')).toBeGreaterThan(
        drillSec('ductile_iron_ferritic'),
      );
      expect(drillSec('malleable_iron_martensitic')).toBeGreaterThan(
        drillSec('malleable_iron_ferritic'),
      );
      expect(drillSec('magnesium')).toBeLessThan(drillSec('mild_steel'));
    });

    it('the baseline rows follow the workbook: a class the workbook mills slower removes less metal a minute and finishes slower', () => {
      const rate = (cls: string) =>
        Number(
          removal.find((row) => row['MaterialClass'] === cls)!['RemovalRateMm3PerMin'],
        );
      const speed = (cls: string) =>
        Number(
          finishing.find((row) => row['MaterialClass'] === cls)!['CuttingSpeedMPerMin'],
        );
      for (const [slower, faster] of [
        ['gray_iron_pearlitic', 'gray_iron_ferritic'],
        ['ductile_iron_martensitic', 'ductile_iron_ferritic'],
        ['malleable_iron_martensitic', 'malleable_iron_ferritic'],
      ] as const) {
        expect(rate(slower)).toBeLessThan(rate(faster));
        expect(speed(slower)).toBeLessThan(speed(faster));
      }
      const milling = (material: unknown) => {
        const row = (
          workbook.tables['tblMillingConditions'] as Array<Record<string, unknown>>
        ).find((r) => r['WorkMaterial'] === material)!;
        return {
          speed: (Number(row['SpeedMinMPerMin']) + Number(row['SpeedMaxMPerMin'])) / 2,
          feed: (Number(row['FeedPerToothMinMm']) + Number(row['FeedPerToothMaxMm'])) / 2,
        };
      };
      const mild = milling('STEEL-LOW & MEDIUM STRENGTH WROUGHT'),
        aluminium = milling('ALUMINUM ALLOY CAST AND WROUGHT');
      for (const row of groups) {
        const cls = String(row['MaterialClass']),
          own = milling(row['MillingMaterial']);
        const [base, baseRate, baseSpeed] =
          cls === 'magnesium'
            ? ([aluminium, 60_000, 183] as const)
            : ([mild, 12_000, 76] as const);
        expect(
          Math.abs(
            rate(cls) - (baseRate * (own.speed * own.feed)) / (base.speed * base.feed),
          ),
        ).toBeLessThanOrEqual(50);
        expect(
          Math.abs(speed(cls) - (baseSpeed * own.speed) / base.speed),
        ).toBeLessThanOrEqual(0.5);
      }
    });
  });
});

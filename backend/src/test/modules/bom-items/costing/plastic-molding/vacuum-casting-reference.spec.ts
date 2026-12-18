import * as fs from 'fs';
import * as path from 'path';

import {
  parseProcessCompatibility,
  processCompatibilityGap,
} from '../../../../../modules/bom-items/costing/plastic-molding/process-compatibility';
import {
  MOULD_COMPLEXITIES,
  VACUUM_CASTING_LOOKUP_KEYS,
  VACUUM_CASTING_SOURCE_VERSION,
  VACUUM_CASTING_VARIABLE_KEYS,
  asksForV0,
  mouldsFor,
  parseCastingResin,
  resinFor,
  resolveVacuumCastingReference,
  timeInMouldMin,
  type ReferenceRow,
} from '../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/vacuum-casting-reference';

const SQL = fs.readFileSync(
  path.join(
    __dirname,
    '../../../../../../migrations/1179_vacuum_casting_reference_data.sql',
  ),
  'utf8',
);
interface StagedFigure {
  region: string;
  key: string;
  value: string;
  unit: string;
  notes: string;
  source: string;
  url: string;
}
interface StagedTable {
  key: string;
  notes: string;
  rows: Record<string, string | number>[];
}
interface StagedResin {
  name: string;
  product: string;
  imitates: string;
  density: number;
  demould: number;
  demouldThin: number | null;
  potLife: number;
  maxThickness: number | null;
  hardness: string | null;
  flame: string | null;
  source: string;
  url: string;
}
const lists = [...SQL.matchAll(/\$json\$(\[[\s\S]*?\])\$json\$/g)].map(
  (match) => JSON.parse(match[1]) as unknown[],
);
const FIGURES = (lists[0] ?? []) as StagedFigure[],
  TABLES = (lists[1] ?? []) as StagedTable[],
  RESINS = (lists[2] ?? []) as StagedResin[];
const resin = (product: string): StagedResin => {
  const found = RESINS.find((staged) => staged.product === product);
  if (!found) throw new Error(`${product} is not staged`);
  return found;
};

const variables: ReferenceRow[] = FIGURES.map((item) => ({
  key: item.key,
  source_region: item.region,
  value: item.value,
  unit_type: item.unit,
  raw: {
    variableName: item.key,
    stringValue: item.value,
    unitTypeName: item.unit,
    notes: item.notes,
    source: item.source,
    sourceUrl: item.url,
    basis: 'published',
  },
}));
const lookups = TABLES.map((item) => ({ key: item.key, raw: { rows: item.rows } }));
const propertiesOf = (staged: StagedResin) => [
  { property_key: 'process_compatibility_can_vc', value_num: null, value_text: 'True' },
  {
    property_key: 'process_compatibility_can_im_sfm',
    value_num: null,
    value_text: 'False',
  },
  { property_key: 'process_compatibility_can_rim', value_num: null, value_text: 'False' },
  { property_key: 'process_compatibility_can_cm', value_num: null, value_text: 'False' },
  { property_key: 'vacuum_casting_product', value_num: null, value_text: staged.product },
  {
    property_key: 'vacuum_casting_imitates',
    value_num: null,
    value_text: staged.imitates,
  },
  {
    property_key: 'vacuum_casting_demould_min',
    value_num: staged.demould,
    value_text: null,
  },
  ...(staged.demouldThin === null
    ? []
    : [
        {
          property_key: 'vacuum_casting_demould_thin_wall_min',
          value_num: staged.demouldThin,
          value_text: null,
        },
      ]),
  {
    property_key: 'vacuum_casting_pot_life_min',
    value_num: staged.potLife,
    value_text: null,
  },
  ...(staged.maxThickness === null
    ? []
    : [
        {
          property_key: 'vacuum_casting_max_casting_thickness_mm',
          value_num: staged.maxThickness,
          value_text: null,
        },
      ]),
  ...(staged.flame === null
    ? []
    : [
        {
          property_key: 'vacuum_casting_flame_rating',
          value_num: null,
          value_text: staged.flame,
        },
      ]),
  {
    property_key: 'vacuum_casting_data_source',
    value_num: null,
    value_text: `${staged.source} ${staged.url}`,
  },
];

describe('the vacuum casting reference data migration 1179 stages', () => {
  it('holds the three lists the code reads: the figures, the lookup tables and the resins', () => {
    expect(lists).toHaveLength(3);
    expect(SQL).toContain(`version constant text := '${VACUUM_CASTING_SOURCE_VERSION}';`);
    expect([...new Set(FIGURES.map((item) => item.key))].sort()).toEqual(
      [...VACUUM_CASTING_VARIABLE_KEYS].sort(),
    );
    expect(TABLES.map((item) => item.key)).toEqual([...VACUUM_CASTING_LOOKUP_KEYS]);
    expect(RESINS).toHaveLength(6);
  });

  it('gives every figure, every table row and every resin a source a person can open', () => {
    const link = /^https:\/\/[a-z0-9.-]+\/\S+$/;
    for (const item of FIGURES) {
      expect(item.source.length).toBeGreaterThan(30);
      expect(item.url).toMatch(link);
      expect(Number(item.value)).toBeGreaterThan(0);
    }
    for (const row of TABLES.filter(
      (table) => table.key !== 'vcResinForThermoplastic',
    ).flatMap((table) => table.rows)) {
      expect(String(row.source).length).toBeGreaterThan(20);
      expect(row.sourceUrl).toMatch(link);
    }
    for (const staged of RESINS) {
      expect(staged.source.length).toBeGreaterThan(60);
      expect(staged.url).toMatch(link);
    }
  });

  it('resolves whole: nothing the code reads is missing from what is staged', () => {
    const { reference, missing } = resolveVacuumCastingReference(variables, lookups);
    expect(missing).toEqual([]);
    expect(reference).not.toBeNull();
    if (!reference) return;
    expect(reference.figures.mouldTempC).toMatchObject({ value: 70, unit: '°C' });
    expect(reference.figures.thinWallMm.value).toBe(3);
    expect(reference.figures.degasMin.value).toBe(10);
    expect(reference.figures.mixMin.value).toBe(2);
    expect(reference.figures.siliconeDensityKgM3.value).toBe(1120);
    expect(reference.figures.siliconeCureHr.value).toBe(6);
    expect([
      reference.figures.maxMouldLengthMm.value,
      reference.figures.maxCastingKg.value,
      reference.figures.minWallMm.value,
      reference.figures.toleranceMm.value,
    ]).toEqual([500, 1.5, 1, 0.15]);
    expect(reference.siliconePricePerKg.USA).toMatchObject({
      value: 28.89,
      currency: 'USD',
      sourceUrl: expect.stringContaining('smooth-on.com') as string,
    });
    expect(reference.siliconePricePerKg.India).toMatchObject({
      value: 1300,
      currency: 'INR',
      sourceUrl: expect.stringContaining('indiamart.com') as string,
    });
    expect(
      MOULD_COMPLEXITIES.map((complexity) => reference.mouldLife[complexity].castings),
    ).toEqual([30, 25, 18]);
    expect(reference.publishedRanges.map((range) => range.what)).toContain(
      'Casting of a 50 g housing',
    );
  });

  it('states the silicone price as its source does: 230.56 USD for 7.98 kg', () => {
    expect(Number((230.56 / 7.98).toFixed(2))).toBe(28.89);
  });

  it('maps a thermoplastic only to a resin that is staged, and each resin kind is one a mapping reaches', () => {
    const names = new Set(RESINS.map((staged) => staged.name));
    const mapped = (
      TABLES.find((table) => table.key === 'vcResinForThermoplastic')?.rows ?? []
    ).map((row) => String(row.Resin));
    for (const name of mapped) expect(names.has(name)).toBe(true);
    expect(new Set(mapped)).toEqual(names);
  });

  it('names no resin with a word that would make it 3D-printing feedstock, and stages each with what a casting needs', () => {
    expect(SQL).toContain("stock_form = 'Liquid, two-component (vacuum casting)'");
    for (const staged of RESINS) {
      expect(staged.density).toBeGreaterThan(1);
      expect(staged.density).toBeLessThan(1.5);
      expect(staged.demould).toBeGreaterThanOrEqual(45);
      expect(staged.potLife).toBeGreaterThanOrEqual(5);
      const read = parseCastingResin(propertiesOf(staged));
      expect(read).toMatchObject({
        product: staged.product,
        demouldMin: staged.demould,
        potLifeMin: staged.potLife,
        demouldThinWallMin: staged.demouldThin,
        maxCastingThicknessMm: staged.maxThickness,
        flameRating: staged.flame,
      });
      expect(read.dataSource).toContain(staged.url);
    }
  });
});

describe("the casting resin that imitates a part's plastic", () => {
  const { reference } = resolveVacuumCastingReference(variables, lookups);
  if (!reference) throw new Error('the staged reference did not resolve');

  it('is the one the mapping names for the material type, read through its case and a form note', () => {
    expect(resinFor(reference, 'Polycarbonate')?.resin).toBe(
      'Vacuum Casting PU, PC-like (PX 520)',
    );
    expect(resinFor(reference, 'polycarbonate')?.resin).toBe(
      'Vacuum Casting PU, PC-like (PX 520)',
    );
    expect(resinFor(reference, 'ABS - Extrusion')?.resin).toBe(
      'Vacuum Casting PU, ABS-like Heat Resistant (Sika PX 223 HT)',
    );
    expect(resinFor(reference, 'Polypropylene')?.resin).toBe(
      'Vacuum Casting PU, PP-like (SikaBiresin PX205)',
    );
    expect(resinFor(reference, 'TPU')?.resin).toBe(
      'Vacuum Casting PU, Rubber-like 95 Shore A (SikaBiresin PX840)',
    );
    expect(resinFor(reference, 'Acrylic')?.resin).toBe(
      'Vacuum Casting PU, Clear (SikaBiresin PX522)',
    );
  });

  it('is the flame retardant resin for a part that must be UL 94 V-0, whatever its plastic: the two covers of the pack', () => {
    expect(resinFor(reference, 'Polycarbonate', 'UL94 V0 CERTIFIED')).toMatchObject({
      resin: 'Vacuum Casting PU, Flame Retardant V-0 (SikaBiresin PX331)',
      flameRating: 'UL94 V-0',
    });
    expect(resinFor(reference, null, 'V-0 at 3 mm')?.resin).toBe(
      'Vacuum Casting PU, Flame Retardant V-0 (SikaBiresin PX331)',
    );
    expect(resinFor(reference, 'Polycarbonate', 'UL94 HB')?.resin).toBe(
      'Vacuum Casting PU, PC-like (PX 520)',
    );
    expect([
      asksForV0('UL94 V0'),
      asksForV0('UL 94 V-0'),
      asksForV0('v 0'),
      asksForV0('V-1'),
      asksForV0('V-2'),
      asksForV0('HB'),
      asksForV0('5VA'),
      asksForV0(null),
    ]).toEqual([true, true, true, false, false, false, false, false]);
  });

  it('is none for a plastic the mapping does not name: the person chooses, nothing is guessed', () => {
    for (const type of ['PEEK', 'Acetal', 'Aluminum', '', null, undefined])
      expect(resinFor(reference, type)).toBeNull();
  });
});

describe('how long a casting stays in the mould, and how many moulds a quantity needs', () => {
  const px331 = parseCastingResin(propertiesOf(resin('SikaBiresin PX331')));
  const px520 = parseCastingResin(propertiesOf(resin('PX 520')));

  it("is the resin's longer time for a wall under 3 mm when its sheet gives one, else its time", () => {
    expect(timeInMouldMin(px331, 2.3, 3)).toBe(75);
    expect(timeInMouldMin(px331, 3, 3)).toBe(45);
    expect(timeInMouldMin(px331, 4.5, 3)).toBe(45);
    expect(timeInMouldMin(px331, null, 3)).toBe(45);
    expect(timeInMouldMin(px520, 2.3, 3)).toBe(70);
    expect(
      timeInMouldMin({ demouldMin: null, demouldThinWallMin: null }, 2, 3),
    ).toBeNull();
  });

  it('counts the moulds from the whole quantity: quantity over castings a mould times cavities, rounded up', () => {
    expect(mouldsFor(50, 18, 1)).toBe(3);
    expect(mouldsFor(50, 18, 2)).toBe(2);
    expect(mouldsFor(18, 18, 1)).toBe(1);
    expect(mouldsFor(19, 18, 1)).toBe(2);
    expect(mouldsFor(200, 30, 4)).toBe(2);
    expect([mouldsFor(0, 18, 1), mouldsFor(50, 0, 1), mouldsFor(50, 18, 0)]).toEqual([
      0, 0, 0,
    ]);
  });
});

describe('what a casting resin and a thermoplastic are flagged for', () => {
  it('a casting resin is for vacuum casting and for no moulding process', () => {
    const compat = parseProcessCompatibility(propertiesOf(resin('SikaBiresin PX331')));
    expect(compat).toEqual({
      injection_or_foam: false,
      reaction_injection: false,
      compression: false,
      vacuum_casting: true,
    });
    expect(processCompatibilityGap(compat, 'vacuum_casting', 'PX331')).toBeNull();
    expect(processCompatibilityGap(compat, 'injection_or_foam', 'PX331')).toBe(
      '"PX331" is not a injection or structural foam molding material (its process-compatibility data excludes it). Not offered as a route.',
    );
  });

  it('a thermoplastic of the reference export has no vacuum casting flag, and is said to have none', () => {
    const abs = parseProcessCompatibility([
      { property_key: 'process_compatibility_can_im_sfm', value_text: 'True' },
      { property_key: 'process_compatibility_can_rim', value_text: 'False' },
    ]);
    expect(abs.vacuum_casting).toBeNull();
    expect(processCompatibilityGap(abs, 'vacuum_casting', 'ABS')).toBe(
      'No process-compatibility data is on file for "ABS", so vacuum casting is not assessed. Not offered as a route.',
    );
  });
});

describe('a figure with no source is not a figure', () => {
  it('names what is missing, and gives no reference at all while anything is', () => {
    expect(resolveVacuumCastingReference([], [])).toMatchObject({ reference: null });
    const unsourced = variables.map((row) =>
      row.key === 'vcDegasMin'
        ? { ...row, raw: { ...(row.raw as object), sourceUrl: '' } }
        : row,
    );
    expect(resolveVacuumCastingReference(unsourced, lookups)).toEqual({
      reference: null,
      missing: ['vcDegasMin'],
    });
    const noIndia = variables.filter((row) => row.source_region !== 'India');
    expect(resolveVacuumCastingReference(noIndia, lookups).missing).toEqual([
      'vcSiliconePricePerKg (India)',
    ]);
    const noLife = lookups.map((table) =>
      table.key === 'vcMouldLife'
        ? {
            key: table.key,
            raw: { rows: table.raw.rows.filter((row) => row.Complexity !== 'Complex') },
          }
        : table,
    );
    expect(resolveVacuumCastingReference(variables, noLife).missing).toEqual([
      'vcMouldLife (Complex)',
    ]);
  });
});

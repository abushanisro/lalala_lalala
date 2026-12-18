import { readFileSync } from 'fs';
import { join } from 'path';
import {
  processAchieves,
  processHolds,
  requiredItGrade,
  resolveCapabilityTable,
  resolveCompanyCapability,
  resolveIsoTable,
} from '../../../../../modules/bom-items/costing/shared/tolerance/process-capability';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  readCsv,
} = require('../../../../../../migrations/scripts/lib/memory-machine-seed.js');
const MEM = join(__dirname, '../../../../../../../memory');
const iso = resolveIsoTable(
  readCsv(join(MEM, 'Standards/lookup/iso286_standard_tolerances.csv')).rows,
);
const capRows: Array<Record<string, any>> = readCsv(
  join(MEM, 'machining/lookup/tblGtolProcessCapabilities.csv'),
).rows;
const capability = resolveCapabilityTable(capRows);
const row = (p: string, c: string) =>
  capRows.find((r) => r['Process'] === p && r['GtolCategory'] === c)!;

describe('ISO 286-1 grade of a tolerance band', () => {
  it('a band equal to a grade value is that grade (18-30 mm: IT7 = 21 um)', () => {
    expect(requiredItGrade(0.021, 25, iso)).toBe(7);
  });
  it('a band between two grades is the finer-fitting one (25 um at 25 mm is IT7, not IT8 = 33 um)', () => {
    expect(requiredItGrade(0.025, 25, iso)).toBe(7);
  });
  it('the size range includes its upper bound (30 mm is in 18-30)', () => {
    expect(requiredItGrade(0.021, 30, iso)).toBe(7);
    expect(requiredItGrade(0.021, 30.01, iso)).toBe(6);
  });
  it('finer than IT1 or beyond 3150 mm is undecidable', () => {
    expect(requiredItGrade(0.0001, 25, iso)).toBeNull();
    expect(requiredItGrade(1, 4000, iso)).toBeNull();
  });
});

describe('process capability (tblGtolProcessCapabilities)', () => {
  const hpdcBest = Number(
    row('High Pressure Die Casting', 'diamTolerance')['Best Achievable'],
  );
  const reamBest = Number(row('Reaming', 'diamTolerance')['Best Achievable']);

  it('a hole toleranced finer than HPDC holds is not held by HPDC, and is by reaming', () => {
    const req = { category: 'diamTolerance' as const, value: 0.009 };
    expect(requiredItGrade(0.018, 10, iso)).toBe(7);
    expect(7).toBeLessThan(hpdcBest);
    expect(processHolds('High Pressure Die Casting', req, 10, capability, iso).held).toBe(
      false,
    );
    expect(7).toBeGreaterThanOrEqual(reamBest);
    expect(processHolds('Reaming', req, 10, capability, iso).held).toBe(true);
  });

  it('a loose tolerance is held as cast', () => {
    expect(
      processHolds(
        'High Pressure Die Casting',
        { category: 'diamTolerance', value: 0.5 },
        10,
        capability,
        iso,
      ).held,
    ).toBe(true);
  });

  it('roughness compares literally in um', () => {
    const best = Number(row('High Pressure Die Casting', 'roughness')['Best Achievable']);
    expect(
      processHolds(
        'High Pressure Die Casting',
        { category: 'roughness', value: best },
        null,
        capability,
        iso,
      ).held,
    ).toBe(true);
    expect(
      processHolds(
        'High Pressure Die Casting',
        { category: 'roughness', value: best / 2 },
        null,
        capability,
        iso,
      ).held,
    ).toBe(false);
  });

  it('an unknown process or a missing size is undecided, with the reason', () => {
    const r1 = processHolds(
      'No Such Process',
      { category: 'flatness', value: 0.1 },
      10,
      capability,
      iso,
    );
    expect(r1.held).toBeNull();
    const r2 = processHolds(
      'Milling',
      { category: 'flatness', value: 0.1 },
      null,
      capability,
      iso,
    );
    expect(r2.held).toBeNull();
    expect(r2.detail).toMatch(/size/);
  });
});

describe('what a process holds on a feature (processAchieves)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    processAchieves,
  } = require('../../../../../modules/bom-items/costing/shared/tolerance/process-capability');
  it('grades a drilled 4 mm hole by ISO 286: IT11 to IT15 at 3-6 mm is 75 to 480 um, written +/- half the band', () => {
    expect(row('Drilling', 'diamTolerance')).toMatchObject({
      'Capability System': 'IT',
      'Best Achievable': 11,
      'Worst Achievable': 15,
    });
    expect(processAchieves('Drilling', 'diamTolerance', 4, capability, iso)).toEqual({
      category: 'diamTolerance',
      best: 0.0375,
      worst: 0.24,
      unit: 'mm',
      grade: { best: 11, worst: 15 },
    });
  });
  it('a geometric tolerance is the zone width, not half of it', () => {
    expect(
      processAchieves('Drilling', 'positionTolerance', 4, capability, iso),
    ).toMatchObject({ best: 0.075, worst: 0.48, unit: 'mm' });
  });
  it('a literal capability is given as written, in the category unit', () => {
    expect(processAchieves('Drilling', 'roughness', null, capability, iso)).toEqual({
      category: 'roughness',
      best: 1.6,
      worst: 6.3,
      unit: 'um',
      grade: null,
    });
  });
  it('says nothing without a row, or without a size to grade by', () => {
    expect(
      processAchieves('No Such Process', 'diamTolerance', 4, capability, iso),
    ).toBeNull();
    expect(
      processAchieves('Drilling', 'diamTolerance', null, capability, iso),
    ).toBeNull();
  });
});

describe("the company's rule in place of the grade: what a machining centre and a lathe hold in mm (migration 1195)", () => {
  const migration = readFileSync(
    join(__dirname, '../../../../../../migrations/1195_company_tolerance_capability.sql'),
    'utf8',
  );
  const staged = JSON.parse(
    migration
      .slice(migration.indexOf('{"table_name"'), migration.indexOf("}'::jsonb") + 1)
      .replace(/''/g, "'"),
  ) as { rows: Array<Record<string, unknown>> };
  const company = resolveCompanyCapability(staged.rows);
  const ruled = resolveCapabilityTable(capRows, company);
  const req = (category: string, value: number) => ({ category, value }) as never;

  it('is read per process, and a row with no process or no value is none', () => {
    expect([...company]).toEqual([
      ...['Milling', 'Milling Fine', 'Reaming', 'Boring', 'Turning'].map((process) => [
        process,
        { heldFromMm: 0.005 },
      ]),
      ...['Surface Grinding', 'Cylindrical Grinding'].map((process) => [
        process,
        { tier: { mm: 0.002, validated: false } },
      ]),
    ]);
    expect([
      ...resolveCompanyCapability([
        { Process: 'Reaming', 'Held From (mm)': '0.01' },
        { Process: '', 'Held From (mm)': 0.005 },
        { Process: 'Boring', 'Held From (mm)': 0 },
        { Process: 'Turning' },
      ]),
    ]).toEqual([['Reaming', { heldFromMm: 0.01 }]]);
    expect(resolveCompanyCapability(null).size).toBe(0);
  });

  it("holds a tolerance of 0.005 mm or coarser whatever its grade is at the feature's size", () => {
    expect(
      processHolds('Milling Fine', req('tolerance', 0.01), 50, capability, iso).held,
    ).toBe(false);
    expect(processHolds('Milling Fine', req('tolerance', 0.01), 50, ruled, iso)).toEqual({
      held: true,
      detail:
        "tolerance 0.01 mm is no finer than the 0.005 mm Milling Fine holds by the company's rule",
    });
    for (const process of ['Milling', 'Milling Fine', 'Reaming', 'Boring', 'Turning']) {
      expect(processHolds(process, req('tolerance', 0.005), 400, ruled, iso).held).toBe(
        true,
      );
      expect(
        processHolds(process, req('positionTolerance', 0.008), 120, ruled, iso).held,
      ).toBe(true);
      expect(processHolds(process, req('flatness', 0.006), 200, ruled, iso).held).toBe(
        true,
      );
    }
  });

  it('does not hold a finer one, even where the grade would: finer than 0.005 mm goes to a process the rule does not name', () => {
    expect(
      processHolds('Reaming', req('diamTolerance', 0.003), 4, capability, iso).held,
    ).toBe(true);
    expect(processHolds('Reaming', req('diamTolerance', 0.003), 4, ruled, iso)).toEqual({
      held: false,
      detail:
        "diamTolerance 0.003 mm is finer than the 0.005 mm Reaming holds by the company's rule",
    });
    expect(
      processHolds('Milling Fine', req('tolerance', 0.0045), 20, ruled, iso).held,
    ).toBe(false);
    expect(
      processHolds('Surface Grinding', req('tolerance', 0.0045), 20, ruled, iso),
    ).toEqual(
      processHolds('Surface Grinding', req('tolerance', 0.0045), 20, capability, iso),
    );
    expect(
      processHolds('Surface Grinding', req('tolerance', 0.0045), 20, ruled, iso).held,
    ).toBe(true);
  });

  it('says nothing of a process it does not name, or of a requirement that is not in mm', () => {
    for (const process of ['Drilling', 'Honing', 'Lapping', 'Jig Grind']) {
      expect(ruled.filter((r) => r.process === process)).toEqual(
        capability.filter((r) => r.process === process),
      );
    }
    expect(processHolds('Milling Fine', req('roughness', 0.2), 50, ruled, iso)).toEqual(
      processHolds('Milling Fine', req('roughness', 0.2), 50, capability, iso),
    );
    expect(
      ruled
        .filter((r) => r.heldFromMm != null)
        .some((r) =>
          ['roughness', 'roughnessRz', 'bendAngleTolerance'].includes(r.category),
        ),
    ).toBe(false);
  });

  it('is the finest the process is said to hold, at every size', () => {
    for (const sizeMm of [4, 50, 400]) {
      const reference = processAchieves(
        'Milling Fine',
        'tolerance',
        sizeMm,
        capability,
        iso,
      )!;
      expect(processAchieves('Milling Fine', 'tolerance', sizeMm, ruled, iso)).toEqual({
        ...reference,
        best: 0.005,
      });
    }
    expect(processAchieves('Reaming', 'diamTolerance', 4, capability, iso)!.best).toBe(
      0.0025,
    );
    expect(processAchieves('Reaming', 'diamTolerance', 4, ruled, iso)!.best).toBe(0.005);
    expect(processAchieves('Milling Fine', 'roughness', 50, ruled, iso)).toEqual(
      processAchieves('Milling Fine', 'roughness', 50, capability, iso),
    );
  });
});

describe("the company's rule names the other operations of a machining centre and a lathe (migration 1198)", () => {
  const read = (file: string): Array<Record<string, unknown>> => {
    const sql = readFileSync(
      join(__dirname, '../../../../../../migrations', file),
      'utf8',
    );
    return sql.includes('{"table_name"')
      ? (
          JSON.parse(
            sql
              .slice(sql.indexOf('{"table_name"'), sql.indexOf("}'::jsonb") + 1)
              .replace(/''/g, "'"),
          ) as { rows: Array<Record<string, unknown>> }
        ).rows
      : (JSON.parse(
          sql
            .slice(
              sql.indexOf("jsonb_array_elements('[") + "jsonb_array_elements('".length,
              sql.indexOf("]'::jsonb") + 1,
            )
            .replace(/''/g, "'"),
        ) as Array<Record<string, unknown>>);
  };
  const first = read('1195_company_tolerance_capability.sql'),
    added = read('1198_company_tolerance_rule_machine_operations.sql');
  const before = resolveCapabilityTable(capRows, resolveCompanyCapability(first));
  const ruled = resolveCapabilityTable(
    capRows,
    resolveCompanyCapability([...first, ...added]),
  );
  const req = (category: string, value: number) => ({ category, value }) as never;
  const ADDED = ['Gun Drilling', 'Tapping', 'Rotary Broaching', 'Plunging'];

  it('adds gun drilling, tapping, rotary broaching and plunging at the 0.005 mm of the rule, and nothing else', () => {
    expect(
      added.map((row) => [row['Process'], row['Held From (mm)'], 'Validated In' in row]),
    ).toEqual(ADDED.map((process) => [process, 0.005, false]));
    expect(
      [...resolveCompanyCapability([...first, ...added])]
        .filter(([, rule]) => rule.heldFromMm != null)
        .map(([process]) => process),
    ).toEqual(['Milling', 'Milling Fine', 'Reaming', 'Boring', 'Turning', ...ADDED]);
  });

  it('a bore finer than 0.005 mm is no longer held by gun drilling, which the reference alone grades IT5', () => {
    expect(
      processHolds('Gun Drilling', req('diamTolerance', 0.004), 16, before, iso).held,
    ).toBe(true);
    expect(
      processHolds('Gun Drilling', req('diamTolerance', 0.004), 16, ruled, iso),
    ).toEqual({
      held: false,
      detail:
        "diamTolerance 0.004 mm is finer than the 0.005 mm Gun Drilling holds by the company's rule",
    });
    for (const process of ADDED) {
      expect(processHolds(process, req('diamTolerance', 0.003), 3, ruled, iso).held).toBe(
        false,
      );
      expect(
        processHolds(process, req('diamTolerance', 0.005), 16, ruled, iso).held,
      ).toBe(true);
    }
  });

  it('leaves grinding, honing and lapping, and every process it does not name, as the reference grades them', () => {
    for (const process of [
      'Cylindrical Grinding',
      'Surface Grinding',
      'Honing',
      'Lapping',
      'Jig Grind',
      'Wire EDM',
      'Drilling',
      'Jig Boring',
    ]) {
      expect(ruled.filter((r) => r.process === process)).toEqual(
        before.filter((r) => r.process === process),
      );
    }
    expect(
      processHolds('Cylindrical Grinding', req('diamTolerance', 0.004), 16, ruled, iso)
        .held,
    ).toBe(true);
  });

  it('names every cutting capability an operation is linked to that the reference grades finer than 0.005 mm at some size', () => {
    const cutting = [
      'Boring',
      'Drilling',
      'Gun Drilling',
      'Jig Boring',
      'Milling',
      'Milling Fine',
      'Plunging',
      'Polygon Turning',
      'Reaming',
      'Rotary Broaching',
      'Shaping',
      'Tapping',
    ];
    const finer = cutting.filter((process) =>
      capability.some(
        (r) =>
          r.process === process &&
          r.system === 'IT' &&
          r.best < 7 &&
          !['roughness', 'roughnessRz', 'bendAngleTolerance'].includes(r.category),
      ),
    );
    const named = new Set(
      [...resolveCompanyCapability([...first, ...added])]
        .filter(([, rule]) => rule.heldFromMm != null)
        .map(([process]) => process),
    );
    expect(finer.filter((process) => !named.has(process))).toEqual([]);
  });
});

describe('the ultra-precision grinding tier: 0.002 mm, only where the shop is validated to it (migration 1195)', () => {
  const migration = readFileSync(
    join(__dirname, '../../../../../../migrations/1195_company_tolerance_capability.sql'),
    'utf8',
  );
  const staged = JSON.parse(
    migration
      .slice(migration.indexOf('{"table_name"'), migration.indexOf("}'::jsonb") + 1)
      .replace(/''/g, "'"),
  ) as { rows: Array<Record<string, unknown>> };
  const validatedIn = (location: string) =>
    staged.rows.map((r) =>
      r['Process'] === 'Surface Grinding' ? { ...r, 'Validated In': [location] } : r,
    );
  const table = (rows: Array<Record<string, unknown>>, location?: string) =>
    resolveCapabilityTable(capRows, resolveCompanyCapability(rows, location));
  const tight = { category: 'tolerance', value: 0.004 } as never;

  it('is staged as validated nowhere: no grinder is assumed to hold it, in any location', () => {
    const tiers = staged.rows.filter((r) => 'Validated In' in r);
    expect(
      tiers.map((r) => [r['Process'], r['Held From (mm)'], r['Validated In']]),
    ).toEqual([
      ['Surface Grinding', 0.002, []],
      ['Cylindrical Grinding', 0.002, []],
    ]);
    for (const location of [undefined, 'India', 'USA']) {
      expect(
        processHolds('Surface Grinding', tight, 32, table(staged.rows, location), iso)
          .held,
      ).toBe(false);
    }
  });

  it('where it is not validated the reference decides, and a requirement the tier would hold says that validating is what is missing', () => {
    const unvalidated = processHolds(
      'Surface Grinding',
      tight,
      32,
      table(staged.rows, 'India'),
      iso,
    );
    const reference = processHolds('Surface Grinding', tight, 32, capability, iso);
    expect(reference).toEqual({
      held: false,
      detail: 'tolerance 0.004 mm at 32 mm = IT4; Surface Grinding best is IT5',
    });
    expect(unvalidated).toEqual({
      held: false,
      detail: `${reference.detail}; within the 0.002 mm ultra-precision tier of Surface Grinding, which is not validated for this location`,
    });
    expect(
      processHolds(
        'Surface Grinding',
        { category: 'tolerance', value: 0.0045 } as never,
        20,
        table(staged.rows, 'India'),
        iso,
      ),
    ).toEqual(
      processHolds(
        'Surface Grinding',
        { category: 'tolerance', value: 0.0045 } as never,
        20,
        capability,
        iso,
      ),
    );
    expect(
      processHolds(
        'Surface Grinding',
        { category: 'tolerance', value: 0.001 } as never,
        32,
        table(staged.rows, 'India'),
        iso,
      ),
    ).toEqual(
      processHolds(
        'Surface Grinding',
        { category: 'tolerance', value: 0.001 } as never,
        32,
        capability,
        iso,
      ),
    );
  });

  it('holds from 0.002 mm in the location it is validated for, and only there and only for that process', () => {
    const rows = validatedIn('India');
    expect(
      processHolds('Surface Grinding', tight, 32, table(rows, ' india '), iso),
    ).toEqual({
      held: true,
      detail:
        'tolerance 0.004 mm is no finer than the 0.002 mm Surface Grinding is validated to hold (ultra-precision tier)',
    });
    expect(
      processHolds(
        'Surface Grinding',
        { category: 'flatness', value: 0.002 } as never,
        400,
        table(rows, 'India'),
        iso,
      ).held,
    ).toBe(true);
    expect(
      processHolds('Surface Grinding', tight, 32, table(rows, 'USA'), iso).held,
    ).toBe(false);
    expect(processHolds('Surface Grinding', tight, 32, table(rows), iso).held).toBe(
      false,
    );
    expect(
      processHolds(
        'Cylindrical Grinding',
        { category: 'diamTolerance', value: 0.002 } as never,
        100,
        table(rows, 'India'),
        iso,
      ).held,
    ).toBe(false);
  });

  it('adds to the reference and never takes from it: what the grade holds finer than the tier is still held, and roughness is untouched', () => {
    const rows = staged.rows.map((r) =>
      'Validated In' in r ? { ...r, 'Validated In': ['India'] } : r,
    );
    const validated = table(rows, 'India');
    const fine = { category: 'diamTolerance', value: 0.0015 } as never;
    expect(processHolds('Cylindrical Grinding', fine, 2, capability, iso).held).toBe(
      true,
    );
    expect(processHolds('Cylindrical Grinding', fine, 2, validated, iso)).toEqual(
      processHolds('Cylindrical Grinding', fine, 2, capability, iso),
    );
    expect(
      processAchieves('Cylindrical Grinding', 'diamTolerance', 2, validated, iso)!.best,
    ).toBe(0.0015);
    expect(
      processAchieves('Surface Grinding', 'tolerance', 32, validated, iso)!.best,
    ).toBe(0.002);
    expect(
      processAchieves(
        'Surface Grinding',
        'tolerance',
        32,
        table(staged.rows, 'India'),
        iso,
      ),
    ).toEqual(processAchieves('Surface Grinding', 'tolerance', 32, capability, iso));
    expect(
      processHolds(
        'Surface Grinding',
        { category: 'roughness', value: 0.05 } as never,
        32,
        validated,
        iso,
      ),
    ).toEqual(
      processHolds(
        'Surface Grinding',
        { category: 'roughness', value: 0.05 } as never,
        32,
        capability,
        iso,
      ),
    );
  });
});

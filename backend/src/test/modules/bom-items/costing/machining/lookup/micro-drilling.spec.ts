// A hole under 1 mm had no drilling data: the machining workbook's table (tblDrillReamData) starts at 1 mm for every material, and a
// size outside its bands is a named gap, never a neighbouring row. Migration 1207 adds a researched band from 0.5 mm to under 1 mm for
// four materials, from a tool maker's published table for solid carbide micro drills. The rows are read here from the migration
// itself, as it stages them, and laid over the workbook's own table.
import { readFileSync } from 'fs';
import { join } from 'path';

import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { buildOperationSequence, type OperationLine } from '../../../../../../modules/bom-items/costing/machining/operation/operation-sequencer';
import { timeOperations } from '../../../../../../modules/bom-items/costing/machining/operation/time-operations';
import { rowInBand } from '../../../../../../modules/bom-items/costing/machining/lookup/workbook-cutting-data';
import { workbookFixture } from '../workbook-fixture';

import type { MaterialClass } from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';

type Row = Record<string, unknown>;
const sql = readFileSync(join(__dirname, '../../../../../../../migrations/1207_micro_drilling_under_1mm.sql'), 'utf8');
/** The rows the migration appends: its one JSON array literal. */
const ADDED = JSON.parse(`[${sql.split("jsonb_array_elements('[")[1]!.split("]'::jsonb")[0]!}]`.replace(/''/g, "'")) as Row[];

const CALCS = specAsCalculators();
const TEST_MACHINE = { 'Max Spindle Speed': { value: 10000, source: 'Machine: test spindle_speed_rpm' } };
/** The workbook's tables with the migration's rows added to its drilling table, or as the workbook has them. */
const workbook = (withMicro: boolean) => {
  const fixture = workbookFixture();
  return withMicro ? { ...fixture, tables: { ...fixture.tables, tblDrillReamData: [...(fixture.tables['tblDrillReamData'] ?? []), ...ADDED] } } : fixture;
};
const holes = (diameterMm: number, count: number) => [{ id: `SimpleHole-blind_d${diameterMm}_c${count}`, feature_type: 'SimpleHole', variant: 'blind', diameter_mm: diameterMm, occurrences: Array.from({ length: count }, () => ({ depth_mm: 2 })) }];
// A part's material reaches the operations as its machining class and as its grade (Drilling reads the grade).
const GRADE: Partial<Record<MaterialClass, string>> = { stainless: 'SS304', titanium: 'Ti-6Al-4V' };
const timed = (diameterMm: number, matClass: MaterialClass, withMicro: boolean): OperationLine[] =>
  timeOperations(buildOperationSequence(holes(diameterMm, 6), { matClass, materialGrade: GRADE[matClass] ?? null, machinabilityFactor: 1, calculators: CALCS, removalRateMm3PerMin: 5000, finishing: null, workbook: workbook(withMicro) }), CALCS, TEST_MACHINE);
const op = (ops: OperationLine[], name: string) => ops.find((o) => o.name === name);

describe('the rows migration 1207 stages', () => {
  it('are one Drilling band from 0.5 mm to under 1 mm for each of four workbook materials, each with where it was read', () => {
    expect(ADDED.map((r) => r['WorkMaterial'])).toEqual([
      'STAINLESS STEEL 300 SERIES', 'STEEL-LOW & MEDIUM STRENGTH WROUGHT', 'ALUMINUM ALLOY CAST AND WROUGHT', 'COPPER ALLOY / BRASS / BRONZE FREE MACHINING',
    ]);
    // Every material is one the workbook's own table has and a machining class reads (tblCuttingMaterialGroup): a row for a name
    // nothing maps to would never be read.
    const known = new Set((workbookFixture().tables['tblDrillReamData'] ?? []).map((r: Row) => r['WorkMaterial']));
    const read = new Set((workbookFixture().tables['tblCuttingMaterialGroup'] ?? []).map((r: Row) => r['DrillReamMaterial']));
    for (const r of ADDED) {
      expect(known.has(r['WorkMaterial'])).toBe(true);
      expect(read.has(r['WorkMaterial'])).toBe(true);
      expect(r).toMatchObject({ Operation: 'Drilling', DiameterMinMm: 0.5, DiameterMaxMm: 0.99, Researched: true, RetrievedOn: '2026-12-03' });
      expect(String(r['Source'])).toMatch(/^https:\/\/osgtool\.com\//);
      expect(String(r['Basis'])).toMatch(/SFM; 0\.5 mm drill [\d,]+ rpm, 0\.000\d/);
      expect(Number(r['SpeedMinMPerMin'])).toBeLessThan(Number(r['SpeedMaxMPerMin']));
    }
  });

  it('state the maker\'s figures in the table\'s units: SFM x 0.3048 and inches per revolution x 25.4', () => {
    const stainless = ADDED.find((r) => r['WorkMaterial'] === 'STAINLESS STEEL 300 SERIES')!;
    // 50-130 SFM; 0.0002 - 0.0006 in/rev at 0.5 mm, the middle of the range.
    expect([stainless['SpeedMinMPerMin'], stainless['SpeedMaxMPerMin']]).toEqual([Number((50 * 0.3048).toFixed(1)), Number((130 * 0.3048).toFixed(1))]);
    expect(stainless['FeedMmPerRev']).toBe(Number((((0.0002 + 0.0006) / 2) * 25.4).toFixed(4)));
    const steel = ADDED.find((r) => r['WorkMaterial'] === 'STEEL-LOW & MEDIUM STRENGTH WROUGHT')!;
    expect([steel['SpeedMinMPerMin'], steel['SpeedMaxMPerMin'], steel['FeedMmPerRev']]).toEqual([19.8, 79.2, Number((0.0003 * 25.4).toFixed(4))]);
  });

  it('leave every band of the workbook as it was: a 1 mm hole and a 0.995 mm hole are still in its first band', () => {
    const rows = (workbook(true).tables['tblDrillReamData'] ?? []).filter((r: Row) => r['WorkMaterial'] === 'STAINLESS STEEL 300 SERIES' && r['Operation'] === 'Drilling');
    expect(rowInBand(rows, 'DiameterMinMm', 'DiameterMaxMm', 1)).toMatchObject({ DiameterMinMm: 1, DiameterMaxMm: 3, FeedMmPerRev: 0.08 });
    expect(rowInBand(rows, 'DiameterMinMm', 'DiameterMaxMm', 0.995)).toMatchObject({ DiameterMinMm: 1, DiameterMaxMm: 3 });
    expect(rowInBand(rows, 'DiameterMinMm', 'DiameterMaxMm', 0.8)).toMatchObject({ DiameterMinMm: 0.5, DiameterMaxMm: 0.99, FeedMmPerRev: 0.0102 });
    // Under 0.5 mm the maker's table has nothing either: still no band.
    expect(rowInBand(rows, 'DiameterMinMm', 'DiameterMaxMm', 0.4)).toBeNull();
  });
});

describe('six 0.8 mm holes in a 300 series stainless part', () => {
  it('were a named gap on Drilling and on Center Drilling: the workbook has no band under 1 mm', () => {
    const ops = timed(0.8, 'stainless', false);
    for (const name of ['Center Drilling', 'Drilling']) {
      expect(op(ops, name)).toMatchObject({ timeSec: 0 });
      expect(op(ops, name)!.missing).toMatch(/tblDrillReamData STAINLESS STEEL 300 SERIES has no DiameterMinMm-DiameterMaxMm band for Hole Diameter 0\.8/);
    }
  });

  it('are drilled on the researched band, and the steps name the band they came from', () => {
    const ops = timed(0.8, 'stainless', true);
    for (const name of ['Center Drilling', 'Drilling']) {
      const line = op(ops, name)!;
      expect(line.missing).toBeUndefined();
      expect(line.timeSec).toBeGreaterThan(0);
      const sources = (line.trace ?? []).filter((s) => s.kind === 'input' && /tblDrillReamData/.test(String(s.source))).map((s) => String(s.source));
      expect(sources.length).toBeGreaterThan(0);
      for (const source of sources) expect(source).toBe('tblDrillReamData: STAINLESS STEEL 300 SERIES, Hole Diameter 0.8 in 0.5-0.99, Operation Drilling');
    }
    // The feed the drill is given is the band's: 0.0102 mm/rev.
    expect((op(ops, 'Drilling')!.trace ?? []).find((s) => s.fieldName === 'Feed')).toMatchObject({ value: 0.0102 });
  });

  it('a 1 mm hole is drilled exactly as before the rows were added', () => {
    const before = timed(1, 'stainless', false), after = timed(1, 'stainless', true);
    expect(after.map((o) => [o.name, o.timeSec, o.missing])).toEqual(before.map((o) => [o.name, o.timeSec, o.missing]));
  });

  it('a material the maker\'s table has no plain row for stays a named gap under 1 mm', () => {
    const ops = timed(0.8, 'titanium', true);
    expect(op(ops, 'Drilling')!.missing).toMatch(/has no DiameterMinMm-DiameterMaxMm band for Hole Diameter 0\.8/);
  });
});

import * as fs from 'fs';
import * as path from 'path';

import { stagedRows } from './staged-instruments';
import { resolveGaugeRule, resolveInstruments } from '../../../../../../modules/bom-items/costing/shared/inspection/gauge-selection';
import {
  characteristicChecks, generalInstrument, inspectionTime, resolveCheckTimes, type CharacteristicCheck, type CheckTimeRow,
} from '../../../../../../modules/bom-items/costing/shared/inspection/inspection-time';

import type { FeatureInstance, ResolvedRequirement } from '../../../../../../modules/bom-items/costing/shared/tolerance/feature-tolerances';

/** The rows migration 1269 stages, read from the migration itself: a changed figure there shows here. */
function stagedCheckTimes(): CheckTimeRow[] {
  const sql = fs.readFileSync(path.join(__dirname, '../../../../../../../migrations/1269_inspection_check_times.sql'), 'utf8');
  const start = sql.indexOf(`'{"table_name": "inspection_check_times"`);
  const end = sql.indexOf(`}'::jsonb`, start);
  if (start < 0 || end < 0) throw new Error('migration 1269 does not stage inspection_check_times');
  return (JSON.parse(sql.slice(start + 1, end + 1).replace(/''/g, "'")) as { rows: CheckTimeRow[] }).rows;
}

const instruments = resolveInstruments(stagedRows('inspection_instruments'));
const rule = resolveGaugeRule(stagedRows('inspection_gauge_rule'));
const times = resolveCheckTimes(stagedCheckTimes());
const general = generalInstrument(instruments)?.name ?? null;

const check = (instrument: string | null, n = 0): CharacteristicCheck => ({ instrument, label: `Feature:${String(n)}`, featureId: `f${String(n)}`, occurrenceIndex: 0 });

describe('the time of one check with an instrument (migration 1269)', () => {
  it('stages four instruments, each a figure the sheet-metal check table holds, and says which are published and which estimates', () => {
    expect(times.map((t) => [t.instrument, t.seconds, t.status])).toEqual([
      ['Digital caliper', 5.76, 'published'], ['Outside micrometer', 15.12, 'published'],
      ['Height gauge', 9, 'estimate'], ['Coordinate measuring machine', 15, 'estimate'],
    ]);
    for (const t of times) expect(t.basis.length).toBeGreaterThan(20);
  });

  it('every staged instrument is one of the catalogue (a time for an instrument no plan can choose would never be used)', () => {
    const names = new Set(instruments.map((i) => i.name));
    expect(times.filter((t) => !names.has(t.instrument))).toEqual([]);
  });

  it('a row with no instrument or no positive time is left out', () => {
    expect(resolveCheckTimes([{ Instrument: '', 'Seconds Per Check': 5 }, { Instrument: 'X', 'Seconds Per Check': 0 }, { Instrument: 'Y', 'Seconds Per Check': 'fast' }, { Instrument: 'Z', 'Seconds Per Check': 3 }]))
      .toEqual([{ instrument: 'Z', seconds: 3, status: 'estimate', basis: '', source: null }]);
    expect(resolveCheckTimes(null)).toEqual([]);
  });
});

describe('the instrument of a dimension with no tolerance of its own', () => {
  it('is the simplest that measures a length, and of those the one that measures the most kinds: the digital caliper', () => {
    expect(general).toBe('Digital caliper');
  });
  it('is none when no instrument measures a length', () => {
    expect(generalInstrument(instruments.filter((i) => !i.measures.includes('length')))).toBeNull();
  });
});

describe('the toleranced characteristics of a part, each with its instrument', () => {
  const instance = (over: Partial<FeatureInstance>): FeatureInstance => ({
    key: 'k', featureId: 'hole-1', occurrenceIndex: 2, featureType: 'SimpleHole', variant: null, label: 'SimpleHole:3', faceIds: [4], stableFaceIds: ['s4'],
    sizeMm: 10, sizeSource: 'diameter_mm', ...over,
  } as FeatureInstance);
  const requirement = (value: number): ResolvedRequirement => ({ category: 'diamTolerance', value, source: 'manual' });

  it('one check a tolerance, on the feature it is on', () => {
    if (!rule) throw new Error('the rule is staged');
    const checks = characteristicChecks([{ instance: instance({}), requirements: [requirement(0.5), requirement(0.5)] }], instruments, rule);
    expect(checks).toHaveLength(2);
    expect(checks[0]).toEqual({ instrument: 'Digital caliper', label: 'SimpleHole:3', featureId: 'hole-1', occurrenceIndex: 2 });
  });

  it('a tolerance no instrument is fine enough for has none', () => {
    if (!rule) throw new Error('the rule is staged');
    const [only] = characteristicChecks([{ instance: instance({}), requirements: [requirement(0.0001)] }], instruments, rule);
    expect(only.instrument).toBeNull();
  });
});

describe('the time of a part\'s inspection', () => {
  it('a drawing of 30 dimensions with 6 toleranced: the checks by instrument, and their time added up', () => {
    const checks = [check('Digital caliper', 1), check('Digital caliper', 2), check('Digital caliper', 3), check('Outside micrometer', 4), check('Coordinate measuring machine', 5), check('Coordinate measuring machine', 6)];
    const t = inspectionTime({ drawingDimensions: 30, checks, times, general });
    expect(t.dimensions).toBe(30);
    expect(t.dimensionsCounted).toBe(true);
    expect(t.characteristics).toBe(6);
    expect(t.generalCheck?.seconds).toBe(5.76);
    expect(t.characteristicsSec).toBeCloseTo(3 * 5.76 + 15.12 + 2 * 15, 9);
    expect(t.byInstrument.map((r) => [r.instrument, r.checks])).toEqual([['Digital caliper', 3], ['Coordinate measuring machine', 2], ['Outside micrometer', 1]]);
    expect(t.byInstrument[0]?.occurrences).toEqual([{ featureId: 'f1', occurrenceIndex: 0 }, { featureId: 'f2', occurrenceIndex: 0 }, { featureId: 'f3', occurrenceIndex: 0 }]);
    expect(t.notTimed).toEqual([]);
  });

  it('a drawing whose dimensions were not counted is measured on its toleranced characteristics alone', () => {
    const t = inspectionTime({ drawingDimensions: null, checks: [check('Digital caliper'), check('Height gauge')], times, general });
    expect(t.dimensionsCounted).toBe(false);
    expect(t.dimensions).toBe(2);
  });

  it('a count below the toleranced characteristics is a miscount: the toleranced are still measured', () => {
    const t = inspectionTime({ drawingDimensions: 1, checks: [check('Digital caliper'), check('Height gauge')], times, general });
    expect(t.dimensions).toBe(2);
  });

  it('an instrument with no time on file is named, and given no other instrument\'s figure', () => {
    const t = inspectionTime({ drawingDimensions: 10, checks: [check('Dial bore gauge', 1), check('Dial bore gauge', 2), check('Digital caliper', 3)], times, general });
    expect(t.characteristicsSec).toBeCloseTo(5.76, 9);
    expect(t.byInstrument.find((r) => r.instrument === 'Dial bore gauge')?.time).toBeNull();
    expect(t.notTimed).toEqual(['2 checks with the Dial bore gauge (no check time on file for it)']);
  });

  it('a tolerance no instrument is fine enough for is named', () => {
    const t = inspectionTime({ drawingDimensions: null, checks: [check(null), check('Digital caliper')], times, general });
    expect(t.characteristics).toBe(2);
    expect(t.notTimed).toEqual(['1 tolerance no instrument on file is fine enough for']);
  });

  it('with no check time for the general instrument the untoleranced dimensions are named as not timed', () => {
    const t = inspectionTime({ drawingDimensions: 12, checks: [check('Outside micrometer')], times: times.filter((x) => x.instrument !== 'Digital caliper'), general });
    expect(t.generalCheck).toBeNull();
    expect(t.notTimed).toEqual(['11 dimensions with no tolerance of their own (no check time on file for the Digital caliper)']);
  });

  it('a part that states nothing has nothing to measure, and nothing left out', () => {
    const t = inspectionTime({ drawingDimensions: null, checks: [], times, general });
    expect(t).toMatchObject({ dimensions: 0, dimensionsCounted: false, characteristics: 0, characteristicsSec: 0, byInstrument: [], notTimed: [] });
  });
});

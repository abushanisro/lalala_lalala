import { stagedRows } from './staged-instruments';
import {
  accuracyAt,
  measureKindOf,
  resolveGaugeRule,
  resolveInstruments,
  selectGauge,
  toleranceUm,
} from '../../../../../../modules/bom-items/costing/shared/inspection/gauge-selection';

const instruments = resolveInstruments(stagedRows('inspection_instruments'));
const rule = resolveGaugeRule(stagedRows('inspection_gauge_rule'));
if (!rule) throw new Error('the staged gauge rule did not resolve');
const pick = (
  kind: Parameters<typeof selectGauge>[2]['kind'],
  toleranceUmValue: number,
  sizeMm: number | null,
) => selectGauge(instruments, rule, { kind, toleranceUm: toleranceUmValue, sizeMm });

describe('the staged catalogue', () => {
  it('resolves every row, each with what it measures, a published accuracy and a source', () => {
    expect(instruments).toHaveLength(11);
    for (const i of instruments) {
      expect(i.measures.length).toBeGreaterThan(0);
      expect(i.accuracyAUm).toBeGreaterThan(0);
      expect(i.basis).not.toBe('');
      expect(i.source).toMatch(/^https:\/\//);
    }
  });

  it('carries the rule: ten to one to recommend, four to one with a gauge study', () => {
    expect(rule).toMatchObject({ recommended: 10, review: 4 });
  });

  it('a row with no name, no accuracy or nothing it measures is dropped, and a rule with a ratio missing is no rule', () => {
    expect(
      resolveInstruments([
        { Instrument: '', Measures: ['length'], 'Accuracy A (um)': 1 },
        { Instrument: 'x', Measures: [], 'Accuracy A (um)': 1 },
        { Instrument: 'x', Measures: ['length'] },
        { Instrument: 'x', Measures: ['nonsense'], 'Accuracy A (um)': 1 },
      ]),
    ).toEqual([]);
    expect(
      resolveGaugeRule([{ Verdict: 'recommended', 'Tolerance To Accuracy': 10 }]),
    ).toBeNull();
    expect(
      resolveGaugeRule([
        { Verdict: 'recommended', 'Tolerance To Accuracy': 4 },
        { Verdict: 'review', 'Tolerance To Accuracy': 10 },
      ]),
    ).toBeNull();
    expect(resolveGaugeRule(null)).toBeNull();
  });
});

describe('what a requirement asks to be measured, and the tolerance an instrument is held against', () => {
  it('a diameter is measured from inside on a hole and from outside on a turned diameter', () => {
    expect(measureKindOf('diamTolerance', 'SimpleHole')).toBe('inside_size');
    expect(measureKindOf('diamTolerance', 'MultiStepHole')).toBe('inside_size');
    expect(measureKindOf('diamTolerance', 'Ring')).toBe('outside_size');
  });

  it('a size is a length; form and position go together; roundness and roughness are their own; a bend angle has no instrument', () => {
    expect(measureKindOf('tolerance', 'PlanarFace')).toBe('length');
    expect(
      (
        [
          'positionTolerance',
          'flatness',
          'parallelism',
          'perpendicularity',
          'profileOfSurface',
          'straightness',
          'symmetry',
          'angularity',
          'concentricity',
        ] as const
      ).map((c) => measureKindOf(c, 'SimpleHole')),
    ).toEqual(Array(9).fill('position_form'));
    expect(
      (['circularity', 'cylindricity', 'runout', 'totalRunout'] as const).map((c) =>
        measureKindOf(c, 'Ring'),
      ),
    ).toEqual(Array(4).fill('roundness'));
    expect(measureKindOf('roughness', 'PlanarFace')).toBe('roughness');
    expect(measureKindOf('bendAngleTolerance', 'Bend')).toBeNull();
  });

  it('a +/- value is held as its whole band, a zone as its width, a roughness as it is', () => {
    expect(toleranceUm('diamTolerance', 0.005)).toBeCloseTo(10, 10);
    expect(toleranceUm('tolerance', 0.05)).toBeCloseTo(100, 10);
    expect(toleranceUm('flatness', 0.02)).toBeCloseTo(20, 10);
    expect(toleranceUm('roughness', 1.6)).toBe(1.6);
  });
});

describe('the instrument that checks a tolerance', () => {
  it('a loose size is checked with a caliper: the simplest instrument that is fine enough', () => {
    expect(pick('outside_size', 200, 40)).toMatchObject({
      verdict: 'recommended',
      instrument: 'Digital caliper',
      accuracyUm: 20,
      ratio: 10,
    });
  });

  it('a tighter outside diameter moves to a micrometer', () => {
    expect(pick('outside_size', 20, 40)).toMatchObject({
      verdict: 'recommended',
      instrument: 'Outside micrometer',
      accuracyUm: 1,
      ratio: 20,
    });
  });

  it('the micrometer row is the one for the size: 2 um above 75 mm', () => {
    expect(pick('outside_size', 40, 90)).toMatchObject({
      instrument: 'Outside micrometer',
      accuracyUm: 2,
      ratio: 20,
    });
  });

  it('a bore held to +/-0.02 mm is checked with a dial bore gauge; a small one with a three-point micrometer', () => {
    expect(pick('inside_size', 40, 50)).toMatchObject({
      verdict: 'recommended',
      instrument: 'Dial bore gauge',
      accuracyUm: 2,
    });
    expect(pick('inside_size', 40, 8)).toMatchObject({
      verdict: 'recommended',
      instrument: 'Three-point internal micrometer',
      accuracyUm: 2,
    });
  });

  it('a bore held to +/-0.005 mm needs an air gauge: a bore gauge reaches only 5 to 1', () => {
    const choice = pick('inside_size', 10, 50);
    expect(choice).toMatchObject({
      verdict: 'recommended',
      instrument: 'Air gauge',
      accuracyUm: 0.5,
      ratio: 20,
    });
    expect(choice.reason).toBe(
      'Air gauge is accurate to 0.5 um, the tolerance is 10 um: 20 to 1. The rule asks 10 to 1.',
    );
    expect(choice.source).toMatch(/^https:\/\/www\.marposs\.com\//);
  });

  it('a bore held to +/-0.002 mm is within reach of an air gauge only with a gauge study', () => {
    const choice = pick('inside_size', 4, 50);
    expect(choice).toMatchObject({
      verdict: 'review',
      instrument: 'Air gauge',
      ratio: 8,
    });
    expect(choice.reason).toContain(
      'prove the gauge with a repeatability and reproducibility study',
    );
  });

  it('a tolerance no instrument on file reaches says so, names the finest and how short it is, and recommends nothing', () => {
    const choice = pick('inside_size', 1, 50);
    expect(choice).toMatchObject({ verdict: 'none', instrument: 'Air gauge', ratio: 2 });
    expect(choice.reason).toMatch(
      /^No instrument on file is fine enough\. The finest, Air gauge is accurate to 0\.5 um, the tolerance is 1 um: 2 to 1, under the 4 to 1 a gauge must reach\./,
    );
  });

  it("position and form go to the coordinate measuring machine, at its accuracy for the feature's size", () => {
    expect(pick('position_form', 50, 200)).toMatchObject({
      verdict: 'recommended',
      instrument: 'Coordinate measuring machine',
      accuracyUm: 2.3,
      ratio: 21.7,
    });
    expect(pick('position_form', 10, 200)).toMatchObject({
      verdict: 'review',
      instrument: 'Coordinate measuring machine',
    });
  });

  it('roundness is checked on the coordinate measuring machine where that is fine enough, on a roundness machine where it is not', () => {
    expect(pick('roundness', 50, 40)).toMatchObject({
      verdict: 'recommended',
      instrument: 'Coordinate measuring machine',
    });
    expect(pick('roundness', 5, 40)).toMatchObject({
      verdict: 'recommended',
      instrument: 'Roundness measuring machine',
    });
  });

  it('a roughness is checked with the roughness tester', () => {
    expect(pick('roughness', 1.6, null)).toMatchObject({
      verdict: 'recommended',
      instrument: 'Surface roughness tester',
      ratio: 80,
    });
    expect(pick('roughness', 0.1, null)).toMatchObject({
      verdict: 'review',
      instrument: 'Surface roughness tester',
      ratio: 5,
    });
  });

  it('a size no instrument on file takes is said, never measured by one that does not reach it', () => {
    expect(pick('inside_size', 20, 400)).toMatchObject({
      verdict: 'recommended',
      instrument: 'Air gauge',
    });
    expect(pick('position_form', 50, 2000)).toMatchObject({
      verdict: 'not_covered',
      instrument: null,
      reason: 'No instrument on file measures this at a size of 2000 mm.',
    });
  });

  it('a feature with no size on file is judged on the fixed part of an accuracy, and the reason says so', () => {
    const choice = pick('position_form', 50, null);
    expect(choice).toMatchObject({
      instrument: 'Coordinate measuring machine',
      accuracyUm: 1.7,
    });
    expect(choice.reason).toContain('the feature has no size on file');
  });

  it('a kind of requirement with no instrument, or with no value, is not covered', () => {
    expect(pick(null, 100, 10)).toMatchObject({
      verdict: 'not_covered',
      instrument: null,
    });
    expect(pick('length', 0, 10)).toMatchObject({ verdict: 'not_covered' });
  });

  it('an accuracy grows with the size it is measured over', () => {
    const cmm = instruments.find((i) => i.name === 'Coordinate measuring machine');
    expect(cmm && accuracyAt(cmm, 500)).toBeCloseTo(3.2, 10);
    expect(cmm && accuracyAt(cmm, null)).toBe(1.7);
  });
});

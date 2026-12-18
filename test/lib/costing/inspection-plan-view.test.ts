import { describe, expect, it } from 'vitest';

import {
  checksInOrder,
  featureLabel,
  planSentence,
  requirementLabel,
  verdictLabel,
  type GaugeChoice,
  type PlannedCheck,
} from '@/lib/costing/inspection-plan-view';

const gauge = (
  verdict: GaugeChoice['verdict'],
  ratio: number | null = null,
  instrument: string | null = 'Air gauge',
): GaugeChoice => ({
  verdict,
  instrument,
  accuracyUm: 0.5,
  ratio,
  reason: '',
  basis: null,
  source: null,
});
const check = (
  label: string,
  category: string,
  value: number,
  toleranceUm: number,
  g: GaugeChoice,
  unit: PlannedCheck['unit'] = 'mm',
): PlannedCheck => ({
  featureKey: label,
  label,
  featureType: label.split(':')[0] ?? '',
  faceIds: [],
  sizeMm: null,
  category,
  value,
  unit,
  requirementSource: 'manual',
  toleranceUm,
  measures: null,
  gauge: g,
});

describe('a requirement as it is written on a drawing', () => {
  it('a size or a diameter carries its plus and minus, a zone does not, a roughness is in micrometres', () => {
    expect(
      requirementLabel({ category: 'diamTolerance', value: 0.005, unit: 'mm' }),
    ).toBe('Diameter ±0.005 mm');
    expect(requirementLabel({ category: 'tolerance', value: 0.05, unit: 'mm' })).toBe(
      'Size ±0.05 mm',
    );
    expect(requirementLabel({ category: 'flatness', value: 0.02, unit: 'mm' })).toBe(
      'Flatness 0.02 mm',
    );
    expect(requirementLabel({ category: 'roughness', value: 0.8, unit: 'um' })).toBe(
      'Roughness Ra 0.8 µm',
    );
    expect(
      requirementLabel({ category: 'bendAngleTolerance', value: 1, unit: 'deg' }),
    ).toBe('Bend angle ±1°');
    expect(requirementLabel({ category: 'somethingNew', value: 1, unit: 'mm' })).toBe(
      'somethingNew 1 mm',
    );
  });
});

describe('a feature as a person reads it', () => {
  it('is its kind in words with its number', () => {
    expect(featureLabel('SimpleHole:3')).toBe('Simple hole 3');
    expect(featureLabel('PocketV2:1')).toBe('Pocket 1');
    expect(featureLabel('Ring:12')).toBe('Ring 12');
    expect(featureLabel('PlanarFace')).toBe('Planar face');
  });
});

describe('a choice in a few words', () => {
  it('says whether the instrument is fine enough, with how many to one', () => {
    expect(verdictLabel(gauge('recommended', 20))).toEqual({
      text: 'Fine enough · 20 to 1',
      tone: 'good',
    });
    expect(verdictLabel(gauge('review', 4.3))).toEqual({
      text: 'Needs a gauge study · 4.3 to 1',
      tone: 'warn',
    });
    expect(verdictLabel(gauge('none', 2))).toEqual({
      text: 'Nothing on file is fine enough · 2 to 1',
      tone: 'bad',
    });
    expect(verdictLabel(gauge('not_covered', null, null))).toEqual({
      text: 'No instrument on file for this',
      tone: 'muted',
    });
  });
});

describe('what the plan comes to, in one sentence', () => {
  const checks = [
    check('SimpleHole:1', 'diamTolerance', 0.005, 10, gauge('recommended', 20)),
    check('Ring:1', 'circularity', 0.005, 5, gauge('review', 5)),
    check('SimpleHole:2', 'diamTolerance', 0.0004, 0.8, gauge('none', 1.6)),
  ];

  it('counts what has an instrument, what needs a study and what has none', () => {
    expect(
      planSentence({
        checks,
        summary: { recommended: 1, review: 1, none: 1, notCovered: 0 },
      }),
    ).toBe(
      '1 of 3 tolerances have an instrument that is fine enough, 1 needs a gauge study, 1 is finer than any instrument on file.',
    );
    expect(
      planSentence({
        checks: [
          ...checks,
          check('Bend:1', 'bendAngleTolerance', 1, 1, gauge('not_covered', null, null)),
        ],
        summary: { recommended: 2, review: 0, none: 0, notCovered: 2 },
      }),
    ).toBe(
      '2 of 4 tolerances have an instrument that is fine enough, 2 are of a kind no instrument on file measures.',
    );
  });

  it('one tolerance is written as one', () => {
    expect(
      planSentence({
        checks: checks.slice(0, 1),
        summary: { recommended: 1, review: 0, none: 0, notCovered: 0 },
      }),
    ).toBe('1 of 1 tolerance has an instrument that is fine enough.');
  });

  it('a part with no tolerance has nothing to say', () => {
    expect([
      planSentence({
        checks: [],
        summary: { recommended: 0, review: 0, none: 0, notCovered: 0 },
      }),
      planSentence(null),
      planSentence(undefined),
    ]).toEqual([null, null, null]);
  });
});

describe('the order the checks are read in', () => {
  it('what has no instrument first, then what needs a study, then the rest; the tightest first within each', () => {
    const list = [
      check('Ring:1', 'diamTolerance', 0.01, 20, gauge('recommended', 20)),
      check('SimpleHole:1', 'diamTolerance', 0.005, 10, gauge('recommended', 20)),
      check('SimpleHole:3', 'diamTolerance', 0.002, 4, gauge('review', 8)),
      check('Bend:1', 'bendAngleTolerance', 1, 1000, gauge('not_covered', null, null)),
      check('SimpleHole:2', 'diamTolerance', 0.0004, 0.8, gauge('none', 1.6)),
    ];
    expect(checksInOrder(list).map((c) => c.label)).toEqual([
      'SimpleHole:2',
      'Bend:1',
      'SimpleHole:3',
      'SimpleHole:1',
      'Ring:1',
    ]);
    expect(list[0]?.label).toBe('Ring:1');
  });
});

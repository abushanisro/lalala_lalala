import { describe, expect, it } from 'vitest';

import {
  accuracySentence,
  deviationLabel,
  fmtCycle,
  machineClassLabel,
  readMeasuredTime,
  todayIso,
  type TimeAccuracy,
} from '@/lib/costing/time-actuals-view';

describe('a cycle time as a shop reads it', () => {
  it('is seconds under two minutes, minutes and seconds above', () => {
    expect(fmtCycle(31.1206)).toBe('31.1 s');
    expect(fmtCycle(119.96)).toBe('120 s');
    expect(fmtCycle(594.2226)).toBe('9 min 54 s');
    expect(fmtCycle(600)).toBe('10 min');
    expect(fmtCycle(3725)).toBe('62 min 5 s');
  });

  it('is a dash when there is none, never a zero', () => {
    expect([fmtCycle(0), fmtCycle(-3), fmtCycle(Number.NaN)]).toEqual(['Not set', 'Not set', 'Not set']);
  });
});

describe('how far an estimate is from its measurement, as it is shown', () => {
  it('carries its sign and what the sign means', () => {
    expect(deviationLabel(11.14)).toEqual({
      text: '+11.1%',
      meaning: 'The estimate is longer than the measured time',
      band: 'near',
    });
    expect(deviationLabel(-8.33)).toEqual({
      text: '-8.3%',
      meaning: 'The part took longer than estimated',
      band: 'close',
    });
    expect(deviationLabel(0.02)).toEqual({
      text: '0%',
      meaning: 'The estimate equals the measured time',
      band: 'close',
    });
  });

  it('is close within 10%, near within 20%, far beyond', () => {
    expect(
      [10, -10, 10.1, 20, -20.1, 75].map((pct) => deviationLabel(pct)?.band),
    ).toEqual(['close', 'close', 'near', 'near', 'far', 'far']);
  });

  it('is nothing for a line nobody has measured', () => {
    expect([
      deviationLabel(null),
      deviationLabel(undefined),
      deviationLabel(Number.NaN),
    ]).toEqual([null, null, null]);
  });
});

describe('what a set of measurements shows, in one sentence', () => {
  const accuracy = (over: Partial<TimeAccuracy>): TimeAccuracy => ({
    measurements: 12,
    meanDeviationPct: 6.3,
    meanAbsDeviationPct: 14.2,
    within10Pct: 5,
    within20Pct: 9,
    estimatedSec: 0,
    actualSec: 0,
    ...over,
  });

  it('says how many, which way the estimates lean, how far a single estimate is, and how many are within 20%', () => {
    expect(accuracySentence(accuracy({}))).toBe(
      '12 measurements: the estimates run 6.3% long on average, a single estimate is 14.2% off on average, and 9 of 12 are within 20%.',
    );
    expect(accuracySentence(accuracy({ meanDeviationPct: -4 }), 5)).toBe(
      '12 measurements on 5 parts: the estimates run 4% short on average, a single estimate is 14.2% off on average, and 9 of 12 are within 20%.',
    );
  });

  it('one measurement is written as one', () => {
    expect(
      accuracySentence(
        accuracy({
          measurements: 1,
          meanDeviationPct: 22.2,
          meanAbsDeviationPct: 22.2,
          within20Pct: 0,
        }),
        1,
      ),
    ).toBe(
      '1 measurement on 1 part: the estimates run 22.2% long on average, a single estimate is 22.2% off on average, and 0 of 1 are within 20%.',
    );
    expect(
      accuracySentence(
        accuracy({
          measurements: 1,
          meanDeviationPct: 0,
          meanAbsDeviationPct: 0,
          within20Pct: 1,
        }),
      ),
    ).toBe(
      '1 measurement: the estimates lean neither way, a single estimate is 0% off on average, and 1 of 1 is within 20%.',
    );
  });

  it('nothing is said of estimates nobody has measured', () => {
    expect([
      accuracySentence(null),
      accuracySentence(undefined),
      accuracySentence(accuracy({ measurements: 0 })),
    ]).toEqual([null, null, null]);
  });
});

describe('a measured time as it is typed', () => {
  it('is taken in seconds or in minutes, with a comma or a point', () => {
    expect(readMeasuredTime('36', 's')).toEqual({ seconds: 36 });
    expect(readMeasuredTime(' 9,5 ', 'min')).toEqual({ seconds: 570 });
    expect(readMeasuredTime('0.25', 'min')).toEqual({ seconds: 15 });
  });

  it('is refused with the reason when it is not a time', () => {
    expect(readMeasuredTime('', 's')).toEqual({
      error: 'Enter the measured time as a number.',
    });
    expect(readMeasuredTime('ten', 's')).toEqual({
      error: 'Enter the measured time as a number.',
    });
    expect(readMeasuredTime('0', 'min')).toEqual({
      error: 'The measured time must be above zero.',
    });
    expect(readMeasuredTime('20000', 'min')).toEqual({
      error: 'That is more than a week for one part: check the unit.',
    });
  });
});

describe('small labels', () => {
  it('a machine class is written in words', () => {
    expect(machineClassLabel('3_axis_mill')).toBe('3 axis mill');
  });

  it("today is the person's own day, as the date field takes it", () => {
    expect(todayIso(new Date(2026, 11, 3, 23, 30))).toBe('2026-12-03');
    expect(todayIso(new Date(2026, 0, 5, 0, 10))).toBe('2026-01-05');
  });
});

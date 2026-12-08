import { describe, expect, it } from 'vitest';

import { formatCycleMin, formatCycleSec, formatDuration, formatStoredCycleSec, storableCycleSec } from '@/lib/costing/format-cycle';

describe('formatCycleMin', () => {
  it('minutes from a minute up, seconds below', () => {
    expect(formatCycleMin(2)).toBe('2.0 min');
    expect(formatCycleMin(59.9)).toBe('59.9 min');
    expect(formatCycleMin(1088.5)).toBe('18 h 09 min');
    expect(formatCycleMin(60)).toBe('1 h 00 min');
    expect(formatCycleMin(22 / 60)).toBe('22.0 s');
    expect(formatCycleMin(0.5 / 60)).toBe('0.5 s');
  });

  it('a few milliseconds keep their figures instead of reading 0.0 s', () => {
    expect(formatCycleMin(0.0041 / 60)).toBe('0.0041 s');
    expect(formatCycleMin(0.05 / 60)).toBe('0.05 s');
  });

  it('nothing resolved reads 0.0 min', () => {
    expect(formatCycleMin(0)).toBe('0.0 min');
    expect(formatCycleMin(null)).toBe('0.0 min');
  });
});

describe('formatCycleSec', () => {
  it('whole seconds from a second up, two significant figures below: a short step is never "0 sec"', () => {
    expect(formatCycleSec(22.4)).toBe('22 sec');
    expect(formatCycleSec(0.23)).toBe('0.23 sec');
    expect(formatCycleSec(0.0041)).toBe('0.0041 sec');
    expect(formatCycleSec(0)).toBe('0 sec');
  });
});

describe('storableCycleSec / formatStoredCycleSec', () => {
  it('keeps a casting\'s few-millisecond furnace share at the four decimals the column stores, never 0', () => {
    expect(storableCycleSec(0.004092)).toBe(0.0041);
    expect(storableCycleSec(19.2)).toBe(19.2);
    expect(formatStoredCycleSec(0.004092)).toBe('0.0041 sec');
    expect(formatStoredCycleSec(19.2)).toBe('19.2 sec');
    expect(formatStoredCycleSec(0)).toBe('0 sec');
  });
});

describe('formatDuration: a time as the chat and the New page say it', () => {
  it('is seconds under a minute, minutes under an hour, hours from an hour up', () => {
    expect([8.44, 45, 59.94, 59.97, 60, 750, 3594, 3597, 3600, 10404].map(formatDuration))
      .toEqual(['8.4 s', '45 s', '59.9 s', '1 min', '1 min', '12.5 min', '59.9 min', '1 h', '1 h', '2.89 h']);
  });
  it('shows a dash for no time', () => {
    expect([null, undefined, Number.NaN, -1].map(formatDuration)).toEqual(['—', '—', '—', '—']);
  });
});

import { describe, expect, it } from 'vitest';

import { machineRuns } from '@/lib/costing/machine-runs';

describe('machineRuns: the rows next to each other that one machine makes', () => {
  it('rows of one machine next to each other are one run, each row knowing where it starts and how long it is', () => {
    expect(machineRuns(['saw', 'mill', 'mill', 'mill', 'bench'])).toEqual([
      { start: 0, size: 1 },
      { start: 1, size: 3 }, { start: 1, size: 3 }, { start: 1, size: 3 },
      { start: 4, size: 1 },
    ]);
  });

  it('a machine the part comes back to after another station is two runs, each in its own place in the sequence', () => {
    expect(machineRuns(['mill', 'mill', 'lathe', 'mill']).map((r) => `${String(r.start)}+${String(r.size)}`)).toEqual(['0+2', '0+2', '2+1', '3+1']);
  });

  it('rows with no machine on file are never grouped, even next to each other', () => {
    expect(machineRuns([null, undefined, '', 'mill']).every((r) => r.size === 1)).toBe(true);
    expect(machineRuns([null, null]).map((r) => r.start)).toEqual([0, 1]);
  });

  it('no rows, no runs; one row is a run of one', () => {
    expect(machineRuns([])).toEqual([]);
    expect(machineRuns(['mill'])).toEqual([{ start: 0, size: 1 }]);
  });
});

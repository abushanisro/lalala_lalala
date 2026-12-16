import { describe, expect, it } from 'vitest';

import { isMachineOwnLine, machineRuns, ownLineOfRuns } from '@/lib/costing/machine-runs';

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

describe('the machine\'s own line: the row that names no operation beyond the machine', () => {
  it('a row whose operation is the machine\'s category, or is blank, is the machine\'s own line; a named operation is not', () => {
    expect(isMachineOwnLine({ processRoute: '5 Axis Mill', operation: '5 Axis Mill' })).toBe(true);
    expect(isMachineOwnLine({ category: '2 Axis Lathe', operation: ' 2 axis lathe ' })).toBe(true);
    expect(isMachineOwnLine({ processRoute: '5 Axis Mill', operation: '' })).toBe(true);
    expect(isMachineOwnLine({ processRoute: '5 Axis Mill', operation: null })).toBe(true);
    expect(isMachineOwnLine({ processRoute: '5 Axis Mill', operation: 'Drilling' })).toBe(false);
    expect(isMachineOwnLine({ processRoute: '5 Axis Mill', operation: 'Part Setup' })).toBe(false);
    // A row with no category has nothing to be the own line of.
    expect(isMachineOwnLine({ operation: '' })).toBe(false);
  });

  it('is found once for a run of two or more, wherever it stands in the run, and never for a row on its own', () => {
    // saw | mill: setup, the mill's own line, drilling, tapping | bench
    const runs = machineRuns(['saw', 'mill', 'mill', 'mill', 'mill', 'bench']);
    const own = [true, false, true, false, false, true];
    expect([...ownLineOfRuns(runs, (at) => own[at] ?? false)]).toEqual([[1, 2]]);
    // A machine whose operations are all named (the catalog's own operations) has no line of its own: it gets a header.
    expect(ownLineOfRuns(machineRuns(['mill', 'mill', 'mill']), () => false).size).toBe(0);
    // Two rows that both name no operation: the first is the top, the other stays a row under it.
    expect([...ownLineOfRuns(machineRuns(['mill', 'mill']), () => true)]).toEqual([[0, 0]]);
  });
});

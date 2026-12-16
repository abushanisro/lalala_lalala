/**
 * Consecutive rows of one machine in a route's list of operations, so the list can name the machine once above its operations
 * instead of on every row.
 *
 * A run is the rows next to each other that are made on the same machine (the same machine record). A row with no machine on file, and
 * a machine with one row, is a run of one: it is listed as it always was. Rows of one machine that are not next to each other (the part
 * comes back to it after another station) are separate runs, each in its own place in the sequence.
 */
export interface MachineRun {
  /** The index of the run's first row. */
  start: number;
  /** How many rows the run holds. */
  size: number;
}

/** The run each row is in, by the row's place in the list. `keys`: each row's machine (its record id), empty or null when it has none. */
export function machineRuns(keys: readonly (string | null | undefined)[]): MachineRun[] {
  const runs: MachineRun[] = [];
  let start = 0;
  for (let i = 1; i <= keys.length; i += 1) {
    const same = i < keys.length && !!keys[i] && keys[i] === keys[start];
    if (same) continue;
    for (let k = start; k < i; k += 1) runs.push({ start, size: i - start });
    start = i;
  }
  return runs;
}

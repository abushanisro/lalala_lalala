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

/**
 * A saved row is its machine's own line when it names no operation of its own: its operation is blank, or is the machine's category
 * itself ("5 Axis Mill" on the 5 axis mill). Under a header naming the machine such a row would only say the header again, so it
 * stands as the group's top row instead, with its own Edit and Remove, and the machine's other operations beneath it.
 */
export function isMachineOwnLine(row: { operation?: string | null; category?: string | null; processRoute?: string | null }): boolean {
  const operation = (row.operation ?? '').trim().toLowerCase();
  // The category a row shows: its own, else its process route (for Machining, the machine category), whichever is not blank.
  const category = ([row.category, row.processRoute].find((name) => (name ?? '').trim() !== '') ?? '').trim().toLowerCase();
  return category !== '' && (operation === '' || operation === category);
}

/** The place of each run's own line (isMachineOwnLine), by the run's first row: the first such row of a run of two or more. */
export function ownLineOfRuns(runs: readonly MachineRun[], isOwn: (rowAt: number) => boolean): Map<number, number> {
  const tops = new Map<number, number>();
  runs.forEach((run, rowAt) => {
    if (run.size > 1 && !tops.has(run.start) && isOwn(rowAt)) tops.set(run.start, rowAt);
  });
  return tops;
}

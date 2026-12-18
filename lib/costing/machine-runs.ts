export interface MachineRun {
  start: number;
  size: number;
}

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

export function isMachineOwnLine(row: {
  operation?: string | null;
  category?: string | null;
  processRoute?: string | null;
}): boolean {
  const operation = (row.operation ?? '').trim().toLowerCase();
  const category = (
    [row.category, row.processRoute].find((name) => (name ?? '').trim() !== '') ?? ''
  )
    .trim()
    .toLowerCase();
  return category !== '' && (operation === '' || operation === category);
}

export function ownLineOfRuns(
  runs: readonly MachineRun[],
  isOwn: (rowAt: number) => boolean,
): Map<number, number> {
  const tops = new Map<number, number>();
  runs.forEach((run, rowAt) => {
    if (run.size > 1 && !tops.has(run.start) && isOwn(rowAt)) tops.set(run.start, rowAt);
  });
  return tops;
}

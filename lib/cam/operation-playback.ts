// A cost line's own CAM operations, found in the programs that time them and played by themselves: what the Cost tab's eye shows.
// A line (Drilling, Rough Milling, ...) is some operations of the machine's setup programs, not a program of its own. Pure.

import type { NcOperation, NcProgram, NcSetup, Toolpath, ToolpathRun } from './nc-programs';

/** One CAM operation of a cost line, as the cost summary sends it (ProcessLineCost.camTime.operations). */
export interface LineCamOperation {
  name: string;
  program: string;
  timeSec: number;
  holes: number;
  /** Its place among its kept program's operations, from 0. */
  place?: number;
  /** On a mill that cuts the part in setups: the setup (from 1) and its place among that setup's operations in the order they run. */
  setup?: { number: number; index: number };
  faceIds?: number[];
  /** What its machine time is made of on the machine that times it (the cost summary's camTime split); absent on a time kept before the parts were. */
  split?: { cuttingS: number; rapidS: number; retractS: number; toolChangeS: number; turnS: number; threadS: number };
}

/** Where a line's operation runs: the program that times it (a setup's, or a kept program run by itself) and the operation there. */
export interface LocatedOperation {
  /** The program's id: what its toolpath is read by. */
  programId: string;
  /** Whether the program is one of the machine's setups (its toolpath is read with the setups') or a kept program. */
  of: 'setup' | 'program';
  /** The operation's index in that program and its toolpath. */
  index: number;
  /** The operation as that program's timing lists it: its cutting, rapid, tool change and table turn. */
  timed: NcOperation;
}

/**
 * Each operation of a line, found in the programs that time it: its setup's program where the machine cuts the part in setups, else
 * its own kept program. Null for one that cannot be found (its `place` is not sent, or the programs have been planned anew since the
 * cost was read): nothing is matched by name, which two operations of one program can share.
 */
export function locateOperations(
  rows: readonly LineCamOperation[], setups: readonly NcSetup[] | null | undefined, programs: readonly NcProgram[] | null | undefined,
): (LocatedOperation | null)[] {
  const setupByNumber = new Map((setups ?? []).map((s) => [s.number, s]));
  const programByFile = new Map((programs ?? []).map((p) => [p.fileName, p]));
  return rows.map((row) => {
    if (row.setup) {
      const setup = setupByNumber.get(row.setup.number);
      const timed = setup?.result.operations[row.setup.index];
      return setup && timed ? { programId: setup.id, of: 'setup', index: row.setup.index, timed } : null;
    }
    if (row.place === undefined) return null;
    const program = programByFile.get(row.program);
    const timed = program?.result.operations[row.place];
    return program && timed ? { programId: program.id, of: 'program', index: row.place, timed } : null;
  });
}

/** What an operation's machine time is made of, in seconds: the parts add up to its total. */
export interface TimeSplit { cuttingS: number; rapidS: number; retractS: number; toolChangeS: number; turnS: number; threadS: number; otherS: number; totalS: number }

/** An operation's time as its program's timing splits it; what is in the total and in none of the four (a dwell, the spindle) is `otherS`. */
export function timeSplit(o: Pick<NcOperation, 'totalS' | 'cuttingS' | 'rapidS' | 'toolChangeS' | 'indexS' | 'retractS' | 'threadS'>): TimeSplit {
  const turnS = o.indexS ?? 0;
  const retractS = o.retractS ?? 0;
  const threadS = o.threadS ?? 0;
  return {
    cuttingS: o.cuttingS, rapidS: o.rapidS, retractS, toolChangeS: o.toolChangeS, turnS, threadS,
    otherS: Math.max(0, o.totalS - o.cuttingS - o.rapidS - retractS - o.toolChangeS - turnS - threadS), totalS: o.totalS,
  };
}

/**
 * The split a row shows: the one the machine that times the line kept with the operation, else the program's own timing (which may be on
 * another machine, so its parts need not add up to the line's time: the rest is `otherS`).
 */
export function rowSplit(row: LineCamOperation, located: LocatedOperation | null | undefined): TimeSplit | null {
  if (row.split) {
    const { cuttingS, rapidS, retractS, toolChangeS, turnS, threadS } = row.split;
    return { cuttingS, rapidS, retractS, toolChangeS, turnS, threadS, otherS: Math.max(0, row.timeSec - cuttingS - rapidS - retractS - toolChangeS - turnS - threadS), totalS: row.timeSec };
  }
  return located ? timeSplit(located.timed) : null;
}

/** A program's toolpath with the operations of it that a line plays: each by its index there and the row of the line it is. */
export interface LinePathPart { toolpath: Toolpath; operations: readonly { index: number; row: number }[] }

/**
 * The toolpath of a line's operations only, played one after another: each operation's moves as its program has them, moved in time to
 * follow the operation before, so the playback lasts the operations' own machine time and nothing else of the programs is in it. An
 * operation's time starts where the move before it in its program ends, so the tool change and the table's turn it waits for are its
 * own. Operations are numbered by their row in the line (`labels`), so a row and its moves share a colour.
 * Null with nothing to play, or when programs drawn in different coordinates would be joined (only paths drawn on the model can be).
 */
export function lineToolpath(parts: readonly LinePathPart[], labels: readonly string[]): Toolpath | null {
  const used = parts.filter((p) => p.operations.length > 0);
  const first = used[0]?.toolpath;
  if (!first) return null;
  if (used.length > 1 && used.some((p) => p.toolpath.frame !== 'model' || p.toolpath.revolve)) return null;
  const runs: ToolpathRun[] = [];
  let at = 0;
  let points = 0;
  let min: [number, number, number] | null = null, max: [number, number, number] | null = null;
  for (const { toolpath: tp, operations } of used) {
    const rowOf = new Map(operations.map((o) => [o.index, o.row]));
    let i = 0;
    while (i < tp.runs.length) {
      const run = tp.runs[i];
      const row = run ? rowOf.get(run.op) : undefined;
      if (!run || row === undefined) { i += 1; continue; }
      // The operation's stretch of runs, and where its time starts: the end of the move before it.
      let end = i;
      while (end + 1 < tp.runs.length && tp.runs[end + 1]?.op === run.op) end += 1;
      const from = i > 0 ? (tp.runs[i - 1]?.tEnd ?? 0) : 0;
      const shift = at - from;
      for (let k = i; k <= end; k++) {
        const r = tp.runs[k];
        if (!r) continue;
        runs.push({ ...r, op: row, tStart: r.tStart + shift, tEnd: r.tEnd + shift, times: r.times.map((t) => t + shift), toolAxis: r.toolAxis ?? tp.toolAxis ?? [0, 0, 1] });
        points += r.points.length / 3;
        for (let p = 0; p < r.points.length; p += 3) {
          const x = r.points[p] ?? 0, y = r.points[p + 1] ?? 0, z = r.points[p + 2] ?? 0;
          min = min ? [Math.min(min[0], x), Math.min(min[1], y), Math.min(min[2], z)] : [x, y, z];
          max = max ? [Math.max(max[0], x), Math.max(max[1], y), Math.max(max[2], z)] : [x, y, z];
        }
      }
      at += (tp.runs[end]?.tEnd ?? from) - from;
      i = end + 1;
    }
  }
  if (runs.length === 0) return null;
  return {
    ...first,
    totalS: at,
    operations: labels.map((label, index) => ({ index, tool: null, label })),
    runs,
    points,
    thinned: used.some((p) => p.toolpath.thinned),
    bounds: min && max ? { min, max } : null,
    revolve: used.length === 1 ? first.revolve ?? null : null,
    toolAxis: first.toolAxis ?? [0, 0, 1],
  };
}

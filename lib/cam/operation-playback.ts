import type {
  NcOperation,
  NcProgram,
  NcSetup,
  Toolpath,
  ToolpathRun,
} from './nc-programs';

export interface LineCamOperation {
  name: string;
  program: string;
  timeSec: number;
  holes: number;
  place?: number;
  setup?: { number: number; index: number };
  faceIds?: number[];
  split?: {
    cuttingS: number;
    rapidS: number;
    retractS: number;
    toolChangeS: number;
    turnS: number;
    threadS: number;
  };
}

export interface LocatedOperation {
  programId: string;
  of: 'setup' | 'program';
  index: number;
  timed: NcOperation;
}

export function locateOperations(
  rows: readonly LineCamOperation[],
  setups: readonly NcSetup[] | null | undefined,
  programs: readonly NcProgram[] | null | undefined,
): (LocatedOperation | null)[] {
  const setupByNumber = new Map((setups ?? []).map((s) => [s.number, s]));
  const programByFile = new Map((programs ?? []).map((p) => [p.fileName, p]));
  return rows.map((row) => {
    if (row.setup) {
      const setup = setupByNumber.get(row.setup.number);
      const timed = setup?.result.operations[row.setup.index];
      return setup && timed
        ? { programId: setup.id, of: 'setup', index: row.setup.index, timed }
        : null;
    }
    if (row.place === undefined) return null;
    const program = programByFile.get(row.program);
    const timed = program?.result.operations[row.place];
    return program && timed
      ? { programId: program.id, of: 'program', index: row.place, timed }
      : null;
  });
}

export interface TimeSplit {
  cuttingS: number;
  rapidS: number;
  retractS: number;
  toolChangeS: number;
  turnS: number;
  threadS: number;
  otherS: number;
  totalS: number;
}

export function timeSplit(
  o: Pick<
    NcOperation,
    'totalS' | 'cuttingS' | 'rapidS' | 'toolChangeS' | 'indexS' | 'retractS' | 'threadS'
  >,
): TimeSplit {
  const turnS = o.indexS ?? 0;
  const retractS = o.retractS ?? 0;
  const threadS = o.threadS ?? 0;
  return {
    cuttingS: o.cuttingS,
    rapidS: o.rapidS,
    retractS,
    toolChangeS: o.toolChangeS,
    turnS,
    threadS,
    otherS: Math.max(
      0,
      o.totalS - o.cuttingS - o.rapidS - retractS - o.toolChangeS - turnS - threadS,
    ),
    totalS: o.totalS,
  };
}

export function rowSplit(
  row: LineCamOperation,
  located: LocatedOperation | null | undefined,
): TimeSplit | null {
  if (row.split) {
    const { cuttingS, rapidS, retractS, toolChangeS, turnS, threadS } = row.split;
    return {
      cuttingS,
      rapidS,
      retractS,
      toolChangeS,
      turnS,
      threadS,
      otherS: Math.max(
        0,
        row.timeSec - cuttingS - rapidS - retractS - toolChangeS - turnS - threadS,
      ),
      totalS: row.timeSec,
    };
  }
  return located ? timeSplit(located.timed) : null;
}

export interface LinePathPart {
  toolpath: Toolpath;
  operations: readonly { index: number; row: number }[];
}

export function lineToolpath(
  parts: readonly LinePathPart[],
  labels: readonly string[],
): Toolpath | null {
  const used = parts.filter((p) => p.operations.length > 0);
  const first = used[0]?.toolpath;
  if (!first) return null;
  if (
    used.length > 1 &&
    used.some((p) => p.toolpath.frame !== 'model' || p.toolpath.revolve)
  )
    return null;
  const runs: ToolpathRun[] = [];
  let at = 0;
  let points = 0;
  let min: [number, number, number] | null = null,
    max: [number, number, number] | null = null;
  for (const { toolpath: tp, operations } of used) {
    const rowOf = new Map(operations.map((o) => [o.index, o.row]));
    let i = 0;
    while (i < tp.runs.length) {
      const run = tp.runs[i];
      const row = run ? rowOf.get(run.op) : undefined;
      if (!run || row === undefined) {
        i += 1;
        continue;
      }
      let end = i;
      while (end + 1 < tp.runs.length && tp.runs[end + 1]?.op === run.op) end += 1;
      const from = i > 0 ? (tp.runs[i - 1]?.tEnd ?? 0) : 0;
      const shift = at - from;
      for (let k = i; k <= end; k++) {
        const r = tp.runs[k];
        if (!r) continue;
        runs.push({
          ...r,
          op: row,
          tStart: r.tStart + shift,
          tEnd: r.tEnd + shift,
          times: r.times.map((t) => t + shift),
          toolAxis: r.toolAxis ?? tp.toolAxis ?? [0, 0, 1],
        });
        points += r.points.length / 3;
        for (let p = 0; p < r.points.length; p += 3) {
          const x = r.points[p] ?? 0,
            y = r.points[p + 1] ?? 0,
            z = r.points[p + 2] ?? 0;
          min = min
            ? [Math.min(min[0], x), Math.min(min[1], y), Math.min(min[2], z)]
            : [x, y, z];
          max = max
            ? [Math.max(max[0], x), Math.max(max[1], y), Math.max(max[2], z)]
            : [x, y, z];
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
    revolve: used.length === 1 ? (first.revolve ?? null) : null,
    toolAxis: first.toolAxis ?? [0, 0, 1],
  };
}

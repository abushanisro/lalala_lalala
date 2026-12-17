// What of a toolpath is drawn in which state at a moment of its playback: the cuts made, the operation being cut, the cuts to come.
// Pure: the 3D view (components/viewer/toolpath-lines.tsx) applies it to its lines every frame.

import { toolAt, type Toolpath } from './nc-programs';

/** A run of the path's cut segments that one operation makes without another's between them: segments `start` up to `end`. */
export interface CutBlock { op: number; start: number; end: number }

/** The cut segments of a path, in the order they are cut, as the stretches each operation makes. `ops`: each segment's operation. */
export function cutBlocks(ops: readonly number[]): CutBlock[] {
  const blocks: CutBlock[] = [];
  for (let i = 0; i < ops.length; i++) {
    const last = blocks[blocks.length - 1];
    if (last && last.op === ops[i]) last.end = i + 1;
    else blocks.push({ op: ops[i] ?? 0, start: i, end: i + 1 });
  }
  return blocks;
}

/** How many of the segments are finished at machine time `t`. `ends`: the time each one ends, in the order they are cut. */
export function segmentsDone(ends: readonly number[], t: number): number {
  let lo = 0, hi = ends.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if ((ends[m] ?? 0) <= t) lo = m + 1; else hi = m;
  }
  return lo;
}

/** The operation being cut: which one, the stretch of cut segments it is on, and how many of that stretch are cut so far. */
export interface ActiveCut { op: number; block: CutBlock | null; done: number }

/**
 * The operation the machine is on at time `t`, or null when it is on none: before the path starts and once it has ended (every
 * operation is then made, none is being made). `block` is null while the operation has cut nothing yet and none of its cuts is next
 * (a rapid move before another operation's cuts).
 */
export function activeAt(tp: Pick<Toolpath, 'runs'>, blocks: readonly CutBlock[], cutEnds: readonly number[], t: number): ActiveCut | null {
  const first = tp.runs[0], last = tp.runs[tp.runs.length - 1];
  if (!first || !last || t < first.tStart || t >= last.tEnd) return null;
  const at = toolAt(tp, t);
  const op = at ? tp.runs[at.run]?.op : undefined;
  if (op === undefined) return null;
  const done = segmentsDone(cutEnds, t);
  // Its stretch under the tool: the last one of the operation that has started, or is the next to start.
  let block: CutBlock | null = null;
  for (const b of blocks) {
    if (b.start > done) break;
    if (b.op === op) block = b;
  }
  return { op, block, done: block ? Math.min(Math.max(done - block.start, 0), block.end - block.start) : 0 };
}

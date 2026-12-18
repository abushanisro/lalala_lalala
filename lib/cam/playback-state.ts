import { toolAt, type Toolpath } from './nc-programs';

export interface CutBlock {
  op: number;
  start: number;
  end: number;
}

export function cutBlocks(ops: readonly number[]): CutBlock[] {
  const blocks: CutBlock[] = [];
  for (let i = 0; i < ops.length; i++) {
    const last = blocks[blocks.length - 1];
    if (last && last.op === ops[i]) last.end = i + 1;
    else blocks.push({ op: ops[i] ?? 0, start: i, end: i + 1 });
  }
  return blocks;
}

export function segmentsDone(ends: readonly number[], t: number): number {
  let lo = 0,
    hi = ends.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if ((ends[m] ?? 0) <= t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export interface ActiveCut {
  op: number;
  block: CutBlock | null;
  done: number;
}

export function activeAt(
  tp: Pick<Toolpath, 'runs'>,
  blocks: readonly CutBlock[],
  cutEnds: readonly number[],
  t: number,
): ActiveCut | null {
  const first = tp.runs[0],
    last = tp.runs[tp.runs.length - 1];
  if (!first || !last || t < first.tStart || t >= last.tEnd) return null;
  const at = toolAt(tp, t);
  const op = at ? tp.runs[at.run]?.op : undefined;
  if (op === undefined) return null;
  const done = segmentsDone(cutEnds, t);
  let block: CutBlock | null = null;
  for (const b of blocks) {
    if (b.start > done) break;
    if (b.op === op) block = b;
  }
  return {
    op,
    block,
    done: block ? Math.min(Math.max(done - block.start, 0), block.end - block.start) : 0,
  };
}

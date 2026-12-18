import { describe, expect, it } from 'vitest';

import type { ToolpathRun } from '@/lib/cam/nc-programs';
import { activeAt, cutBlocks, segmentsDone } from '@/lib/cam/playback-state';

const run = (
  kind: ToolpathRun['kind'],
  op: number,
  t0: number,
  segments: number,
  x0 = 0,
): ToolpathRun => ({
  kind,
  op,
  tStart: t0,
  tEnd: t0 + segments,
  points: Array.from({ length: segments + 1 }, (_, i) => [x0 + i, 0, 0]).flat(),
  times: Array.from({ length: segments }, (_, i) => t0 + i + 1),
});

const runs = [
  run('cut', 0, 0, 4),
  run('rapid', 1, 4, 2),
  run('cut', 1, 6, 3),
  run('rapid', 2, 9, 1),
  run('cut', 2, 10, 2),
  run('rapid', 2, 12, 1),
  run('cut', 2, 13, 2),
];
const cuts = runs.filter((r) => r.kind === 'cut');
const cutOp = cuts.flatMap((r) => r.times.map(() => r.op));
const cutEnds = cuts.flatMap((r) => r.times);
const blocks = cutBlocks(cutOp);
const at = (t: number) => activeAt({ runs }, blocks, cutEnds, t);

describe('what of a toolpath is made, being cut and to come at a moment of its playback', () => {
  it('groups the cut segments by the operation that makes them, in the order they are cut', () => {
    expect(blocks).toEqual([
      { op: 0, start: 0, end: 4 },
      { op: 1, start: 4, end: 7 },
      { op: 2, start: 7, end: 11 },
    ]);
    expect(cutBlocks([0, 0, 1, 0])).toEqual([
      { op: 0, start: 0, end: 2 },
      { op: 1, start: 2, end: 3 },
      { op: 0, start: 3, end: 4 },
    ]);
    expect(cutBlocks([])).toEqual([]);
  });

  it('counts the segments finished by a time', () => {
    expect([-1, 0, 0.5, 1, 3.9, 4, 100].map((t) => segmentsDone(cutEnds, t))).toEqual([
      0, 0, 0, 1, 3, 4, 11,
    ]);
    expect(segmentsDone([], 5)).toBe(0);
  });

  it('names the operation being cut and how much of it is cut, all through the playback', () => {
    expect(at(0)).toEqual({ op: 0, block: blocks[0], done: 0 });
    expect(at(2.5)).toEqual({ op: 0, block: blocks[0], done: 2 });
    expect(at(5)).toEqual({ op: 1, block: blocks[1], done: 0 });
    expect(at(7.2)).toEqual({ op: 1, block: blocks[1], done: 1 });
    expect(at(11)).toEqual({ op: 2, block: blocks[2], done: 1 });
    expect(at(12.5)).toEqual({ op: 2, block: blocks[2], done: 2 });
    expect(at(14)).toEqual({ op: 2, block: blocks[2], done: 3 });
  });

  it('follows the time both ways: the operation being cut is the one at that time, not the last one shown', () => {
    const seen = [0.5, 7, 14, 7, 0.5].map((t) => at(t)?.op);
    expect(seen).toEqual([0, 1, 2, 1, 0]);
  });

  it('names no operation before the path starts and once it has ended: every operation is then made, none is being made', () => {
    expect(at(-0.1)).toBeNull();
    expect(at(15)).toBeNull();
    expect(at(99)).toBeNull();
    expect(activeAt({ runs: [] }, [], [], 0)).toBeNull();
  });

  it('never counts more of an operation than it has, nor less than none', () => {
    for (let t = 0; t < 15; t += 0.25) {
      const now = at(t);
      if (!now?.block) continue;
      expect(now.done).toBeGreaterThanOrEqual(0);
      expect(now.done).toBeLessThanOrEqual(now.block.end - now.block.start);
      expect(now.block.op).toBe(now.op);
    }
  });

  it('holds an operation whose cuts have not come up yet apart from the one whose cuts are next', () => {
    const early = [run('rapid', 5, 0, 1), run('cut', 0, 1, 2)];
    const b = cutBlocks([0, 0]);
    expect(activeAt({ runs: early }, b, [2, 3], 0.5)).toEqual({
      op: 5,
      block: null,
      done: 0,
    });
    expect(activeAt({ runs: early }, b, [2, 3], 2.5)).toEqual({
      op: 0,
      block: b[0],
      done: 1,
    });
  });
});

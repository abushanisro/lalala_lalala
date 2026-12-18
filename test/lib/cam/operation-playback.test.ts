import { describe, expect, it } from 'vitest';

import {
  toolAt,
  type NcOperation,
  type NcProgram,
  type NcSetup,
  type Toolpath,
  type ToolpathRun,
} from '@/lib/cam/nc-programs';
import {
  lineToolpath,
  locateOperations,
  rowSplit,
  timeSplit,
  type LineCamOperation,
} from '@/lib/cam/operation-playback';

const op = (index: number, o: Partial<NcOperation> = {}): NcOperation => ({
  index,
  tool: String(index + 1),
  label: `OP ${String(index)}`,
  firstLine: 0,
  lastLine: 0,
  totalS: 10,
  cuttingS: 6,
  rapidS: 2,
  toolChangeS: 1,
  dwellS: 0,
  cuttingMm: 100,
  ...o,
});
const run = (
  kind: ToolpathRun['kind'],
  o: number,
  t0: number,
  segments: number,
  y = 0,
): ToolpathRun => ({
  kind,
  op: o,
  tStart: t0,
  tEnd: t0 + segments,
  points: Array.from({ length: segments + 1 }, (_, i) => [i, y, 0]).flat(),
  times: Array.from({ length: segments }, (_, i) => t0 + i + 1),
});
const path = (runs: ToolpathRun[], o: Partial<Toolpath> = {}): Toolpath => ({
  version: 'toolpath-1',
  frame: 'model',
  totalS: runs[runs.length - 1]?.tEnd ?? 0,
  operations: [],
  runs,
  points: 0,
  thinned: false,
  bounds: null,
  toolAxis: [0, 0, 1],
  ...o,
});
const setupPath = path(
  [
    run('cut', 0, 1, 4),
    run('rapid', 1, 6, 1),
    run('cut', 1, 7, 2),
    run('cut', 2, 10, 2),
    run('cut', 3, 13, 3),
  ],
  { toolAxis: [1, 0, 0] },
);

describe("a cost line's own CAM operations, played by themselves", () => {
  it('plays only the operations of the line, one after another, each with the wait before its first move', () => {
    const tp = lineToolpath(
      [
        {
          toolpath: setupPath,
          operations: [
            { index: 1, row: 0 },
            { index: 3, row: 1 },
          ],
        },
      ],
      ['DRILL A', 'DRILL B'],
    );
    if (!tp) throw new Error('no toolpath');
    expect(tp.totalS).toBe(8);
    expect(tp.runs.map((r) => [r.kind, r.op, r.tStart, r.tEnd])).toEqual([
      ['rapid', 0, 1, 2],
      ['cut', 0, 2, 4],
      ['cut', 1, 5, 8],
    ]);
    expect(tp.runs.every((r) => r.times[r.times.length - 1] === r.tEnd)).toBe(true);
    expect(new Set(tp.runs.map((r) => r.op))).toEqual(new Set([0, 1]));
    expect(tp.operations).toEqual([
      { index: 0, tool: null, label: 'DRILL A' },
      { index: 1, tool: null, label: 'DRILL B' },
    ]);
    expect(tp.runs.every((r) => r.toolAxis?.[0] === 1)).toBe(true);
  });

  it('joins the operations of two setups, in the order the setups are given, and bounds what it draws', () => {
    const second = path([run('cut', 0, 2, 3, 50)]);
    const tp = lineToolpath(
      [
        { toolpath: setupPath, operations: [{ index: 2, row: 0 }] },
        { toolpath: second, operations: [{ index: 0, row: 1 }] },
      ],
      ['A', 'B'],
    );
    expect(tp?.totalS).toBe(3 + 5);
    expect(tp?.runs.map((r) => [r.op, r.tStart, r.tEnd])).toEqual([
      [0, 1, 3],
      [1, 5, 8],
    ]);
    expect(tp?.bounds).toEqual({ min: [0, 0, 0], max: [3, 50, 0] });
  });

  it('follows the time both ways: the tool is on the operation of that time', () => {
    const tp = lineToolpath(
      [
        {
          toolpath: setupPath,
          operations: [
            { index: 0, row: 0 },
            { index: 2, row: 1 },
            { index: 3, row: 2 },
          ],
        },
      ],
      ['A', 'B', 'C'],
    );
    if (!tp) throw new Error('no toolpath');
    const rowAt = (t: number) => tp.runs[toolAt(tp, t)?.run ?? -1]?.op;
    expect([1, 6.5, 10, 6.5, 1].map(rowAt)).toEqual([0, 1, 2, 1, 0]);
  });

  it('plays nothing where there is nothing to play, and never joins programs drawn in different coordinates', () => {
    expect(lineToolpath([], [])).toBeNull();
    expect(lineToolpath([{ toolpath: setupPath, operations: [] }], [])).toBeNull();
    expect(
      lineToolpath([{ toolpath: setupPath, operations: [{ index: 99, row: 0 }] }], ['X']),
    ).toBeNull();
    const own = path([run('cut', 0, 0, 2)], { frame: 'xyz' });
    expect(
      lineToolpath(
        [
          { toolpath: own, operations: [{ index: 0, row: 0 }] },
          { toolpath: setupPath, operations: [{ index: 0, row: 1 }] },
        ],
        ['A', 'B'],
      ),
    ).toBeNull();
    expect(
      lineToolpath([{ toolpath: own, operations: [{ index: 0, row: 0 }] }], ['A'])?.frame,
    ).toBe('xyz');
  });
});

describe("where a line's operation runs", () => {
  const program = (id: string, fileName: string, operations: NcOperation[]): NcProgram =>
    ({ id, fileName, kind: 'mill', result: { operations } }) as unknown as NcProgram;
  const setups = [
    {
      ...program('s1', 'setup-1', [
        op(0),
        op(1, { label: 'DRILL D5', indexS: 1.1 }),
        op(2),
      ]),
      number: 1,
      of: 2,
      sides: [],
    },
    {
      ...program('s2', 'setup-2', [op(0, { label: 'DRILL D5' })]),
      number: 2,
      of: 2,
      sides: [],
    },
  ] as unknown as NcSetup[];
  const kept = [program('p1', 'shop.nc', [op(0), op(1, { label: 'BORE' })])];
  const row = (o: Partial<LineCamOperation>): LineCamOperation => ({
    name: 'DRILL D5',
    program: 'model-setup-3.nc',
    timeSec: 10,
    holes: 4,
    ...o,
  });

  it("is its setup's program on a machine that cuts the part in setups, by its place in the run", () => {
    const [a, b] = locateOperations(
      [
        row({ place: 4, setup: { number: 1, index: 1 } }),
        row({ place: 0, setup: { number: 2, index: 0 } }),
      ],
      setups,
      kept,
    );
    expect(a).toMatchObject({ programId: 's1', of: 'setup', index: 1 });
    expect(a?.timed.indexS).toBe(1.1);
    expect(b).toMatchObject({ programId: 's2', of: 'setup', index: 0 });
  });

  it('is its own kept program where the program is run by itself', () => {
    expect(
      locateOperations([row({ program: 'shop.nc', place: 1 })], setups, kept)[0],
    ).toMatchObject({
      programId: 'p1',
      of: 'program',
      index: 1,
      timed: { label: 'BORE' },
    });
  });

  it('is not found, and never guessed by name, when the cost says no place or the programs are another plan now', () => {
    expect(locateOperations([row({})], setups, kept)).toEqual([null]);
    expect(
      locateOperations([row({ place: 0, setup: { number: 3, index: 0 } })], setups, kept),
    ).toEqual([null]);
    expect(
      locateOperations([row({ place: 0, setup: { number: 1, index: 9 } })], setups, kept),
    ).toEqual([null]);
    expect(
      locateOperations([row({ program: 'gone.nc', place: 0 })], setups, kept),
    ).toEqual([null]);
    expect(
      locateOperations(
        [row({ place: 0, setup: { number: 1, index: 0 } })],
        undefined,
        undefined,
      ),
    ).toEqual([null]);
  });
});

describe("what an operation's seconds are made of", () => {
  it('splits its time into cutting, rapid, tool change and table turn, and what is in none of them', () => {
    expect(
      timeSplit(
        op(0, {
          totalS: 12,
          cuttingS: 6,
          rapidS: 2,
          toolChangeS: 1.1,
          indexS: 1.1,
          dwellS: 1.8,
        }),
      ),
    ).toEqual({
      cuttingS: 6,
      rapidS: 2,
      retractS: 0,
      toolChangeS: 1.1,
      turnS: 1.1,
      threadS: 0,
      otherS: expect.closeTo(1.8, 6) as number,
      totalS: 12,
    });
  });

  it("counts a wire EDM's wire threading in its own figure: a slot is its cuts, its positioning and its threading", () => {
    const s = timeSplit(
      op(0, { totalS: 2200, cuttingS: 2180, rapidS: 8, toolChangeS: 0, threadS: 12 }),
    );
    expect(s.threadS).toBe(12);
    expect(s.otherS).toBeCloseTo(0, 9);
    expect(s.cuttingS + s.rapidS + s.threadS).toBeCloseTo(s.totalS, 9);
  });

  it('counts the way to the tool change and back in its own figure, not in what is left over', () => {
    const s = timeSplit(
      op(0, {
        totalS: 14,
        cuttingS: 6,
        rapidS: 2,
        toolChangeS: 1.8,
        retractS: 2.2,
        dwellS: 2,
      }),
    );
    expect(s.retractS).toBe(2.2);
    expect(s.otherS).toBeCloseTo(2, 9);
    expect(
      s.cuttingS + s.rapidS + s.retractS + s.toolChangeS + s.turnS + s.otherS,
    ).toBeCloseTo(s.totalS, 9);
  });

  it('adds up to the total, with no table turn on a program timed before turns were', () => {
    const s = timeSplit(op(0));
    expect(s.turnS).toBe(0);
    expect(s.cuttingS + s.rapidS + s.toolChangeS + s.turnS + s.otherS).toBeCloseTo(
      s.totalS,
      9,
    );
  });
});

describe('rowSplit', () => {
  const row: LineCamOperation = {
    name: 'Pecking',
    program: 'p.nc',
    timeSec: 6.9,
    holes: 1,
    place: 0,
  };
  it("is the split the line's own machine kept, with what is in no part as the rest", () => {
    const s = rowSplit(
      {
        ...row,
        split: {
          cuttingS: 2.3,
          rapidS: 1.6,
          retractS: 1.2,
          toolChangeS: 1.8,
          turnS: 0,
          threadS: 0,
        },
      },
      null,
    );
    expect(s).toMatchObject({ cuttingS: 2.3, retractS: 1.2, totalS: 6.9 });
    expect(s?.otherS).toBeCloseTo(0, 6);
  });
  it("falls back to the program's own timing for a time kept before the parts were", () => {
    const located = {
      programId: 'x',
      of: 'program' as const,
      index: 0,
      timed: op(0, { totalS: 5, cuttingS: 1, rapidS: 1, toolChangeS: 1.8 }),
    };
    expect(rowSplit(row, located)?.totalS).toBe(5);
    expect(rowSplit(row, null)).toBeNull();
  });
});

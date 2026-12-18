import * as fs from 'fs';
import * as path from 'path';

import {
  latheAndMillCam,
  latheCamTimeOf,
  latheCamTimeOn,
  latheLineOf,
  type LatheCamTime,
  type StoredNcProgram,
} from '../../../../../modules/bom-items/costing/cam/cam-time';
import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import {
  computeTurningCostSummary,
  drillingOperationOf,
  NO_CAM_PROGRAM,
  NO_CAM_TAPPING,
  type MachineClassId,
  type MachiningCostInput,
} from '../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import {
  realCapabilityRules,
  realGroovingTable,
  realPartoffTable,
} from '../machining/real-reference-tables';
import { workbookFixture } from '../machining/workbook-fixture';

const lathe = (
  file: string,
  totalS: number,
  ops: [string, number][],
  extra: Partial<StoredNcProgram> = {},
): StoredNcProgram => ({
  file_name: file,
  kind: 'lathe',
  machine: { name: 'Test Lathe' },
  result: {
    total_s: totalS,
    complete: true,
    operations: ops.map(([label, s]) => ({ label, total_s: s })),
  },
  ...extra,
});
const FRONT = lathe('model-setup-1-op-1-front.nc', 216, [
  ['FACE', 10],
  ['ROUGH OD', 38],
  ['FINISH OD', 19],
  ['DRILL D32', 5],
  ['ROUGH BORE', 121],
  ['FINISH BORE', 22],
]);
const BACK = lathe('model-setup-2-op-2-back-turned-round.nc', 198, [
  ['FACE', 10],
  ['ROUGH OD', 37],
  ['FINISH OD', 19],
  ['DRILL D32', 5],
  ['ROUGH BORE', 109],
  ['FINISH BORE', 18],
]);

describe('latheLineOf: the lathe line an operation of a lathe program is', () => {
  it.each([
    ['FACE', 'End Facing'],
    ['ROUGH OD', 'Rough Turning'],
    ['FINISH OD', 'Finish Turning'],
    ['DRILL D32', 'Drilling'],
    ['ROUGH BORE', 'ID Turning'],
    ['FINISH BORE', 'ID Turning'],
    ['GROOVE OD', 'Plunging'],
    ['PART OFF', null],
  ])('%s -> %s', (label, line) => {
    expect(latheLineOf(label)).toBe(line);
  });

  it.each([
    ['SPOT DRILL - SPOT DRILL D10', 'Drilling'],
    ['DRILL D3 - DRILL D3', 'Drilling'],
    ['TAP M6x1 - TAP M6x1', 'Tapping'],
    ['ROUGH Z-LEVEL - END MILL D6', 'Bulk Milling'],
    ['FINISH WALLS AND FLOORS - FINISH END MILL D3', 'Bulk Milling'],
    ['BORE IN HELICES - END MILL D10', 'Bulk Milling'],
  ])('in a live-tool program, %s -> %s (named as a mill names it)', (label, line) => {
    expect(latheLineOf(label, true)).toBe(line);
  });
});

describe('latheCamTimeOf', () => {
  it("sums each line over the holdings; a program's time outside its operations goes on its first line (the setup's start)", () => {
    const cam = latheCamTimeOf([FRONT, BACK]);
    if (!cam) throw new Error('expected a lathe CAM time');
    expect(cam.source).toBe('generated');
    expect(cam.programs).toEqual([BACK.file_name, FRONT.file_name].sort());
    expect(cam.minutes['End Facing']! * 60).toBeCloseTo(21, 6);
    expect(cam.minutes['Rough Turning']! * 60).toBeCloseTo(75, 6);
    expect(cam.minutes['Finish Turning']! * 60).toBeCloseTo(38, 6);
    expect(cam.minutes.Drilling! * 60).toBeCloseTo(10, 6);
    expect(cam.minutes['ID Turning']! * 60).toBeCloseTo(270, 6);
  });

  it("is nothing without a lathe program; a mill program is not a lathe's time; the shop's own complete program wins", () => {
    expect(latheCamTimeOf([{ ...FRONT, kind: 'mill' }])).toBeNull();
    const shop = lathe('shaft-op10.nc', 300, [
      ['FACE', 20],
      ['ROUGH OD', 280],
    ]);
    expect(latheCamTimeOf([FRONT, BACK, shop])).toMatchObject({
      source: 'uploaded',
      programs: ['shaft-op10.nc'],
    });
  });

  it('does not cost by programs of the superseded lathe planner (cam-turn-1: assumed data, faces timed at the spindle limit)', () => {
    const old = (p: StoredNcProgram): StoredNcProgram => ({
      ...p,
      result: { ...p.result, generated: { version: 'cam-turn-1' } },
    });
    expect(latheCamTimeOf([old(FRONT), old(BACK)])).toBeNull();
    const short = (p: StoredNcProgram): StoredNcProgram => ({
      ...p,
      result: { ...p.result, generated: { version: 'cam-turn-3' } },
    });
    expect(latheCamTimeOf([short(FRONT), short(BACK)])).toBeNull();
    const centred = (p: StoredNcProgram): StoredNcProgram => ({
      ...p,
      result: { ...p.result, generated: { version: 'cam-turn-4' } },
    });
    expect(latheCamTimeOf([centred(FRONT), centred(BACK)])).toBeNull();
    const current = (p: StoredNcProgram): StoredNcProgram => ({
      ...p,
      result: { ...p.result, generated: { version: 'cam-turn-5' } },
    });
    expect(latheCamTimeOf([current(FRONT), current(BACK)])?.programs).toHaveLength(2);
  });

  it('names an operation no lathe line is, and leaves its time out', () => {
    const parted = lathe('model-setup-1-op-1-front.nc', 100, [
      ['FACE', 10],
      ['PART OFF', 30],
      ['ROUGH OD', 60],
    ]);
    const cam = latheCamTimeOf([parted]);
    expect(cam?.notes.join(' ')).toContain('"PART OFF" is no lathe line');
    expect(Object.values(cam?.minutes ?? {}).reduce((a, b) => a + b, 0) * 60).toBeCloseTo(
      70,
      6,
    );
  });

  it("times grooves, turned threads and knurls as their own lines (a groove in a bore is the grooving insert's, not the boring bar's)", () => {
    expect(latheLineOf('GROOVE OD')).toBe('Plunging');
    expect(latheLineOf('GROOVE BORE')).toBe('Plunging');
    expect(latheLineOf('THREAD M30 x 2')).toBe('Thread Turning');
    expect(latheLineOf('GROOVE FACE')).toBe('Plunging');
    expect(latheLineOf('THREAD BORE D116.5x6')).toBe('Thread Turning');
    expect(latheLineOf('KNURL D40')).toBe('Knurling');
    const cam = latheCamTimeOf([
      lathe('model-setup-1-op-1-front.nc', 100, [
        ['FACE', 10],
        ['GROOVE OD', 30],
        ['THREAD M30 x 2', 20],
        ['KNURL D40', 40],
      ]),
    ]);
    expect(cam?.minutes).toMatchObject({
      Plunging: 0.5,
      'Thread Turning': 20 / 60,
      Knurling: 40 / 60,
    });
  });

  it("re-times on a lathe from the program's own time on it, and is null until every program has one", () => {
    const onIt = (p: StoredNcProgram, s: number): StoredNcProgram => ({
      ...p,
      result: {
        ...p.result,
        byMachine: {
          m1: {
            fingerprint: 'f',
            machineName: 'Small Lathe',
            total_s: s,
            complete: true,
            spindleHeld: false,
            operations: p.result!.operations!.map((o) => ({
              ...o,
              total_s: (o.total_s ?? 0) * 2,
            })),
          },
        },
      },
    });
    expect(latheCamTimeOn([onIt(FRONT, 432), BACK], 'm1')).toBeNull();
    const on = latheCamTimeOn([onIt(FRONT, 432), onIt(BACK, 396)], 'm1');
    expect(on?.machineName).toBe('Small Lathe');
    expect(on!.minutes['Rough Turning']! * 60).toBeCloseTo(150, 6);
  });

  it('times what the live tools drill, tap and mill from their programs: the holes join the Drilling line, the milling is one line', () => {
    const live = lathe(
      'model-setup-3-live-tool-1-top.nc',
      100,
      [
        ['SPOT DRILL - SPOT DRILL D10', 10],
        ['DRILL D5 - DRILL D5', 20],
        ['TAP M6x1 - TAP M6x1', 15],
        ['ROUGH Z-LEVEL - END MILL D6', 50],
      ],
      {
        result: {
          total_s: 100,
          complete: true,
          generated: {
            setup: 'LIVE TOOL 1 - TOP',
            notGenerated: ['a slot narrower than the smallest cutter'],
            estimated: [
              { what: 'tight corners', minutes: 2, process: 'edm', basis: 'sinker EDM' },
            ],
          },
          operations: [
            { label: 'SPOT DRILL - SPOT DRILL D10', total_s: 10 },
            { label: 'DRILL D5 - DRILL D5', total_s: 20 },
            { label: 'TAP M6x1 - TAP M6x1', total_s: 15 },
            { label: 'ROUGH Z-LEVEL - END MILL D6', total_s: 50 },
          ],
        },
      },
    );
    const cam = latheCamTimeOf([FRONT, BACK, live]);
    if (!cam) throw new Error('expected a lathe CAM time');
    const sec = (line: keyof typeof cam.minutes) => (cam.minutes[line] ?? NaN) * 60;
    expect(sec('Drilling')).toBeCloseTo(45, 6);
    expect(sec('Tapping')).toBeCloseTo(15, 6);
    expect(sec('Bulk Milling')).toBeCloseTo(50, 6);
    expect(cam.notes.filter((n) => n.includes('is no lathe line'))).toEqual([]);
  });
});

describe('latheAndMillCam', () => {
  const timedOn = (machineName: string, factor: number, p: StoredNcProgram) => ({
    fingerprint: 'f',
    machineName,
    total_s: (p.result!.total_s ?? 0) * factor,
    complete: true,
    spindleHeld: false,
    operations: p.result!.operations!.map((o) => ({
      ...o,
      total_s: (o.total_s ?? 0) * factor,
    })),
  });
  const onBoth = (p: StoredNcProgram): StoredNcProgram => ({
    ...p,
    result: {
      ...p.result,
      byMachine: { L: timedOn('Plain Lathe', 2, p), M: timedOn('Small Mill', 3, p) },
    },
  });
  const live = (
    n: number,
    side: string,
    axis: number[],
    ops: [string, number][],
    more: Record<string, unknown> = {},
  ): StoredNcProgram =>
    lathe(
      `model-setup-${n + 2}-live-tool-${n}-${side.toLowerCase()}.nc`,
      ops.reduce((t, [, s]) => t + s, 0),
      ops,
      {
        result: {
          total_s: ops.reduce((t, [, s]) => t + s, 0),
          complete: true,
          generated: { setup: `LIVE TOOL ${n} - ${side}`, axis, ...more },
          operations: ops.map(([label, s]) => ({ label, total_s: s })),
        },
      },
    );
  const TOP = live(
    1,
    'TOP',
    [0, 0, 1],
    [
      ['DRILL D5 - DRILL D5', 20],
      ['TAP M6x1 - TAP M6x1', 15],
      ['ROUGH Z-LEVEL - END MILL D6', 50],
    ],
    {
      estimated: [
        { what: 'tight corners', minutes: 2, process: 'edm', basis: 'sinker EDM' },
      ],
    },
  );
  const SIDE = live(2, 'RIGHT', [1, 0, 0], [['DRILL D3 - DRILL D3', 12]]);
  const rows = [FRONT, BACK, TOP, SIDE].map(onBoth);

  it("gives the lathe its own two ops and the mill the live tools' programs, each timed on its own machine", () => {
    const cam = latheAndMillCam(rows, 'L', 'M');
    if (!cam) throw new Error("expected the two machines' CAM time");
    expect(cam.lathe.machineName).toBe('Plain Lathe');
    expect(cam.lathe.programs).toEqual([BACK.file_name, FRONT.file_name].sort());
    expect(cam.lathe.minutes.Drilling! * 60).toBeCloseTo(20, 6);
    expect(cam.lathe.minutes['Bulk Milling'] ?? 0).toBe(0);
    expect(cam.lathe.minutes.Tapping ?? 0).toBe(0);
    expect(cam.lathe.estimated).toEqual([]);
    expect(cam.mill.machineName).toBe('Small Mill');
    expect(cam.mill.programs).toEqual([TOP.file_name, SIDE.file_name].sort());
    expect(cam.mill.millMin * 60).toBeCloseTo(150, 6);
    expect(cam.mill.drillMin * 60).toBeCloseTo(96, 6);
    expect(cam.mill.tapMin * 60).toBeCloseTo(45, 6);
    expect(cam.mill.approaches.map((a) => a.axis)).toEqual([
      [0, 0, 1],
      [1, 0, 0],
    ]);
    expect(cam.mill.estimated.map((e) => e.what)).toEqual(['tight corners']);
    expect(cam.mill.notGenerated).toEqual([]);
  });

  it("falls back to the programs' own machine, and says so, for a machine they are not timed on", () => {
    const cam = latheAndMillCam(rows, 'L', 'other-mill');
    if (!cam) throw new Error("expected the two machines' CAM time");
    expect(cam.mill.machineName).toBe('Test Lathe');
    expect(cam.mill.millMin * 60).toBeCloseTo(50, 6);
    expect(cam.mill.notes.join(' ')).toContain('not timed on this mill');
    expect(cam.lathe.notes.join(' ')).not.toContain('not timed on this lathe');
  });

  it("is nothing when the part has no generated work off its axis, or is costed by the shop's own lathe program", () => {
    expect(latheAndMillCam([FRONT, BACK].map(onBoth), 'L', 'M')).toBeNull();
    const shop = lathe('shaft-op10.nc', 300, [
      ['FACE', 20],
      ['ROUGH OD', 280],
    ]);
    expect(latheAndMillCam([...rows, shop], 'L', 'M')).toBeNull();
  });
});

const CASE = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../../../../golden/cases/machining-turned-steel-shaft.json'),
    'utf8',
  ),
) as {
  input: {
    part: Omit<
      MachiningCostInput,
      | 'machiningCalculators'
      | 'capabilityRules'
      | 'workbook'
      | 'partoffTable'
      | 'groovingTable'
    >;
  };
};
const turned = (latheCam: LatheCamTime | null, more: Partial<MachiningCostInput> = {}) =>
  computeTurningCostSummary(
    {
      ...CASE.input.part,
      machiningCalculators: specAsCalculators(),
      capabilityRules: realCapabilityRules(),
      workbook: workbookFixture(),
      partoffTable: realPartoffTable(),
      groovingTable: realGroovingTable(),
      latheCam,
      ...more,
    },
    '2_axis_lathe' as MachineClassId,
  );

describe('the turning engine with lathe programs', () => {
  it("times each line the programs make by them, keeps the calculators' minutes beside it, and leaves the other lines as they were", () => {
    const before = turned(null);
    const cam = latheCamTimeOf([
      lathe('model-setup-1-op-1-front.nc', 90, [
        ['FACE', 12],
        ['ROUGH OD', 48],
        ['FINISH OD', 30],
      ]),
    ])!;
    const after = turned(cam);
    const line = (cost: ReturnType<typeof turned>, p: string) =>
      cost.processLines.find((l) => l.process === p);
    for (const [p, sec] of [
      ['End Facing', 12],
      ['Rough Turning', 48],
      ['Finish Turning', 30],
    ] as const) {
      const was = line(before, p);
      const now = line(after, p);
      if (!was || !now) throw new Error(`expected a ${p} line`);
      expect(now.cycleTimeMin * 60).toBeCloseTo(sec, 6);
      expect(now.camTime).toMatchObject({
        source: 'generated',
        calculatorMin: was.cycleTimeMin,
      });
      expect(
        now.calculationTrace?.find((t) => t.fieldName === `${p} cycle time`)?.value,
      ).toBeCloseTo(sec, 6);
    }
    for (const p of before.processLines
      .map((l) => l.process)
      .filter((p) => !['End Facing', 'Rough Turning', 'Finish Turning'].includes(p))) {
      expect(line(after, p)?.cycleTimeMin).toBeCloseTo(
        line(before, p)?.cycleTimeMin ?? NaN,
        9,
      );
    }
  });

  const CAM_LINES = [
    'End Facing',
    'Rough Turning',
    'Finish Turning',
    'Drilling',
    'ID Turning',
    'Tapping',
    'Bulk Milling',
  ];

  it('CAM only, with no lathe program: every line CAM times is a gap that says so, at no time', () => {
    const before = turned(null);
    const gaps = turned(null, { camOnly: true });
    const timed = before.processLines.filter((l) => CAM_LINES.includes(l.process));
    expect(timed.length).toBeGreaterThan(0);
    for (const was of timed) {
      const now = gaps.processLines.find((l) => l.process === was.process);
      expect(now?.cycleTimeMin).toBe(0);
      expect(JSON.stringify(now?.physicsGap)).toContain(NO_CAM_PROGRAM);
    }
    for (const was of before.processLines.filter((l) => !CAM_LINES.includes(l.process))) {
      expect(
        gaps.processLines.find((l) => l.process === was.process)?.cycleTimeMin,
      ).toBeCloseTo(was.cycleTimeMin, 9);
    }
  });

  it('CAM only, with programs: a line they cut is at their time, one they cut nothing of is no line, and their milling is one line', () => {
    const cam = latheCamTimeOf([
      lathe('model-setup-1-op-1-front.nc', 90, [
        ['FACE', 12],
        ['ROUGH OD', 48],
        ['FINISH OD', 30],
      ]),
      lathe(
        'model-setup-3-live-tool-1-top.nc',
        60,
        [
          ['DRILL D5 - DRILL D5', 20],
          ['ROUGH Z-LEVEL - END MILL D6', 40],
        ],
        {
          result: {
            total_s: 60,
            complete: true,
            generated: { setup: 'LIVE TOOL 1 - TOP' },
            operations: [
              { label: 'DRILL D5 - DRILL D5', total_s: 20 },
              { label: 'ROUGH Z-LEVEL - END MILL D6', total_s: 40 },
            ],
          },
        },
      ),
    ]);
    if (!cam) throw new Error('expected a lathe CAM time');
    const cost = turned(cam, { camOnly: true });
    const seconds = Object.fromEntries(
      cost.processLines
        .filter((l) => CAM_LINES.includes(l.process))
        .map((l) => [l.process, Math.round(l.cycleTimeMin * 60)]),
    );
    expect(seconds).toEqual({
      'End Facing': 12,
      'Rough Turning': 48,
      'Finish Turning': 30,
      Drilling: 20,
      'Bulk Milling': 40,
      Tapping: 0,
    });
    for (const l of cost.processLines.filter((x) => CAM_LINES.includes(x.process))) {
      if (l.process === 'Tapping')
        expect(JSON.stringify(l.physicsGap)).toContain(NO_CAM_TAPPING);
      else expect(l.camTime?.source).toBe('generated');
    }
  });
});

describe('a thread the lathe programs turn with no drawing callout for it (one the model draws as a helix, turned in its bore)', () => {
  it("is its own Thread Turning line at the programs' time (it was in no line: the time was dropped)", () => {
    const cam = latheCamTimeOf([
      lathe('model-setup-1-op-1-front.nc', 150, [
        ['FACE', 12],
        ['ROUGH OD', 48],
        ['FINISH OD', 30],
        ['ROUGH BORE', 30],
        ['GROOVE FACE', 9],
        ['THREAD BORE D44x4', 21],
      ]),
    ]);
    if (!cam) throw new Error('expected a lathe CAM time');
    const cost = turned(cam, { camOnly: true });
    const thread = cost.processLines.find((l) => l.process === 'Thread Turning');
    expect(Math.round((thread?.cycleTimeMin ?? 0) * 60)).toBe(21);
    expect(thread?.camTime?.source).toBe('generated');
    expect(
      Math.round(
        (cost.processLines.find((l) => l.process === 'Plunging')?.cycleTimeMin ?? 0) * 60,
      ),
    ).toBe(9);
    const plain = latheCamTimeOf([
      lathe('model-setup-1-op-1-front.nc', 90, [
        ['FACE', 12],
        ['ROUGH OD', 48],
        ['FINISH OD', 30],
      ]),
    ]);
    expect(
      turned(plain, { camOnly: true }).processLines.some(
        (l) => l.process === 'Thread Turning',
      ),
    ).toBe(false);
  });
});

describe("milling the live tools' programs leave uncut, estimated (user ask 2026-12-12: it came as a second line beside Bulk Milling)", () => {
  const slot = {
    what: 'a slot 2 mm wide',
    minutes: 3,
    process: 'mill' as const,
    basis: 'roughed with a D2',
  };
  const programs = (estimated: (typeof slot)[]) =>
    latheCamTimeOf([
      lathe('model-setup-1-op-1-front.nc', 90, [
        ['FACE', 12],
        ['ROUGH OD', 48],
        ['FINISH OD', 30],
      ]),
      lathe(
        'model-setup-3-live-tool-1-top.nc',
        40,
        [['ROUGH Z-LEVEL - END MILL D6', 40]],
        {
          result: {
            total_s: 40,
            complete: true,
            generated: { setup: 'LIVE TOOL 1 - TOP', estimated },
            operations: [{ label: 'ROUGH Z-LEVEL - END MILL D6', total_s: 40 }],
          },
        },
      ),
    ]);

  it("is in the Bulk Milling line: the programs' time and the estimate added, each a step, and no line of its own", () => {
    const cam = programs([slot]);
    if (!cam) throw new Error('expected a lathe CAM time');
    const cost = turned(cam, { camOnly: true });
    expect(cost.processLines.some((l) => l.process.includes('estimated'))).toBe(false);
    const milling = cost.processLines.filter((l) => l.process === 'Bulk Milling');
    expect(milling).toHaveLength(1);
    expect(milling[0].cycleTimeMin).toBeCloseTo(40 / 60 + 3, 6);
    const trace = JSON.stringify(milling[0].calculationTrace);
    expect(trace).toContain('a slot 2 mm wide');
    expect(trace).toContain('Assumption: CAM estimate, roughed with a D2');
    const plain = programs([]);
    expect(
      turned(plain, { camOnly: true }).processLines.find(
        (l) => l.process === 'Bulk Milling',
      )?.cycleTimeMin,
    ).toBeCloseTo(40 / 60, 6);
  });

  it('makes the Bulk Milling line by itself when the programs mill nothing', () => {
    const cam = latheCamTimeOf([
      lathe(
        'model-setup-1-op-1-front.nc',
        90,
        [
          ['FACE', 12],
          ['ROUGH OD', 48],
          ['FINISH OD', 30],
        ],
        {
          result: {
            total_s: 90,
            complete: true,
            generated: { setup: 'OP 1 - FRONT', estimated: [slot] },
            operations: [
              { label: 'FACE', total_s: 12 },
              { label: 'ROUGH OD', total_s: 48 },
              { label: 'FINISH OD', total_s: 30 },
            ],
          },
        },
      ),
    ]);
    if (!cam) throw new Error('expected a lathe CAM time');
    const cost = turned(cam, { camOnly: true });
    expect(
      cost.processLines.find((l) => l.process === 'Bulk Milling')?.cycleTimeMin,
    ).toBeCloseTo(3, 6);
    expect(cost.processLines.some((l) => l.process.includes('estimated'))).toBe(false);
  });
});

describe('a CAM-timed lathe line still lists the CAD features it makes', () => {
  const live = lathe(
    'model-setup-3-live-tool-1-top.nc',
    50,
    [
      ['ROUGH Z-LEVEL - END MILL D6', 40],
      ['TAP M6×1 - TAP M6×1', 10],
    ],
    {
      result: {
        total_s: 50,
        complete: true,
        generated: { setup: 'LIVE TOOL 1 - TOP' },
        operations: [
          { label: 'ROUGH Z-LEVEL - END MILL D6', total_s: 40 },
          { label: 'TAP M6×1 - TAP M6×1', total_s: 10 },
        ],
      },
    },
  );
  const cam = latheCamTimeOf([
    lathe('model-setup-1-op-1-front.nc', 90, [
      ['FACE', 12],
      ['ROUGH OD', 48],
      ['FINISH OD', 30],
    ]),
    live,
  ]);
  if (!cam) throw new Error('expected a lathe CAM time');
  const slots = {
    name: 'Slot Milling',
    timeSec: 0,
    missing: 'no cutter data',
    source: 'feature' as const,
    cadFeatureType: 'Slot' as const,
    count: 2,
    featureIds: ['Slot-radial_c9'],
    faceIds: [4, 5, 6, 7],
  };
  const tapped = [
    { featureId: 'SimpleHole-cross_c2', occurrenceIndex: 0 },
    { featureId: 'SimpleHole-cross_c2', occurrenceIndex: 1 },
  ];
  const cost = turned(cam, {
    camOnly: true,
    latheMilling: [slots],
    threads: [{ size: 'M6', count: 2, pitchMm: 1, depthMm: 9, occurrences: tapped }],
  });
  const line = (p: string) => cost.processLines.find((l) => l.process === p);

  it('the milling line: the slots the live tools mill, by their CAD faces, though no calculator timed them', () => {
    expect(Math.round((line('Bulk Milling')?.cycleTimeMin ?? 0) * 60)).toBe(40);
    expect(line('Bulk Milling')?.featureBreakdown).toEqual([
      {
        name: 'Slot Milling // Slot ×2',
        timeSec: 0,
        featureType: 'Slot',
        count: 2,
        featureIds: ['Slot-radial_c9'],
        faceIds: [4, 5, 6, 7],
      },
    ]);
  });

  it('the tapping line: the tapped holes of each thread size', () => {
    expect(Math.round((line('Tapping')?.cycleTimeMin ?? 0) * 60)).toBe(10);
    expect(line('Tapping')?.featureBreakdown).toMatchObject([
      { name: 'M6 tapped ×2', featureType: 'tapping', count: 2, occurrenceRefs: tapped },
    ]);
  });
});

describe('drillingOperationOf: the holes a mill is given by group, as one sequenced operation', () => {
  const part = {
    ...CASE.input.part,
    machiningCalculators: specAsCalculators(),
    workbook: workbookFixture(),
  };
  it("is the Drilling calculator's time on the holes, with their drills to wear; nothing with no hole", () => {
    expect(drillingOperationOf(part, [], part.mhrRate)).toBeNull();
    const op = drillingOperationOf(
      part,
      [{ diameter_mm: 6, count: 4, depth_mm: 12 }],
      part.mhrRate,
    );
    if (!op) throw new Error('expected a drilling operation');
    expect(op).toMatchObject({ name: 'Drilling', source: 'feature', count: 4 });
    expect(op.missing).toBeUndefined();
    expect(op.timeSec).toBeGreaterThan(0);
  });

  it('names the holes it drills, for its line to list', () => {
    const holes = [0, 1, 2, 3].map((occurrenceIndex) => ({
      featureId: 'SimpleHole-cross_c4',
      occurrenceIndex,
    }));
    const op = drillingOperationOf(
      part,
      [{ diameter_mm: 6, count: 4, depth_mm: 12, occurrences: holes }],
      part.mhrRate,
    );
    expect(op?.rows).toMatchObject([
      {
        featureType: 'drill',
        count: 4,
        featureIds: ['SimpleHole-cross_c4'],
        occurrenceRefs: holes,
      },
    ]);
  });
});

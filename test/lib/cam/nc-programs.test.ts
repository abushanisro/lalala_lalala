import { describe, expect, it } from 'vitest';

import {
  allSetups,
  assumedValues,
  machineValueRows,
  camPlanOf,
  type CamSetupPlan,
  isSetup,
  type NcSetup,
  setupJobs,
  setupTitle,
  workPlaneName,
  partSetupSeconds,
  formatSeconds,
  generatedTotal,
  isCurrentGenerated,
  isGeneratedProgram,
  joinToolpaths,
  machineOverCam,
  type NcProgram,
  operationColour,
  operationDepth,
  operationStepover,
  programOnRoute,
  toViewer,
  toolAt,
  type Toolpath,
} from '@/lib/cam/nc-programs';

describe('an NC program on the part page', () => {
  it('times read as people read them', () => {
    expect(formatSeconds(8.44)).toBe('8.4 s');
    expect(formatSeconds(63)).toBe('1 min 03 s');
    expect(formatSeconds(3725)).toBe('1 h 02 min');
    expect(formatSeconds(3599)).toBe('59 min 59 s');
    expect(formatSeconds(11520)).toBe('3 h 12 min');
    expect(formatSeconds(Number.NaN)).toBe('Not set');
  });

  it('says how much the machine adds to the CAM-style time', () => {
    expect(machineOverCam({ totalS: 62.962, nominalS: 54.434 })).toBe(16);
    expect(machineOverCam({ totalS: 10, nominalS: 0 })).toBeNull();
  });

  it('names the machine values that are defaults', () => {
    const machine = {
      name: 'M',
      machineClass: '3_axis_mill',
      location: 'India',
      sources: {
        rapidMmMin: { value: 40000, source: 'Machine record', assumed: false },
        accelMmS2: { value: 2000, source: 'Assumption: ...', assumed: true },
        toolChangeS: { value: 1.8, source: 'Machine record', assumed: false },
      },
    };
    expect(assumedValues({ machine })).toEqual(['accelMmS2']);
  });

  it('says of every machine value what it is, its figure and what it rests on', () => {
    const machine = {
      name: 'M',
      machineClass: '3_axis_mill',
      location: 'India',
      sources: {
        rapidMmMin: {
          value: 40000,
          source: 'Machine record: M (rapid_traverse_mm_per_min)',
          assumed: false,
          basis: 'machine_data' as const,
        },
        changeTravelMm: {
          value: 317.5,
          source: 'Assumption: half of the Z travel',
          assumed: true,
          basis: 'assumption' as const,
        },
        jerkMmS3: {
          value: null,
          source: 'Assumption: no jerk limit',
          assumed: true,
          basis: 'assumption' as const,
        },
        toolChangeS: { value: 1.8, source: 'Machine record', assumed: false },
        accelMmS2: { value: 2000, source: 'Assumption: ...', assumed: true },
      },
    };
    expect(machineValueRows({ machine }).map((r) => [r.name, r.value, r.basis])).toEqual([
      ['Rapid rate', '40,000 mm/min', 'Machine data'],
      ['Way to tool change', '317.5 mm', 'Assumption'],
      ['Jerk limit', 'none', 'Assumption'],
      ['Tool change', '1.8 s', 'Machine data'],
      ['Acceleration', '2,000 mm/s²', 'Assumption'],
    ]);
  });

  it('gives each operation its own colour, cycling', () => {
    expect(operationColour(0)).toBe('#2563eb');
    expect(operationColour(8)).toBe('#2563eb');
    expect(operationColour(1)).not.toBe(operationColour(0));
  });
});

describe('where the tool is at a moment of the program', () => {
  const tp: Pick<Toolpath, 'runs'> = {
    runs: [
      {
        kind: 'rapid',
        op: 0,
        tStart: 0,
        tEnd: 1,
        points: [0, 0, 5, 0, 0, 0],
        times: [1],
      },
      {
        kind: 'cut',
        op: 0,
        tStart: 1,
        tEnd: 11,
        points: [0, 0, 0, 50, 0, 0, 100, 0, 0],
        times: [6, 11],
      },
    ],
  };

  it('between two points, in proportion to the time', () => {
    expect(toolAt(tp, 0.5)).toEqual({ position: [0, 0, 2.5], run: 0 });
    expect(toolAt(tp, 3.5)).toEqual({ position: [25, 0, 0], run: 1 });
    expect(toolAt(tp, 8.5)).toEqual({ position: [75, 0, 0], run: 1 });
  });

  it('at the start before the path, at its end after it, and nowhere on an empty path', () => {
    expect(toolAt(tp, -1)?.position).toEqual([0, 0, 5]);
    expect(toolAt(tp, 99)?.position).toEqual([100, 0, 0]);
    expect(toolAt({ runs: [] }, 1)).toBeNull();
  });

  it('a point of the program is moved as the viewer moves the model, then by the shift set', () => {
    expect(toViewer([100, 0, 0], [50, 20, 5], [0, 0, 0])).toEqual([50, -20, -5]);
    expect(toViewer([100, 0, 0], [50, 20, 5], [1, 2, 3])).toEqual([51, -18, -2]);
  });
});

describe('the generated setups together', () => {
  const base = {
    id: 'p',
    fileName: 'x.nc',
    kind: 'mill' as const,
    machine: { name: 'M', machineClass: '', location: null, sources: {} },
    totalSeconds: 0,
    createdAt: '',
  };
  const result = (
    totalS: number,
    generated?: { unreachedPct: number; source?: 'drawing' },
  ) => ({ totalS, generated }) as never;
  it('adds up only the programs generated from the model, and is null when there are none', () => {
    expect(
      generatedTotal([
        { ...base, result: result(100, { unreachedPct: 3 }) },
        { ...base, result: result(50, { unreachedPct: 3 }) },
        { ...base, result: result(999) },
      ]),
    ).toEqual({ setups: 2, totalS: 150, unreachedPct: 3, fromDrawing: false });
    expect(generatedTotal([{ ...base, result: result(999) }])).toBeNull();
  });
  it('says when the setups were planned from the 2D drawing, and knows both kinds of generated program by name', () => {
    expect(
      generatedTotal([
        { ...base, result: result(80, { unreachedPct: 0, source: 'drawing' }) },
      ]),
    ).toEqual({ setups: 1, totalS: 80, unreachedPct: 0, fromDrawing: true });
    expect(
      ['model-setup-1-top.nc', 'drawing-setup-2-side-front.nc', 'O1000.nc'].map(
        isGeneratedProgram,
      ),
    ).toEqual([true, true, false]);
  });
});

describe('a lathe program swept round its axis', () => {
  it('turns each cutting point into a circle about the axis at its radius, in time order; nothing for a mill program', async () => {
    const { sweptRings } = await import('@/lib/cam/nc-programs');
    const run = {
      kind: 'cut' as const,
      op: 0,
      tStart: 1,
      tEnd: 3,
      points: [10, 0, 0, 10, 0, -5, 20, 0, -5],
      times: [2, 3],
    };
    const tp = {
      runs: [run],
      revolve: {
        origin: [0, 0, 0] as [number, number, number],
        axis: [0, 0, 1] as [number, number, number],
      },
    };
    const { positions, ends } = sweptRings(tp, 100, 8);
    expect(ends).toEqual([1, 2, 3].flatMap((t) => new Array<number>(8).fill(t)));
    expect(positions).toHaveLength(3 * 8 * 6);
    for (let i = 0; i < 8 * 6; i += 3)
      expect(Math.hypot(positions[i] ?? 0, positions[i + 1] ?? 0)).toBeCloseTo(10, 6);
    for (let i = 16 * 6; i < 24 * 6; i += 3)
      expect(Math.hypot(positions[i] ?? 0, positions[i + 1] ?? 0)).toBeCloseTo(20, 6);
    expect(sweptRings({ runs: [run], revolve: null })).toEqual({
      positions: [],
      ends: [],
    });
  });
});

describe('the tool an operation is drawn with', () => {
  it('reads the cutter and its diameter from generated and uploaded labels; a lathe turns outside and bores inside', async () => {
    const { toolShape } = await import('@/lib/cam/nc-programs');
    expect(toolShape('ROUGH Z-LEVEL - END MILL D20', false)).toEqual({
      cutter: 'end',
      diameterMm: 20,
    });
    expect(toolShape('FACE - FACE MILL D50', false)).toEqual({
      cutter: 'face',
      diameterMm: 50,
    });
    expect(toolShape('SPOT DRILL - SPOT DRILL D10', false)).toEqual({
      cutter: 'drill',
      diameterMm: 10,
    });
    expect(toolShape('WIRE D0.25 - 8 MM SLOT X 2 MM THROUGH 6 MM', false)).toEqual({
      cutter: 'wire',
      diameterMm: 0.25,
    });
    expect(toolShape('WIRE - 20 MM SLOT X 6 MM THROUGH 6 MM', false)).toEqual({
      cutter: 'wire',
      diameterMm: 0.25,
    });
    expect(toolShape('ROUGH - END MILL D10 (WIRE BRUSH AFTER)', false).cutter).toBe(
      'end',
    );
    expect(toolShape('DRILL 6.8 MM', false)).toEqual({
      cutter: 'drill',
      diameterMm: 6.8,
    });
    expect(toolShape('TAP M8', false)).toEqual({ cutter: 'drill', diameterMm: 8 });
    expect(toolShape('', false)).toEqual({ cutter: 'end', diameterMm: 10 });
    expect(toolShape('ROUGH OD', true).cutter).toBe('turn');
    expect(toolShape('FACE', true).cutter).toBe('turn');
    expect(toolShape('FINISH BORE', true).cutter).toBe('bore');
    expect(toolShape('DRILL D32', true)).toEqual({ cutter: 'drill', diameterMm: 32 });
  });
});

describe('a setup sheet and a point readout', () => {
  it('lists each tool with what it cuts and its cutter data', async () => {
    const { toolSheet } = await import('@/lib/cam/nc-programs');
    const op = (index: number, tool: string, cuttingS: number, totalS: number) => ({
      index,
      tool,
      label: 'x',
      firstLine: 1,
      lastLine: 2,
      totalS,
      cuttingS,
      rapidS: 0,
      toolChangeS: 0,
      dwellS: 0,
      cuttingMm: 100,
    });
    const rows = toolSheet({
      operations: [op(0, '2', 10, 12), op(1, '1', 30, 35), op(2, '2', 5, 6)],
      generated: {
        tools: [
          {
            number: 1,
            kind: 'face',
            diameterMm: 50,
            teeth: 5,
            label: '50 face mill',
            rpm: 6000,
            feedMmMin: 3000,
          },
        ],
      } as never,
    });
    expect(rows.map((r) => r.tool)).toEqual(['1', '2']);
    expect(rows[0]).toMatchObject({
      diameterMm: 50,
      rpm: 6000,
      operations: 1,
      totalS: 35,
    });
    expect(rows[1]).toMatchObject({
      diameterMm: null,
      operations: 2,
      cuttingMm: 200,
      totalS: 18,
    });
    expect(rows[0]).toMatchObject({ vc: null, fz: null, ap: null, ae: null });
  });

  it("carries each tool's cutting data: speed, feed a tooth, depth and stepover", async () => {
    const { toolSheet } = await import('@/lib/cam/nc-programs');
    const op = {
      index: 0,
      tool: '2',
      label: 'ROUGH',
      firstLine: 1,
      lastLine: 2,
      totalS: 60,
      cuttingS: 50,
      rapidS: 0,
      toolChangeS: 0,
      dwellS: 0,
      cuttingMm: 100,
    };
    const [row] = toolSheet({
      operations: [op],
      generated: {
        tools: [
          {
            number: 2,
            kind: 'end',
            diameterMm: 20,
            teeth: 3,
            label: 'END MILL D20',
            rpm: 9708,
            feedMmMin: 5563,
            vc: 610,
            fz: 0.191,
            ap: 20,
            ae: 10,
          },
        ],
      } as never,
    });
    expect(row).toMatchObject({ vc: 610, fz: 0.191, ap: 20, ae: 10 });
  });

  it("states the speed the formula gives where the machine's top speed holds the tool below it", async () => {
    const { toolSheet, spindleHeldFrom } = await import('@/lib/cam/nc-programs');
    const op = (tool: string) => ({
      index: 0,
      tool,
      label: 'x',
      firstLine: 1,
      lastLine: 2,
      totalS: 60,
      cuttingS: 50,
      rapidS: 0,
      toolChangeS: 0,
      dwellS: 0,
      cuttingMm: 100,
    });
    const end = (number: number, diameterMm: number, rpm: number, rpmWanted: number) => ({
      number,
      kind: 'end',
      diameterMm,
      teeth: 3,
      label: `END MILL D${String(diameterMm)}`,
      rpm,
      rpmWanted,
      feedMmMin: rpm * 3 * 0.15,
      vc: (rpm * Math.PI * diameterMm) / 1000,
    });
    const [held, free] = toolSheet({
      operations: [op('2'), op('3')],
      generated: {
        tools: [end(2, 12, 10000, 16181), end(3, 40, 4854, 4854)],
      } as never,
    });
    if (!held || !free) throw new Error('two tools expected');
    expect(held.rpmWanted).toBe(16181);
    expect(spindleHeldFrom(held)).toBe(16181);
    expect(spindleHeldFrom(free)).toBeNull();
    expect(spindleHeldFrom({ rpm: 1459, rpmTo: 4000, rpmWanted: 9000 })).toBeNull();
    expect(spindleHeldFrom({ rpm: 1459, rpmTo: null, rpmWanted: null })).toBeNull();
  });

  it('lists a lathe tool under the number its program calls it by, with its speed range at constant surface speed', async () => {
    const { toolSheet, toolSpeedText } = await import('@/lib/cam/nc-programs');
    const op = (tool: string) => ({
      index: 0,
      tool,
      label: 'x',
      firstLine: 1,
      lastLine: 2,
      totalS: 60,
      cuttingS: 50,
      rapidS: 0,
      toolChangeS: 0,
      dwellS: 0,
      cuttingMm: 100,
    });
    const [insert, drill] = toolSheet({
      operations: [op('101'), op('404')],
      generated: {
        tools: [
          {
            number: 101,
            kind: 'turning',
            diameterMm: null,
            teeth: null,
            label: 'carbide turning insert, 0.8 mm nose',
            rpm: 1459,
            rpmTo: 4000,
            feedMmMin: 437.7,
            vc: 220,
            fz: 0.3,
            ap: 3,
            ae: 0,
          },
          {
            number: 404,
            kind: 'drill',
            diameterMm: 10,
            teeth: 2,
            label: 'carbide drill D10',
            rpm: 3820,
            rpmTo: 3820,
            feedMmMin: 687.5,
            vc: 120,
            fz: 0.18,
            ap: 0,
            ae: 0,
          },
        ],
      } as never,
    });
    if (!insert || !drill) throw new Error('two tools expected');
    expect(insert).toMatchObject({
      tool: '101',
      label: 'carbide turning insert, 0.8 mm nose',
      diameterMm: null,
      vc: 220,
      fz: 0.3,
      ap: 3,
      ae: null,
      rpmTo: 4000,
    });
    expect(toolSpeedText(insert)).toEqual({ rpm: '1,459–4,000', feed: '438–1,200' });
    expect(drill).toMatchObject({ diameterMm: 10, teeth: 2, rpmTo: null });
    expect(toolSpeedText(drill)).toEqual({ rpm: '3,820', feed: '688' });
  });

  it('reads the position, operation and speed at a time', async () => {
    const { pointReadout } = await import('@/lib/cam/nc-programs');
    const tp = {
      operations: [{ index: 3, tool: '1', label: 'Rough' }],
      runs: [
        {
          kind: 'cut' as const,
          op: 3,
          tStart: 0,
          tEnd: 2,
          points: [0, 0, 0, 10, 0, 0, 20, 0, 0],
          times: [1, 2],
        },
      ],
    };
    const r = pointReadout(tp, 0.5);
    expect(r?.position).toEqual([5, 0, 0]);
    expect(r?.kind).toBe('cut');
    expect(r?.operation?.label).toBe('Rough');
    expect(r?.speedMmMin).toBe(600);
    expect(pointReadout({ operations: [], runs: [] }, 1)).toBeNull();
  });
});

describe("programOnRoute: a generated program as the part's route makes it", () => {
  const pair = [{ label: '2 Axis Lathe' }, { label: '3 Axis Mill' }];

  it("names a LIVE TOOL program as the second machine's setup on a route of a lathe and a mill, and says where it is made", () => {
    expect(programOnRoute('LIVE TOOL 2 - SIDE +X', pair)).toEqual({
      title: '3 AXIS MILL SETUP 2 - SIDE +X',
      madeOn: '3 Axis Mill',
    });
    expect(
      programOnRoute('LIVE TOOL 4 - INDEXED, TILTED 90.0 DEG, TURNED -120.0 DEG', pair)
        .title,
    ).toBe('3 AXIS MILL SETUP 4 - INDEXED, TILTED 90.0 DEG, TURNED -120.0 DEG');
  });

  it("keeps the lathe's own operations, and every program of a route on one machine, as they are named", () => {
    expect(programOnRoute('OP 1 - FRONT', pair)).toEqual({
      title: 'OP 1 - FRONT',
      madeOn: null,
    });
    expect(programOnRoute('LIVE TOOL 2 - SIDE +X', [{ label: '3 Axis Lathe' }])).toEqual({
      title: 'LIVE TOOL 2 - SIDE +X',
      madeOn: null,
    });
    expect(programOnRoute('LIVE TOOL 2 - SIDE +X', null)).toEqual({
      title: 'LIVE TOOL 2 - SIDE +X',
      madeOn: null,
    });
    expect(
      programOnRoute('SETUP 1 - TOP', [
        { label: '3 Axis Mill' },
        { label: '5 Axis Mill' },
      ]),
    ).toEqual({ title: 'SETUP 1 - TOP', madeOn: null });
  });
});

describe('isCurrentGenerated: a generated program still to cost by', () => {
  it('is a generated program of a current planner; one of the superseded lathe planner (cam-turn-1) or an uploaded one is not', () => {
    const p = (version?: string) => ({
      result: { generated: version === undefined ? null : { version } },
    });
    expect(isCurrentGenerated(p('cam-turn-2'))).toBe(true);
    expect(isCurrentGenerated(p('cam-gen-2'))).toBe(true);
    expect(isCurrentGenerated(p('cam-turn-1'))).toBe(false);
    expect(isCurrentGenerated(p())).toBe(false);
  });
});

describe('all the generated setups as one job', () => {
  const op = (index: number, tool: string, totalS: number) => ({
    index,
    tool,
    label: `OP ${tool}`,
    firstLine: 1,
    lastLine: 2,
    totalS,
    cuttingS: totalS / 2,
    rapidS: totalS / 4,
    toolChangeS: totalS / 4,
    dwellS: 0,
    cuttingMm: 100,
  });
  const program = (
    i: number,
    ops: ReturnType<typeof op>[],
    tools: number[],
  ): NcProgram => ({
    id: `p${i.toString()}`,
    fileName: `model-setup-${i.toString()}.nc`,
    kind: 'mill',
    totalSeconds: 0,
    createdAt: '2026-12-13T00:00:00Z',
    machine: { name: 'Mill', machineClass: '3_axis_mill', location: null, sources: {} },
    result: {
      version: 'nc-time-3',
      complete: true,
      units: 'mm',
      totalS: ops.reduce((n, o) => n + o.totalS, 0),
      cuttingS: ops.reduce((n, o) => n + o.cuttingS, 0),
      rapidS: ops.reduce((n, o) => n + o.rapidS, 0),
      toolChangeS: ops.reduce((n, o) => n + o.toolChangeS, 0),
      dwellS: 0,
      spindleS: 0,
      nominalS: 10,
      cuttingMm: ops.length * 100,
      rapidMm: 0,
      counts: { blocks: 1, moves: 1, arcs: 0, toolChanges: ops.length, holes: 0 },
      operations: ops,
      assumptions: ['a'],
      warnings: [],
      generated: {
        version: 'cam-gen-18',
        setup: `SETUP ${i.toString()}`,
        frame: 'top',
        setupIndex: i,
        setups: 2,
        materialGroup: 'aluminum',
        tools: tools.map((n) => ({
          number: n,
          kind: 'end',
          diameterMm: n,
          teeth: 3,
          label: `END MILL D${n.toString()}`,
          rpm: 10000,
          feedMmMin: 1000,
        })),
        stockMm: [1, 1, 1],
        unreachedPct: 0,
        holes: { drilled: 0, found: 0 },
        assumptions: ['b'],
        warnings: [],
      },
    },
  });
  const second = program(2, [op(0, '2', 20), op(1, '3', 40)], [2, 3]);
  const first = program(1, [op(0, '1', 60), op(1, '2', 80)], [1, 2]);

  it('adds up every setup and lists their operations in setup order, numbered on, each naming its setup', () => {
    const all = allSetups([second, first]);
    expect(all?.setups.map((e) => e.title)).toEqual(['SETUP 1', 'SETUP 2']);
    expect(all?.result.totalS).toBe(200);
    expect(all?.result.cuttingS).toBe(100);
    expect(all?.result.nominalS).toBe(20);
    expect(all?.result.counts.toolChanges).toBe(4);
    expect(all?.result.operations.map((o) => [o.index, o.setup, o.tool])).toEqual([
      [0, 'SETUP 1', '1'],
      [1, 'SETUP 1', '2'],
      [2, 'SETUP 2', '2'],
      [3, 'SETUP 2', '3'],
    ]);
    expect(all?.result.generated?.tools.map((t) => t.number)).toEqual([1, 2, 3]);
    expect(all?.result.assumptions).toEqual(['a']);
    expect([...(all?.setups[1]?.ops ?? new Map<number, number>()).entries()]).toEqual([
      [0, 2],
      [1, 3],
    ]);
  });

  it('is nothing without a generated program', () => {
    expect(
      allSetups([{ ...first, result: { ...first.result, generated: undefined } }]),
    ).toBeNull();
  });

  const path = (totalS: number, axis: [number, number, number], x: number): Toolpath => ({
    version: 'tp',
    frame: 'model',
    totalS,
    operations: [
      { index: 0, tool: '1', label: 'A' },
      { index: 1, tool: '2', label: 'B' },
    ],
    runs: [
      {
        kind: 'cut',
        op: 0,
        tStart: 0,
        tEnd: totalS / 2,
        points: [x, 0, 0, x + 1, 0, 0],
        times: [totalS / 2],
      },
      {
        kind: 'cut',
        op: 1,
        tStart: totalS / 2,
        tEnd: totalS,
        points: [x + 1, 0, 0, x + 2, 0, 0],
        times: [totalS],
      },
    ],
    points: 4,
    thinned: false,
    bounds: { min: [x, 0, 0], max: [x + 2, 0, 0] },
    toolAxis: axis,
  });

  it('plays the setups one after another, each run from its own side and named by its operation in the joined list', () => {
    const all = allSetups([second, first]);
    if (!all) throw new Error('no setups');
    const joined = joinToolpaths(
      all.setups.map((e, i) => ({
        toolpath: path(i === 0 ? 140 : 60, i === 0 ? [0, 0, 1] : [1, 0, 0], i * 10),
        ops: e.ops,
      })),
      all.result.operations,
    );
    expect(joined?.totalS).toBe(200);
    expect(joined?.runs.map((r) => [r.op, r.tStart, r.tEnd])).toEqual([
      [0, 0, 70],
      [1, 70, 140],
      [2, 140, 170],
      [3, 170, 200],
    ]);
    expect(joined?.runs[3]?.times).toEqual([200]);
    expect(joined?.runs.map((r) => r.toolAxis)).toEqual([
      [0, 0, 1],
      [0, 0, 1],
      [1, 0, 0],
      [1, 0, 0],
    ]);
    expect(joined?.operations.map((o) => o.setup)).toEqual([
      'SETUP 1',
      'SETUP 1',
      'SETUP 2',
      'SETUP 2',
    ]);
    expect(joined?.bounds).toEqual({ min: [0, 0, 0], max: [12, 0, 0] });
    expect(toolAt(joined ?? { runs: [] }, 155)?.position[0]).toBeCloseTo(10.5);
  });

  const third = program(3, [op(0, '3', 10)], [3]);
  const plan: CamSetupPlan = {
    from: 'cam',
    basis: '3 sides to cut',
    assumed: null,
    maxTiltDeg: 120,
    setups: [
      { sides: 2, oblique: false, programs: ['model-setup-1.nc', 'model-setup-3.nc'] },
      { sides: 1, oblique: true, programs: ['model-setup-2.nc'] },
    ],
  };
  const setup = (
    number: number,
    ops: ReturnType<typeof op>[],
    sides: string[],
    indexS: number,
  ): NcSetup => {
    const base = program(
      number,
      ops.map((o, at) => ({ ...o, index: at })),
      [1, 2, 3],
    );
    return {
      ...base,
      id: `setup-${number.toString()}`,
      fileName: `setup-${number.toString()}-of-2.nc`,
      number,
      of: 2,
      sides: sides.map((name, at) => ({
        programId: `p${at.toString()}`,
        fileName: `model-setup-${at.toString()}.nc`,
        name,
      })),
      result: {
        ...base.result,
        totalS: base.result.totalS + indexS,
        indexS,
        counts: { ...base.result.counts, tableTurns: sides.length - 1 },
      },
    };
  };
  const one = setup(
    1,
    [op(0, '1', 60), op(1, '3', 10), op(2, '2', 80)],
    ['TOP', 'SIDE +X'],
    2,
  );
  const two = setup(2, [op(0, '2', 20), op(1, '3', 40)], ['BOTTOM, FLIPPED'], 0);

  it("lists the machine's setups in the order they are run, each its own program as one job", () => {
    const groups = setupJobs([two, one], plan);
    expect(groups.map((g) => [g.id, g.index, g.sides, g.oblique])).toEqual([
      ['setup-1', 1, 2, false],
      ['setup-2', 2, 1, true],
    ]);
    expect(groups[0]?.job.result).toBe(one.result);
    expect(groups[0]?.job.setups.map((e) => [e.program.id, e.title])).toEqual([
      ['setup-1', 'Setup 1 of 2'],
    ]);
    const job = groups[0]?.job;
    if (!job) throw new Error('no setup');
    const joined = joinToolpaths(
      job.setups.map((e) => ({ toolpath: path(152, [0, 0, 1], 0), ops: e.ops })),
      job.result.operations,
    );
    expect(joined?.totalS).toBe(152);
    expect(joined?.runs.map((r) => r.op)).toEqual([0, 1]);
    expect(joined?.operations.map((o) => o.setup)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("reads which setups stand on an angle fixture from the cost's plan only when it is of as many setups", () => {
    expect(setupJobs([one, two], null).map((g) => g.oblique)).toEqual([false, false]);
    expect(
      setupJobs([one, two], { ...plan, setups: plan.setups.slice(1) }).map(
        (g) => g.oblique,
      ),
    ).toEqual([false, false]);
    expect(setupJobs([], plan)).toEqual([]);
  });

  it("adds the setups up as one job: each named by its number, the table's turns counted and timed", () => {
    const all = allSetups([two, one]);
    expect(all?.setups.map((e) => e.title)).toEqual(['Setup 1 of 2', 'Setup 2 of 2']);
    expect(all?.result.totalS).toBe(212);
    expect(all?.result.indexS).toBe(2);
    expect(all?.result.counts.tableTurns).toBe(1);
    expect(all?.result.operations.map((o) => [o.index, o.setup])).toEqual([
      [0, 'Setup 1 of 2'],
      [1, 'Setup 1 of 2'],
      [2, 'Setup 1 of 2'],
      [3, 'Setup 2 of 2'],
      [4, 'Setup 2 of 2'],
    ]);
    expect(isSetup(one)).toBe(true);
    expect(isSetup(first)).toBe(false);
    expect(setupTitle(3, 4)).toBe('Setup 3 of 4');
  });

  it("says nothing of the table's turns for programs that are timed by themselves", () => {
    const all = allSetups([second, first, third]);
    expect(all?.result).not.toHaveProperty('indexS');
    expect(all?.result.counts).not.toHaveProperty('tableTurns');
  });

  it("finds the plan made from the programs among a route's machines, and names a work plane without its program number", () => {
    expect(camPlanOf([{}, { plan: { ...plan, from: 'features' } }, { plan }])).toBe(plan);
    expect(camPlanOf([{ plan: { ...plan, from: 'features' } }])).toBeNull();
    expect(camPlanOf(undefined)).toBeNull();
    expect(workPlaneName('SETUP 7 - INDEXED, TILTED 90.0 DEG, TURNED 115.0 DEG')).toBe(
      'INDEXED, TILTED 90.0 DEG, TURNED 115.0 DEG',
    );
    expect(workPlaneName('SETUP 1 - TOP')).toBe('TOP');
    expect(workPlaneName('3 AXIS MILL SETUP 2 - SIDE +X')).toBe('SIDE +X');
    expect(workPlaneName('OP 1 - FRONT')).toBe('OP 1 - FRONT');
  });

  it("does not join paths that are not drawn in the model's own coordinates", () => {
    const all = allSetups([second, first]);
    if (!all) throw new Error('no setups');
    expect(
      joinToolpaths(
        all.setups.map((e) => ({
          toolpath: { ...path(10, [0, 0, 1], 0), frame: 'xyz' as const },
          ops: e.ops,
        })),
        all.result.operations,
      ),
    ).toBeNull();
  });
});

describe("the part's setup time from its cost", () => {
  it("adds up the route's Part Setup lines (one a machine), in seconds", () => {
    expect(
      partSetupSeconds([
        { process: '3 Axis Mill', cycleTimeMin: 9.18 },
        { process: 'Part Setup', cycleTimeMin: 154 / 60 },
      ]),
    ).toBeCloseTo(154);
    expect(
      partSetupSeconds([
        { process: 'Part Setup', cycleTimeMin: 1 },
        { process: 'Part Setup', cycleTimeMin: 2 },
      ]),
    ).toBeCloseTo(180);
  });

  it('is nothing without a costed Part Setup line', () => {
    expect(partSetupSeconds(undefined)).toBeNull();
    expect(partSetupSeconds([{ process: 'Drilling', cycleTimeMin: 1 }])).toBeNull();
    expect(
      partSetupSeconds([{ process: 'Part Setup', cycleTimeMin: Number.NaN }]),
    ).toBeNull();
  });
});

describe('the depth of cut and stepover of an operation', () => {
  const end = { kind: 'end', ap: 16, ae: 8 };
  const finish = { kind: 'finish', ap: null, ae: 0.3 };
  it('shows the depth measured from the program, not the tool limit', () => {
    expect(operationDepth({ depthMm: 4.5, levels: 9 }, end).text).toBe('4.5');
    expect(operationDepth({ depthMm: 0.54, levels: 2 }, finish).text).toBe('0.54');
  });
  it('marks the planned limit where nothing could be measured', () => {
    expect(operationDepth({ depthMm: null, levels: 1 }, end).text).toBe('≤ 16.0');
    expect(operationDepth({ levels: 1 }, { kind: 'face', ap: 1.5 }).text).toBe('1.5');
    expect(operationDepth({ levels: 1 }, finish).text).toBe('1 pass');
    expect(operationDepth({}, { kind: 'ball', ap: null }).text).toBe('3D');
    expect(operationDepth({}, undefined).text).toBe('Not set');
  });
  it('states none for a hole, planned or uploaded', () => {
    expect(operationDepth({}, { kind: 'drill', ap: null }).text).toBe('n/a');
    expect(operationDepth({ holes: 4 }, undefined).text).toBe('n/a');
    expect(
      operationStepover({ label: 'DRILL D5' }, { kind: 'drill', ae: null }).text,
    ).toBe('n/a');
  });
  it('shows a stepover only where the plan states one', () => {
    expect(operationStepover({ label: 'ROUGH Z-LEVEL' }, end).text).toBe('8.0');
    expect(operationStepover({ label: 'FINISH WALLS' }, finish).text).toBe('0.30');
    expect(operationStepover({ label: 'CHAMFER EDGES' }, finish).text).toBe('Not set');
    expect(
      operationStepover({ label: 'FINISH 3D' }, { kind: 'ball', ae: 0.3 }).text,
    ).toBe('Not set');
    expect(operationStepover({ label: 'NX' }, undefined).text).toBe('Not set');
  });
});

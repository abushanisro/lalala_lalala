import { describe, expect, it } from 'vitest';

import { assumedValues, formatSeconds, generatedTotal, isCurrentGenerated, isGeneratedProgram, machineOverCam, operationColour, programOnRoute, toViewer, toolAt, type Toolpath } from '@/lib/cam/nc-programs';

describe('an NC program on the part page', () => {
  it('times read as people read them', () => {
    expect(formatSeconds(8.44)).toBe('8.4 s');
    expect(formatSeconds(63)).toBe('1 min 03 s');
    expect(formatSeconds(3725)).toBe('1 h 02 min');
    expect(formatSeconds(3599)).toBe('59 min 59 s');
    expect(formatSeconds(11520)).toBe('3 h 12 min');
    expect(formatSeconds(Number.NaN)).toBe('—');
  });

  it('says how much the machine adds to the CAM-style time', () => {
    expect(machineOverCam({ totalS: 62.962, nominalS: 54.434 })).toBe(16);
    expect(machineOverCam({ totalS: 10, nominalS: 0 })).toBeNull();
  });

  it('names the machine values that are defaults', () => {
    const machine = { name: 'M', machineClass: '3_axis_mill', location: 'India', sources: {
      rapidMmMin: { value: 40000, source: 'Machine record', assumed: false },
      accelMmS2: { value: 2000, source: 'Assumption: ...', assumed: true },
      toolChangeS: { value: 1.8, source: 'Machine record', assumed: false },
    } };
    expect(assumedValues({ machine })).toEqual(['accelMmS2']);
  });

  it('gives each operation its own colour, cycling', () => {
    expect(operationColour(0)).toBe('#2563eb');
    expect(operationColour(8)).toBe('#2563eb');
    expect(operationColour(1)).not.toBe(operationColour(0));
  });
});

describe('where the tool is at a moment of the program', () => {
  // A rapid from (0,0,5) to (0,0,0) over 1 s, then a cut to (100,0,0) reached at 11 s through (50,0,0) at 6 s.
  const tp: Pick<Toolpath, 'runs'> = { runs: [
    { kind: 'rapid', op: 0, tStart: 0, tEnd: 1, points: [0, 0, 5, 0, 0, 0], times: [1] },
    { kind: 'cut', op: 0, tStart: 1, tEnd: 11, points: [0, 0, 0, 50, 0, 0, 100, 0, 0], times: [6, 11] },
  ] };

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
  const base = { id: 'p', fileName: 'x.nc', kind: 'mill' as const, machine: { name: 'M', machineClass: '', location: null, sources: {} }, totalSeconds: 0, createdAt: '' };
  const result = (totalS: number, generated?: { unreachedPct: number; source?: 'drawing' }) => ({ totalS, generated } as never);
  it('adds up only the programs generated from the model, and is null when there are none', () => {
    expect(generatedTotal([{ ...base, result: result(100, { unreachedPct: 3 }) }, { ...base, result: result(50, { unreachedPct: 3 }) }, { ...base, result: result(999) }]))
      .toEqual({ setups: 2, totalS: 150, unreachedPct: 3, fromDrawing: false });
    expect(generatedTotal([{ ...base, result: result(999) }])).toBeNull();
  });
  it('says when the setups were planned from the 2D drawing, and knows both kinds of generated program by name', () => {
    expect(generatedTotal([{ ...base, result: result(80, { unreachedPct: 0, source: 'drawing' }) }])).toEqual({ setups: 1, totalS: 80, unreachedPct: 0, fromDrawing: true });
    expect(['model-setup-1-top.nc', 'drawing-setup-2-side-front.nc', 'O1000.nc'].map(isGeneratedProgram)).toEqual([true, true, false]);
  });
});

describe('a lathe program swept round its axis', () => {
  it('turns each cutting point into a circle about the axis at its radius, in time order; nothing for a mill program', async () => {
    const { sweptRings } = await import('@/lib/cam/nc-programs');
    const run = { kind: 'cut' as const, op: 0, tStart: 1, tEnd: 3, points: [10, 0, 0, 10, 0, -5, 20, 0, -5], times: [2, 3] };
    const tp = { runs: [run], revolve: { origin: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number] } };
    const { positions, ends } = sweptRings(tp, 100, 8);
    expect(ends).toEqual([1, 2, 3].flatMap((t) => new Array<number>(8).fill(t)));
    expect(positions).toHaveLength(3 * 8 * 6);
    for (let i = 0; i < 8 * 6; i += 3) expect(Math.hypot(positions[i] ?? 0, positions[i + 1] ?? 0)).toBeCloseTo(10, 6);
    for (let i = 16 * 6; i < 24 * 6; i += 3) expect(Math.hypot(positions[i] ?? 0, positions[i + 1] ?? 0)).toBeCloseTo(20, 6);
    expect(sweptRings({ runs: [run], revolve: null })).toEqual({ positions: [], ends: [] });
  });
});

describe('the tool an operation is drawn with', () => {
  it('reads the cutter and its diameter from generated and uploaded labels; a lathe turns outside and bores inside', async () => {
    const { toolShape } = await import('@/lib/cam/nc-programs');
    expect(toolShape('ROUGH Z-LEVEL - END MILL D20', false)).toEqual({ cutter: 'end', diameterMm: 20 });
    expect(toolShape('FACE - FACE MILL D50', false)).toEqual({ cutter: 'face', diameterMm: 50 });
    expect(toolShape('SPOT DRILL - SPOT DRILL D10', false)).toEqual({ cutter: 'drill', diameterMm: 10 });
    expect(toolShape('DRILL 6.8 MM', false)).toEqual({ cutter: 'drill', diameterMm: 6.8 });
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
    const op = (index: number, tool: string, cuttingS: number, totalS: number) => ({ index, tool, label: 'x', firstLine: 1, lastLine: 2, totalS, cuttingS, rapidS: 0, toolChangeS: 0, dwellS: 0, cuttingMm: 100 });
    const rows = toolSheet({
      operations: [op(0, '2', 10, 12), op(1, '1', 30, 35), op(2, '2', 5, 6)],
      generated: { tools: [{ number: 1, kind: 'face', diameterMm: 50, teeth: 5, label: '50 face mill', rpm: 6000, feedMmMin: 3000 }] } as never,
    });
    expect(rows.map((r) => r.tool)).toEqual(['1', '2']);
    expect(rows[0]).toMatchObject({ diameterMm: 50, rpm: 6000, operations: 1, totalS: 35 });
    expect(rows[1]).toMatchObject({ diameterMm: null, operations: 2, cuttingMm: 200, totalS: 18 });
    expect(rows[0]).toMatchObject({ vc: null, fz: null, ap: null, ae: null });       // a generation before cam-gen-2 states no cutting data
  });

  it('carries each tool\'s cutting data: speed, feed a tooth, depth and stepover', async () => {
    const { toolSheet } = await import('@/lib/cam/nc-programs');
    const op = { index: 0, tool: '2', label: 'ROUGH', firstLine: 1, lastLine: 2, totalS: 60, cuttingS: 50, rapidS: 0, toolChangeS: 0, dwellS: 0, cuttingMm: 100 };
    const [row] = toolSheet({
      operations: [op],
      generated: { tools: [{ number: 2, kind: 'end', diameterMm: 20, teeth: 3, label: 'END MILL D20', rpm: 9708, feedMmMin: 5563, vc: 610, fz: 0.191, ap: 20, ae: 10 }] } as never,
    });
    expect(row).toMatchObject({ vc: 610, fz: 0.191, ap: 20, ae: 10 });
  });

  it('lists a lathe tool under the number its program calls it by, with its speed range at constant surface speed', async () => {
    const { toolSheet, toolSpeedText } = await import('@/lib/cam/nc-programs');
    const op = (tool: string) => ({ index: 0, tool, label: 'x', firstLine: 1, lastLine: 2, totalS: 60, cuttingS: 50, rapidS: 0, toolChangeS: 0, dwellS: 0, cuttingMm: 100 });
    const [insert, drill] = toolSheet({
      operations: [op('101'), op('404')],
      generated: { tools: [
        { number: 101, kind: 'turning', diameterMm: null, teeth: null, label: 'carbide turning insert, 0.8 mm nose', rpm: 1459, rpmTo: 4000, feedMmMin: 437.7, vc: 220, fz: 0.3, ap: 3, ae: 0 },
        { number: 404, kind: 'drill', diameterMm: 10, teeth: 2, label: 'carbide drill D10', rpm: 3820, rpmTo: 3820, feedMmMin: 687.5, vc: 120, fz: 0.18, ap: 0, ae: 0 },
      ] } as never,
    });
    if (!insert || !drill) throw new Error('two tools expected');
    expect(insert).toMatchObject({ tool: '101', label: 'carbide turning insert, 0.8 mm nose', diameterMm: null, vc: 220, fz: 0.3, ap: 3, ae: null, rpmTo: 4000 });
    expect(toolSpeedText(insert)).toEqual({ rpm: '1,459–4,000', feed: '438–1,200' });
    // A drill turns at one speed: one figure.
    expect(drill).toMatchObject({ diameterMm: 10, teeth: 2, rpmTo: null });
    expect(toolSpeedText(drill)).toEqual({ rpm: '3,820', feed: '688' });
  });

  it('reads the position, operation and speed at a time', async () => {
    const { pointReadout } = await import('@/lib/cam/nc-programs');
    const tp = {
      operations: [{ index: 3, tool: '1', label: 'Rough' }],
      runs: [{ kind: 'cut' as const, op: 3, tStart: 0, tEnd: 2, points: [0, 0, 0, 10, 0, 0, 20, 0, 0], times: [1, 2] }],
    };
    const r = pointReadout(tp, 0.5);
    expect(r?.position).toEqual([5, 0, 0]);
    expect(r?.kind).toBe('cut');
    expect(r?.operation?.label).toBe('Rough');
    expect(r?.speedMmMin).toBe(600);
    expect(pointReadout({ operations: [], runs: [] }, 1)).toBeNull();
  });
});

describe('programOnRoute: a generated program as the part\'s route makes it', () => {
  const pair = [{ label: '2 Axis Lathe' }, { label: '3 Axis Mill' }];

  it('names a LIVE TOOL program as the second machine\'s setup on a route of a lathe and a mill, and says where it is made', () => {
    expect(programOnRoute('LIVE TOOL 2 - SIDE +X', pair)).toEqual({ title: '3 AXIS MILL SETUP 2 - SIDE +X', madeOn: '3 Axis Mill' });
    expect(programOnRoute('LIVE TOOL 4 - INDEXED, TILTED 90.0 DEG, TURNED -120.0 DEG', pair).title).toBe('3 AXIS MILL SETUP 4 - INDEXED, TILTED 90.0 DEG, TURNED -120.0 DEG');
  });

  it('keeps the lathe\'s own operations, and every program of a route on one machine, as they are named', () => {
    expect(programOnRoute('OP 1 - FRONT', pair)).toEqual({ title: 'OP 1 - FRONT', madeOn: null });
    // a lathe with its own live tools runs them itself
    expect(programOnRoute('LIVE TOOL 2 - SIDE +X', [{ label: '3 Axis Lathe' }])).toEqual({ title: 'LIVE TOOL 2 - SIDE +X', madeOn: null });
    expect(programOnRoute('LIVE TOOL 2 - SIDE +X', null)).toEqual({ title: 'LIVE TOOL 2 - SIDE +X', madeOn: null });
    expect(programOnRoute('SETUP 1 - TOP', [{ label: '3 Axis Mill' }, { label: '5 Axis Mill' }])).toEqual({ title: 'SETUP 1 - TOP', madeOn: null });
  });
});

describe('isCurrentGenerated: a generated program still to cost by', () => {
  it('is a generated program of a current planner; one of the superseded lathe planner (cam-turn-1) or an uploaded one is not', () => {
    const p = (version?: string) => ({ result: { generated: version === undefined ? null : { version } } });
    expect(isCurrentGenerated(p('cam-turn-2'))).toBe(true);
    expect(isCurrentGenerated(p('cam-gen-2'))).toBe(true);
    expect(isCurrentGenerated(p('cam-turn-1'))).toBe(false);
    expect(isCurrentGenerated(p())).toBe(false);
  });
});

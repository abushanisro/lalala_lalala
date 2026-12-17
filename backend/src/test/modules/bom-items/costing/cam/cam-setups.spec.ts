import { camSetupGroups, camSetupsOn, millAxesOf, plannedSides, setupResultOf, sideTimings, workPlaneOf, type EngineSetupTimes } from '../../../../../modules/bom-items/costing/cam/cam-setups';
import { camTimeOn, GENERATED_PREFIX, type StoredNcProgram } from '../../../../../modules/bom-items/costing/cam/cam-time';

// A made-up milled block planned from four sides: its top, its bottom, one side, and one face at an angle.
const SIDES: { name: string; frame: string; axis: [number, number, number]; operations: [string, string, string][] }[] = [
  { name: 'TOP', frame: 'top', axis: [0, 0, 1], operations: [['ROUGH - END MILL D20', '1', 'Rough Milling'], ['FINISH - END MILL D10', '2', 'General Mill Finishing'], ['DRILL D8', '3', 'Drilling']] },
  { name: 'BOTTOM, FLIPPED', frame: 'bottom', axis: [0, 0, -1], operations: [['ROUGH - END MILL D20', '1', 'Rough Milling']] },
  { name: 'SIDE +X', frame: 'side +X', axis: [1, 0, 0], operations: [['ROUGH - END MILL D20', '1', 'Rough Milling'], ['DRILL D8', '3', 'Drilling']] },
  { name: 'INDEXED, TILTED 30.0 DEG, TURNED 0.0 DEG', frame: 'indexed', axis: [0.5, 0, 0.866025], operations: [['DRILL D8', '3', 'Drilling']] },
];

function row(at: number, byMachine?: StoredNcProgram['result'] extends infer R ? (R extends { byMachine?: infer B } ? B : never) : never): StoredNcProgram & { id: string } {
  const side = SIDES[at]!;
  return {
    id: `p-${String(at + 1)}`, file_name: `${GENERATED_PREFIX}${String(at + 1)}-side.nc`, kind: 'mill', created_at: '2026-12-17T00:00:00Z', machine: { name: 'Planning Mill' },
    result: {
      total_s: 100 * side.operations.length, complete: true,
      operations: side.operations.map(([label, tool]) => ({ label, tool, total_s: 100, cutting_s: 80, holes: label.startsWith('DRILL') ? 4 : 0 })),
      generated: {
        version: 'cam-gen-22', setup: `SETUP ${String(at + 1)} - ${side.name}`, frame: side.frame, axis: side.axis, setupIndex: at + 1,
        tools: [{ number: 1, kind: 'end', label: 'END MILL D20', diameter_mm: 20, teeth: 3 }, { number: 3, kind: 'drill', label: 'DRILL D8', diameter_mm: 8, teeth: 2 }],
        operations: side.operations.map(([, , operation]) => ({ operation, faces: [at] })), warnings: [`warning of side ${String(at + 1)}`],
      },
      ...(byMachine ? { byMachine } : {}),
    },
  };
}
const rows = () => SIDES.map((_, at) => row(at));
const FIVE = { machineClass: '5_axis_mill', maxTiltDeg: 120 };
const THREE = { machineClass: '3_axis_mill', maxTiltDeg: null };

/** The engine's answer for setups `groups`: each setup's operations run side after side, each taking `each` seconds, with `outside` seconds a program beside. */
function answer(groups: number[][], each = 90, outside = 2): EngineSetupTimes {
  return {
    setups: groups.map((group, k) => {
      const run = group.flatMap((side) => SIDES[side]!.operations.map((_, index) => ({ side, index })));
      return {
        name: `SETUP ${String(k + 1)} OF ${String(groups.length)} - ${SIDES[group[0]!]!.name}`,
        sides: group.map((index) => ({ index })),
        operations: run,
        times: {
          version: 'nc-time-6', total_s: each * run.length + outside, complete: true, warnings: [], machine: { rapid_mm_min: 1 },
          counts: { tool_changes: run.length, table_turns: group.length - 1 },
          operations: run.map(({ side, index }, r) => ({ index: r, label: SIDES[side]!.operations[index]![0], tool: SIDES[side]!.operations[index]![1], total_s: each, cutting_s: 80, holes: 0 })),
        },
      };
    }),
  };
}
const counted = () => rows().map((r) => ({ fileName: r.file_name, operations: r.result?.operations?.length ?? 0 }));

describe("a milled part's planned sides", () => {
  it('are its generated programs in the order they are planned, each with the side it cuts from', () => {
    const sides = plannedSides([row(2), row(0), row(3), row(1)]);
    expect(sides?.rows.map((r) => r.file_name)).toEqual(rows().map((r) => r.file_name));
    expect(sides?.approaches.map((a) => [a.axis, a.principal])).toEqual([[[0, 0, 1], true], [[0, 0, -1], true], [[1, 0, 0], true], [[0.5, 0, 0.866025], false]]);
  });

  it("are none for the shop's own programs, a lathe's, a drawing's, or a plan that does not state every side", () => {
    const shop: StoredNcProgram = { file_name: 'shop.nc', kind: 'mill', result: { total_s: 50, complete: true, operations: [] } };
    expect(plannedSides([...rows(), shop])).toBeNull();                          // the shop's own program is what the part is costed by
    expect(plannedSides(rows().map((r) => ({ ...r, kind: 'lathe' })))).toBeNull();
    expect(plannedSides(rows().map((r) => ({ ...r, file_name: r.file_name.replace(GENERATED_PREFIX, 'drawing-setup-') })))).toBeNull();
    const unstated = rows();
    unstated[1] = { ...unstated[1]!, result: { ...unstated[1]!.result, generated: { ...unstated[1]!.result?.generated, axis: null } } };
    expect(plannedSides(unstated)).toBeNull();
    expect(plannedSides([])).toBeNull();
  });
});

describe("a mill's setups for the planned sides", () => {
  const approaches = plannedSides(rows())!.approaches;

  it('are one a side on a 3 axis mill, and by its tilt on a 5 axis mill: every side in exactly one', () => {
    expect(camSetupGroups(approaches, THREE, 1)).toEqual([[0], [1], [2], [3]]);
    // A table that tilts 120 degrees: held on a side, the part's top, bottom, other side and angled face are all reached in one clamping.
    expect(camSetupGroups(approaches, FIVE, 1)).toEqual([[0, 1, 2, 3]]);
    // One that tilts 45 degrees reaches less from any hold: more clampings, and still every side in exactly one.
    const shallow = camSetupGroups(approaches, { machineClass: '5_axis_mill', maxTiltDeg: 45 }, 1);
    expect(shallow.length).toBeGreaterThan(1);
    expect(shallow.flat().sort()).toEqual([0, 1, 2, 3]);
  });

  it('are one a side on a machine the setup rule does not rank: nothing is combined on a guess', () => {
    expect(camSetupGroups(approaches, { machineClass: '5_axis_router', maxTiltDeg: 120 }, 1)).toEqual([[0], [1], [2], [3]]);
    expect(camSetupGroups(approaches, { machineClass: null, maxTiltDeg: null }, 1)).toEqual([[0], [1], [2], [3]]);
  });

  it("reads a machine's axes from its record as its rate does", () => {
    expect(millAxesOf({ machine_class: '5_axis_mill', specs: { max_tilt_angle_deg: '110' } })).toEqual({ machineClass: '5_axis_mill', maxTiltDeg: 110 });
    expect(millAxesOf({ machine_class: '3_axis_mill', specs: {} })).toEqual({ machineClass: '3_axis_mill', maxTiltDeg: null });
    expect(millAxesOf({})).toEqual({ machineClass: null, maxTiltDeg: null });
  });
});

describe("each side's time from the machine's setup programs", () => {
  const machine = { fingerprint: 'fp', name: 'Test 5 Axis Mill' };

  it('is its operations as they run in its setup, the time outside any operation with the first side, and the program kept once', () => {
    const groups = [[0, 2, 3], [1]];
    const timings = sideTimings(counted(), answer(groups), machine)!;
    expect(timings.map((t) => t.setup?.number)).toEqual([1, 2, 1, 1]);
    expect(timings.every((t) => t.setup?.of === 2 && t.fingerprint === 'fp' && t.machineName === 'Test 5 Axis Mill')).toBe(true);
    // 3, 1, 2 and 1 operations of 90 s; each setup's 2 s outside its operations is its first side's.
    expect(timings.map((t) => t.total_s)).toEqual([272, 92, 180, 90]);
    expect(timings.reduce((sum, t) => sum + t.total_s, 0)).toBe(answer(groups).setups!.reduce((sum, s) => sum + Number(s.times?.total_s), 0));
    expect(timings[0]!.operations.map((o) => o.label)).toEqual(SIDES[0]!.operations.map(([label]) => label));
    // The setup's own program is kept with its first side only, without the machine the engine repeats.
    expect(timings.map((t) => !!t.setup?.program)).toEqual([true, true, false, false]);
    const program = timings[0]!.setup!.program!;
    expect(program.sides).toEqual([rows()[0]!.file_name, rows()[2]!.file_name, rows()[3]!.file_name]);
    expect(program.run).toEqual([[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [2, 0]]);
    expect(program.times).not.toHaveProperty('machine');
    expect(program.times.counts).toEqual({ tool_changes: 6, table_turns: 2 });
  });

  it('follows the run order the engine gives, whatever it is', () => {
    const mixed = answer([[0, 2, 3], [1]]);
    const first = mixed.setups![0]!;
    // Roughing on both sides first, as the engine orders it: the operations are told apart by where they come from.
    const order = [0, 3, 1, 2, 4, 5];
    first.operations = order.map((r) => first.operations![r]!);
    first.times!.operations = order.map((r, at) => ({ ...first.times!.operations![r]!, total_s: 10 * (at + 1) }));
    first.times!.total_s = 210;
    const timings = sideTimings(counted(), mixed, machine)!;
    expect(timings[0]!.operations.map((o) => o.total_s)).toEqual([10, 30, 40]);   // the top's three, in the top's own order
    expect(timings[2]!.operations.map((o) => o.total_s)).toEqual([20, 50]);
    expect(timings[0]!.setup!.program!.run).toEqual([[0, 0], [1, 0], [0, 1], [0, 2], [1, 1], [2, 0]]);
  });

  it('is no time to cost by when the answer does not hold every operation of every side once', () => {
    const short = answer([[0, 2, 3], [1]]);
    short.setups![0]!.operations!.pop();
    short.setups![0]!.times!.operations!.pop();
    expect(sideTimings(counted(), short, machine)).toBeNull();
    const twice = answer([[0, 2, 3], [1]]);
    twice.setups![0]!.operations![1] = { side: 0, index: 0 };
    expect(sideTimings(counted(), twice, machine)).toBeNull();
    expect(sideTimings(counted(), answer([[0, 2], [1]]), machine)).toBeNull();     // a side in no setup
    expect(sideTimings(counted(), answer([[0, 2, 3], [1, 3]]), machine)).toBeNull(); // a side in two
    expect(sideTimings(counted(), {}, machine)).toBeNull();
  });
});

describe("the part's setups on a machine, from what is kept with its sides", () => {
  const ID = 'machine-1';
  const kept = (groups: number[][]) => {
    const timings = sideTimings(counted(), answer(groups), { fingerprint: 'fp', name: 'Test 5 Axis Mill' })!;
    return rows().map((r, at) => ({ ...r, result: { ...r.result, byMachine: { [ID]: timings[at] } } }));
  };

  it('are listed in the order they are run, each with its sides and its program as the engine timed it', () => {
    const setups = camSetupsOn(kept([[0, 2, 3], [1]]), ID, () => 'fp')!;
    expect(setups.map((s) => [s.number, s.of, s.name, s.sides.map((side) => workPlaneOf(side))])).toEqual([
      [1, 2, 'SETUP 1 OF 2 - TOP', ['TOP', 'SIDE +X', 'INDEXED, TILTED 30.0 DEG, TURNED 0.0 DEG']],
      [2, 2, 'SETUP 2 OF 2 - BOTTOM, FLIPPED', ['BOTTOM, FLIPPED']],
    ]);
    expect(setups[0]!.times.total_s).toBe(542);
  });

  it('are none when the sides are not timed in setups on the machine as it is now', () => {
    expect(camSetupsOn(rows(), ID, () => 'fp')).toBeNull();
    expect(camSetupsOn(kept([[0, 2, 3], [1]]), ID, () => 'another machine now')).toBeNull();
    expect(camSetupsOn(kept([[0, 2, 3], [1]]), 'machine-2', () => 'fp')).toBeNull();
    const part = kept([[0, 2, 3], [1]]);
    delete (part[1]!.result as { byMachine?: unknown }).byMachine;
    expect(camSetupsOn(part, ID, () => 'fp')).toBeNull();
  });

  it("a setup is shown as a program: the engine's time, each operation naming its side, the tools of all its sides", () => {
    const [first] = camSetupsOn(kept([[0, 2, 3], [1]]), ID, () => 'fp')!;
    const result = setupResultOf(first!) as { total_s: number; operations: { label: string; side: string }[]; generated: Record<string, unknown> };
    expect(result.total_s).toBe(542);
    expect(result.operations.map((o) => o.side)).toEqual(['TOP', 'TOP', 'TOP', 'SIDE +X', 'SIDE +X', 'INDEXED, TILTED 30.0 DEG, TURNED 0.0 DEG']);
    expect(result.generated).toMatchObject({ setup: 'SETUP 1 OF 2 - TOP', frame: 'setup', setupIndex: 1, setups: 2, sides: 3, version: 'cam-gen-22' });
    expect((result.generated.tools as { number: number }[]).map((t) => t.number)).toEqual([1, 3]);
    expect(result.generated.warnings).toEqual(['warning of side 1', 'warning of side 3', 'warning of side 4']);
    expect((result.generated.operations as { operation: string }[]).map((o) => o.operation)).toEqual(
      ['Rough Milling', 'General Mill Finishing', 'Drilling', 'Rough Milling', 'Drilling', 'Drilling']);
  });

  it("the part's time on the machine is the sum of its setup programs, by the same operations", () => {
    const groups = [[0, 2, 3], [1]];
    const on = camTimeOn(kept(groups), ID)!;
    const total = answer(groups).setups!.reduce((sum, s) => sum + Number(s.times?.total_s), 0);
    expect((on.millMin + on.drillMin + on.tapMin) * 60).toBeCloseTo(total, 6);
    expect(on.operations).toHaveLength(7);
    expect(on.machineName).toBe('Test 5 Axis Mill');
    // Each operation still names the side program it is of: a line's setups are the ones that hold its programs.
    expect(new Set(on.operations.map((o) => o.program)).size).toBe(4);
    expect(on.operations.every((o) => o.timeSec === 90)).toBe(true);
  });

  /** A value the test cannot go on without: named when it is missing. */
  const need = <T,>(value: T | null | undefined, what: string): T => {
    if (value == null) throw new Error(`the test has no ${what}`);
    return value;
  };

  it('each operation says which operation of which program it is, and where it runs in the setup that holds its side', () => {
    // The setup's program runs by stage, not side after side: here the engine answers the first setup's operations in reverse.
    const groups = [[0, 2, 3], [1]];
    const reply = answer(groups);
    const first = need(reply.setups?.[0], 'first setup');
    first.operations = [...(first.operations ?? [])].reverse();
    const times = first.times as { operations: unknown[] };
    times.operations = [...times.operations].reverse();
    const timings = need(sideTimings(counted(), reply, { fingerprint: 'fp', name: 'Test 5 Axis Mill' }), 'side timings');
    const part = rows().map((r, at) => ({ ...r, result: { ...r.result, byMachine: { [ID]: timings[at] } } }));
    const on = need(camTimeOn(part, ID), 'time on the machine');
    const setups = need(camSetupsOn(part, ID, () => 'fp'), 'setups');
    expect(on.operations).toHaveLength(7);
    const located: string[] = [];
    for (const o of on.operations) {
      // Its own program and place: the operation of that name there.
      const own = need(part.find((r) => r.file_name === o.program), 'own program');
      expect(own.result.operations?.[o.place]?.label).toBe(o.name);
      // Its setup and place in the setup's run: the run there names this very side and place.
      const at = need(o.setup, 'setup of the operation');
      const setup = need(setups.find((x) => x.number === at.number), 'setup');
      const [side, place] = need(setup.run[at.index], 'place in the run');
      expect([setup.sides[side]?.file_name, place]).toEqual([o.program, o.place]);
      located.push(`${String(at.number)}#${String(at.index)}`);
    }
    // Every operation of every setup is one line operation, once.
    expect(new Set(located).size).toBe(7);
    expect(located.filter((k) => k.startsWith('1#')).length).toBe(6);
    // The top's first operation is the last of the reversed run.
    expect(on.operations[0]).toMatchObject({ program: part[0]?.file_name, place: 0, setup: { number: 1, index: 5 } });
  });

  it('an operation of a program run by itself names its place, and no setup', () => {
    // Not timed in setups on this machine (a mill the setup rule does not group, the shop's own program): each program is its own run.
    const alone = rows().map((r) => ({
      ...r,
      result: { ...r.result, byMachine: { [ID]: { fingerprint: 'fp', machineName: 'A Mill', total_s: r.result?.total_s ?? 0, complete: true, spindleHeld: false, operations: r.result?.operations ?? [] } } },
    }));
    const on = need(camTimeOn(alone, ID), 'time on the machine');
    expect(on.operations.map((o) => [o.place, o.setup])).toEqual([[0, undefined], [1, undefined], [2, undefined], [0, undefined], [0, undefined], [1, undefined], [0, undefined]]);
  });
});

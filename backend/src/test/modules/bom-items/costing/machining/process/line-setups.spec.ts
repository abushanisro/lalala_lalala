/**
 * How many times the part is held for the work of one cost line (line-setups.ts): the setups of its machine in which the features the
 * line makes are reached. Read from the features' approach directions (partSetups), the mill's axes (clampingsOnMill) and, on a lathe, the
 * two ends of the part. A line whose features state no approach has no count of its own.
 */
import { BomItemCostingService, DEBURR_SETUPS_BASIS } from '../../../../../../modules/bom-items/bom-item-costing.service';
import { lineMembers, lineSetups, setupsText } from '../../../../../../modules/bom-items/costing/machining/process/line-setups';
import { partSetups, type SetupAxisRule } from '../../../../../../modules/bom-items/costing/machining/setup-axis-rule';

const RULE: SetupAxisRule = { perpendicularCountFor3AM: 4, maxOblique4AMSetups: 0, allowedAngleDeviationDeg: 0 };
const TOL = 0.02;

// A block with holes from the top (two), from the bottom (one), from one side (one), a hole through it top to bottom, and a face.
const TOP = [0, 0, 1], BOTTOM = [0, 0, -1], SIDE = [1, 0, 0];
const FEATURES = [
  { id: 'top-holes', occurrences: [{ tool_axis: TOP }, { tool_axis: TOP }] },
  { id: 'bottom-hole', occurrences: [{ tool_axis: BOTTOM }] },
  { id: 'side-hole', occurrences: [{ tool_axis: SIDE }] },
  { id: 'through-hole', occurrences: [{ tool_axis: TOP, tool_axis_bidirectional: true }] },
  { id: 'face', occurrences: [{}] },
];
const SETUPS = partSetups(FEATURES, RULE);
const occurrencesOf = (id: string) => FEATURES.find((f) => f.id === id)?.occurrences.length ?? 0;
const membersOf = (...ids: string[]) => lineMembers([{ featureIds: ids }], occurrencesOf);

describe('the feature instances a line makes', () => {
  it('a row that lists its instances gives those; one that names features gives every instance of them, each once', () => {
    expect(lineMembers([{ featureIds: ['top-holes'], occurrenceRefs: [{ featureId: 'top-holes', occurrenceIndex: 1 }] }], occurrencesOf))
      .toEqual([{ featureId: 'top-holes', occurrenceIndex: 1 }]);
    expect(lineMembers([{ featureIds: ['top-holes'] }, { featureIds: ['top-holes', 'side-hole'] }], occurrencesOf)).toEqual([
      { featureId: 'top-holes', occurrenceIndex: 0 }, { featureId: 'top-holes', occurrenceIndex: 1 }, { featureId: 'side-hole', occurrenceIndex: 0 },
    ]);
    expect(lineMembers(undefined, occurrencesOf)).toEqual([]);
  });
});

describe('a line on a mill: the clampings its features need on that mill', () => {
  const on = (machineClass: string, machineSetups: number | null, ...ids: string[]) =>
    lineSetups({ members: membersOf(...ids), partSetups: SETUPS, machineClass, machineSetups, turningAxis: null, toleranceDeg: TOL });

  it('on a 3 axis mill each direction its features are reached from is a clamping', () => {
    expect(on('3_axis_mill', 3, 'top-holes')?.count).toBe(1);
    expect(on('3_axis_mill', 3, 'top-holes', 'bottom-hole')?.count).toBe(2);
    expect(on('3_axis_mill', 3, 'top-holes', 'bottom-hole', 'side-hole')).toMatchObject({ count: 3, basis: expect.stringContaining('each a clamping of its own on a 3 axis mill') });
  });

  it('a hole through the part is drilled in a setup the part is already in: it adds none', () => {
    expect(on('3_axis_mill', 3, 'top-holes', 'through-hole')?.count).toBe(1);
  });

  it('a 4 axis mill reaches the sides square to its rotary axis in one clamping, a 5 axis mill all but the side it is held on', () => {
    expect(on('4_axis_mill', 1, 'top-holes', 'bottom-hole', 'side-hole')?.count).toBe(1);
    expect(on('5_axis_mill', 2, 'top-holes', 'side-hole')?.count).toBe(1);
    expect(on('5_axis_mill', 2, 'top-holes', 'bottom-hole')?.count).toBe(2);
  });

  it('never more than the machine takes for the whole part', () => {
    expect(on('3_axis_mill', 2, 'top-holes', 'bottom-hole', 'side-hole')?.count).toBe(2);
  });

  it('a line whose features state no approach has no count of its own', () => {
    expect(on('3_axis_mill', 3, 'face')).toBeNull();
    expect(on('3_axis_mill', 3)).toBeNull();
  });

  it('on a route made on two machines, only the directions this machine cuts along are its own', () => {
    // The 3 axis mill takes the top and the bottom; the side is left to the other mill. A row that names all three kinds of hole is, on
    // the 3 axis mill, the two sides it takes; on the other mill, the one side left to it.
    const members = membersOf('top-holes', 'bottom-hole', 'side-hole');
    const base = { members, partSetups: SETUPS, turningAxis: null, toleranceDeg: TOL };
    const stay = [{ axis: TOP as [number, number, number], principal: true }, { axis: BOTTOM as [number, number, number], principal: true }];
    const away = [{ axis: SIDE as [number, number, number], principal: true }];
    expect(lineSetups({ ...base, machineClass: '3_axis_mill', machineSetups: 2, machineApproaches: stay })).toMatchObject({
      count: 2, basis: expect.stringContaining('2 sides to cut'),
    });
    expect(lineSetups({ ...base, machineClass: '5_axis_mill', machineSetups: 1, machineApproaches: away })).toMatchObject({
      count: 1, basis: expect.stringContaining('1 side to cut'),
    });
    // A line none of whose features is reached along this machine's directions has no count on it.
    expect(lineSetups({ ...base, members: membersOf('top-holes'), machineClass: '5_axis_mill', machineSetups: 1, machineApproaches: away })).toBeNull();
  });
});

describe('a line on a lathe: the ends of the part its features are reached from', () => {
  // The part is turned about Z: the top and the bottom holes open to its two ends, the side hole is across the axis.
  const on = (machineClass: string, machineSetups: number | null, ...ids: string[]) =>
    lineSetups({ members: membersOf(...ids), partSetups: SETUPS, machineClass, machineSetups, turningAxis: [0, 0, 1], toleranceDeg: TOL });

  it('holes on one end are one chucking; on both ends, one chucking for each end', () => {
    expect(on('3_axis_lathe', 2, 'top-holes')).toEqual({ count: 1, basis: 'Reached from one end of the part: one chucking' });
    expect(on('3_axis_lathe', 2, 'top-holes', 'bottom-hole')).toEqual({ count: 2, basis: 'Reached from both ends of the part: one chucking for each end' });
  });

  it('a hole across the axis is cut with the live tool in the chucking the part is already in: it adds none', () => {
    expect(on('3_axis_lathe', 2, 'side-hole')).toEqual({ count: 1, basis: 'Reached across the turning axis with the live tool, in the chucking the part is already in' });
    expect(on('3_axis_lathe', 2, 'top-holes', 'side-hole')).toEqual({
      count: 1, basis: 'Reached from one end of the part: one chucking, and across the turning axis with the live tool, in the chucking the part is already in',
    });
  });

  it('a lathe whose second spindle takes the part over works both ends in its one setup', () => {
    expect(on('3_axis_bar_feed_lathe_with_sub_spindle', 1, 'top-holes', 'bottom-hole')).toEqual({
      count: 1, basis: 'Reached from both ends of the part in the machine\'s one setup: its second spindle takes the part over',
    });
  });

  it('with no turning axis on file nothing is said, and a station that neither mills nor turns has no setups of the part', () => {
    expect(lineSetups({ members: membersOf('top-holes'), partSetups: SETUPS, machineClass: '3_axis_lathe', machineSetups: 2, turningAxis: null, toleranceDeg: TOL })).toBeNull();
    expect(lineSetups({ members: membersOf('top-holes'), partSetups: SETUPS, machineClass: 'manual_deburr', machineSetups: null, turningAxis: [0, 0, 1], toleranceDeg: TOL })).toBeNull();
  });
});

it('a count in words', () => {
  expect([setupsText(1), setupsText(2)]).toEqual(['1 setup', '2 setups']);
});

describe('each line of a route says its own setups (BomItemCostingService.attachLineSetups)', () => {
  interface Line { process: string; machineClass: string; hostMachineClass?: string; featureBreakdown?: { name: string; featureIds: string[] }[]; setups?: { count: number; basis: string } }
  const service = Object.create(BomItemCostingService.prototype) as {
    attachLineSetups(lines: Line[], ctx: unknown, machines: { machineClass: string; label: string; setups: number }[] | undefined, approachesOf?: Map<string, unknown>): void;
  };
  const ctx = { setups: SETUPS, toleranceDeg: TOL, turningAxis: [0, 0, 1], occurrencesOf, deburrSetups: null as number | null };
  const lines = (): Line[] => [
    { process: 'Rough Turning', machineClass: '3_axis_lathe' },
    { process: 'Drilling', machineClass: '3_axis_lathe', featureBreakdown: [{ name: 'Hole', featureIds: ['top-holes', 'bottom-hole'] }] },
    { process: 'Tapping', machineClass: 'tapping', hostMachineClass: '3_axis_lathe', featureBreakdown: [{ name: 'Thread', featureIds: ['top-holes'] }] },
    { process: 'Deburring', machineClass: 'manual_deburr', featureBreakdown: [{ name: 'Edges', featureIds: ['top-holes'] }] },
  ];

  it('a line on a machine of the route whose features say how they are reached; the others say nothing', () => {
    const route = lines();
    service.attachLineSetups(route, ctx, [{ machineClass: '3_axis_lathe', label: '3 Axis Lathe', setups: 2 }]);
    expect(route.map((l) => l.setups?.count ?? null)).toEqual([null, 2, 1, null]);
    expect(route[1]?.setups?.basis).toBe('Reached from both ends of the part: one chucking for each end');
  });

  it('with no setup rule staged, or no machine of the route stated, nothing is said of any line', () => {
    const noRule = lines();
    service.attachLineSetups(noRule, null, [{ machineClass: '3_axis_lathe', label: '3 Axis Lathe', setups: 2 }]);
    const noMachines = lines();
    service.attachLineSetups(noMachines, ctx, undefined);
    expect([...noRule, ...noMachines].every((l) => l.setups === undefined)).toBe(true);
  });

  it('deburring, at its own station, states the reference\'s default number of deburring setups, and says it is not counted from the part', () => {
    const route = lines();
    service.attachLineSetups(route, { ...ctx, deburrSetups: 1 }, [{ machineClass: '3_axis_lathe', label: '3 Axis Lathe', setups: 2 }]);
    expect(route[3]?.setups).toEqual({ count: 1, basis: DEBURR_SETUPS_BASIS });
    expect(DEBURR_SETUPS_BASIS).toContain('defaultNumberDeburrSetups');
    // The lines on the route's own machine are counted from their features, as before.
    expect(route.slice(0, 3).map((l) => l.setups?.count ?? null)).toEqual([null, 2, 1]);
    // With the variable not staged the deburring line says nothing: no figure is made up.
    const unstaged = lines();
    service.attachLineSetups(unstaged, ctx, [{ machineClass: '3_axis_lathe', label: '3 Axis Lathe', setups: 2 }]);
    expect(unstaged[3]?.setups).toBeUndefined();
  });
});

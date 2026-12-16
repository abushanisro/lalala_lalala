/**
 * The minimum milling class comes from the features' tool axes and the
 * reference setup rule, never from a feature-count threshold. The rule rows
 * are the real ones from memory/Machining/variables.csv (migration 639).
 */
import {
  clampingsOnMill,
  planSetups,
  UNSTATED_TILT_DEG,
  featuresBySetups,
  MAX_SETUP_AXES,
  MAX_SETUPS,
  partSetups,
  placeFaces,
  resolveSetupAxisRule,
  requiredMilledClassFromToolAxes,
  setupReachesFace,
  setupsBeyondClass,
} from '../../../../../modules/bom-items/costing/machining/setup-axis-rule';

const REFERENCE_ROWS = [
  { key: 'perpendicularCountFor3AM', value: '4' },
  { key: 'maxOblique4AMSetups', value: '0' },
  { key: 'allowedAngleDeviationSetupAxisToolAxis', value: '0' },
];
const { rule } = resolveSetupAxisRule(REFERENCE_ROWS);

const blind = (...axes: number[][]) => ({ occurrences: axes.map((tool_axis) => ({ tool_axis })) });
const through = (...axes: number[][]) => ({ occurrences: axes.map((tool_axis) => ({ tool_axis, tool_axis_bidirectional: true })) });

describe('resolveSetupAxisRule', () => {
  it('reads the three reference variables', () => {
    expect(rule).toEqual({ perpendicularCountFor3AM: 4, maxOblique4AMSetups: 0, allowedAngleDeviationDeg: 0 });
  });

  it('names what is missing instead of assuming a value', () => {
    const r = resolveSetupAxisRule(REFERENCE_ROWS.slice(1));
    expect(r.rule).toBeNull();
    expect(r.missing).toEqual(['perpendicularCountFor3AM']);
  });
});

describe('requiredMilledClassFromToolAxes', () => {
  it('derives nothing (no class excluded) when no feature carries a tool axis', () => {
    const r = requiredMilledClassFromToolAxes([{ occurrences: [{}] }], rule);
    expect(r.required).toBeNull();
    expect(r.reason).toMatch(/no feature tool axes/);
  });

  it('derives nothing when the rule is not staged', () => {
    expect(requiredMilledClassFromToolAxes([blind([0, 0, 1])], null).required).toBeNull();
  });

  it('top and bottom blind features: 2 perpendicular setups -> 3 axis mill', () => {
    const r = requiredMilledClassFromToolAxes([blind([0, 0, 1], [0, 0, 1]), blind([0, 0, -1])], rule);
    expect(r).toMatchObject({ required: '3_axis_mill', principalSetups: 2, obliqueSetups: 0 });
  });

  it('a through hole shares an existing opposite setup instead of adding one', () => {
    const r = requiredMilledClassFromToolAxes([blind([0, 0, -1]), through([0, 0, 1])], rule);
    expect(r.principalSetups).toBe(1);
  });

  it('five perpendicular faces exceed perpendicularCountFor3AM (4) -> 4 axis mill', () => {
    const r = requiredMilledClassFromToolAxes(
      [blind([0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0])], rule,
    );
    expect(r).toMatchObject({ required: '4_axis_mill', principalSetups: 5 });
  });

  it('any oblique setup exceeds maxOblique4AMSetups (0) -> 5 axis mill', () => {
    const r = requiredMilledClassFromToolAxes([blind([0, 0, 1], [0.7071, 0, 0.7071])], rule);
    expect(r).toMatchObject({ required: '5_axis_mill', obliqueSetups: 1 });
  });

  it('equal directions after the engine 1e-4 rounding collapse to one setup', () => {
    const r = requiredMilledClassFromToolAxes([blind([0.5774, 0.5774, 0.5773], [0.5773, 0.5774, 0.5774])], rule);
    expect(r.principalSetups + r.obliqueSetups).toBe(1);
  });

  it('a part modelled tilted in its CAD file needs no oblique setup: setups are perpendicular to each other, not to the model axes', () => {
    // Every feature along one tilted line (both ways) and one line square to it.
    const along: [number, number, number] = [0, 0.6428, 0.766];
    const square: [number, number, number] = [0, 0.766, -0.6428];
    const r = requiredMilledClassFromToolAxes([blind(along, along, [0, -0.6428, -0.766], square)], rule);
    expect(r).toMatchObject({ required: '3_axis_mill', principalSetups: 3, obliqueSetups: 0 });
  });

  it('a hole at an angle to the part\'s own main direction is an oblique setup', () => {
    const along: [number, number, number] = [0, 0.6428, 0.766];
    const r = requiredMilledClassFromToolAxes([blind(along, along, along, [0, 0, 1])], rule);
    expect(r).toMatchObject({ required: '5_axis_mill', principalSetups: 1, obliqueSetups: 1 });
  });
});

describe('the setups a mill cannot take, and the features reached in them', () => {
  const Z = [0, 0, 1], X = [1, 0, 0], Y = [0, 1, 0], TILTED = [0.6, 0, 0.8];
  // A block: pockets from the top (3), a hole from each side face (2), and one pocket set at an angle.
  const part = [
    { id: 'pockets', occurrences: [{ tool_axis: Z }, { tool_axis: Z }, { tool_axis: TILTED }, { tool_axis: Z }] },
    { id: 'holes', occurrences: [{ tool_axis: X }, { tool_axis: Y }] },
    { id: 'edges', occurrences: [{}, {}] },
    { id: 'region' },
  ];
  const setups = partSetups(part, rule!);

  it('are every oblique setup on a 3 or 4 axis mill, and none on a 5 axis mill or a machine the rule does not rank', () => {
    expect(setups).toHaveLength(4);
    for (const mill of ['3_axis_mill', '4_axis_mill']) {
      expect(setupsBeyondClass(setups, mill, rule!).map((s) => s.members)).toEqual([[{ featureId: 'pockets', occurrenceIndex: 2 }]]);
    }
    expect(setupsBeyondClass(setups, '5_axis_mill', rule!)).toEqual([]);
    expect(setupsBeyondClass(setups, '2_axis_lathe', rule!)).toEqual([]);
  });

  it('are, on a 3 axis mill, the perpendicular setups beyond the count it takes: the ones with the least work', () => {
    // Six perpendicular setups, where a 3 axis mill takes four: the two with one feature each leave it, the 4 axis mill takes them all.
    const six = partSetups([
      { id: 'a', occurrences: [{ tool_axis: Z }, { tool_axis: Z }, { tool_axis: [0, 0, -1] }, { tool_axis: [0, 0, -1] }, { tool_axis: X }, { tool_axis: X }, { tool_axis: Y }, { tool_axis: Y }] },
      { id: 'b', occurrences: [{ tool_axis: [-1, 0, 0] }, { tool_axis: [0, -1, 0] }] },
    ], rule!);
    expect(six.every((s) => s.principal)).toBe(true);
    expect(setupsBeyondClass(six, '3_axis_mill', rule!).map((s) => s.members)).toEqual([[{ featureId: 'b', occurrenceIndex: 0 }], [{ featureId: 'b', occurrenceIndex: 1 }]]);
    expect(setupsBeyondClass(six, '4_axis_mill', rule!)).toEqual([]);
  });

  it('split a feature by its occurrences: only those reached in the setups, or every other one', () => {
    const beyond = setupsBeyondClass(setups, '3_axis_mill', rule!);
    expect(featuresBySetups(part, beyond, 'only')).toEqual([{ id: 'pockets', occurrences: [{ tool_axis: TILTED }] }]);
    // A feature reached in no setup (edges), and one that lists no occurrences, stay with the rest.
    expect(featuresBySetups(part, beyond, 'rest')).toEqual([
      { id: 'pockets', occurrences: [{ tool_axis: Z }, { tool_axis: Z }, { tool_axis: Z }] }, part[1], part[2], part[3],
    ]);
    // Nothing beyond: the rest is the part, and nothing is split off.
    expect(featuresBySetups(part, [], 'rest')).toEqual(part);
    expect(featuresBySetups(part, [], 'only')).toEqual([]);
  });
});

describe('the faces a setup reaches, by direction', () => {
  const Z = [0, 0, 1], X = [1, 0, 0], TILTED = [0.6, 0, 0.8];
  const plane = (normal: number[]) => ({ surface_type: 'plane', normal });
  const cylinder = (axis: number[]) => ({ surface_type: 'cylinder', axis });

  it('a flat face that looks at the spindle is face milled; one that stands along the approach is milled with the side of the cutter', () => {
    expect(setupReachesFace(Z, plane([0, 0, 1]), rule!)).toBe(true);
    expect(setupReachesFace(Z, plane([1, 0, 0]), rule!)).toBe(true);
    expect(setupReachesFace(Z, plane([0, -1, 0]), rule!)).toBe(true);
    // A face that looks away from the spindle, and one set at an angle, are not reached from here.
    expect(setupReachesFace(Z, plane([0, 0, -1]), rule!)).toBe(false);
    expect(setupReachesFace(Z, plane(TILTED), rule!)).toBe(false);
    expect(setupReachesFace(TILTED, plane(TILTED), rule!)).toBe(true);
  });

  it('a wall round a line is milled round when that line is the approach, from either end', () => {
    expect(setupReachesFace(Z, cylinder([0, 0, 1]), rule!)).toBe(true);
    expect(setupReachesFace(Z, cylinder([0, 0, -1]), rule!)).toBe(true);
    expect(setupReachesFace(Z, { surface_type: 'cone', axis: [0, 0, 1] }, rule!)).toBe(true);
    expect(setupReachesFace(Z, cylinder(X), rule!)).toBe(false);
  });

  it('a face with no direction on file, or of a kind with none, is not said to be reached', () => {
    for (const face of [undefined, null, {}, { surface_type: 'plane' }, { surface_type: 'bspline' }, { surface_type: 'cylinder', axis: [0, 0, 0] }]) {
      expect(setupReachesFace(Z, face, rule!)).toBe(false);
    }
  });

  it('allows for the rounding of a face\'s direction as the engine writes it, and no more', () => {
    expect(setupReachesFace(Z, plane([0.001, 0, 1]), rule!)).toBe(true);     // rounded to three places
    expect(setupReachesFace(Z, plane([0.02, 0, 1]), rule!)).toBe(false);     // over a degree off
  });

  // A block: pockets from the top and one set at an angle; the faces 0 to 4 are its top, a side, the tilted land, a bore wall, an edge blend.
  const FACES = [plane([0, 0, 1]), plane([1, 0, 0]), plane(TILTED), cylinder([0, 0, 1]), cylinder([0, 1, 0]), { surface_type: 'bspline' }];
  type Feature = { id: string; feature_type: string; occurrences: Array<{ tool_axis?: number[]; face_ids: number[] }> };
  const part: Feature[] = [
    { id: 'pockets', feature_type: 'PocketV2', occurrences: [{ tool_axis: Z, face_ids: [9] }, { tool_axis: TILTED, face_ids: [9] }] },
    { id: 'flats', feature_type: 'PlanarFace', occurrences: [{ face_ids: [0] }, { face_ids: [1] }, { face_ids: [2] }] },
    { id: 'walls', feature_type: 'CurvedWall', occurrences: [{ face_ids: [3] }, { face_ids: [5] }] },
    { id: 'edges', feature_type: 'Edge', occurrences: [{ face_ids: [4] }] },
  ];
  const setups = partSetups(part, rule!);

  it('places a flat face or a wall in the first setup that reaches it, and leaves edges and features with their own approach as they are', () => {
    const placed = placeFaces(setups, part, FACES, rule!);
    const top = placed.setups.find((s) => s.axis[2] === 1)!, tilted = placed.setups.find((s) => s.axis[0] === 0.6)!;
    expect(top.members).toEqual([
      { featureId: 'pockets', occurrenceIndex: 0 }, { featureId: 'flats', occurrenceIndex: 0 }, { featureId: 'flats', occurrenceIndex: 1 }, { featureId: 'walls', occurrenceIndex: 0 },
    ]);
    // The tilted land is reached only in the tilted setup: it goes where that setup goes.
    expect(tilted.members).toEqual([{ featureId: 'pockets', occurrenceIndex: 1 }, { featureId: 'flats', occurrenceIndex: 2 }]);
    // A wall of a kind with no direction is reached by no setup, and is said.
    expect(placed.unreached).toEqual([{ featureId: 'walls', occurrenceIndex: 1 }]);
    // The setups given are not changed.
    expect(setups.map((s) => s.members.length)).toEqual([1, 1]);
  });

  it('prefers the setups it is told to: a face two setups reach goes to the preferred one', () => {
    // The side face stands along both approaches' plane only for the top setup; a face square to both is reached by either.
    const both: Feature[] = [{ id: 'flats', feature_type: 'PlanarFace', occurrences: [{ face_ids: [0] }] }];
    const faces = [plane([0, 1, 0])];                                    // stands along the top approach and along the tilted one
    const preferTilted = placeFaces(setups, both, faces, rule!, (s) => s.axis[0] === 0.6);
    expect(preferTilted.setups.find((s) => s.axis[0] === 0.6)!.members).toContainEqual({ featureId: 'flats', occurrenceIndex: 0 });
    const preferTop = placeFaces(setups, both, faces, rule!, (s) => s.axis[2] === 1);
    expect(preferTop.setups.find((s) => s.axis[2] === 1)!.members).toContainEqual({ featureId: 'flats', occurrenceIndex: 0 });
  });

  it('moves a face with its setup when the setups are split between two machines', () => {
    const placed = placeFaces(setups, part, FACES, rule!);
    const beyond = setupsBeyondClass(placed.setups, '3_axis_mill', rule!);
    expect(featuresBySetups(part, beyond, 'only')).toEqual([
      { id: 'pockets', feature_type: 'PocketV2', occurrences: [{ tool_axis: TILTED, face_ids: [9] }] },
      { id: 'flats', feature_type: 'PlanarFace', occurrences: [{ face_ids: [2] }] },
    ]);
  });
});

// How many times a part is clamped on a mill, read from the machine's axes (clampingsOnMill) instead of a figure per class.
describe('the clampings a mill needs for a part\'s sides', () => {
  const side = (x: number, y: number, z: number, principal = true) => ({ axis: [x, y, z] as [number, number, number], principal });
  const TOP = side(0, 0, 1), BOTTOM = side(0, 0, -1), FRONT = side(0, -1, 0), BACK = side(0, 1, 0), LEFT = side(-1, 0, 0), RIGHT = side(1, 0, 0);
  const ALL_SIX = [TOP, BOTTOM, FRONT, BACK, LEFT, RIGHT];
  const count = (sides: ReturnType<typeof side>[], cls: string) => clampingsOnMill(sides, cls, 0)?.clampings ?? null;

  it('a 3 axis mill clamps the part once for every side', () => {
    expect([[TOP], [TOP, BOTTOM], [TOP, FRONT, RIGHT], [TOP, BOTTOM, FRONT, BACK]].map((s) => count(s, '3_axis_mill'))).toEqual([1, 2, 3, 4]);
  });

  it('a 4 axis mill reaches the sides square to its rotary axis in one clamping', () => {
    expect(count([FRONT, BACK, TOP, BOTTOM], '4_axis_mill')).toBe(1);
    expect(count([TOP, BOTTOM], '4_axis_mill')).toBe(1);
    expect(count([TOP], '4_axis_mill')).toBe(1);
  });

  it('a 4 axis mill clamps again for each side along its rotary axis', () => {
    // Four sides round one line and the top: the top is square to the rotary axis only if a side is given up; either way two clampings.
    expect(count([FRONT, BACK, LEFT, RIGHT, TOP], '4_axis_mill')).toBe(2);
    expect(count(ALL_SIX, '4_axis_mill')).toBe(3);
  });

  it('the rotary axis is laid along the line that leaves the fewest clampings', () => {
    // Top, bottom and one end: with the rotary axis through the end, top and bottom index and the end is one more clamping.
    // Laid square to all three (through front and back), the three index together.
    expect(clampingsOnMill([TOP, BOTTOM, RIGHT], '4_axis_mill', 0)).toEqual({
      clampings: 1, basis: '3 sides to cut, all square to the rotary axis of a 4 axis mill: reached in one clamping by indexing',
    });
  });

  it('a 5 axis mill reaches every side but the one it is held on', () => {
    expect(count([TOP, FRONT, BACK, LEFT, RIGHT], '5_axis_mill')).toBe(1);
    expect(count([TOP, BOTTOM, LEFT, RIGHT], '5_axis_mill')).toBe(1); // held on the front or the back
    expect(count([TOP], '5_axis_mill')).toBe(1);
  });

  it('a 5 axis mill turns the part over once when every side carries work', () => {
    expect(clampingsOnMill(ALL_SIX, '5_axis_mill', 0)).toEqual({
      clampings: 2, basis: '6 sides to cut on a 5 axis mill that tilts its tool 90 degrees from the table: 5 are reached in one clamping and 1 after the part is turned over',
    });
  });

  it('an oblique side is one more clamping on a 3 axis mill and none on a 5 axis mill', () => {
    const TILTED = side(0.7071, 0, 0.7071, false);
    expect(count([TOP, FRONT, TILTED], '3_axis_mill')).toBe(3);
    expect(count([TOP, FRONT, TILTED], '5_axis_mill')).toBe(1);
    // Square to the rotary axis through front and back: indexed with the top. The front is then along that axis: a clamping of its own.
    expect(count([TOP, FRONT, TILTED], '4_axis_mill')).toBe(2);
  });

  it('directions a little off square are square within the rule\'s tolerance, and not beyond it', () => {
    const NEARLY_RIGHT = side(Math.cos((1 * Math.PI) / 180), 0, Math.sin((1 * Math.PI) / 180));
    expect(clampingsOnMill([TOP, BOTTOM, FRONT, BACK, NEARLY_RIGHT], '4_axis_mill', 2)?.clampings).toBe(2);
    expect(clampingsOnMill([FRONT, BACK, TOP, side(0, Math.sin((1 * Math.PI) / 180), Math.cos((1 * Math.PI) / 180))], '4_axis_mill', 2)?.clampings).toBe(1);
  });

  it('says why, in words a machinist reads', () => {
    expect(clampingsOnMill([TOP, BOTTOM, FRONT], '3_axis_mill', 0)?.basis).toBe('3 sides to cut, each a clamping of its own on a 3 axis mill');
    expect(clampingsOnMill(ALL_SIX, '4_axis_mill', 0)?.basis).toBe('6 sides to cut: 4 square to the rotary axis of a 4 axis mill share one clamping, the other 2 are a clamping each');
    expect(clampingsOnMill([FRONT, BACK, LEFT, RIGHT, TOP], '4_axis_mill', 0)?.basis).toBe('5 sides to cut: 4 square to the rotary axis of a 4 axis mill share one clamping, the other one is a clamping of its own');
  });

  it('is not read for a lathe, nor with no side to read', () => {
    expect(clampingsOnMill([TOP, BOTTOM], '2_axis_lathe', 0)).toBeNull();
    expect(clampingsOnMill([], '3_axis_mill', 0)).toBeNull();
    expect(clampingsOnMill([side(0, 0, 0)], '5_axis_mill', 0)).toBeNull();
  });
});

// A mill's setups read from its own axes (planSetups): which sides each clamping cuts, so their operations are one setup's.
describe('a mill\'s setups, each with the sides cut in it', () => {
  const side = (x: number, y: number, z: number, principal = false) => ({ axis: [x, y, z] as [number, number, number], principal });
  // A part as its CAM plans it, 26 directions in program order: top, bottom, four sides, two more turned between the sides, and tilts of
  // 30, 45 and 60 degrees from the top and of 150 degrees (30 from the bottom).
  const TOP = side(0, 0, 1, true), BOTTOM = side(0, 0, -1, true);
  const PLANNED = [
    TOP, BOTTOM, side(0, 1, 0, true), side(-1, 0, 0, true), side(0, -1, 0, true), side(1, 0, 0, true),
    side(-0.906106, -0.42305, 0), side(0.707107, -0.707107, 0),
    side(0, 0.5, 0.866025), side(0, 0.707107, 0.707107), side(0, 0.5, -0.866025), side(-0.866025, 0, 0.5),
    side(-0.25, 0.433013, 0.866025), side(-0.433013, 0.25, 0.866025), side(-0.433013, -0.25, 0.866025), side(-0.25, -0.433013, 0.866025),
    side(0.25, -0.433013, 0.866025), side(0.433013, -0.25, 0.866025), side(0.433013, 0.25, 0.866025), side(0.25, 0.433013, 0.866025),
    side(-0.5, 0, 0.866025), side(0.5, 0, 0.866025), side(0.866025, 0, 0.5), side(0, -0.5, 0.866025),
    side(-0.433013, -0.25, -0.866025), side(0, -0.5, -0.866025),
  ];
  const sizes = (cls: string, maxTiltDeg?: number | null) => planSetups(PLANNED, cls, 0.01, { maxTiltDeg })?.setups.map((s) => s.planes.length);

  it('a 5 axis mill that tilts 120 degrees cuts 22 of the 26 in one clamping and the other 4 after turning the part over', () => {
    const plan = planSetups(PLANNED, '5_axis_mill', 0.01, { maxTiltDeg: 120 })!;
    expect(plan.setups.map((s) => s.planes.length)).toEqual([22, 4]);
    // Turned over: the bottom and the three sides that lean 150 degrees from the top.
    expect(plan.setups[1]!.planes).toEqual([1, 10, 24, 25]);
    expect(plan.setups.map((s) => s.hold)).toEqual([[0, 0, 1], [0, 0, -1]]);
    expect(plan.basis).toBe('26 sides to cut on a 5 axis mill that tilts its tool 120 degrees from the table: 22 are reached in one clamping and 4 after the part is turned over');
    expect(plan.assumed).toBeNull();
  });

  it('the setups are counted from the tilt, not from the number of directions', () => {
    expect(sizes('5_axis_mill', 110)).toEqual([22, 4]);
    // Sides square to the table are within a tilt of 90 degrees and no more: the same two clampings.
    expect(sizes('5_axis_mill', 90)).toEqual([22, 4]);
  });

  it('a 5 axis mill that tilts only 40 degrees is clamped on each side it must face, and once more for a side none of them reaches', () => {
    const plan = planSetups(PLANNED, '5_axis_mill', 0.01, { maxTiltDeg: 40 })!;
    // From the top: itself and the twelve that lean 30 degrees. The sides lean 45 degrees from every side of the part: a clamping each.
    expect(plan.setups.map((s) => s.planes.length)).toEqual([13, 4, 1, 3, 1, 2, 1, 1]);
    expect(plan.setups.filter((s) => s.oblique).map((s) => s.planes)).toEqual([[7], [9]]);
    expect(plan.basis).toBe('26 sides to cut on a 5 axis mill that tilts its tool 40 degrees from the table: 13, 4, 1, 3, 1 and 2 are reached in 6 clampings; 2 more are held square to the spindle, a clamping each');
  });

  it('a record that states no tilt is given 90 degrees, and the plan says so', () => {
    const plan = planSetups(PLANNED, '5_axis_mill', 0.01)!;
    expect(plan.setups.map((s) => s.planes.length)).toEqual([22, 4]);
    expect(plan.assumed).toBe(`the machine record states no tilt limit: ${String(UNSTATED_TILT_DEG)} degrees is taken, a side being reached unless it looks into the fixture`);
    expect(planSetups(PLANNED, '5_axis_mill', 0.01, { maxTiltDeg: 0 })?.assumed).not.toBeNull();
  });

  it('every side is in one setup and one only, and the setups are in the order of the first side each cuts', () => {
    for (const [cls, tilt] of [['3_axis_mill', null], ['4_axis_mill', null], ['5_axis_mill', 120], ['5_axis_mill', 40]] as const) {
      const plan = planSetups(PLANNED, cls, 0.01, { maxTiltDeg: tilt })!;
      expect(plan.setups.flatMap((s) => s.planes).sort((a, b) => a - b)).toEqual(PLANNED.map((_, at) => at));
      const firsts = plan.setups.map((s) => s.planes[0]!);
      expect(firsts).toEqual([...firsts].sort((a, b) => a - b));
    }
  });

  it('a 3 axis mill takes each side alone, a 4 axis mill the sides square to its rotary axis together', () => {
    expect(sizes('3_axis_mill')).toEqual(PLANNED.map(() => 1));
    // Laid along the line through two of its sides: top, bottom, the other two sides and the six that tilt about that line index together.
    const four = planSetups(PLANNED, '4_axis_mill', 0.01)!;
    expect(four.setups[0]!.planes).toEqual([0, 1, 2, 4, 8, 9, 10, 23, 25]);
    expect(four.setups.length).toBe(1 + 26 - 9);
    expect(clampingsOnMill(PLANNED, '4_axis_mill', 0.01)).toEqual({ clampings: 18, basis: four.basis });
  });

  it('one clamping when every side is within the tilt of one hold, whatever the tilt', () => {
    expect(sizes('5_axis_mill', 40)?.length).toBe(8);
    const gentle = [TOP, side(0, 0.5, 0.866025), side(0.5, 0, 0.866025)];
    expect(planSetups(gentle, '5_axis_mill', 0.01, { maxTiltDeg: 40 })?.setups).toEqual([{ planes: [0, 1, 2], hold: [0, 0, 1], oblique: false }]);
  });
});

describe('bounded work on a crafted feature graph', () => {
  it('keeps at most MAX_SETUPS setups however many different directions are listed', () => {
    const axes = Array.from({ length: MAX_SETUP_AXES + 500 }, (_, i) => { const t = i * 0.01; return [Math.cos(t), Math.sin(t), 0.5]; });
    expect(partSetups([blind(...axes)], rule!).length).toBeLessThanOrEqual(MAX_SETUPS);
  });

  it('places every instance when thousands of them share a few directions', () => {
    const many = (axis: number[]) => Array.from({ length: 4000 }, () => axis);
    const setups = partSetups([blind(...many([0, 0, 1]), ...many([1, 0, 0]), ...many([0, 1, 0]))], rule!);
    expect(setups).toHaveLength(3);
    expect(setups.map((s) => s.members.length)).toEqual([4000, 4000, 4000]);
  });
});

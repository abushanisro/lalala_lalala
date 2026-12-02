/**
 * The minimum milling class comes from the features' tool axes and the
 * reference setup rule, never from a feature-count threshold. The rule rows
 * are the real ones from memory/Machining/variables.csv (migration 639).
 */
import {
  featuresBySetups,
  partSetups,
  resolveSetupAxisRule,
  requiredMilledClassFromToolAxes,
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

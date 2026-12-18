import {
  afterOwnMachine,
  composedRouteReview,
  ownMachineLines,
  reviewSentence,
  type ComposedRouteFacts,
} from '../../../../../../modules/bom-items/costing/machining/process/route-transfer';

const line = (process: string, machineClass: string, hostMachineClass?: string) => ({
  process,
  machineClass,
  ...(hostMachineClass ? { hostMachineClass } : {}),
});

describe('the lines of a quote that its own machine runs', () => {
  const quote = [
    line('5 Axis Mill', '5_axis_mill'),
    line('Drilling', '5_axis_mill'),
    line('Part Setup', '5_axis_mill', '5_axis_mill'),
    line('Tapping', 'tapping', '5_axis_mill'),
    line('Deburring', 'manual_deburr'),
    line('Reaming', '5_axis_mill'),
    line('Inspection', 'cmm'),
  ];

  it('are the ones at its head: its cutting, drilling, part setup and the tapping it hosts', () => {
    expect(ownMachineLines(quote, '5_axis_mill').map((l) => l.process)).toEqual([
      '5 Axis Mill',
      'Drilling',
      'Part Setup',
      'Tapping',
    ]);
  });

  it("stop at the first line of another machine: a line the mill runs after it is the route's own to state, not this work's", () => {
    expect(
      ownMachineLines(quote, '5_axis_mill').some((l) => l.process === 'Reaming'),
    ).toBe(false);
    expect(ownMachineLines(quote, '3_axis_mill')).toEqual([]);
    expect(ownMachineLines(quote.slice(0, 2), '5_axis_mill')).toHaveLength(2);
  });
});

describe("where another machine's lines go in a route", () => {
  it("is after the last line the route's own machine runs, before the lines that follow the machining", () => {
    const route = [
      line('Band Saw', 'band_saw'),
      line('3 Axis Mill', '3_axis_mill'),
      line('Part Setup', '3_axis_mill', '3_axis_mill'),
      line('Deburring', 'manual_deburr'),
      line('Anodize', 'anodize'),
    ];
    expect(afterOwnMachine(route, '3_axis_mill')).toBe(3);
    expect(afterOwnMachine(route, '2_axis_lathe')).toBe(0);
    expect(afterOwnMachine([], '3_axis_mill')).toBe(0);
  });
});

describe('a route that leaves work to another machine is recommended only when every check passes', () => {
  const verified: ComposedRouteFacts = {
    own: '3 Axis Mill',
    away: '5 Axis Mill',
    facesUnreached: 0,
    ownHoldsThePart: true,
    awayHoldsThePart: true,
    unpricedLines: [],
    setups: { all: 3, own: 2, away: 1 },
    awaySetupCosted: true,
    tolerancesUnsettled: [],
    toolingUnsettled: [],
    inspectionCosted: true,
  };
  const checksOf = (over: Partial<ComposedRouteFacts>) =>
    composedRouteReview({ ...verified, ...over }).map((f) => f.check);

  it('passes with nothing left open', () => {
    expect(composedRouteReview(verified)).toEqual([]);
  });

  it('names each check that is not passed, with why', () => {
    expect(composedRouteReview({ ...verified, facesUnreached: 2 })).toEqual([
      {
        check: 'accessibility',
        reason:
          "2 faces are reached by none of the part's setups, so which of the two machines makes them was not read",
      },
    ]);
    expect(composedRouteReview({ ...verified, facesUnreached: 1 })[0]!.reason).toBe(
      "1 face is reached by none of the part's setups, so which of the two machines makes it was not read",
    );
    expect(composedRouteReview({ ...verified, awayHoldsThePart: false })).toEqual([
      {
        check: 'feasibility',
        reason: 'the 5 Axis Mill does not hold the part, or has no rate on file',
      },
    ]);
    expect(
      composedRouteReview({ ...verified, unpricedLines: ['Tapping', 'Tapping'] }),
    ).toEqual([{ check: 'feasibility', reason: 'not costed: Tapping' }]);
    expect(
      composedRouteReview({ ...verified, setups: { all: 3, own: 2, away: 2 } }),
    ).toEqual([
      {
        check: 'setups',
        reason: 'the part is cut from 3 sides, and the two machines are given 2 and 2',
      },
    ]);
    expect(
      composedRouteReview({ ...verified, setups: { all: null, own: 1, away: 1 } }),
    ).toEqual([
      { check: 'setups', reason: 'the sides the part is cut from were not read' },
    ]);
    expect(composedRouteReview({ ...verified, awaySetupCosted: false })).toEqual([
      {
        check: 'setups',
        reason: 'the work on the 5 Axis Mill is not costed with a part setup of its own',
      },
    ]);
    expect(composedRouteReview({ ...verified, inspectionCosted: false })).toEqual([
      { check: 'inspection', reason: 'the route has no costed inspection' },
    ]);
  });

  it('takes a tolerance or a workholder that is not settled as it is told, one finding each', () => {
    expect(
      composedRouteReview({
        ...verified,
        tolerancesUnsettled: ['2 toleranced features could not be judged'],
        toolingUnsettled: ['setup 3 on the 5 Axis Mill has no workholder chosen'],
      }),
    ).toEqual([
      { check: 'tolerances', reason: '2 toleranced features could not be judged' },
      { check: 'tooling', reason: 'setup 3 on the 5 Axis Mill has no workholder chosen' },
    ]);
  });

  it('reports every check that fails, in the order they are named', () => {
    expect(
      checksOf({
        facesUnreached: 1,
        ownHoldsThePart: false,
        awaySetupCosted: false,
        tolerancesUnsettled: ['x'],
        toolingUnsettled: ['y'],
        inspectionCosted: false,
      }),
    ).toEqual([
      'accessibility',
      'feasibility',
      'setups',
      'tolerances',
      'tooling',
      'inspection',
    ]);
  });

  it("is said in one sentence on the route's row", () => {
    expect(
      reviewSentence(
        composedRouteReview({
          ...verified,
          toolingUnsettled: ['setup 3 on the 5 Axis Mill has no workholder chosen'],
          inspectionCosted: false,
        }),
      ),
    ).toBe(
      'Requires review before it is recommended: tooling (setup 3 on the 5 Axis Mill has no workholder chosen); inspection (the route has no costed inspection).',
    );
  });
});

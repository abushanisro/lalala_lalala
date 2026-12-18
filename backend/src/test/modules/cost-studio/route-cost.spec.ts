import {
  canMake,
  findRoute,
  pricedRoutes,
} from '../../../modules/cost-studio/route-cost';

import type {
  RouteComparisonDto,
  RouteResultDto,
} from '../../../modules/bom-items/dto/route-comparison.dto';

const route = (
  routeId: string,
  routeLabel: string,
  over: Partial<RouteResultDto> = {},
): RouteResultDto =>
  ({
    routeId,
    routeLabel,
    isFeasible: true,
    dataComplete: true,
    totalCost: 4,
    costPerPartWithTooling: 4.5,
    materialCost: 1,
    totalProcessCost: 3,
    cycleTimes: {
      cuttingMin: 0,
      pressBrakeMin: 0,
      tappingMin: 0,
      deburrMin: 0,
      totalMin: 12.3456,
    },
    setupCount: 2,
    capability: {
      cuttingCapable: true,
      pressBrakeCapable: true,
      overallCapable: true,
      confidence: 'high',
      estimatedTonnage: null,
      reasonCodes: [],
      warnings: [],
    },
    warnings: [],
    dataGaps: [],
    processLines: [
      {
        process: 'Milling',
        operation: 'Face Mill',
        processGroup: 'Machining',
        setupCost: 0.25,
        runCost: 2,
        totalCost: 2.25,
        cycleTimeMin: 9.5,
      },
      {
        process: 'Deburring',
        setupCost: 0,
        runCost: 0.75,
        totalCost: 0.75,
        cycleTimeMin: 2.8456,
      },
    ],
    ...over,
  }) as unknown as RouteResultDto;

const comparison = (
  routes: RouteResultDto[],
  over: Partial<RouteComparisonDto> = {},
): RouteComparisonDto =>
  ({
    bomItemId: 'I1',
    currency: 'USD',
    currencySymbol: '$',
    recommendedRouteId: 'five-axis',
    routes,
    comparisonWarnings: [],
    ...over,
  }) as unknown as RouteComparisonDto;

const three = route('three-axis', '3 Axis Mill', {
  isFeasible: false,
  totalCost: 3.5,
  costPerPartWithTooling: null,
  capability: {
    cuttingCapable: false,
    pressBrakeCapable: true,
    overallCapable: false,
    confidence: 'high',
    estimatedTonnage: null,
    reasonCodes: [],
    warnings: ['A feature is set at an oblique angle: it needs five axes.'],
  },
  machineCapabilityWarnings: [
    'A feature is set at an oblique angle: it needs five axes.',
    'The table is too small.',
  ],
  dataGaps: [
    {
      process: 'Tapping',
      machineClass: 'mill',
      reason: 'No tapping rate is on file for this machine.',
    },
  ] as never,
  dataComplete: false,
});
const five = route('five-axis', '5 Axis Mill');
const press = route('press', 'Press 350 t', {
  tooling: { moldCostUsd: 20_000, moldCostPerPartUsd: 0.4 } as never,
});

describe('the routes of a part as the engines price them', () => {
  it('gives each route in full: its cost, its cycle, its operations, and which is applied and which recommended', () => {
    const priced = pricedRoutes(comparison([three, five]), 'five-axis');
    expect(priced).toMatchObject({ currency: 'USD', symbol: '$', note: null });
    expect(priced.routes[1]).toEqual({
      id: 'five-axis',
      name: '5 Axis Mill',
      applied: true,
      recommended: true,
      canMake: true,
      notes: [],
      fullyCosted: true,
      costPerPart: 4,
      costPerPartWithTooling: 4.5,
      material: 1,
      process: 3,
      cycleMinutes: 12.3456,
      setups: 2,
      machines: [],
      operations: [
        {
          name: 'Face Mill',
          group: 'Machining',
          cycleMinutes: 9.5,
          setup: 0.25,
          run: 2,
          cost: 2.25,
        },
        {
          name: 'Deburring',
          group: '',
          cycleMinutes: 2.8456,
          setup: 0,
          run: 0.75,
          cost: 0.75,
        },
      ],
      toolingInvestment: null,
      toolingPerPart: null,
    });
  });

  it('gives a route over two machines each machine with the setups it takes, in the order they work', () => {
    const pair = route('three-and-four', '3 Axis Mill + 4 Axis Mill', {
      setupCount: 5,
      setupsByMachine: [
        { machineClass: '3_axis_mill', label: '3 Axis Mill', setups: 4 },
        { machineClass: '4_axis_mill', label: '4 Axis Mill', setups: 1 },
      ],
    });
    const [both, alone] = pricedRoutes(comparison([pair, five]), null).routes;
    expect(both).toMatchObject({
      setups: 5,
      machines: [
        { machine: '3 Axis Mill', setups: 4 },
        { machine: '4 Axis Mill', setups: 1 },
      ],
    });
    expect(alone).toMatchObject({ setups: 2, machines: [] });
  });

  it("says a route cannot make the part in the engines' own words, each said once, and that its cost is not whole", () => {
    const [ruledOut] = pricedRoutes(comparison([three, five]), 'five-axis').routes;
    expect(ruledOut).toMatchObject({
      id: 'three-axis',
      applied: false,
      recommended: false,
      canMake: false,
      fullyCosted: false,
      costPerPart: 3.5,
      costPerPartWithTooling: null,
    });
    expect(ruledOut?.notes).toEqual([
      'A feature is set at an oblique angle: it needs five axes.',
      'The table is too small.',
      'No tapping rate is on file for this machine.',
    ]);
    expect(canMake({ ...five, compatibility: { status: 'incompatible' } as never })).toBe(
      false,
    );
    expect(canMake(five)).toBe(true);
  });

  it("brings the tooling, which the engines keep in USD, to the comparison's currency with the comparison's own rate", () => {
    const rupees = pricedRoutes(
      comparison([press], { currency: 'INR', currencySymbol: '₹', usdToDisplayRate: 90 }),
      null,
    );
    expect(rupees).toMatchObject({ currency: 'INR', symbol: '₹' });
    expect(rupees.routes[0]).toMatchObject({
      toolingInvestment: 1_800_000,
      toolingPerPart: 36,
    });
    expect(pricedRoutes(comparison([press]), null).routes[0]).toMatchObject({
      toolingInvestment: 20_000,
      toolingPerPart: 0.4,
    });
  });

  it('carries what the engines say of the whole comparison', () => {
    expect(
      pricedRoutes(
        comparison([], {
          noCompatibleProcessMessage: 'No compatible manufacturing process found.',
        }),
        null,
      ).note,
    ).toBe('No compatible manufacturing process found.');
  });
});

describe('the route a person named', () => {
  const { routes } = pricedRoutes(comparison([three, five, press]), 'five-axis');

  it("is found by its id, by its whole name, or by words only one route's name holds, whatever the case", () => {
    expect(findRoute(routes, 'three-axis')).toMatchObject({
      route: { id: 'three-axis' },
    });
    expect(findRoute(routes, '5 axis mill')).toMatchObject({
      route: { id: 'five-axis' },
    });
    expect(findRoute(routes, ' PRESS ')).toMatchObject({ route: { id: 'press' } });
  });

  it('is not guessed: several matches, none, or no name at all give the routes to choose from', () => {
    expect(findRoute(routes, 'axis mill')).toEqual({
      error:
        'Several routes match "axis mill": 3 Axis Mill (three-axis); 5 Axis Mill (five-axis). Name one by its id.',
    });
    expect(findRoute(routes, 'lathe')).toEqual({
      error:
        'The part has no route called "lathe". Its routes are: 3 Axis Mill (three-axis); 5 Axis Mill (five-axis); Press 350 t (press).',
    });
    expect(findRoute(routes, '  ')).toMatchObject({
      error: expect.stringContaining('Name a route.'),
    });
  });
});

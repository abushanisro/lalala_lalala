import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  ApplyRouteDto,
  VALID_ROUTE_IDS,
} from '../../../../../modules/bom-items/dto/apply-route.dto';
import { routeToolingItems } from '../../../../../modules/bom-items/costing/shared/route-tooling';
import type {
  CostSummaryDto,
  VacuumCastingBreakdown,
} from '../../../../../modules/bom-items/dto/cost-breakdown.dto';
import type { RouteResultDto } from '../../../../../modules/bom-items/dto/route-comparison.dto';
import {
  appliedOtherMoldingRouteId,
  isOtherMoldingRouteId,
  projectMoldingRoute,
} from '../../../../../modules/bom-items/costing/plastic-molding/molding-route-projection';

const line = (process: string, total: number) =>
  ({
    process,
    setupCost: 0,
    runCost: total,
    totalCost: total,
    cycleTimeMin: 0.2,
  }) as unknown as CostSummaryDto['processLines'][number];
const injectionSummary = () =>
  ({
    processLines: [line('Injection Molding', 0.37)],
    materialCost: 0.33,
    totalProcessCost: 0.37,
    totalCost: 0.7,
    cycleTimes: {
      laserMin: 0.12,
      pressBrakeMin: 0,
      tappingMin: 0,
      deburrMin: 0,
      totalMin: 0.12,
    },
    injectionMolding: { cavityCount: 1, clampRequiredT: 10 },
    driverImpacts: [{ driver: 'Part volume' }],
    tooling: { moldCostUsd: 9808.59 },
    warnings: ['a warning of the injection price'],
  }) as unknown as CostSummaryDto & {
    injectionMolding?: unknown;
    driverImpacts?: unknown;
    tooling?: unknown;
  };

const route = (over: Partial<RouteResultDto> = {}): RouteResultDto =>
  ({
    routeId: 'im-structural-foam-molding',
    routeLabel: 'Structural Foam Molding — Milacron LP2500MHMWP-2x646',
    processFamily: 'cutting',
    toolingVolumeNote: null,
    autoRoutable: true,
    processLines: [line('Structural Foam Molding', 0.9)],
    materialCost: 1.46,
    abrasiveCost: 0,
    totalProcessCost: 0.9,
    isFeasible: true,
    dataComplete: true,
    dataGaps: [],
    totalCost: 2.36,
    cycleTimes: {
      cuttingMin: 0.2,
      pressBrakeMin: 0.01,
      tappingMin: 0,
      deburrMin: 0,
      totalMin: 0.21,
    },
    badges: { lowestCost: false, fastest: false, bestQuality: false },
    capability: {
      cuttingCapable: true,
      pressBrakeCapable: true,
      overallCapable: true,
      confidence: 'medium',
      estimatedTonnage: 200,
      reasonCodes: [],
      warnings: [],
    },
    warnings: [],
    ratesSource: 'test',
    ...over,
  }) as unknown as RouteResultDto;

describe('which molding route a part was applied from', () => {
  it('reads the route id the saved rows were written from, and only the processes the injection summary does not price', () => {
    expect(
      appliedOtherMoldingRouteId([
        'auto_fill_from_route:im-structural-foam-molding',
        null,
      ]),
    ).toBe('im-structural-foam-molding');
    expect(
      appliedOtherMoldingRouteId([null, 'auto_fill_from_route:im-compression-molding']),
    ).toBe('im-compression-molding');
    expect(
      appliedOtherMoldingRouteId(['auto_fill_from_route:im-reaction-injection-molding']),
    ).toBe('im-reaction-injection-molding');
    expect(appliedOtherMoldingRouteId(['auto_fill_from_route:im-vacuum-casting'])).toBe(
      'im-vacuum-casting',
    );
    expect(appliedOtherMoldingRouteId(['auto_fill_from_route:im-small-50t'])).toBeNull();
    expect(
      appliedOtherMoldingRouteId(['auto_fill_from_custom_route:im-compression-molding']),
    ).toBeNull();
    expect(
      appliedOtherMoldingRouteId([null, undefined, 'a note typed by hand']),
    ).toBeNull();
    expect(appliedOtherMoldingRouteId([])).toBeNull();
    expect(isOtherMoldingRouteId('im-large-500t')).toBe(false);
  });
});

describe('projectMoldingRoute: the summary of an applied route', () => {
  it("takes the route's lines, material, totals, cycle and mold (structural foam runs on the injection engine and has one)", () => {
    const s = injectionSummary();
    const tooling = { moldCostUsd: 12000 };
    projectMoldingRoute(
      s,
      route({ tooling: tooling as never }),
      'im-structural-foam-molding',
    );
    expect(s.processLines.map((l) => l.process)).toEqual(['Structural Foam Molding']);
    expect([s.materialCost, s.totalProcessCost, s.totalCost]).toEqual([1.46, 0.9, 2.36]);
    expect(s.cycleTimes).toEqual({
      laserMin: 0.2,
      pressBrakeMin: 0.01,
      tappingMin: 0,
      deburrMin: 0,
      totalMin: 0.21,
    });
    expect(s.tooling).toBe(tooling);
    expect(s.warnings).toContain(
      'Priced as Structural Foam Molding — Milacron LP2500MHMWP-2x646, the applied route.',
    );
  });

  it('drops what describes the injection engine: its cavity and clamp breakdown and its CAD driver impacts', () => {
    const s = injectionSummary();
    projectMoldingRoute(s, route(), 'im-structural-foam-molding');
    expect(s.injectionMolding).toBeUndefined();
    expect(s.driverImpacts).toBeUndefined();
  });

  it('compression and reaction injection have no staged mold-cost model: no mold is shown, and the summary says so (a missing price is not a free tool)', () => {
    for (const id of [
      'im-compression-molding',
      'im-reaction-injection-molding',
    ] as const) {
      const s = injectionSummary();
      projectMoldingRoute(s, route({ routeId: id, routeLabel: id }), id);
      expect(s.tooling).toBeUndefined();
      expect(s.warnings.join(' ')).toMatch(
        /has no staged mold-cost model: its tooling is not priced/,
      );
    }
  });

  it('a route that cannot be priced is not projected: the part is never shown at a price its process cannot give, and the summary says why', () => {
    const s = injectionSummary();
    projectMoldingRoute(
      s,
      route({
        isFeasible: false,
        totalCost: null,
        capability: {
          warnings: ['"Generic Nylon" is not a compression molding material'],
        } as never,
      }),
      'im-compression-molding',
    );
    expect(s.totalCost).toBe(0.7);
    expect(s.processLines.map((l) => l.process)).toEqual(['Injection Molding']);
    expect(s.warnings.join(' ')).toMatch(
      /cannot be priced now \("Generic Nylon" is not a compression molding material\): the injection molding price is shown/,
    );
    const none = injectionSummary();
    projectMoldingRoute(none, undefined, 'im-reaction-injection-molding');
    expect(none.warnings.join(' ')).toMatch(
      /im-reaction-injection-molding\) cannot be priced now|cannot be priced now/,
    );
  });
});

describe('projectMoldingRoute: a part applied as a vacuum casting', () => {
  const vacuumCasting = {
    resin: {
      name: 'Vacuum Casting PU, PC-like (PX 520)',
      imitates: 'Generic Polycarbonate',
      basis: 'Similar to PC',
      priceBasis: null,
      perCastingKg: 0.064,
    },
    cavities: 3,
    moulds: 1,
    quantity: 50,
    toolingUsd: 758.16,
    costPerPartWithTooling: 39.74,
    tooling: [
      {
        key: 'master-pattern',
        description: 'Master patterns (3)',
        detail: '3 x 168.82 USD',
        costUsd: 506.47,
        perPartUsd: 10.1294,
        amortizationParts: 50,
      },
      {
        key: 'silicone-moulds',
        description: 'Silicone mould (1, 3 cavities each)',
        detail: '1 x 251.69 USD',
        costUsd: 251.69,
        perPartUsd: 5.0338,
        amortizationParts: 50,
      },
    ],
  } as unknown as VacuumCastingBreakdown;
  const cast = () =>
    route({
      routeId: 'im-vacuum-casting',
      routeLabel: 'Vacuum Casting — Vacuum Casting Machine, Automatic',
      processLines: [line('Vacuum Casting', 4.56), line('Oven Cure', 5.97)],
      materialCost: 4.39,
      totalProcessCost: 10.53,
      totalCost: 14.92,
      vacuumCasting,
    });

  it("takes the casting's lines and price, its breakdown and its tools, and drops the injection mold", () => {
    const s = injectionSummary();
    projectMoldingRoute(s, cast(), 'im-vacuum-casting');
    expect(s.processLines.map((l) => l.process)).toEqual(['Vacuum Casting', 'Oven Cure']);
    expect([s.materialCost, s.totalCost]).toEqual([4.39, 14.92]);
    expect(s.vacuumCasting).toBe(vacuumCasting);
    expect(s.vacuumCastingTooling).toBe(vacuumCasting.tooling);
    expect(s.tooling).toBeUndefined();
    expect(s.injectionMolding).toBeUndefined();
    expect(s.warnings.join(' ')).not.toMatch(/has no staged mold-cost model/);
  });

  it("writes the master patterns and the moulds as the part's tooling, each spread over the whole quantity", () => {
    const s = injectionSummary();
    projectMoldingRoute(s, cast(), 'im-vacuum-casting');
    expect(routeToolingItems(s)).toEqual([
      {
        key: 'vacuum-casting-master-pattern',
        toolingType: 'pattern',
        description: 'Master patterns (3)',
        specifications: '3 x 168.82 USD',
        investmentUsd: 506.47,
        amortizationParts: 50,
        manufacturingProcess: null,
        catalogSource: null,
      },
      {
        key: 'vacuum-casting-silicone-moulds',
        toolingType: 'mold',
        description: 'Silicone mould (1, 3 cavities each)',
        specifications: '1 x 251.69 USD',
        investmentUsd: 251.69,
        amortizationParts: 50,
        manufacturingProcess: null,
        catalogSource: null,
      },
    ]);
  });

  it('writes no tool that has no price (a master that could not be printed)', () => {
    const s = injectionSummary();
    const unpriced = {
      ...vacuumCasting,
      tooling: [
        { ...vacuumCasting.tooling[0]!, costUsd: null, perPartUsd: null },
        vacuumCasting.tooling[1]!,
      ],
    };
    projectMoldingRoute(
      s,
      route({ routeId: 'im-vacuum-casting', vacuumCasting: unpriced }),
      'im-vacuum-casting',
    );
    expect(routeToolingItems(s).map((t) => t.key)).toEqual([
      'vacuum-casting-silicone-moulds',
    ]);
  });
});

describe('the apply endpoint accepts the other molding processes', () => {
  const check = async (routeId: string) =>
    validate(plainToInstance(ApplyRouteDto, { routeId, location: 'USA' }));

  it('lists the four processes beside the injection tiers', () => {
    for (const id of [
      'im-small-50t',
      'im-standard-200t',
      'im-large-500t',
      'im-structural-foam-molding',
      'im-compression-molding',
      'im-reaction-injection-molding',
      'im-vacuum-casting',
    ])
      expect(VALID_ROUTE_IDS).toContain(id);
  });

  it('validates each of them (it still refuses a route that is not feasible, in the apply itself, with the reason)', async () => {
    for (const id of [
      'im-structural-foam-molding',
      'im-compression-molding',
      'im-reaction-injection-molding',
      'im-vacuum-casting',
    ])
      expect(await check(id)).toEqual([]);
    expect((await check('im-made-up-molding')).length).toBeGreaterThan(0);
  });
});

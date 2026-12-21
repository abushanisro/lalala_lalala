import { BomItemCostingService } from '../../../../../../modules/bom-items/bom-item-costing.service';
import { millPartOnLathe } from '../../../../../../modules/bom-items/costing/machining/capability/turned-shape';

import type { RouteResultDto } from '../../../../../../modules/bom-items/dto/route-comparison.dto';

interface MilledMachines {
  milledRouteMachines(
    fg: unknown,
    location: string,
    accessToken: string,
    rates: ReadonlyMap<string, unknown>,
  ): Promise<{
    discoveredMills: string[];
    priced: { cls: string; compatibility: unknown }[];
    notTurned: string[];
  }>;
  notTurnedRoute(cls: string, ratesSource: string): RouteResultDto;
}

const compatible = {
  status: 'compatible',
  incompatibilities: [],
  notAssessed: [],
  warnings: [],
};
const MILLS = ['3_axis_mill', '4_axis_mill', '5_axis_mill'];
const LATHES = [
  '2_axis_lathe',
  '3_axis_lathe',
  'machining_millturn',
  'simultaneous_turning',
];

function service() {
  const asked: string[] = [];
  const self = Object.assign(Object.create(BomItemCostingService.prototype), {
    machiningVerdicts: (role: string) => {
      asked.push(role);
      return Promise.resolve(
        (role === 'primary_milling' ? MILLS : LATHES).map((cls) => ({
          cls,
          verdict: compatible,
        })),
      );
    },
    machineDiscoveryService: { getEligibleClasses: () => Promise.resolve(LATHES) },
  }) as MilledMachines;
  return { self, asked };
}

const rates = new Map(
  [...MILLS, '2_axis_lathe', '3_axis_lathe', 'machining_millturn'].map((c) => [c, {}]),
);

describe("a milled part's turning machines", () => {
  it('are never priced, even where the operation catalog gives a lathe every operation of the part', async () => {
    const { self, asked } = service();
    const machines = await self.milledRouteMachines({}, 'India', 'token', rates);
    expect(machines.priced.map((m) => m.cls)).toEqual(MILLS);
    expect(asked).toEqual(['primary_milling']);
  });

  it('are listed, each lathe with a rate on file, as machines that cannot make the part', async () => {
    const { self } = service();
    const machines = await self.milledRouteMachines({}, 'India', 'token', rates);
    expect(machines.notTurned).toEqual([
      '2_axis_lathe',
      '3_axis_lathe',
      'machining_millturn',
    ]);
  });

  it('show no price and no cycle time, say why, and are never the automatic choice', () => {
    const { self } = service();
    const route = self.notTurnedRoute('3_axis_lathe', 'HR Rates');
    expect(route).toMatchObject({
      routeId: '3_axis_lathe',
      totalCost: null,
      processLines: [],
      isFeasible: false,
      autoRoutable: false,
      dataComplete: false,
      cycleTimes: { totalMin: 0 },
      capability: { overallCapable: false },
    });
    expect(route.warnings).toEqual([millPartOnLathe('3 Axis Lathe')]);
    expect(route.warnings[0]).toMatch(
      /^3 Axis Lathe cannot make this part: .*milled part, with no turned shape/,
    );
  });

  it('take no badge from a mill that makes the part', () => {
    const { self } = service();
    const lathe = self.notTurnedRoute('2_axis_lathe', 'HR Rates');
    const mill = {
      routeId: '3_axis_mill',
      autoRoutable: true,
      isFeasible: true,
      dataComplete: true,
      totalCost: 100,
      setupCount: 5,
      capability: { overallCapable: true },
      cycleTimes: { totalMin: 10 },
      badges: { lowestCost: false, fastest: false, bestQuality: false },
    } as unknown as RouteResultDto;
    const badges = BomItemCostingService as unknown as {
      badgeLowestCost(r: RouteResultDto[]): void;
      badgeFastestAndBestQuality(r: RouteResultDto[]): void;
    };
    badges.badgeLowestCost([lathe, mill]);
    badges.badgeFastestAndBestQuality([lathe, mill]);
    expect(lathe.badges).toEqual({
      lowestCost: false,
      fastest: false,
      bestQuality: false,
    });
    expect(mill.badges).toEqual({ lowestCost: true, fastest: true, bestQuality: true });
  });
});

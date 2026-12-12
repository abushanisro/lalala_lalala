import { BomItemCostingService } from '../../../modules/bom-items/bom-item-costing.service';

import type { RouteResultDto } from '../../../modules/bom-items/dto/route-comparison.dto';

/** A made-up machining route as the comparison states it: only what the badges read. */
const route = (routeId: string, over: Partial<RouteResultDto> & { totalMin: number }): RouteResultDto => ({
  routeId, autoRoutable: true, isFeasible: true, dataComplete: true, totalCost: 100, setupCount: 2,
  capability: { overallCapable: true }, cycleTimes: { totalMin: over.totalMin },
  badges: { lowestCost: false, fastest: false, bestQuality: false },
  ...over,
} as unknown as RouteResultDto);

const badge = (routes: RouteResultDto[]): void => {
  (BomItemCostingService as unknown as { badgeFastestAndBestQuality(r: RouteResultDto[]): void }).badgeFastestAndBestQuality(routes);
};

describe('the Fastest and Best quality badges of a machined part\'s routes', () => {
  it('go to the least cycle time and the fewest setups among the routes that are fully costed', () => {
    const mill = route('5_axis_mill', { totalMin: 960, setupCount: 2 });
    const slower = route('3_axis_mill', { totalMin: 1040, setupCount: 6 });
    badge([mill, slower]);
    expect([mill.badges, slower.badges]).toEqual([
      { lowestCost: false, fastest: true, bestQuality: true }, { lowestCost: false, fastest: false, bestQuality: false },
    ]);
  });

  it('never go to a route whose cutting is not costed: the time it states is not its whole time', () => {
    const mill = route('5_axis_mill', { totalMin: 960, setupCount: 3 });
    // Its turning has no time: the route states the minutes of its other lines only, and one setup fewer.
    const uncosted = route('2_axis_lathe', { totalMin: 140, setupCount: 2, dataComplete: false });
    const notForTheEngine = route('3_axis_lathe', { totalMin: 150, setupCount: 1, autoRoutable: false });
    badge([uncosted, notForTheEngine, mill]);
    expect(uncosted.badges).toMatchObject({ fastest: false, bestQuality: false });
    expect(notForTheEngine.badges).toMatchObject({ fastest: false, bestQuality: false });
    expect(mill.badges).toMatchObject({ fastest: true, bestQuality: true });
  });

  it('go to no route when none is fully costed', () => {
    const routes = [route('5_axis_mill', { totalMin: 10, dataComplete: false }), route('3_axis_mill', { totalMin: 20, isFeasible: false })];
    badge(routes);
    expect(routes.every((r) => !r.badges.fastest && !r.badges.bestQuality)).toBe(true);
  });
});

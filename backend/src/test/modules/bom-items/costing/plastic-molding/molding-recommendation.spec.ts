import { moldingRecommendation } from '../../../../../modules/bom-items/costing/plastic-molding/molding-recommendation';

type Route = Parameters<typeof moldingRecommendation>[0][number];
const route = (
  routeId: string,
  totalCost: number | null,
  costPerPartWithTooling?: number | null,
  over: Partial<Route> = {},
): Route => ({
  routeId,
  routeLabel: routeId.replace(/^im-/, ''),
  totalCost,
  cycleTimes: { totalMin: 1 },
  capability: { overallCapable: true, warnings: [] },
  dataComplete: true,
  isFeasible: true,
  ...(costPerPartWithTooling !== undefined ? { costPerPartWithTooling } : {}),
  ...over,
});
const TIER_50 = route('im-standard-200t', 2.1, 602.1);
const CASTING_50 = route('im-vacuum-casting', 19.33, 37.47);
const TIER_25000 = route('im-standard-200t', 2.1, 3.3);
const CASTING_25000 = route('im-vacuum-casting', 12.07, 17.17);

describe('the route a molded part is recommended', () => {
  it('is the one that costs least with its tooling: vacuum casting at 50 pieces, injection at 25,000', () => {
    expect(moldingRecommendation([TIER_50, CASTING_50], null)).toEqual({
      routeId: 'im-vacuum-casting',
      basis: 'with_tooling',
      note: null,
    });
    expect(moldingRecommendation([TIER_25000, CASTING_25000], null)).toEqual({
      routeId: 'im-standard-200t',
      basis: 'with_tooling',
      note: null,
    });
  });

  it('is the cheapest piece when a route states no cost with tooling, and says which route and what to give', () => {
    const noYearlyQuantity = route('im-standard-200t', 2.1);
    const out = moldingRecommendation([noYearlyQuantity, CASTING_50], null);
    expect(out.routeId).toBe('im-standard-200t');
    expect(out.basis).toBe('piece_cost');
    expect(out.note).toBe(
      'The routes are compared on material and process cost a part, without tooling: standard-200t states no tooling cost a part (an injection mold is priced only with a yearly quantity). Give the yearly quantity to compare the routes with their tooling.',
    );
    expect(
      moldingRecommendation([route('im-small-50t', 2.3), noYearlyQuantity], null),
    ).toEqual({ routeId: 'im-standard-200t', basis: 'piece_cost', note: null });
  });

  it('is the route set for the part while that route can be priced, whatever costs least', () => {
    const out = moldingRecommendation([TIER_25000, CASTING_25000], 'im-vacuum-casting');
    expect(out).toEqual({
      routeId: 'im-vacuum-casting',
      basis: 'chosen',
      note: 'vacuum-casting is the route set for this part (Cost Guide), so it is recommended whatever costs least.',
    });
  });

  it('falls back to the cheapest, and says why, when the route set for the part cannot be priced or is not one of its routes', () => {
    const notFeasible = route('im-vacuum-casting', null, null, {
      isFeasible: false,
      capability: {
        overallCapable: false,
        warnings: ['No casting resin on record imitates PEEK'],
      },
    });
    const unpriced = moldingRecommendation(
      [TIER_25000, notFeasible],
      'im-vacuum-casting',
    );
    expect(unpriced.routeId).toBe('im-standard-200t');
    expect(unpriced.note).toBe(
      'vacuum-casting is the route set for this part (Cost Guide) but cannot be priced now (No casting resin on record imitates PEEK): the route that costs least is recommended instead.',
    );
    const unknown = moldingRecommendation([TIER_25000, CASTING_25000], 'im-made-up');
    expect(unknown.routeId).toBe('im-standard-200t');
    expect(unknown.note).toContain('is not one of its routes');
  });

  it('recommends nothing when no route can be priced', () => {
    expect(
      moldingRecommendation(
        [route('im-standard-200t', null, null, { isFeasible: false })],
        null,
      ),
    ).toEqual({ routeId: null, basis: undefined, note: null });
    expect(moldingRecommendation([], 'im-vacuum-casting')).toMatchObject({
      routeId: null,
      basis: undefined,
    });
  });
});
